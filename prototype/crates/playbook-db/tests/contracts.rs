use playbook_db::{
    migrations, Db, DbError, DbTarget, MigrationsMode, SqlParam, DEFAULT_SQLITE_PATH,
};
use serde_json::Value;

#[tokio::test]
async fn constraints_and_round_trips() {
    let db = Db::open(DbTarget::Memory, MigrationsMode::Auto)
        .await
        .unwrap();
    let row = db
        .query_one(
            "SELECT ? AS i, ? AS n, ? AS t, ? AS b, ? AS f, '?' AS literal",
            &[
                i64::MAX.into(),
                SqlParam::Null,
                "🦊 'José' ?".into(),
                false.into(),
                (-0.125).into(),
            ],
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(row.get_i64("i").unwrap(), i64::MAX);
    assert_eq!(row.get("n"), Some(&Value::Null));
    assert_eq!(row.get("missing"), None);
    assert_eq!(row.get_str("t").unwrap(), "🦊 'José' ?");
    assert!(!row.get_bool("b").unwrap());
    assert_eq!(row.get_f64("f").unwrap(), -0.125);
    assert_eq!(row.get_str("literal").unwrap(), "?");

    db.exec_batch(
        "INSERT INTO users VALUES('u','a','p','USER',1,0);
        INSERT INTO leagues VALUES('l','name','u','code','{}',0);
        INSERT INTO members VALUES('l','u',0);
        INSERT INTO lineups VALUES('l','u',1,'p1','QB');
        INSERT INTO seasons(league) VALUES('l');",
    )
    .await
    .unwrap();
    assert!(
        db.query_one("SELECT created FROM seasons", &[])
            .await
            .unwrap()
            .unwrap()
            .get_i64("created")
            .unwrap()
            > 0
    );
    for sql in [
        "UPDATE members SET faab=-1",
        "UPDATE members SET faab=1.5",
        "UPDATE users SET role='OWNER'",
        "INSERT INTO members VALUES('l','missing',1)",
        "INSERT INTO members VALUES('l',NULL,1)",
        "INSERT INTO claims(id,player,bid,status,created) VALUES('id','p',-1,'PENDING',0)",
        "INSERT INTO lineups VALUES('l','u',1,'p2','QB')",
        "INSERT INTO lineups VALUES('l','u',1,'p1','WR')",
        "INSERT INTO ownership VALUES('l',NULL,'u')",
    ] {
        assert!(db.execute(sql, &[]).await.is_err(), "{sql}");
    }
    // The JS schema stores status as TEXT. State-machine validation happens in application code.
    db.exec_batch(
        "INSERT INTO claims(id,player,bid,status,created) VALUES('id','p',0,'PENDING',0);
        INSERT INTO schema_migrations VALUES(5,0);",
    )
    .await
    .unwrap();
    assert!(migrations::migrate(&db).await.is_err());
    assert!(migrations::require_current_schema(&db).await.is_err());
}

#[tokio::test]
async fn file_concurrency_reopen_and_transaction_boundaries() {
    assert_ne!(DEFAULT_SQLITE_PATH, "data/playbook.sqlite");
    let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let file = dir.join("test.sqlite");
    let target = DbTarget::SqliteFile(file.clone());
    let db = Db::open(target.clone(), MigrationsMode::Auto)
        .await
        .unwrap();
    assert!(matches!(
        Db::open(target.clone(), MigrationsMode::Auto).await,
        Err(DbError::Unavailable(_))
    ));
    db.exec_batch("CREATE TABLE counter(n INTEGER); INSERT INTO counter VALUES(0);")
        .await
        .unwrap();
    let mut tasks = Vec::new();
    for i in 0..24 {
        let db = db.clone();
        tasks.push(tokio::spawn(async move {
            db.transaction(Some(&format!("key:{}", i % 4)), |tx| async move {
                let n = tx
                    .query_one("SELECT n FROM counter", &[])
                    .await?
                    .unwrap()
                    .get_i64("n")?;
                tokio::task::yield_now().await;
                tx.execute("UPDATE counter SET n=?", &[(n + 1).into()])
                    .await?;
                Ok(())
            })
            .await
            .unwrap();
        }));
    }
    for task in tasks {
        task.await.unwrap();
    }
    let result = db
        .transaction(None, |tx| {
            let db = db.clone();
            async move {
                tx.execute("UPDATE counter SET n=0", &[]).await?;
                db.transaction(None, |_| async { Ok(()) }).await
            }
        })
        .await;
    assert!(matches!(result,Err(DbError::Internal(s)) if s.contains("nested")));
    db.close().await;
    let db = Db::open(target, MigrationsMode::RequireCurrent)
        .await
        .unwrap();
    assert_eq!(
        db.query_one("SELECT n FROM counter", &[])
            .await
            .unwrap()
            .unwrap()
            .get_i64("n")
            .unwrap(),
        24
    );
    db.close().await;
    // The SQLite worker thread may finish closing the Windows handle asynchronously.
    for _ in 0..50 {
        if std::fs::remove_dir_all(&dir).is_ok() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    panic!("temporary SQLite files still open");
}
