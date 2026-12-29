//! Database half of the old `postgres.test.mjs`. It needs `TEST_DATABASE_URL`, a throwaway
//! server where databases may be created:
//! `TEST_DATABASE_URL=postgres://... cargo test -p playbook-db --test postgres -- --ignored`
use playbook_db::{migrations, Db, DbError, DbTarget, MigrationsMode};
use serde_json::{json, Value};
use std::time::Duration;

const POOL_MAX: i64 = 10; // PG_POOL_MAX default

async fn open(url: &str, mode: MigrationsMode) -> Result<Db, DbError> {
    Db::open(DbTarget::PostgresUrl(url.into()), mode).await
}

async fn row(db: &Db, sql: &str) -> Value {
    db.query_one(sql, &[]).await.unwrap().unwrap().to_json()
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs TEST_DATABASE_URL, a throwaway Postgres server"]
async fn two_servers_share_one_postgres() {
    let admin_url = std::env::var("TEST_DATABASE_URL").expect("set TEST_DATABASE_URL");
    let name = format!("playbook_test_{}", uuid::Uuid::new_v4().simple());
    let (base, query) = match admin_url.split_once('?') {
        Some((base, query)) => (base, format!("?{query}")),
        None => (admin_url.as_str(), String::new()),
    };
    let authority = base.find("://").expect("a postgres:// URL") + 3;
    let end = base[authority..]
        .find('/')
        .map_or(base.len(), |i| authority + i);
    let url = format!("{}/{name}{query}", &base[..end]);

    let admin = open(&admin_url, MigrationsMode::None).await.unwrap();
    admin
        .exec_batch(&format!("CREATE DATABASE {name}"))
        .await
        .unwrap();
    // The checks run in a task so a failed one still drops the database.
    let local = tokio::task::LocalSet::new();
    let checks = local.spawn_local(checks(url, name.clone(), admin.clone()));
    local.await;
    let checks = checks.await;
    admin
        .exec_batch(&format!("DROP DATABASE IF EXISTS {name} WITH (FORCE)"))
        .await
        .unwrap();
    admin.close().await;
    checks.unwrap();
}

async fn checks(url: String, name: String, admin: Db) {
    assert!(
        matches!(
            open(&url, MigrationsMode::Auto).await,
            Err(DbError::Unavailable(_))
        ),
        "an app server refuses a database that is not migrated"
    );

    // Two deploy jobs apply each step once.
    let a = open(&url, MigrationsMode::None).await.unwrap();
    let b = open(&url, MigrationsMode::None).await.unwrap();
    let (x, y) = tokio::join!(migrations::migrate(&a), migrations::migrate(&b));
    let steps = migrations::CURRENT_SCHEMA_VERSION;
    assert_eq!((x.unwrap() + y.unwrap()) as i64, steps);
    assert_eq!(
        row(
            &a,
            "SELECT count(*) n,max(version) last FROM schema_migrations"
        )
        .await,
        json!({"n":steps,"last":steps})
    );
    open(&url, MigrationsMode::Auto)
        .await
        .unwrap()
        .close()
        .await;

    // Same-key transactions on two servers take turns, so no update is lost.
    a.exec_batch("CREATE TABLE counter(n BIGINT); INSERT INTO counter VALUES(0);")
        .await
        .unwrap();
    let turns: Vec<_> = (0..40)
        .map(|i| {
            let db = if i % 2 == 0 { a.clone() } else { b.clone() };
            tokio::spawn(async move {
                db.transaction(Some("league:l"), |tx| async move {
                    let n = tx.query_one("SELECT n FROM counter", &[]).await?.unwrap();
                    tokio::task::yield_now().await;
                    tx.execute("UPDATE counter SET n=?", &[(n.get_i64("n")? + 1).into()])
                        .await
                })
                .await
            })
        })
        .collect();
    for turn in turns {
        turn.await.unwrap().unwrap();
    }
    assert_eq!(row(&a, "SELECT n FROM counter").await, json!({"n":40}));

    // The connection cap holds under a burst, and queries wait their turn instead of failing.
    let burst: Vec<_> = (0..100)
        .map(|_| {
            let db = a.clone();
            tokio::spawn(async move { db.query_all("SELECT pg_sleep(0.02)", &[]).await })
        })
        .collect();
    let connections = format!(
        "SELECT count(*) n FROM pg_stat_activity WHERE datname='{name}' AND backend_type='client backend'"
    );
    let mut peak = 0;
    while !burst.iter().all(|t| t.is_finished()) {
        peak = peak.max(row(&admin, &connections).await["n"].as_i64().unwrap());
    }
    for query in burst {
        query.await.unwrap().unwrap();
    }
    assert!(
        (1..=POOL_MAX * 2).contains(&peak),
        "connections stay capped, saw {peak}"
    );

    // Every connection is cut. Both pools recover without a restart.
    admin
        .query_all(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=?",
            &[name.into()],
        )
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    for db in [&a, &b] {
        assert_eq!(row(db, "SELECT n FROM counter").await, json!({"n":40}));
        db.close().await;
    }
}
