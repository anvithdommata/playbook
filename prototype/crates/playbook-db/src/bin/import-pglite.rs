//! cargo run -p playbook-db --bin import-pglite -- SNAPSHOT.json [NEW.sqlite]
//! Snapshot files contain private data. Never print field values, even on failure.
use playbook_db::{
    transaction::DbTx, Db, DbError, DbTarget, MigrationsMode, SqlParam, DEFAULT_SQLITE_PATH,
};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::BTreeMap, fs, path::Path};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    format: String,
    tables: BTreeMap<String, Table>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Table {
    columns: Vec<String>,
    rows: Vec<Vec<Value>>,
}

fn invalid() -> DbError {
    DbError::Validation("Snapshot does not match the Playbook schema".into())
}

fn param(value: &Value) -> Result<SqlParam, DbError> {
    match value {
        Value::Null => Ok(SqlParam::Null),
        Value::String(s) => Ok(s.as_str().into()),
        Value::Number(n) => Ok(n.as_i64().ok_or_else(invalid)?.into()),
        _ => Err(invalid()),
    }
}

async fn restore(tx: DbTx, snapshot: &Snapshot) -> Result<(), DbError> {
    let names = tx.query_all("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name", &[]).await?;
    if snapshot.format != "playbook-pglite-v1" || names.len() != snapshot.tables.len() {
        return Err(invalid());
    }
    tx.exec_batch("PRAGMA defer_foreign_keys=ON; DELETE FROM schema_migrations;")
        .await?;
    for name in names {
        // Identifiers come exclusively from the freshly created SQLite schema.
        let name = name.get_str("name")?;
        let table = snapshot.tables.get(name).ok_or_else(invalid)?;
        let info = tx
            .query_all(&format!("PRAGMA table_xinfo(\"{name}\")"), &[])
            .await?;
        let columns = info
            .iter()
            .map(|r| r.get_str("name"))
            .collect::<Result<Vec<_>, _>>()?;
        if columns != table.columns {
            return Err(invalid());
        }
        let writable: Vec<_> = info
            .iter()
            .enumerate()
            .filter_map(|(i, c)| (c.get_opt_i64("hidden") == Some(0)).then_some(i))
            .collect();
        let fields = writable
            .iter()
            .map(|&i| format!("\"{}\"", columns[i]))
            .collect::<Vec<_>>()
            .join(",");
        let placeholders = vec!["?"; writable.len()].join(",");
        let sql = format!("INSERT INTO \"{name}\" ({fields}) VALUES ({placeholders})");
        for row in &table.rows {
            if row.len() != columns.len() {
                return Err(invalid());
            }
            let params = writable
                .iter()
                .map(|&i| param(&row[i]))
                .collect::<Result<Vec<_>, _>>()?;
            tx.execute(&sql, &params).await?;
        }
        // Compare multisets, including duplicate rows, NULLs, exact integers and generated due_at.
        let mut expected = table
            .rows
            .iter()
            .map(|r| Value::Array(r.clone()).to_string())
            .collect::<Vec<_>>();
        let mut stored = Vec::new();
        for row in tx
            .query_all(&format!("SELECT * FROM \"{name}\""), &[])
            .await?
        {
            let values = columns
                .iter()
                .map(|k| row.get(k).cloned().ok_or_else(invalid))
                .collect::<Result<Vec<_>, _>>()?;
            stored.push(Value::Array(values).to_string());
        }
        expected.sort_unstable();
        stored.sort_unstable();
        if expected != stored {
            return Err(DbError::Validation(format!(
                "Verification failed for {name}"
            )));
        }
    }
    let versions = tx
        .query_all(
            "SELECT version FROM schema_migrations ORDER BY version",
            &[],
        )
        .await?;
    if versions
        .iter()
        .filter_map(|r| r.get_opt_i64("version"))
        .ne(1..=playbook_db::migrations::CURRENT_SCHEMA_VERSION)
        || !tx
            .query_all("PRAGMA foreign_key_check", &[])
            .await?
            .is_empty()
    {
        return Err(invalid());
    }
    Ok(())
}

