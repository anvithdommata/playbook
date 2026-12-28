//! Account and database commands. Mirrors `scripts/manage-account.mjs`, `scripts/database-backup.mjs`
//! and `scripts/sync-player-catalog.mjs`.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io;
use std::path::Path;

use chrono::Utc;
use playbook_core::js::fold;
use playbook_db::{Db, DbError, DbTarget, MigrationsMode};
use playbook_server::{cache_feeds::Fetcher, config::ServerConfig, create_app_with};
use serde_json::{json, Value};

type Result<T> = std::result::Result<T, String>;

fn text(error: impl ToString) -> String {
    error.to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccountAction {
    VerifyLocal,
    PromoteAdmin,
}

impl AccountAction {
    pub fn name(self) -> &'static str {
        match self {
            Self::VerifyLocal => "verify-local",
            Self::PromoteAdmin => "promote-admin",
        }
    }
}

/// The only address that may become ADMIN: `ADMIN_EMAIL`, else `owner.json` in the data folder.
pub fn owner_email() -> Result<String> {
    if let Some(email) = std::env::var("ADMIN_EMAIL").ok().filter(|e| !e.is_empty()) {
        return Ok(email);
    }
    let folder = std::env::var("DATA_DIR").ok().filter(|d| !d.is_empty()).unwrap_or_else(|| "data".into());
    let owner: Value = serde_json::from_str(&fs::read_to_string(Path::new(&folder).join("owner.json")).map_err(text)?)
        .map_err(text)?;
    Ok(owner["email"].as_str().unwrap_or_default().to_string())
}

pub async fn manage_account(
    db: &Db,
    action: AccountAction,
    email: &str,
    production: bool,
    owner: impl FnOnce() -> Result<String>,
) -> Result<()> {
    let email = email.to_lowercase();
    if !email.contains('@') {
        return Err("Usage: playbook-helper verify-local|promote-admin email".into());
    }
    let user = db
        .query_one("SELECT id, verified FROM users WHERE email = ?", &[email.as_str().into()])
        .await
        .map_err(text)?
        .ok_or("Register this account first")?;
    let id = user.get_str("id").map_err(text)?;
    let update = match action {
        AccountAction::VerifyLocal => {
            if production {
                return Err("Local verification is disabled in production".into());
            }
            "UPDATE users SET verified = 1 WHERE id = ?"
        }
        AccountAction::PromoteAdmin => {
            if email != owner()?.to_lowercase() {
                return Err("ADMIN_EMAIL must match the intended owner".into());
            }
            if user.get_i64("verified").map_err(text)? == 0 {
                return Err("Verify account first".into());
            }
            "UPDATE users SET role = 'ADMIN' WHERE id = ?"
        }
    };
    db.execute(update, &[id.into()]).await.map_err(text)?;
    db.execute(
        "INSERT INTO audit(actor, action, detail, created) VALUES(?, ?, ?, ?)",
        &[
            "local-operator".into(),
            action.name().into(),
            json!({ "user": id }).to_string().into(),
            Utc::now().timestamp_millis().into(),
        ],
    )
    .await
    .map_err(text)?;
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub struct BackupContents {
    pub version: i64,
    pub users: i64,
}

const OVERWRITE: &str = "Choose a new destination; existing files are never overwritten";

fn copy_new(from: &Path, to: &Path) -> Result<()> {
    if let Some(folder) = to.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(folder).map_err(text)?;
    }
    let mut output = fs::OpenOptions::new().write(true).create_new(true).open(to).map_err(|e| match e.kind() {
        io::ErrorKind::AlreadyExists => OVERWRITE.to_string(),
        _ => text(e),
    })?;
    io::copy(&mut fs::File::open(from).map_err(text)?, &mut output).map_err(text)?;
    output.sync_all().map_err(text)
}

