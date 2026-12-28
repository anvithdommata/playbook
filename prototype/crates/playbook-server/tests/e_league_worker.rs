use playbook_db::{catalog::CatalogIndex, Db, DbTarget, MigrationsMode};
use playbook_server::{
    cache_feeds::{FeedsOptions, FeedsService},
    config::ServerConfig,
    league_service::LeagueService,
    live_drafts::LiveDraftHub,
    metrics_log::AppMetrics,
    worker::{ServerLifecycle, WorkerHealth, WorkerSupervisor},
};
use serde_json::{json, Value};
use std::sync::Arc;

async fn fixture() -> (Db, Arc<LeagueService>, Arc<WorkerSupervisor>) {
    let db = Db::open(DbTarget::Memory, MigrationsMode::Auto)
        .await
        .unwrap();
    let config =
        Arc::new(ServerConfig::from_map(&[("AUTO_STATS".into(), "false".into())].into()).unwrap());
    let feeds = FeedsService::with_options(FeedsOptions {
        data_dir: std::env::temp_dir().join(uuid::Uuid::new_v4().to_string()),
        fetcher: Arc::new(|_, _| panic!("unexpected external request")),
        now: Arc::new(|| 0),
        shared: None,
    });
    let s = Arc::new(LeagueService::new(
        db.clone(),
        CatalogIndex::new(db.clone()),
        LiveDraftHub::new(None, config.session_idle_ms),
        Arc::new(feeds),
        config.clone(),
    ));
    let w = Arc::new(WorkerSupervisor::new(s.clone(), AppMetrics::new(), config));
    db.execute("INSERT INTO users VALUES('u','a','x','USER',1,0)", &[])
        .await
        .unwrap();
    (db, s, w)
}

async fn count(db: &Db, from: &str) -> i64 {
    db.query_one(&format!("SELECT count(*) n FROM {from}"), &[])
        .await
        .unwrap()
        .unwrap()
        .get_i64("n")
        .unwrap()
}

// worker.test.mjs, including the older saved draft shape without a clock.
#[tokio::test]
async fn isolated_jobs_and_committed_events() {
    let (db, s, w) = fixture().await;
    for id in ["bad", "empty", "good", "waiver"] {
        db.execute(
            "INSERT INTO leagues VALUES(?,?,'u',?,'{}',0)",
            &[id.into(), id.into(), id.into()],
        )
        .await
        .unwrap();
        if id == "waiver" {
            continue;
        }
        let state = json!({"status":"ACTIVE","deadline":1,"teams":["u"],"rounds":1,"picks":[],"revision":0});
        db.execute(
            "INSERT INTO drafts(league,state) VALUES(?,?)",
            &[
                id.into(),
                if id == "bad" {
                    "broken".to_string()
                } else {
                    state.to_string()
                }
                .into(),
            ],
        )
        .await
        .unwrap();
    }
    for p in s.catalog().all() {
        db.execute(
            "INSERT INTO ownership VALUES('empty',?,'u')",
            &[p.id.into()],
        )
        .await
        .unwrap();
    }
    db.execute(
        "INSERT INTO waiver_runs(league,deadline) VALUES('bad',1),('waiver',1)",
        &[],
    )
    .await
    .unwrap();
    db.execute(
        "INSERT INTO draft_queues VALUES('good','u','[\"dell\"]')",
        &[],
    )
    .await
    .unwrap();
    let mut events = s.draft_hub().subscribe_league("good");
    w.tick_once().await.unwrap();
    w.tick_once().await.unwrap();
    assert_eq!(count(&db, "audit WHERE action='worker.failure'").await, 2);
    assert_eq!(
        count(&db, "notifications WHERE kind='draft.stalled'").await,
        1
    );
    assert_eq!(
        count(&db, "ownership WHERE league_id='good' AND player='dell'").await,
        1
    );
    assert_eq!(count(&db, "waiver_runs WHERE league='waiver'").await, 0);
    let event: Value = serde_json::from_str(&events.try_recv().unwrap()).unwrap();
    assert_eq!(event["revision"], 1);
    assert_eq!(event["status"], "COMPLETE");
    assert!(events.try_recv().is_err());
    assert_eq!(s.run_autopick("good", 1).await.unwrap(), None);
    db.execute("DELETE FROM drafts WHERE league='bad'", &[])
        .await
        .unwrap();
    w.tick_once().await.unwrap();
    assert_eq!(count(&db, "waiver_runs").await, 1);
    w.clear_backoff("waiver", "bad");
    w.tick_once().await.unwrap();
    assert_eq!(count(&db, "waiver_runs").await, 0);
}

