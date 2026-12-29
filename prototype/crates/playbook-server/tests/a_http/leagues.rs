//! League rules over real requests: `league-format.test.mjs`, the movement labels of
//! `engine.test.mjs`, `trending-api.test.mjs`, and the races of `postgres.test.mjs`.

use futures_util::future::join_all;

use super::*;

const SOON: &str = "2999-01-01T00:00:00Z";

#[tokio::test]
async fn optional_slots_need_an_early_choice_and_reserve_needs_permission() {
    let site = Site::open().await;
    let league = |user: &'static str, action: &str, body: Value| {
        let path = format!("leagues/l/{action}");
        let site = &site;
        async move { site.post(user, &path, body).await.0 }
    };
    let (_, plain) = site.call("a", "leagues/l/workspace", None).await;
    assert_eq!((plain["slots"].as_object().unwrap().len(), &plain["reserveSlots"]), (7, &json!({})));
    let format = json!({ "kicker": true, "defense": true, "irSlots": 2 });
    for bad in [json!({ "kicker": true, "defense": true, "irSlots": "2" }), json!({ "kicker": true, "defense": true, "irSlots": 5 }), json!({})] {
        assert_eq!(league("a", "roster-format", bad).await, 400);
    }
    assert_eq!(league("b", "roster-format", format.clone()).await, 403);
    assert_eq!(league("a", "roster-format", format.clone()).await, 200);
    let (_, w) = site.call("a", "leagues/l/workspace", None).await;
    assert_eq!((w["startingSlots"].as_object().unwrap().len(), w["slots"].as_object().unwrap().len()), (9, 11));
    assert_eq!((&w["rosterLimit"], &w["limits"]), (&json!(16), &json!({ "maxTeams": 12, "rosterSize": 16 })));

    for player in ["allen", "gibbs"] {
        site.db.execute("INSERT INTO ownership VALUES('l',?,'a')", &[player.into()]).await.unwrap();
    }
    assert_eq!(league("a", "roster-format", format.clone()).await, 409, "too late once a team has players");
    assert_eq!(league("a", "week-lock", json!({ "week": 1, "locksAt": SOON })).await, 200);

    let reserve = json!({ "week": 1, "lineup": [{ "player": "allen", "slot": "IR1" }] });
    let allow = |player: &str, reason: &str| json!({ "week": 1, "player": player, "reason": reason });
    let reason = "Manager permits reserve placement";
    assert_eq!(league("a", "lineup", reserve.clone()).await, 400, "not authorized yet");
    // Letters count, not bytes.
    let (short, long) = ("\u{e9}".repeat(9), "\u{e9}".repeat(501));
    for (user, body, status) in [
        ("b", allow("allen", reason), 403),
        ("a", allow("cook", reason), 400),
        ("a", allow("allen", &short), 400),
        ("a", allow("allen", &long), 400),
        ("a", allow("allen", &"\u{e9}".repeat(500)), 200),
        ("a", allow("allen", reason), 200),
    ] {
        assert_eq!(league(user, "reserve-authorize", body).await, status);
    }
    assert_eq!(site.count("reserve_authorizations").await, 1);
    assert_eq!(league("a", "lineup", reserve).await, 200);
    assert_eq!(league("a", "drop", json!({ "player": "allen" })).await, 409);
    assert_eq!(league("a", "lineup", json!({ "week": 1, "lineup": [], "expected": [] })).await, 409, "a stale page");

    // A lineup of reserves scores zero, and nothing changes once the week starts.
    for sql in [
        "INSERT INTO seasons(league,year,weeks,teams,playoffs,archived) VALUES('l',2026,1,'[\"a\",\"b\"]',0,0)",
        "INSERT INTO matchups VALUES('l',1,'a','b','REGULAR')",
        "UPDATE league_weeks SET locks_at=1",
        "INSERT INTO stat_imports VALUES('s','l',1,'test','2026-01-01T00:00:00Z','v','{}',1)",
        "INSERT INTO active_stats VALUES('l',1,'s')",
    ] {
        site.db.execute(sql, &[]).await.unwrap();
    }
    let (_, season) = site.call("a", "leagues/l/season", None).await;
    let game = &season["schedule"][0];
    assert_eq!((game["homeScore"].as_f64(), game["awayScore"].as_f64()), (Some(0.0), Some(0.0)));
    assert_eq!(league("a", "lineup", json!({ "week": 1, "lineup": [] })).await, 409);
    assert_eq!(league("a", "reserve-authorize", allow("allen", reason)).await, 409);
    assert_eq!(site.count("lineups WHERE slot='IR1'").await, 1);
}