async fn import(snapshot: &Snapshot, output: &Path) -> Result<(), Box<dyn std::error::Error>> {
    if output.try_exists()? {
        return Err("Destination already exists".into());
    }
    let parent = output.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(parent)?;
    let staging = parent.join(format!(".playbook-{}.sqlite", uuid::Uuid::new_v4()));
    let mut file = fs::OpenOptions::new();
    file.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        file.mode(0o600);
    }
    drop(file.open(&staging)?);
    let result = async {
        let db = Db::open(DbTarget::SqliteFile(staging.clone()), MigrationsMode::Auto).await?;
        let result = db.transaction(None, |tx| restore(tx, snapshot)).await;
        // sqlx worker threads may still have the file open briefly after pool.close().
        let checkpoint = db.query_one("PRAGMA wal_checkpoint(TRUNCATE)", &[]).await;
        db.close().await;
        if checkpoint?.ok_or_else(invalid)?.get_i64("busy")? != 0 {
            return Err(invalid().into());
        }
        result?;
        // Publish only after SQLite has checkpointed its WAL. Hard links never replace an existing file.
        fs::hard_link(&staging, output)?;
        Ok::<_, Box<dyn std::error::Error>>(())
    }
    .await;
    for attempt in 0..=50 {
        match fs::remove_file(&staging) {
            Ok(()) => break,
            Err(e) if e.raw_os_error() == Some(32) && attempt < 50 => {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await
            }
            Err(e) => return Err(e.into()),
        }
    }
    result
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if !(1..=2).contains(&args.len()) {
        return Err("Usage: import-pglite SNAPSHOT.json [NEW.sqlite]".into());
    }
    let output = args
        .get(1)
        .map(Path::new)
        .unwrap_or(Path::new(DEFAULT_SQLITE_PATH));
    let snapshot: Snapshot = serde_json::from_slice(&fs::read(&args[0])?).map_err(|_| invalid())?;
    import(&snapshot, output).await?;
    for (name, table) in &snapshot.tables {
        println!("{name} {}", table.rows.len());
    }
    println!(
        "Verified {} tables, {} rows",
        snapshot.tables.len(),
        snapshot
            .tables
            .values()
            .map(|t| t.rows.len())
            .sum::<usize>()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn publication_requires_full_verification_and_a_new_destination() {
        let schema = Db::open(DbTarget::Memory, MigrationsMode::Auto)
            .await
            .unwrap();
        let mut tables = BTreeMap::new();
        for row in schema
            .query_all(
                "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'",
                &[],
            )
            .await
            .unwrap()
        {
            let name = row.get_str("name").unwrap();
            let columns = schema
                .query_all(&format!("PRAGMA table_xinfo({name})"), &[])
                .await
                .unwrap()
                .iter()
                .map(|c| c.get_str("name").unwrap().to_owned())
                .collect();
            tables.insert(
                name.to_owned(),
                Table {
                    columns,
                    rows: Vec::new(),
                },
            );
        }
        schema.close().await;
        tables.get_mut("schema_migrations").unwrap().rows =
            (1..=4).map(|n| vec![json!(n), json!(1000)]).collect();
        tables.get_mut("drafts").unwrap().rows.push(vec![
            json!("league"),
            json!(r#"{"status":"ACTIVE","deadline":1234}"#),
            json!(0),
            Value::Null,
        ]);
        tables.get_mut("audit").unwrap().rows.push(vec![
            json!(9007199254740993_i64),
            Value::Null,
            json!("a"),
            json!("é"),
            json!(0),
            Value::Null,
        ]);
        let mut snapshot = Snapshot {
            format: "playbook-pglite-v1".into(),
            tables,
        };
        let path = std::env::temp_dir().join(format!("{}.sqlite", uuid::Uuid::new_v4()));
        assert!(
            import(&snapshot, &path).await.is_err(),
            "mismatched generated column"
        );
        assert!(!path.exists());
        snapshot.tables.get_mut("drafts").unwrap().rows[0][2] = json!(1234);
        import(&snapshot, &path).await.unwrap();
        let before = fs::read(&path).unwrap();
        assert!(import(&snapshot, &path).await.is_err());
        assert_eq!(before, fs::read(&path).unwrap());
        let db = Db::open(
            DbTarget::SqliteFile(path.clone()),
            MigrationsMode::RequireCurrent,
        )
        .await
        .unwrap();
        let row = db
            .query_one("SELECT id,detail FROM audit", &[])
            .await
            .unwrap()
            .unwrap();
        assert_eq!(row.get_i64("id").unwrap(), 9007199254740993_i64);
        assert_eq!(row.get_str("detail").unwrap(), "é");
        db.close().await;
        for _ in 0..50 {
            if fs::remove_file(&path).is_ok() {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        panic!("temporary import still open");
    }
}
