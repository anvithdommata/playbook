//! One-shot read-only importer from legacy `playbook.sqlite` databases.
//!
//! Mirrors `prototype/scripts/import-sqlite.mjs`: copies all recognized tables in
//! foreign-key topological order inside a single transaction, refusing to overwrite
//! a destination database that already contains user accounts.

use std::collections::HashSet;
use std::path::Path;

use serde_json::Value;
use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

use crate::{sqlite_row_to_db_row, translate_sqlx_error, Db, DbError, SqlParam};

/// Known Playbook tables in creation / foreign-key dependency order.
const KNOWN_TABLES: &[&str] = &[
    "users",
    "sessions",
    "leagues",
    "members",
    "claims",
    "ownership",
    "sheets",
    "audit",
    "model_configs",
    "identity_tokens",
    "mfa",
    "drafts",
    "draft_queues",
    "seasons",
    "matchups",
    "stat_imports",
    "active_stats",
    "waiver_runs",
    "notifications",
    "notification_preferences",
    "message_reports",
    "blocked_members",
    "season_rollovers",
    "board_notes",
    "lineups",
    "league_weeks",
    "league_messages",
    "trades",
    "player_comments",
    "watchlists",
    "league_formats",
    "reserve_authorizations",
    "catalog_versions",
    "player_catalog",
    "player_identity",
    "assistant_token_events",
    "assistant_usage",
    "assistant_rate_windows",
    "assistant_credentials",
    "assistant_oauth",
    "assistant_preferences",
    "nfl_weeks",
    "forecasts",
    "helper_codes",
    "helper_devices",
    "helper_requests",
];

/// Tables with `id` identity sequences on PostgreSQL.
const IDENTITY_TABLES: &[&str] = &[
    "audit",
    "model_configs",
    "notifications",
    "message_reports",
    "league_messages",
    "player_comments",
    "catalog_versions",
    "assistant_token_events",
];

