use std::path::PathBuf;
use std::sync::Arc;

use playbook_db::{Db, DbTarget, MigrationsMode};
use playbook_helper::admin_ops::*;
use playbook_server::cache_feeds::Fetcher;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

struct Folder(PathBuf);
impl Folder {
    fn create() -> Self {
        let dir = std::env::temp_dir().join(format!("playbook-admin-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }
}
impl Drop for Folder {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

async fn open(target: DbTarget) -> Result<Db, String> {
    Db::open(target, MigrationsMode::Auto).await.map_err(|e| e.to_string())
}

async fn add_user(db: &Db, email: &str) {
    db.execute(
        "INSERT INTO users(id, email, password, role, verified, created) VALUES(?, ?, 'synthetic', 'USER', 0, 0)",
        &["fixture".into(), email.into()],
    )
    .await
    .unwrap();
}

async fn count(db: &Db, table: &str) -> i64 {
    db.query_one(&format!("SELECT count(*) AS n FROM {table}"), &[]).await.unwrap().unwrap().get_i64("n").unwrap()
}

/// `backup.test.mjs`.
#[tokio::test]
async fn backup_is_checked_isolated_and_never_overwrites() {
    let dir = Folder::create();
    let [source, backup, restored] = ["source.sqlite", "snapshot.sqlite", "restored.sqlite"].map(|n| dir.0.join(n));
    let db = open(DbTarget::SqliteFile(source.clone())).await.unwrap();
    add_user(&db, "fixture@example.test").await;
    let second = open(DbTarget::SqliteFile(source.clone())).await.expect_err("a second process cannot open it");
    assert!(second.contains("in use"), "{second}");
    assert!(backup_database(&source, &backup).await.unwrap_err().contains("in use"));
    db.close().await;

    let made = backup_database(&source, &backup).await.unwrap();
    assert_eq!(made, BackupContents { version: 4, users: 1 });
    let db = open(DbTarget::SqliteFile(source.clone())).await.unwrap();
    db.execute("DELETE FROM users", &[]).await.unwrap();
    db.close().await;
    assert_eq!(restore_to_new_database(&backup, &restored).await.unwrap().users, 1);
    let db = open(DbTarget::SqliteFile(restored.clone())).await.unwrap();
    assert_eq!(count(&db, "users").await, 1);
    db.close().await;

    assert!(restore_to_new_database(&backup, &restored).await.unwrap_err().contains("never overwritten"));
    assert!(backup_database(&source, &backup).await.unwrap_err().contains("never overwritten"));
    let junk = dir.0.join("junk");
    std::fs::write(&junk, "not a database").unwrap();
    assert!(restore_to_new_database(&junk, &dir.0.join("new")).await.is_err());
    assert!(!dir.0.join("new").exists());
}

#[tokio::test]
async fn only_the_verified_owner_becomes_admin() {
    use AccountAction::*;
    let db = open(DbTarget::Memory).await.unwrap();
    let owner = || Ok("Owner@example.test".to_string());
    let missing = manage_account(&db, VerifyLocal, "owner@example.test", false, owner).await;
    assert_eq!(missing.unwrap_err(), "Register this account first");
    add_user(&db, "owner@example.test").await;
    let other = manage_account(&db, PromoteAdmin, "owner@example.test", false, || Ok("x@example.test".into())).await;
    assert_eq!(other.unwrap_err(), "ADMIN_EMAIL must match the intended owner");
    let early = manage_account(&db, PromoteAdmin, "owner@example.test", false, owner).await;
    assert_eq!(early.unwrap_err(), "Verify account first");
    let production = manage_account(&db, VerifyLocal, "owner@example.test", true, owner).await;
    assert_eq!(production.unwrap_err(), "Local verification is disabled in production");
    manage_account(&db, VerifyLocal, "OWNER@example.test", false, owner).await.unwrap();
    manage_account(&db, PromoteAdmin, "owner@example.test", true, owner).await.unwrap();
    let user = db.query_one("SELECT role, verified FROM users", &[]).await.unwrap().unwrap();
    assert_eq!((user.get_str("role").unwrap(), user.get_i64("verified").unwrap()), ("ADMIN", 1));
    let audit = db.query_all("SELECT actor, action, detail FROM audit ORDER BY id", &[]).await.unwrap();
    assert_eq!(audit.len(), 2);
    assert_eq!(audit[1].get_str("actor").unwrap(), "local-operator");
    assert_eq!(audit[1].get_str("action").unwrap(), "promote-admin");
    assert_eq!(audit[1].get_str("detail").unwrap(), r#"{"user":"fixture"}"#);
}

#[tokio::test]
async fn player_directory_keeps_existing_ids() {
    let db = open(DbTarget::Memory).await.unwrap();
    let mut players = Map::new();
    for i in 0..420 {
        players.insert(
            i.to_string(),
            json!({ "player_id": i.to_string(), "full_name": format!("Player {i}"), "position": "WR", "team": "SF",
                "status": "Active", "espn_id": 1000 + i }),
        );
    }
    players["0"]["full_name"] = json!("José Test-Name Jr.");
    players["1"]["position"] = json!("FB");
    players["2"]["team"] = Value::Null;
    players["3"]["status"] = json!("Retired");
    let now = 1_790_000_000_000;
    let directory = json!({ "time": now, "players": players });
    let app = "const x=[['jose','Jose Test Name Jr','SF','WR',1]]";
    let done = sync_player_catalog(&db, &directory, app, now).await.unwrap();
    assert_eq!(done["imported"], 418);
    assert_eq!(done["positions"]["FB"], 1);
    assert_eq!(done["positions"]["WR"], 417);
    let find = |sleeper: &'static str| {
        let db = db.clone();
        async move {
            db.query_one(
                "SELECT c.id, c.position, i.espn FROM player_catalog c JOIN player_identity i ON i.player = c.id WHERE i.sleeper = ?",
                &[sleeper.into()],
            )
            .await
            .unwrap()
        }
    };
    assert_eq!(find("0").await.unwrap().get_str("id").unwrap(), "jose");
    let back = find("1").await.unwrap();
    assert_eq!((back.get_str("id").unwrap(), back.get_str("position").unwrap(), back.get_str("espn").unwrap()), ("sl_1", "RB", "1001"));
    assert!(find("2").await.is_none() && find("3").await.is_none());

    sync_player_catalog(&db, &directory, app, now).await.expect("running it again is safe");
    let mut moved = directory.clone();
    moved["players"]["5"]["position"] = json!("QB");
    assert!(sync_player_catalog(&db, &moved, app, now).await.unwrap_err().contains("Position conflict sl_5"));
    let old = sync_player_catalog(&db, &directory, app, now + 86_400_001).await;
    assert_eq!(old.unwrap_err(), "Refresh the Sleeper player directory first");
    let few = sync_player_catalog(&db, &json!({ "time": now, "players": {} }), app, now).await;
    assert_eq!(few.unwrap_err(), "Unexpected roster size");
}

/// `sync:nfl`: one forecast folder or a range of finished weeks, each saved once.
#[tokio::test]
async fn nfl_data_is_imported_once() {
    let db = open(DbTarget::Memory).await.unwrap();
    db.execute("INSERT INTO catalog_versions(id, provider, version, as_of, created) VALUES(1, 't', '1', '2026-09-01', 1)", &[])
        .await
        .unwrap();
    for i in 0..200 {
        let (id, sleeper) = (format!("p{i}"), i.to_string());
        db.execute("INSERT INTO player_catalog VALUES(?, ?, 'WR', 'LAR', 1)", &[id.as_str().into(), id.as_str().into()]).await.unwrap();
        db.execute("INSERT INTO player_identity(player, sleeper) VALUES(?, ?)", &[id.into(), sleeper.into()]).await.unwrap();
    }
    let fetcher: Fetcher = Arc::new(|url, _| {
        Box::pin(async move {
            let espn = url.starts_with("https://site.api.espn.com/");
            let week = url.trim_end_matches("?season_type=regular").rsplit(['/', '=']).next().unwrap().parse::<i64>().unwrap();
            if !espn {
                let stats = json!({ "gp": 1, "rec": 1, "rec_yd": 20, "pts_ppr": 3 });
                return Ok((0..200).map(|i| json!({ "season": "2026", "week": week, "player_id": i, "stats": stats })).collect());
            }
            Ok(json!({ "season": { "type": 2, "year": 2026 }, "week": { "number": week }, "events": [
                { "date": "2026-09-10T00:00:00Z", "status": { "type": { "completed": week < 3 } } }] }))
        })
    });
    let sync = async |data: NflData| {
        let mut printed = Vec::new();
        let done = sync_nfl(&db, Arc::clone(&fetcher), &data, |line| printed.push(line["status"].clone())).await;
        done.map(|()| printed)
    };
    let weeks = |from, to| NflData::Stats { season: 2026, from, to };
    assert_eq!(sync(weeks(1, Some(3))).await.unwrap(), ["IMPORTED", "IMPORTED", "NOT_FINISHED"]);
    assert_eq!(sync(weeks(2, None)).await.unwrap(), ["UNCHANGED"]);
    assert!(sync(weeks(19, None)).await.is_err());

    let folder = Folder::create();
    let issue = async |issued: &str, first: Value| {
        let players: Vec<_> = (0..200)
            .map(|i| {
                let points = if i == 0 { first.clone() } else { json!(9) };
                json!({ "player_id": format!("id{i}"), "sleeper_id": i, "position": "WR", "team": "LA",
                    "expected_points": points, "low": 3, "high": 12 })
            })
            .collect();
        let forecast = json!({ "schema": "nfl-predictions.weekly-forecast", "schema_version": "1.0.0", "season": 2026,
            "season_type": "REG", "week": 1, "issued_utc": issued, "models": {}, "players": players,
            "scoring": { "passing_yards": 0.04, "passing_tds": 4, "passing_interceptions": -2, "rushing_yards": 0.1,
                "rushing_tds": 6, "receptions": 1, "receiving_yards": 0.1, "receiving_tds": 6, "rushing_fumbles_lost": -2 } })
        .to_string();
        let latest = json!({ "forecast": "f.json", "sha256": hex::encode(Sha256::digest(&forecast)) });
        std::fs::write(folder.0.join("f.json"), forecast).unwrap();
        std::fs::write(folder.0.join("latest.json"), latest.to_string()).unwrap();
        sync(NflData::Forecast { folder: folder.0.clone() }).await
    };
    let first = "2025-01-01T00:00:00Z";
    assert_eq!(issue(first, json!(9)).await.unwrap(), ["IMPORTED"]);
    assert_eq!(issue(first, json!(9)).await.unwrap(), ["UNCHANGED"]);
    // A bad issue changes nothing, and a new one leaves the old one in place.
    assert!(issue("2025-01-02T00:00:00Z", json!("bad")).await.is_err());
    assert_eq!(issue("2025-01-02T00:00:00Z", json!(8)).await.unwrap(), ["IMPORTED"]);
    let saved = db.query_all("SELECT season FROM forecasts", &[]).await.unwrap();
    assert_eq!(saved.len(), 2);
}