#[tokio::test]
async fn health_survives_database_failure_and_shutdown() {
    let (db, _, w) = fixture().await;
    assert_eq!(w.health(), WorkerHealth::Starting);
    w.tick_once().await.unwrap();
    let good = w.last_tick_at();
    assert!(good.is_some());
    db.close().await;
    assert!(w.tick_once().await.is_err());
    assert_eq!(w.health(), WorkerHealth::Degraded { last_tick_at: good });
    let (tx, rx) = tokio::sync::watch::channel(false);
    let handles = w.spawn_loops(rx);
    drop(tx);
    for handle in handles {
        tokio::time::timeout(std::time::Duration::from_secs(2), handle)
            .await
            .unwrap()
            .unwrap();
    }
    assert_eq!(w.lifecycle(), ServerLifecycle::Closed);
}

async fn league(db: &Db) {
    for sql in [
        "INSERT INTO users VALUES('v','b','x','USER',1,0)",
        "INSERT INTO leagues VALUES('l','league','u','CODE','{}',0)",
        "INSERT INTO members VALUES('l','u',100),('l','v',100)",
        "INSERT INTO sessions(hash,user_id,expires) VALUES('session','u',4102444800000)",
    ] {
        db.execute(sql, &[]).await.unwrap();
    }
}

#[tokio::test]
async fn private_queue_revision_conflict_and_paused_undo() {
    let (db, s, _) = fixture().await;
    league(&db).await;
    let mut events = s.draft_hub().subscribe_league("l");
    playbook_server::logging::REQUEST_ID
        .scope(
            "trace".into(),
            s.draft_start("l", "u", &json!({"rounds":2,"clock":null})),
        )
        .await
        .unwrap();
    let first: Value = serde_json::from_str(&events.try_recv().unwrap()).unwrap();
    assert_eq!(first["clock"], 90);
    assert_eq!(first["teams"], json!(["u", "v"]));
    assert_eq!(
        s.find_due(i64::MAX).await.unwrap()[0].request_id.as_deref(),
        Some("trace")
    );
    s.draft_queue("l", "u", &json!({"players":["dell"]}))
        .await
        .unwrap();
    assert_eq!(s.draft_state("l", "v").await.unwrap()["queue"], json!([]));
    assert_eq!(
        s.draft_state("l", "u").await.unwrap()["queue"],
        json!(["dell"])
    );
    assert_eq!(
        s.draft_pick("l", "v", &json!({"revision":1,"player":"allen"}))
            .await
            .unwrap_err()
            .status,
        403
    );
    assert!(events.try_recv().is_err());
    s.draft_pick("l", "u", &json!({"revision":1,"player":"allen"}))
        .await
        .unwrap();
    assert_eq!(
        s.draft_pick("l", "v", &json!({"revision":1,"player":"dell"}))
            .await
            .unwrap_err()
            .code,
        "CONFLICT_DRAFT_REVISION"
    );
    for (revision, action) in [(2, "pause"), (3, "undo"), (4, "resume")] {
        s.draft_control("l", "u", &json!({"action":action,"revision":revision}))
            .await
            .unwrap();
    }
    assert_eq!(count(&db, "ownership").await, 0);
    assert_eq!(s.draft_state("l", "u").await.unwrap()["onClock"], "u");
    assert_eq!(
        s.draft_hub()
            .check_membership_revision(&db, "session", "l")
            .await
            .unwrap(),
        Some(5)
    );
    db.execute("DELETE FROM members WHERE user_id='u'", &[])
        .await
        .unwrap();
    assert_eq!(
        s.draft_hub()
            .check_membership_revision(&db, "session", "l")
            .await
            .unwrap(),
        None
    );
}