/// Copy rows from an old SQLite `playbook.sqlite` file (opened read-only) into an empty
/// destination [`Db`] inside a single `"schema"`-locked transaction.
///
/// Returns the total number of rows copied.
pub async fn import_legacy_sqlite(dest: &Db, old_sqlite_path: &Path) -> Result<usize, DbError> {
    if !old_sqlite_path.exists() {
        return Err(DbError::NotFound(format!(
            "Legacy SQLite file not found: {}",
            old_sqlite_path.display()
        )));
    }

    let opts = SqliteConnectOptions::new()
        .filename(old_sqlite_path)
        .read_only(true);
    let old_pool = SqlitePoolOptions::new()
        .max_connections(1)
        .connect_with(opts)
        .await
        .map_err(translate_sqlx_error)?;

    let result = async {
        let old_version: i64 = sqlx::query("PRAGMA user_version")
            .fetch_optional(&old_pool)
            .await
            .map_err(translate_sqlx_error)?
            .map(|r| sqlite_row_to_db_row(&r))
            .and_then(|r| r.get_opt_i64("user_version"))
            .unwrap_or(0);

        let is_embedded = dest.is_embedded();
        let old_pool_ref = &old_pool;

        dest.transaction(Some("schema"), |tx| async move {
            if tx
                .query_one("SELECT 1 AS one FROM users LIMIT 1", &[])
                .await?
                .is_some()
            {
                return Err(DbError::Conflict(
                    "The new database already has accounts. Import only into an empty one."
                        .to_string(),
                ));
            }

            let mut total_copied: usize = 0;

            for &table in KNOWN_TABLES {
                // Inspect columns present in the legacy SQLite database.
                let old_col_rows = sqlx::query(&format!("PRAGMA table_info(\"{table}\")"))
                    .fetch_all(old_pool_ref)
                    .await
                    .map_err(translate_sqlx_error)?;
                if old_col_rows.is_empty() {
                    continue;
                }
                let old_cols: HashSet<String> = old_col_rows
                    .iter()
                    .map(sqlite_row_to_db_row)
                    .filter_map(|r| r.get_opt_str("name").map(str::to_string))
                    .collect();

                // Inspect non-generated columns present in the destination schema.
                let dest_cols: Vec<String> = if is_embedded {
                    tx.query_all(&format!("PRAGMA table_info(\"{table}\")"), &[])
                        .await?
                        .into_iter()
                        .filter_map(|r| r.get_opt_str("name").map(str::to_string))
                        .filter(|c| !(table == "drafts" && c == "due_at"))
                        .collect()
                } else {
                    tx.query_all(
                        "SELECT column_name AS name FROM information_schema.columns \
                         WHERE table_schema = 'public' AND table_name = ? AND is_generated = 'NEVER' \
                         ORDER BY ordinal_position",
                        &[table.into()],
                    )
                    .await?
                    .into_iter()
                    .filter_map(|r| r.get_opt_str("name").map(str::to_string))
                    .collect()
                };

                let cols: Vec<String> = dest_cols
                    .into_iter()
                    .filter(|c| old_cols.contains(c))
                    .collect();
                if cols.is_empty() {
                    continue;
                }

                let quoted_cols = cols
                    .iter()
                    .map(|c| format!("\"{c}\""))
                    .collect::<Vec<_>>()
                    .join(",");
                let placeholders = vec!["?"; cols.len()].join(",");
                let select_sql = format!("SELECT {quoted_cols} FROM \"{table}\"");
                let insert_sql =
                    format!("INSERT INTO \"{table}\"({quoted_cols}) VALUES({placeholders})");

                let old_rows = sqlx::query(&select_sql)
                    .fetch_all(old_pool_ref)
                    .await
                    .map_err(translate_sqlx_error)?;

                let mut copied_table: usize = 0;
                for raw_row in &old_rows {
                    let db_row = sqlite_row_to_db_row(raw_row);
                    let params: Vec<SqlParam> = cols
                        .iter()
                        .map(|c| json_to_sql_param(db_row.get(c)))
                        .collect();
                    let affected = tx.execute(&insert_sql, &params).await?;
                    copied_table += affected as usize;
                }

                if copied_table != old_rows.len() {
                    return Err(DbError::Internal(format!(
                        "{table}: copied {copied_table} of {} rows",
                        old_rows.len()
                    )));
                }
                total_copied += copied_table;
            }

            // Reset PostgreSQL identity sequences so future inserts do not collide.
            if !is_embedded {
                for &table in IDENTITY_TABLES {
                    let sql = format!(
                        "SELECT setval(pg_get_serial_sequence('{table}', 'id'), \
                         (SELECT coalesce(max(id), 0) + 1 FROM \"{table}\"), false)"
                    );
                    let _ = tx.query_one(&sql, &[]).await?;
                }
            }

            // Backfills from the legacy SQLite upgrade steps.
            if is_embedded {
                tx.execute(
                    "UPDATE audit SET league = json_extract(detail, '$.league') \
                     WHERE league IS NULL AND detail IS NOT NULL \
                     AND json_valid(detail) = 1 AND json_type(detail) = 'object'",
                    &[],
                )
                .await?;
            } else {
                tx.execute(
                    "UPDATE audit SET league = detail::jsonb->>'league' \
                     WHERE league IS NULL AND detail IS JSON OBJECT",
                    &[],
                )
                .await?;
            }

            let now_ms = chrono::Utc::now().timestamp_millis();
            tx.execute(
                "UPDATE sessions SET created = coalesce(created, expires - 28800000), \
                 last_seen = coalesce(last_seen, ?)",
                &[now_ms.into()],
            )
            .await?;

            if old_version < 5 {
                tx.execute(
                    "UPDATE assistant_preferences SET model = 'claude-opus-5-6' \
                     WHERE mode = 'cli' AND provider = 'claude' AND model = 'claude-opus-5-5'",
                    &[],
                )
                .await?;
            }

            Ok(total_copied)
        })
        .await
    }
    .await;

    old_pool.close().await;
    result
}

fn json_to_sql_param(val: Option<&Value>) -> SqlParam {
    match val {
        None | Some(Value::Null) => SqlParam::Null,
        Some(Value::Bool(b)) => SqlParam::Bool(*b),
        Some(Value::Number(n)) => {
            if let Some(i) = n.as_i64() {
                SqlParam::Int(i)
            } else if let Some(f) = n.as_f64() {
                SqlParam::Float(f)
            } else {
                SqlParam::Text(n.to_string())
            }
        }
        Some(Value::String(s)) => SqlParam::Text(s.clone()),
        Some(other) => SqlParam::Text(other.to_string()),
    }
}