/// Opens a throwaway copy of the snapshot and checks that it is a Playbook database.
pub async fn validate_backup(file: &Path) -> Result<BackupContents> {
    let folder = std::env::temp_dir().join(format!("playbook-check-{}", uuid::Uuid::new_v4()));
    let copy = folder.join("copy.sqlite");
    let checked = async {
        copy_new(file, &copy)?;
        let db = Db::open(DbTarget::SqliteFile(copy.clone()), MigrationsMode::None).await.map_err(text)?;
        let row = db
            .query_one(
                "SELECT (SELECT max(version) FROM schema_migrations) AS version, (SELECT count(*) FROM users) AS users",
                &[],
            )
            .await;
        db.close().await;
        let row = row.map_err(text)?.ok_or("The snapshot is empty")?;
        Ok(BackupContents {
            version: row.get_i64("version").map_err(text)?,
            users: row.get_i64("users").map_err(text)?,
        })
    }
    .await;
    let _ = fs::remove_dir_all(&folder);
    checked
}

/// Writes a checked snapshot of the embedded database. The app must be stopped.
pub async fn backup_database(source: &Path, destination: &Path) -> Result<BackupContents> {
    if destination.exists() {
        return Err(OVERWRITE.into());
    }
    if !source.is_file() {
        return Err(format!("No Playbook database in {}", source.display()));
    }
    if let Some(folder) = destination.parent().filter(|p| !p.as_os_str().is_empty()) {
        fs::create_dir_all(folder).map_err(text)?;
    }
    let db = Db::open(DbTarget::SqliteFile(source.into()), MigrationsMode::None).await.map_err(text)?;
    let target = destination.to_str().ok_or("The destination name must be plain text")?;
    let written = db.execute("VACUUM INTO ?", &[target.into()]).await;
    db.close().await;
    written.map_err(text)?;
    validate_backup(destination).await
}

pub async fn restore_to_new_database(source: &Path, destination: &Path) -> Result<BackupContents> {
    if destination.exists() {
        return Err(OVERWRITE.into());
    }
    let contents = validate_backup(source).await?;
    copy_new(source, destination)?;
    Ok(contents)
}

fn letters(name: &str) -> String {
    fold(name).chars().filter(char::is_ascii_alphanumeric).collect()
}

