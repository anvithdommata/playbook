//! Port of the SQLite import half of the old `migrations.test.mjs`.
use playbook_db::{legacy_import::import_legacy_sqlite, Db, DbError, DbTarget, MigrationsMode};
use serde_json::json;
use sqlx::{sqlite::SqliteConnectOptions, ConnectOptions, Connection, SqliteConnection};
use std::path::Path;

const HOUR: i64 = 3_600_000;

async fn old_file(path: &Path) -> SqliteConnection {
    SqliteConnectOptions::new()
        .filename(path)
        .create_if_missing(true)
        .foreign_keys(false)
        .connect()
        .await
        .unwrap()
}

async fn rows(db: &Db, sql: &str) -> serde_json::Value {
    let rows = db.query_all(sql, &[]).await.unwrap();
    rows.iter().map(|r| r.to_json()).collect()
}

#[tokio::test]
async fn old_file_comes_across_unchanged_apart_from_the_old_upgrade_rules() {
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("old.sqlite");
    let now = chrono::Utc::now().timestamp_millis();
    let body = "\"quotes\" \\ 🏈 line\nbreak";

    let mut old = old_file(&file).await;
    sqlx::raw_sql(
        r#"PRAGMA user_version=4;
        CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT UNIQUE,password TEXT,role TEXT,verified INTEGER,created INTEGER);
        INSERT INTO users VALUES('u','old@example.test','unused','USER',1,0);
        CREATE TABLE audit(id INTEGER PRIMARY KEY,actor TEXT,action TEXT,detail TEXT,created INTEGER);
        INSERT INTO audit VALUES(7,'u','draft.pick','{"league":"l"}',1),(8,'u','note','not json',2);
        CREATE TABLE sessions(hash TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id),expires INTEGER NOT NULL);
        CREATE TABLE claims(id TEXT PRIMARY KEY,league_id TEXT,user_id TEXT,player TEXT NOT NULL,bid INTEGER NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL);
        CREATE TABLE drafts(league TEXT PRIMARY KEY,state TEXT NOT NULL);
        INSERT INTO drafts VALUES('l','{"status":"ACTIVE","deadline":42}');
        CREATE TABLE assistant_preferences(user_id TEXT PRIMARY KEY,mode TEXT NOT NULL,provider TEXT,model TEXT,effort TEXT,updated INTEGER NOT NULL);
        INSERT INTO assistant_preferences VALUES('opus','cli','claude','claude-opus-5-5','high',1),
         ('other','cli','claude','claude-sonnet-5-5','low',2),('byom','byom','claude','claude-opus-5-5','high',3),('different','cli','other','claude-opus-5-5','high',4);
        CREATE TABLE league_messages(id INTEGER PRIMARY KEY,league TEXT NOT NULL,author TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL,deleted INTEGER NOT NULL DEFAULT 0);"#,
    )
    .execute(&mut old)
    .await
    .unwrap();
    sqlx::query("INSERT INTO sessions VALUES('hash','u',?)")
        .bind(now + 3 * HOUR)
        .execute(&mut old)
        .await
        .unwrap();
    sqlx::query(
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2500)
         INSERT INTO league_messages SELECT i,'l','u',?,i,0 FROM n",
    )
    .bind(body)
    .execute(&mut old)
    .await
    .unwrap();
    old.close().await.unwrap();

    let before = std::fs::read(&file).unwrap();
    let db = Db::open(DbTarget::Memory, MigrationsMode::Auto)
        .await
        .unwrap();
    import_legacy_sqlite(&db, &file).await.unwrap();
    assert!(
        std::fs::read(&file).unwrap() == before,
        "the old file is only read"
    );

    assert_eq!(
        rows(&db, "SELECT league FROM audit ORDER BY id").await,
        json!([{"league":"l"},{"league":null}])
    );
    assert_eq!(
        rows(&db, "SELECT due_at FROM drafts").await,
        json!([{"due_at":42}])
    );
    // Only the CLI Claude preference moves off the retired model.
    assert_eq!(
        rows(
            &db,
            "SELECT user_id,mode,provider,model,effort,updated FROM assistant_preferences ORDER BY user_id"
        )
        .await,
        json!([
            {"user_id":"byom","mode":"byom","provider":"claude","model":"claude-opus-5-5","effort":"high","updated":3},
            {"user_id":"different","mode":"cli","provider":"other","model":"claude-opus-5-5","effort":"high","updated":4},
            {"user_id":"opus","mode":"cli","provider":"claude","model":"claude-opus-5-6","effort":"high","updated":1},
            {"user_id":"other","mode":"cli","provider":"claude","model":"claude-sonnet-5-5","effort":"low","updated":2},
        ])
    );
    assert_eq!(
        rows(
            &db,
            "SELECT count(*) n,min(body) first,max(body) last FROM league_messages"
        )
        .await,
        json!([{"n":2500,"first":body,"last":body}])
    );
    db.exec_batch("INSERT INTO audit(actor,action,detail,created) VALUES('u','next','{}',3)")
        .await
        .unwrap();
    assert_eq!(
        rows(&db, "SELECT id FROM audit WHERE action='next'").await,
        json!([{"id":9}]),
        "new rows continue after the old IDs"
    );
    let session = db
        .query_one("SELECT created,last_seen FROM sessions", &[])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(session.get_i64("created").unwrap(), now - 5 * HOUR);
    assert!(session.get_i64("last_seen").unwrap() >= now);
    assert!(matches!(
        import_legacy_sqlite(&db, &file).await,
        Err(DbError::Conflict(m)) if m.contains("already has accounts")
    ));
    db.close().await;

    // A failed import leaves nothing behind.
    let mut broken = old_file(&file).await;
    sqlx::raw_sql("INSERT INTO sessions VALUES('x','missing',1)")
        .execute(&mut broken)
        .await
        .unwrap();
    broken.close().await.unwrap();
    let db = Db::open(DbTarget::Memory, MigrationsMode::Auto)
        .await
        .unwrap();
    assert!(import_legacy_sqlite(&db, &file).await.is_err());
    assert_eq!(
        rows(&db, "SELECT count(*) n FROM users").await,
        json!([{"n":0}])
    );
    db.close().await;
    // Windows may release the file handle a moment after close.
    for _ in 0..50 {
        if std::fs::remove_dir_all(&dir).is_ok() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("temporary SQLite files still open");
}
