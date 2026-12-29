use playbook_db::{
    catalog::{CatalogIndex, CatalogPlayer},
    Db, DbTarget, MigrationsMode,
};
use playbook_server::{
    cache_feeds::{FeedsOptions, FeedsService},
    config::ServerConfig,
    league_service::LeagueService,
    live_drafts::LiveDraftHub,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, path::PathBuf, sync::Arc};

struct Folder(PathBuf);
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

async fn run(rows: Value, forecast: Option<Value>) -> (Db, LeagueService, Result<(), String>) {
    let dir = Folder(std::env::temp_dir().join(format!("pb-e-{}", uuid::Uuid::new_v4())));
    fs::create_dir(&dir.0).unwrap();
    let db = Db::open(DbTarget::Memory, MigrationsMode::Auto)
        .await
        .unwrap();
    let mut config = ServerConfig::from_map(&Default::default()).unwrap();
    if let Some(f) = forecast {
        let raw = f.to_string();
        let sha = hex::encode(Sha256::digest(raw.as_bytes()));
        fs::write(dir.0.join("f.json"), raw).unwrap();
        fs::write(
            dir.0.join("latest.json"),
            json!({"forecast":"f.json","sha256":sha}).to_string(),
        )
        .unwrap();
        config.forecast_dir = Some(dir.0.clone());
    }
    let catalog = CatalogIndex::new(db.clone());
    catalog.add_players((0..201).map(|i| CatalogPlayer {
        id: format!("p{i}"),
        name: format!("Player {i}"),
        position: "WR".into(),
        team: "LAR".into(),
        sleeper: Some(i.to_string()),
        gsis: None,
        espn: None,
        status: None,
        injury: None,
        as_of: None,
    }));
    let feeds = FeedsService::with_options(FeedsOptions {
        data_dir: dir.0.clone(),
        now: Arc::new(|| 0),
        shared: None,
        fetcher: Arc::new(move |url, _| {
            let data = if url.ends_with("/scoreboard") {
                json!({"season":{"type":2,"year":2026},"week":{"number":1},"events":[{"date":"2026-09-10T00:00:00Z","status":{"type":{"completed":true}}}]})
            } else {
                assert!(url.ends_with("/2026/1?season_type=regular"));
                rows.clone()
            };
            Box::pin(async move { Ok(data) })
        }),
    });
    let service = LeagueService::new(
        db.clone(),
        catalog,
        LiveDraftHub::new(None, config.session_idle_ms),
        Arc::new(feeds),
        Arc::new(config),
    );
    let result = service.refresh_nfl_data().await.map_err(|e| e.message);
    (db, service, result)
}

fn rows() -> Value {
    Value::Array((0..200).map(|i|json!({"season":"2026","week":1,"player_id":i,"stats":{"gp":1,"rec":1,"rec_yd":20,"pts_ppr":3}})).collect())
}

fn forecast() -> Value {
    let players:Vec<_>=(0..200).map(|i|json!({"player_id":format!("id{i}"),"sleeper_id":i,"position":"WR","team":"LA","expected_points":9,"low":3,"high":12})).collect();
    json!({"schema":"nfl-predictions.weekly-forecast","schema_version":"1.0.0","season":2026,"season_type":"REG","week":1,"issued_utc":"2025-01-01T00:00:00Z","models":{"DST":{"version":"d1","trained_through":"2024","private":"omit"}},"scoring":{"passing_yards":0.04,"passing_tds":4,"passing_interceptions":-2,"rushing_yards":0.1,"rushing_tds":6,"receptions":1,"receiving_yards":0.1,"receiving_tds":6,"rushing_fumbles_lost":-2},"players":players})
}

#[tokio::test]
async fn verified_week_and_forecast() {
    let mut f = forecast();
    f["players"][0] = json!({"player_id":"id0","sleeper_id":0,"position":"WR","team":"LA","excluded":true,"exclusion_reason":"unknown","expected_points":null,"low":null,"high":null});
    let (db, s, result) = run(rows(), Some(f)).await;
    result.unwrap();
    let saved = s.get_forecast(Some(2026), Some(1)).await.unwrap().unwrap();
    assert_eq!(saved["players"]["p0"]["reason"], "unknown");
    assert_eq!(saved["players"]["p1"]["points"], 9.0);
    assert_eq!(
        saved["models"]["DEF"],
        json!({"version":"d1","trainedThrough":"2024"})
    );
    let r = db
        .query_one("SELECT rows FROM stat_imports", &[])
        .await
        .unwrap()
        .unwrap();
    let stats: Value = serde_json::from_str(r.get_str("rows").unwrap()).unwrap();
    assert_eq!(stats["dnp"], json!(["p200"]));
    assert_eq!(stats["players"].as_object().unwrap().len(), 200);
    // The providers are asked again only after 15 minutes.
    db.execute("DELETE FROM nfl_weeks", &[]).await.unwrap();
    s.refresh_nfl_data().await.unwrap();
    assert!(db.query_one("SELECT 1 FROM nfl_weeks", &[]).await.unwrap().is_none());
}

#[tokio::test]
async fn rejects_bad_provider_batches() {
    for (i, reason) in ["another week", "twice", "Too few", "do not match"]
        .iter()
        .enumerate()
    {
        let mut r = rows();
        match i {
            0 => r[0]["week"] = json!(2),
            1 => r[0]["player_id"] = json!(1),
            2 => r.as_array_mut().unwrap().truncate(50),
            _ => {
                for v in &mut r.as_array_mut().unwrap()[..5] {
                    v["stats"]["pts_ppr"] = json!(0)
                }
            }
        }
        let (db, _, result) = run(r, None).await;
        assert!(result.unwrap_err().contains(reason));
        assert!(db
            .query_one("SELECT id FROM stat_imports", &[])
            .await
            .unwrap()
            .is_none());
    }
}

#[tokio::test]
async fn invalid_forecasts_do_not_block_valid_stats() {
    for (i, reason) in [
        "scoring differs",
        "range",
        "missing value",
        "Unsupported",
        "impossible",
    ]
    .iter()
    .enumerate()
    {
        let mut f = forecast();
        match i {
            0 => f["scoring"]["receptions"] = json!(0.5),
            1 => f["players"][0]["low"] = json!(50),
            2 => f["players"][0]["expected_points"] = Value::Null,
            3 => f["schema_version"] = json!("2.0"),
            _ => f["players"][0]["high"] = json!(90),
        }
        let (db, s, result) = run(rows(), Some(f)).await;
        assert!(result.unwrap_err().contains(reason));
        assert!(s.get_forecast(None, None).await.unwrap().is_none());
        assert!(db
            .query_one("SELECT id FROM stat_imports", &[])
            .await
            .unwrap()
            .is_some());
    }
}