/// Loads the saved Sleeper player directory into the catalog, keeping IDs the app already uses.
pub async fn sync_player_catalog(db: &Db, directory: &Value, app_source: &str, now: i64) -> Result<Value> {
    let time = directory["time"].as_i64().ok_or("The player directory has no time")?;
    if now - time > 86_400_000 {
        return Err("Refresh the Sleeper player directory first".into());
    }
    let mut aliases: HashMap<(String, String), String> = playbook_core::sample::SAMPLE_PLAYERS
        .iter()
        .map(|p| ((letters(p.name), p.pos.to_string()), p.id.to_string()))
        .collect();
    if !app_source.is_empty() {
        let sample = regex::Regex::new(r"\['([^']+)','([^']+)','[A-Z]+','(QB|RB|WR|TE)'").unwrap();
        for c in sample.captures_iter(app_source) {
            aliases.insert((letters(&c[2]), c[3].to_string()), c[1].to_string());
        }
    }
    let has = |p: &Value, key: &str| p[key].as_str().is_some_and(|v| !v.is_empty());
    let players: Vec<Value> = directory["players"]
        .as_object()
        .into_iter()
        .flat_map(|players| players.values())
        .filter(|p| {
            let position = p["position"].as_str().unwrap_or_default();
            let status = p["status"].as_str().unwrap_or_default();
            has(p, "team")
                && matches!(position, "QB" | "RB" | "WR" | "TE" | "FB" | "K" | "DEF")
                && (position == "DEF" || matches!(status, "Active" | "Inactive" | "Practice Squad"))
        })
        .cloned()
        .collect();
    if !(400..=2000).contains(&players.len()) {
        return Err("Unexpected roster size".into());
    }
    let as_of = chrono::DateTime::from_timestamp_millis(time)
        .ok_or("The player directory has an invalid time")?
        .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let version = format!("sleeper-rosters-{time}");
    let mut positions: BTreeMap<&str, usize> =
        ["QB", "RB", "WR", "TE", "FB", "K", "DEF"].into_iter().map(|p| (p, 0)).collect();
    for p in &players {
        *positions.get_mut(p["position"].as_str().unwrap_or_default()).expect("filtered above") += 1;
    }

    db.transaction(Some("catalog"), |tx| {
        let (players, aliases, version, as_of) = (&players, &aliases, version.as_str(), as_of.as_str());
        async move {
            tx.execute(
                "INSERT INTO catalog_versions(provider, version, as_of, created) VALUES(?, ?, ?, ?) ON CONFLICT(version) DO NOTHING",
                &["Sleeper NFL player directory".into(), version.into(), as_of.into(), now.into()],
            )
            .await?;
            let source = tx
                .query_one("SELECT id FROM catalog_versions WHERE version = ?", &[version.into()])
                .await?
                .ok_or_else(|| DbError::Internal("Catalog version was not saved".into()))?
                .get_i64("id")?;
            for p in players {
                let field = |key: &str| p[key].as_str().filter(|v| !v.is_empty());
                let id_field = |key: &str| match &p[key] {
                    Value::Number(n) => Some(n.to_string()),
                    Value::String(s) if !s.is_empty() => Some(s.clone()),
                    _ => None,
                };
                let sleeper = id_field("player_id")
                    .ok_or_else(|| DbError::Validation("A player has no Sleeper ID".into()))?;
                let position = match field("position") {
                    Some("FB") | None => "RB",
                    Some(position) => position,
                };
                let name = field("full_name").map(str::to_string).unwrap_or_else(|| {
                    [field("first_name").unwrap_or(""), field("last_name").unwrap_or("")].join(" ")
                });
                let id = aliases
                    .get(&(letters(field("full_name").unwrap_or("")), position.to_string()))
                    .cloned()
                    .unwrap_or_else(|| format!("sl_{sleeper}"));
                let existing = tx
                    .query_one("SELECT position FROM player_catalog WHERE id = ?", &[id.as_str().into()])
                    .await?;
                if existing.is_some_and(|row| row.get_opt_str("position") != Some(position)) {
                    return Err(DbError::Conflict(format!("Position conflict {id}")));
                }
                tx.execute(
                    "INSERT INTO player_catalog(id, name, position, team, source) VALUES(?, ?, ?, ?, ?) \
                     ON CONFLICT(id) DO UPDATE SET name = excluded.name, team = excluded.team, source = excluded.source",
                    &[id.as_str().into(), name.into(), position.into(), field("team").into(), source.into()],
                )
                .await?;
                tx.execute(
                    "UPDATE player_identity SET sleeper = NULL WHERE sleeper = ? AND player <> ?",
                    &[sleeper.as_str().into(), id.as_str().into()],
                )
                .await?;
                tx.execute(
                    "INSERT INTO player_identity(player, sleeper, gsis, espn, status, injury, as_of) VALUES(?, ?, ?, ?, ?, ?, ?) \
                     ON CONFLICT(player) DO UPDATE SET sleeper = excluded.sleeper, gsis = excluded.gsis, espn = excluded.espn, \
                     status = excluded.status, injury = excluded.injury, as_of = excluded.as_of",
                    &[
                        id.into(),
                        sleeper.into(),
                        field("gsis_id").into(),
                        id_field("espn_id").into(),
                        field("status").unwrap_or("Active").into(),
                        field("injury_status").into(),
                        as_of.into(),
                    ],
                )
                .await?;
            }
            Ok(())
        }
    })
    .await
    .map_err(text)?;
    Ok(json!({ "imported": players.len(), "positions": positions, "asOf": as_of }))
}

/// NFL data to bring in now. The running app also does this by itself for the current weeks.
#[derive(Debug, Clone, clap::Subcommand)]
pub enum NflData {
    /// The newest model forecast in the model project's output folder.
    Forecast { folder: std::path::PathBuf },
    /// The stats of finished weeks.
    Stats { season: i64, from: i64, to: Option<i64> },
}

/// Prints one line for each forecast or week.
pub async fn sync_nfl(db: &Db, fetcher: Fetcher, data: &NflData, mut print: impl FnMut(Value)) -> Result<()> {
    let config = ServerConfig::from_map(&[("ROLE".to_string(), "web".to_string())].into()).map_err(text)?;
    let app = create_app_with(config, db.clone(), None, fetcher).await.map_err(|e| e.message)?;
    match data {
        NflData::Forecast { folder } => print(app.service.import_forecast_dir(folder).await.map_err(|e| e.message)?),
        NflData::Stats { season, from, to } => {
            for week in *from..=to.unwrap_or(*from) {
                print(app.service.sync_nfl_week(*season, week, None).await.map_err(|e| e.message)?);
            }
        }
    }
    Ok(())
}