#[tokio::test]
async fn waiver_award_is_private_and_debits_once() {
    let (db, s, w) = fixture().await;
    league(&db).await;
    for (user, bid) in [("u", 7), ("v", 18)] {
        s.submit_claim("l", user, &json!({"player":"allen","bid":bid}))
            .await
            .unwrap();
    }
    assert_eq!(
        s.list_claims("l", "u")
            .await
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    db.execute(
        "INSERT INTO waiver_runs(league,deadline) VALUES('l',1)",
        &[],
    )
    .await
    .unwrap();
    let job = s.find_due(2).await.unwrap().pop().unwrap();
    w.tick_once().await.unwrap();
    assert!(!s.run_due_job(&job).await.unwrap());
    assert_eq!(
        count(&db, "ownership WHERE player='allen' AND user_id='v'").await,
        1
    );
    assert_eq!(count(&db, "members WHERE user_id='v' AND faab=82").await, 1);
    assert_eq!(
        count(&db, "members WHERE user_id='u' AND faab=100").await,
        1
    );
    assert_eq!(
        count(&db, "notifications WHERE kind='waiver.result'").await,
        2
    );
}

async fn ownership(db: &Db) -> Vec<(String, String)> {
    db.query_all(
        "SELECT player,user_id FROM ownership WHERE league_id='l' ORDER BY player",
        &[],
    )
    .await
    .unwrap()
    .iter()
    .map(|r| {
        (
            r.get_str("player").unwrap().to_owned(),
            r.get_str("user_id").unwrap().to_owned(),
        )
    })
    .collect()
}

#[tokio::test]
async fn trade_rechecks_ownership_and_each_roster_before_moving_players() {
    for changed in [
        "sender_dropped",
        "recipient_dropped",
        "sender_full",
        "recipient_full",
        "unchanged",
    ] {
        let (db, s, _) = fixture().await;
        league(&db).await;
        let extra_owner = if changed == "recipient_full" {
            "u"
        } else {
            "v"
        };
        db.execute(
            "INSERT INTO ownership VALUES('l','allen','u'),('l','dell','v'),('l','bowers',?)",
            &[extra_owner.into()],
        )
        .await
        .unwrap();
        let (give, take) = if extra_owner == "u" {
            (json!(["allen", "bowers"]), json!(["dell"]))
        } else {
            (json!(["allen"]), json!(["dell", "bowers"]))
        };
        s.propose_trade("l", "u", &json!({"recipient":"v","give":give,"take":take}))
            .await
            .unwrap();
        let row = db
            .query_one("SELECT id FROM trades", &[])
            .await
            .unwrap()
            .unwrap();
        let payload = json!({"id":row.get_str("id").unwrap(),"action":"accept"});
        match changed {
            "sender_dropped" | "recipient_dropped" => {
                let player = if changed == "sender_dropped" {
                    "allen"
                } else {
                    "dell"
                };
                db.execute("DELETE FROM ownership WHERE player=?", &[player.into()])
                    .await
                    .unwrap();
            }
            "sender_full" | "recipient_full" => {
                let user = if changed == "sender_full" { "u" } else { "v" };
                for i in 1..playbook_core::scoring::DEFAULT_ROSTER_LIMIT {
                    db.execute(
                        "INSERT INTO ownership VALUES('l',?,?)",
                        &[format!("bench{i}").into(), user.into()],
                    )
                    .await
                    .unwrap();
                }
            }
            _ => {}
        }
        let before = ownership(&db).await;
        let result = s.act_on_trade("l", "v", &payload).await;
        if changed == "unchanged" {
            result.unwrap();
            assert_eq!(
                count(
                    &db,
                    "ownership WHERE user_id='u' AND player IN ('dell','bowers')"
                )
                .await,
                2
            );
            assert_eq!(
                count(&db, "ownership WHERE user_id='v' AND player='allen'").await,
                1
            );
            assert_eq!(
                s.act_on_trade("l", "v", &payload).await.unwrap_err().status,
                409
            );
        } else {
            let error = result.unwrap_err();
            assert_eq!(error.status, 409, "{changed}");
            assert_eq!(error.message, "Ownership or roster limits changed");
            assert_eq!(ownership(&db).await, before, "{changed}");
            assert_eq!(count(&db, "trades WHERE status='PENDING'").await, 1);
            assert_eq!(count(&db, "audit WHERE action='trade.accept'").await, 0);
            assert_eq!(
                count(&db, "notifications WHERE kind='trade.accept'").await,
                0
            );
        }
    }
}

// engine.test.mjs sourced season, using only synthetic manager imports.
#[tokio::test]
async fn corrected_stats_playoff_freeze_archive_and_rollover() {
    let (db, s, _) = fixture().await;
    league(&db).await;
    s.season_create("l", "u", &json!({"year":2026,"weeks":1}))
        .await
        .unwrap();
    db.execute(
        "INSERT INTO ownership VALUES('l','allen','u'),('l','jackson','v')",
        &[],
    )
    .await
    .unwrap();
    for week in [1, 2] {
        s.set_week_lock(
            "l",
            "u",
            &json!({"week":week,"locksAt":"2099-01-01T00:00:00Z"}),
        )
        .await
        .unwrap();
        for (user, player) in [("u", "allen"), ("v", "jackson")] {
            s.save_lineup(
                "l",
                user,
                &json!({"week":week,"lineup":[{"slot":"QB","player":player}]}),
            )
            .await
            .unwrap();
        }
        db.execute(
            "UPDATE league_weeks SET locks_at=1 WHERE week=?",
            &[week.into()],
        )
        .await
        .unwrap();
    }
    let line = |yards: i64| json!({"passYards":yards,"passTD":0,"interceptions":0,"rushYards":0,"rushTD":0,"receptions":0,"receiveYards":0,"receiveTD":0,"fumblesLost":0,"twoPoint":0});
    let mut batch = json!({"week":1,"provider":"Synthetic","version":"v1","asOf":"2025-01-01T00:00:00Z","rows":{"allen":line(100)}});
    assert_eq!(
        s.stat_import("l", "v", &batch).await.unwrap_err().status,
        403
    );
    s.stat_import("l", "u", &batch).await.unwrap();
    assert_eq!(
        s.stat_import("l", "u", &batch).await.unwrap_err().status,
        409
    );
    let playoffs = json!({"teams":2});
    assert_eq!(
        s.seed_playoffs("l", "u", &playoffs)
            .await
            .unwrap_err()
            .status,
        409
    );
    batch["version"] = json!("v2");
    batch["rows"]["jackson"] = line(200);
    s.stat_import("l", "u", &batch).await.unwrap();
    let view = s.season_view("l", "u").await.unwrap();
    assert_eq!(view["standings"][0]["owner"], "v");
    for version in ["v1", "v2"] {
        let row = view["history"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["version"] == version)
            .unwrap();
        s.stat_activate("l", "u", &json!({"id":row["id"]}))
            .await
            .unwrap();
        let result = s.seed_playoffs("l", "u", &playoffs).await;
        if version == "v1" {
            assert_eq!(result.unwrap_err().status, 409)
        } else {
            result.unwrap();
        }
    }
    batch["version"] = json!("v3");
    assert_eq!(
        s.stat_import("l", "u", &batch).await.unwrap_err().status,
        409
    );
    batch["week"] = json!(2);
    s.stat_import("l", "u", &batch).await.unwrap();
    s.season_archive("l", "u").await.unwrap();
    assert_eq!(s.season_view("l", "u").await.unwrap()["champion"], "v");
    assert_eq!(
        s.season_export("l", "u").await.unwrap()["statImports"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    let next = json!({"year":2027});
    s.season_rollover("l", "u", &next).await.unwrap();
    assert_eq!(
        s.season_rollover("l", "u", &next).await.unwrap_err().status,
        409
    );
}