#[tokio::test]
async fn old_automatic_picks_name_their_owner_or_say_automatic() {
    let site = Site::open().await;
    let movement = async |picks: Value, actor: &str, detail: &str| {
        for table in ["drafts", "audit"] {
            site.db.execute(&format!("DELETE FROM {table}"), &[]).await.unwrap();
        }
        let state = if picks.is_null() { "broken".into() } else { json!({ "picks": picks }).to_string() };
        site.db.execute("INSERT INTO drafts(league,state) VALUES('l',?)", &[state.into()]).await.unwrap();
        site.db
            .execute(
                "INSERT INTO audit(actor,action,detail,created,league) VALUES(?,'draft.pick',?,1,'l')",
                &[actor.into(), detail.into()],
            )
            .await
            .unwrap();
        let (status, workspace) = site.call("a", "leagues/l/workspace", None).await;
        assert_eq!(status, 200);
        let m = &workspace["movements"][0];
        (m["owner"].clone(), m["automatic"].clone(), m.get("ownerLabel").cloned())
    };
    let pick = |owner: &str, automatic: Value| json!({ "player": "allen", "owner": owner, "automatic": automatic });
    let detail = r#"{"league":"l","player":"allen"}"#;
    let unknown = (Value::Null, json!(true), Some(json!("Automatic pick")));
    let by = |owner: &str, automatic: bool| (json!(owner), json!(automatic), None);
    let worker = "league-worker";

    assert_eq!(movement(json!([pick("b", json!(true))]), worker, detail).await, by("b", true));
    assert_eq!(movement(json!([{ "player": "allen", "owner": "b" }]), worker, detail).await, by("b", true));
    assert_eq!(movement(json!([pick("a", json!(null)), pick("b", json!(true))]), worker, detail).await, by("b", true));
    assert_eq!(movement(json!([]), worker, r#"{"league":"l","player":"allen","owner":"a"}"#).await, by("a", true));
    assert_eq!(movement(json!([]), "a", detail).await, by("a", false));
    // Two candidates, a manual pick, the worker itself, a broken draft or broken detail name nobody.
    for picks in [
        json!([pick("a", json!(true)), pick("b", json!(true))]),
        json!([pick("a", json!(false))]),
        json!([pick(worker, json!(true))]),
        Value::Null,
    ] {
        assert_eq!(movement(picks, worker, detail).await, unknown);
    }
    for broken in ["{", "[]", "null"] {
        assert_eq!(movement(json!([pick("b", json!(true))]), worker, broken).await, unknown);
    }
}

#[tokio::test]
async fn trending_links_only_known_players() {
    let sleeper: Fetcher = Arc::new(|url, _| {
        Box::pin(async move {
            Ok(match url.rsplit('/').next().unwrap() {
                "nfl" => json!({ "17": { "full_name": "Known", "position": "WR" } }),
                page if page.starts_with("add") => json!([{ "player_id": "17", "count": 900 }, { "player_id": "99", "count": 5 }]),
                _ => json!([]),
            })
        })
    });
    let site = Site::open_with(&[], sleeper).await;
    for sql in [
        "INSERT INTO catalog_versions(id,provider,version,as_of,created) VALUES(1,'t','1','2026-09-01',1)",
        "INSERT INTO player_catalog VALUES('known','Known','WR','BUF',1)",
        "INSERT INTO player_identity(player,sleeper) VALUES('known','17')",
    ] {
        site.db.execute(sql, &[]).await.unwrap();
    }
    site.app.catalog.refresh(true).await.unwrap();
    let (status, answer) = site.call("", "trending", None).await;
    assert_eq!((status, &answer["provider"], answer.get("time")), (200, &json!("Sleeper"), None));
    assert_eq!((&answer["adds"][0]["playbookId"], &answer["adds"][1]["playbookId"]), (&json!("known"), &json!(null)));
}

// ---- Races ----

const PEOPLE: usize = 16;

/// Session cookies are hexadecimal, and each person's cookie is their ID.
fn person(i: usize) -> String {
    format!("a{i:02}")
}

async fn statuses(work: Vec<impl std::future::Future<Output = (u16, Value)>>) -> Vec<u16> {
    let mut found: Vec<u16> = join_all(work).await.into_iter().map(|r| r.0).collect();
    found.sort_unstable();
    found
}

/// Two servers on one database: every race has one winner.
async fn races(dbs: [Db; 2], redis: &str) {
    for i in 0..PEOPLE {
        add_person(&dbs[0], &person(i), "USER").await;
    }
    let [one, two] = dbs;
    let settings = [("ROLE", "all"), ("AUTO_STATS", "false"), ("REDIS_URL", redis)];
    let sites = [Site::serve(one, &settings, offline()).await, Site::serve(two, &settings, offline()).await];
    let site = &sites[0];
    let post = async |s: usize, user: String, path: String, body: Value| sites[s % 2].post(&user, &path, body).await;

    let account = json!({ "email": "twice@example.test", "password": "a long test password" });
    statuses((0..2).map(|s| post(s, String::new(), "auth/register".into(), account.clone())).collect()).await;
    assert_eq!(site.count("users WHERE email='twice@example.test'").await, 1);

    let (status, league) = post(0, person(0), "leagues".into(), json!({ "name": "Race" })).await;
    assert_eq!(status, 201);
    let id = league["id"].as_str().unwrap();
    let joins = (1..PEOPLE).map(|i| post(i, person(i), "leagues/join".into(), json!({ "code": league["code"] }))).collect();
    let joined = statuses(joins).await;
    assert_eq!(joined.iter().filter(|&&s| s == 200).count(), 11, "{joined:?}");
    let members = format!("members WHERE league_id='{id}'");
    assert_eq!(site.count(&members).await, 12);

    // The same turn, sent four times.
    let path = |action: &str| format!("leagues/{id}/{action}");
    assert_eq!(post(0, person(0), path("draft-start"), json!({ "rounds": 1, "clock": 60 })).await.0, 200);
    let players = ["allen", "jackson", "gibbs", "cook", "bijan", "chase", "reed", "dell"];
    for turn in 0..2 {
        let (_, state) = site.call(&person(0), &path("draft-state"), None).await;
        let on_clock = state["onClock"].as_str().unwrap();
        let picks = players[turn * 4..][..4].iter().enumerate().map(|(s, player)| {
            post(s, on_clock.into(), path("draft-pick"), json!({ "revision": state["draft"]["revision"], "player": player }))
        });
        assert_eq!(statuses(picks.collect()).await, [200, 409, 409, 409]);
        assert_eq!(site.count(&format!("ownership WHERE league_id='{id}'")).await, turn as i64 + 1);
    }

    // Both workers settle the same overdue waivers while a claim is being cancelled.
    const LEAGUES: usize = 10;
    for l in 0..LEAGUES {
        let sql = |sql: String| async { site.db.execute(&{ sql }, &[]).await.unwrap() };
        sql(format!("INSERT INTO leagues(id,name,owner_id,code,settings) VALUES('w{l}','w','a00','code-{l}','{{}}')")).await;
        for i in 0..4 {
            sql(format!("INSERT INTO members VALUES('w{l}','a{i:02}',100)")).await;
            for (c, player) in players[..3].iter().enumerate() {
                let bid = 20 + (i * 7 + c * 5) % 15;
                sql(format!(
                    "INSERT INTO claims(id,league_id,user_id,player,bid,status,created,priority) \
                     VALUES('w{l}-{i}-{c}','w{l}','a{i:02}','{player}',{bid},'PENDING',{i},{c})"
                ))
                .await;
            }
        }
        sql(format!("INSERT INTO waiver_runs(league,deadline) VALUES('w{l}',1)")).await;
    }
    for l in 0..60 {
        if site.count("waiver_runs").await == 0 {
            break;
        }
        let tick = async |s: usize| sites[s].app.worker.as_ref().unwrap().tick_once().await;
        let cancel = post(l, person(0), format!("leagues/w{}/claim-cancel", l % LEAGUES), json!({ "id": format!("w{}-0-0", l % LEAGUES) }));
        let (a, b, _) = tokio::join!(tick(0), tick(1), cancel);
        a.and(b).unwrap();
    }
    assert_eq!(site.count("waiver_runs").await, 0);
    assert_eq!(site.count("audit WHERE action='waiver.resolve'").await, LEAGUES as i64, "each league settled once");
    for wrong in [
        "claims WHERE status='PENDING'",
        "audit WHERE action='worker.failure'",
        "(SELECT 1 FROM claims WHERE status='WON' GROUP BY league_id,player HAVING count(*)>1) d",
        "claims c WHERE status='WON' AND NOT EXISTS(SELECT 1 FROM ownership o WHERE o.league_id=c.league_id AND o.player=c.player AND o.user_id=c.user_id)",
        "members m WHERE league_id LIKE 'w%' AND faab<>100-coalesce((SELECT sum(bid) FROM claims c WHERE c.league_id=m.league_id AND c.user_id=m.user_id AND status='WON'),0)",
    ] {
        assert_eq!(site.count(wrong).await, 0, "{wrong}");
    }

    // Many readers wait their turn.
    let burst = (0..200).map(|i| {
        let site = &sites[i % 2];
        async move { site.call(&person(i % 12), "leagues", None).await }
    });
    assert!(statuses(burst.collect()).await.iter().all(|&s| s == 200));
}

#[tokio::test]
async fn races_have_one_winner() {
    let db = Db::open(DbTarget::Memory, MigrationsMode::Auto).await.unwrap();
    races([db.clone(), db], "").await;
}

/// `redis.test.mjs`: a dead Redis costs nothing but sharing.
#[tokio::test]
async fn a_dead_redis_never_blocks_the_site() {
    let settings = [("REDIS_URL", "redis://127.0.0.1:1"), ("RATE_LIMIT_API", "3")];
    let site = Site::open_with(&settings, offline()).await;
    let started = std::time::Instant::now();
    for status in [200, 200, 200, 429] {
        assert_eq!(site.call("a", "leagues", None).await.0, status, "this server counts for itself");
    }
    assert!(started.elapsed() < Duration::from_secs(1));
}

/// `TEST_REDIS_URL=redis://... cargo test -p playbook-server --test a_http -- --ignored redis`
#[tokio::test]
#[ignore = "needs TEST_REDIS_URL, a throwaway Redis server"]
async fn servers_share_limits_and_jobs_through_redis() {
    let redis = std::env::var("TEST_REDIS_URL").expect("set TEST_REDIS_URL");
    let db = Db::open(DbTarget::Memory, MigrationsMode::Auto).await.unwrap();
    races([db.clone(), db.clone()], &redis).await;
    // A new cookie, so an earlier run's count is not in the way.
    let cookie = uuid::Uuid::new_v4().simple().to_string();
    add_person(&db, &cookie, "USER").await;
    let settings = [("REDIS_URL", redis.as_str()), ("RATE_LIMIT_API", "3")];
    let sites = [Site::serve(db.clone(), &settings, offline()).await, Site::serve(db, &settings, offline()).await];
    for site in &sites {
        assert!(site.app.redis.as_ref().unwrap().ready_within(Duration::from_secs(5)).await);
    }
    for (i, status) in [200, 200, 200, 429].into_iter().enumerate() {
        assert_eq!(sites[i % 2].call(&cookie, "leagues", None).await.0, status);
    }
}

/// `TEST_DATABASE_URL=postgres://... cargo test -p playbook-server --test a_http -- --ignored`
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs TEST_DATABASE_URL, a throwaway Postgres server"]
async fn races_have_one_winner_on_postgres() {
    let server = std::env::var("TEST_DATABASE_URL").expect("set TEST_DATABASE_URL");
    let name = format!("playbook_test_{}", uuid::Uuid::new_v4().simple());
    let mut url = reqwest::Url::parse(&server).unwrap();
    url.set_path(&name);
    let open = async |url: &str| Db::open(DbTarget::PostgresUrl(url.into()), MigrationsMode::None).await.unwrap();
    let admin = open(&server).await;
    admin.exec_batch(&format!("CREATE DATABASE {name}")).await.unwrap();
    let dbs = [open(url.as_str()).await, open(url.as_str()).await];
    playbook_db::migrations::migrate(&dbs[0]).await.unwrap();
    // The checks run in a task so a failed one still drops the database.
    let local = tokio::task::LocalSet::new();
    let checks = local.run_until(async { tokio::task::spawn_local(races(dbs, "")).await }).await;
    admin.exec_batch(&format!("DROP DATABASE IF EXISTS {name} WITH (FORCE)")).await.unwrap();
    admin.close().await;
    checks.unwrap();
}
