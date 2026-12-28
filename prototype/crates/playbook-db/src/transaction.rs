//! Dual-backend transaction manager with keyed lock serialization, retry on deadlock/busy,
//! and post-commit callbacks.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex as StdMutex, RwLock};

use sqlx::{Postgres, Sqlite, Transaction};
use tokio::sync::Mutex as AsyncMutex;

use crate::{
    bind_pg_params, bind_sqlite_params, is_retryable_sqlx_error, pg_row_to_db_row,
    rewrite_placeholders_for_postgres, sqlite_row_to_db_row, translate_sqlx_error, Db, DbBackend,
    DbError, DbRow, SqlParam,
};

// A nested transaction on the same pool would deadlock on SQLite and silently
// commit independently on Postgres. Scope this guard to the caller's future.
tokio::task_local! { static ACTIVE_DB: usize; }

const MAX_TX_ATTEMPTS: u32 = 3;

/// Explicit transaction lifecycle state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TxLifecycle {
    Active,
    Committed,
    RolledBack,
}

/// Per-key async mutex table used on SQLite to serialize transactions sharing a lock key
/// (`"league:{id}"`, `"user:{id}"`, `"schema"`) while allowing distinct keys to run concurrently.
#[derive(Default)]
pub(crate) struct LockMap {
    inner: StdMutex<HashMap<String, Arc<AsyncMutex<()>>>>,
}

impl LockMap {
    pub(crate) fn get(&self, key: &str) -> Arc<AsyncMutex<()>> {
        let mut map = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        Arc::clone(
            map.entry(key.to_string())
                .or_insert_with(|| Arc::new(AsyncMutex::new(()))),
        )
    }
}

enum TxBackend {
    Sqlite(Transaction<'static, Sqlite>),
    Postgres(Transaction<'static, Postgres>),
}

struct DbTxInner {
    tx: AsyncMutex<Option<TxBackend>>,
    lifecycle: RwLock<TxLifecycle>,
    callbacks: StdMutex<Vec<Box<dyn FnOnce() + Send>>>,
    is_postgres: bool,
}

/// Active database transaction handle.
///
/// Cheaply cloneable for ergonomic `async move` closures; all clones share the same
/// underlying SQL transaction, lifecycle state, and `after_commit` callback queue.
#[derive(Clone)]
pub struct DbTx {
    inner: Arc<DbTxInner>,
}

impl DbTx {
    fn new(backend: TxBackend) -> Self {
        let is_postgres = matches!(backend, TxBackend::Postgres(_));
        Self {
            inner: Arc::new(DbTxInner {
                tx: AsyncMutex::new(Some(backend)),
                lifecycle: RwLock::new(TxLifecycle::Active),
                callbacks: StdMutex::new(Vec::new()),
                is_postgres,
            }),
        }
    }

    pub fn lifecycle(&self) -> TxLifecycle {
        *self
            .inner
            .lifecycle
            .read()
            .unwrap_or_else(|e| e.into_inner())
    }

    pub fn is_postgres(&self) -> bool {
        self.inner.is_postgres
    }

    /// Register a callback to execute only after `COMMIT` succeeds.
    pub fn after_commit(&self, callback: Box<dyn FnOnce() + Send>) {
        let mut guard = self
            .inner
            .callbacks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.push(callback);
    }

    pub async fn query_all(&self, sql: &str, params: &[SqlParam]) -> Result<Vec<DbRow>, DbError> {
        let mut guard = self.inner.tx.lock().await;
        match guard.as_mut() {
            Some(TxBackend::Sqlite(tx)) => {
                let q = bind_sqlite_params(sqlx::query(sql), params);
                let rows = q.fetch_all(&mut **tx).await.map_err(translate_sqlx_error)?;
                Ok(rows.iter().map(sqlite_row_to_db_row).collect())
            }
            Some(TxBackend::Postgres(tx)) => {
                let rewritten = rewrite_placeholders_for_postgres(sql);
                let q = bind_pg_params(sqlx::query(&rewritten), params);
                let rows = q.fetch_all(&mut **tx).await.map_err(translate_sqlx_error)?;
                Ok(rows.iter().map(pg_row_to_db_row).collect())
            }
            None => Err(DbError::Internal(
                "Transaction is no longer active".to_string(),
            )),
        }
    }

    pub async fn query_one(
        &self,
        sql: &str,
        params: &[SqlParam],
    ) -> Result<Option<DbRow>, DbError> {
        let mut guard = self.inner.tx.lock().await;
        match guard.as_mut() {
            Some(TxBackend::Sqlite(tx)) => {
                let q = bind_sqlite_params(sqlx::query(sql), params);
                let row = q
                    .fetch_optional(&mut **tx)
                    .await
                    .map_err(translate_sqlx_error)?;
                Ok(row.as_ref().map(sqlite_row_to_db_row))
            }
            Some(TxBackend::Postgres(tx)) => {
                let rewritten = rewrite_placeholders_for_postgres(sql);
                let q = bind_pg_params(sqlx::query(&rewritten), params);
                let row = q
                    .fetch_optional(&mut **tx)
                    .await
                    .map_err(translate_sqlx_error)?;
                Ok(row.as_ref().map(pg_row_to_db_row))
            }
            None => Err(DbError::Internal(
                "Transaction is no longer active".to_string(),
            )),
        }
    }

    pub async fn execute(&self, sql: &str, params: &[SqlParam]) -> Result<u64, DbError> {
        let mut guard = self.inner.tx.lock().await;
        match guard.as_mut() {
            Some(TxBackend::Sqlite(tx)) => {
                let q = bind_sqlite_params(sqlx::query(sql), params);
                let res = q.execute(&mut **tx).await.map_err(translate_sqlx_error)?;
                Ok(res.rows_affected())
            }
            Some(TxBackend::Postgres(tx)) => {
                let rewritten = rewrite_placeholders_for_postgres(sql);
                let q = bind_pg_params(sqlx::query(&rewritten), params);
                let res = q.execute(&mut **tx).await.map_err(translate_sqlx_error)?;
                Ok(res.rows_affected())
            }
            None => Err(DbError::Internal(
                "Transaction is no longer active".to_string(),
            )),
        }
    }

    pub async fn exec_batch(&self, sql: &str) -> Result<(), DbError> {
        let mut guard = self.inner.tx.lock().await;
        match guard.as_mut() {
            Some(TxBackend::Sqlite(tx)) => {
                sqlx::raw_sql(sql)
                    .execute(&mut **tx)
                    .await
                    .map_err(translate_sqlx_error)?;
                Ok(())
            }
            Some(TxBackend::Postgres(tx)) => {
                sqlx::raw_sql(sql)
                    .execute(&mut **tx)
                    .await
                    .map_err(translate_sqlx_error)?;
                Ok(())
            }
            None => Err(DbError::Internal(
                "Transaction is no longer active".to_string(),
            )),
        }
    }

    async fn commit(&self) -> Result<Vec<Box<dyn FnOnce() + Send>>, sqlx::Error> {
        let backend = {
            let mut guard = self.inner.tx.lock().await;
            guard.take()
        };

        if let Some(b) = backend {
            match b {
                TxBackend::Sqlite(tx) => tx.commit().await?,
                TxBackend::Postgres(tx) => tx.commit().await?,
            }
        }

        {
            let mut lc = self
                .inner
                .lifecycle
                .write()
                .unwrap_or_else(|e| e.into_inner());
            *lc = TxLifecycle::Committed;
        }

        let mut cbs = self
            .inner
            .callbacks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        Ok(std::mem::take(&mut *cbs))
    }

    async fn rollback(&self) {
        let backend = {
            let mut guard = self.inner.tx.lock().await;
            guard.take()
        };

        if let Some(b) = backend {
            let _ = match b {
                TxBackend::Sqlite(tx) => tx.rollback().await,
                TxBackend::Postgres(tx) => tx.rollback().await,
            };
        }

        {
            let mut lc = self
                .inner
                .lifecycle
                .write()
                .unwrap_or_else(|e| e.into_inner());
            *lc = TxLifecycle::RolledBack;
        }

        let mut cbs = self
            .inner
            .callbacks
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        cbs.clear();
    }
}

pub(crate) async fn run_transaction<F, Fut, T>(
    db: &Db,
    lock_key: Option<&str>,
    mut f: F,
) -> Result<T, DbError>
where
    F: FnMut(DbTx) -> Fut,
    Fut: Future<Output = Result<T, DbError>>,
{
    let key = Arc::as_ptr(&db.inner) as usize;
    if ACTIVE_DB.try_with(|id| *id == key).unwrap_or(false) {
        return Err(DbError::Internal("Transactions cannot be nested".into()));
    }
    for attempt in 1..=MAX_TX_ATTEMPTS {
        // On SQLite, serialize same-key transactions before starting the transaction.
        let _sqlite_lock_guard = match (db.backend(), lock_key) {
            (DbBackend::Sqlite { .. }, Some(key)) => {
                let mutex = db.locks().get(key);
                Some(mutex.lock_owned().await)
            }
            _ => None,
        };

        let begin_res = match db.backend() {
            DbBackend::Sqlite { pool, .. } => pool
                .begin_with("BEGIN IMMEDIATE")
                .await
                .map(TxBackend::Sqlite),
            DbBackend::Postgres { pool } => pool.begin().await.map(TxBackend::Postgres),
        };

        let backend = match begin_res {
            Ok(b) => b,
            Err(e) if is_retryable_sqlx_error(&e) && attempt < MAX_TX_ATTEMPTS => {
                tokio::time::sleep(std::time::Duration::from_millis(25 * u64::from(attempt))).await;
                continue;
            }
            Err(e) => return Err(translate_sqlx_error(e)),
        };

        let tx = DbTx::new(backend);

        // On Postgres, acquire transaction-scoped advisory lock for the key.
        if let (DbBackend::Postgres { .. }, Some(key)) = (db.backend(), lock_key) {
            let lock_res = {
                let mut guard = tx.inner.tx.lock().await;
                if let Some(TxBackend::Postgres(ref mut pg_tx)) = *guard {
                    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
                        .bind(key)
                        .execute(&mut **pg_tx)
                        .await
                        .map(|_| ())
                } else {
                    Ok(())
                }
            };
            if let Err(e) = lock_res {
                tx.rollback().await;
                if is_retryable_sqlx_error(&e) && attempt < MAX_TX_ATTEMPTS {
                    tokio::time::sleep(std::time::Duration::from_millis(25 * u64::from(attempt)))
                        .await;
                    continue;
                }
                return Err(translate_sqlx_error(e));
            }
        }

        match ACTIVE_DB.scope(key, f(tx.clone())).await {
            Ok(value) => match tx.commit().await {
                Ok(callbacks) => {
                    drop(_sqlite_lock_guard);
                    // Post-commit callbacks never retry a committed transaction.
                    for cb in callbacks {
                        if let Err(panic_info) =
                            std::panic::catch_unwind(std::panic::AssertUnwindSafe(cb))
                        {
                            tracing::error!(
                                ?panic_info,
                                "database.after_commit_failed: callback panicked"
                            );
                        }
                    }
                    return Ok(value);
                }
                Err(e) => {
                    tx.rollback().await;
                    if is_retryable_sqlx_error(&e) && attempt < MAX_TX_ATTEMPTS {
                        tokio::time::sleep(std::time::Duration::from_millis(
                            25 * u64::from(attempt),
                        ))
                        .await;
                        continue;
                    }
                    return Err(translate_sqlx_error(e));
                }
            },
            Err(err) => {
                tx.rollback().await;
                // Retry if the user closure surfaced a transient busy/deadlock error.
                let is_busy_err = matches!(&err, DbError::Unavailable(msg) if msg.contains("busy"));
                if is_busy_err && attempt < MAX_TX_ATTEMPTS {
                    tokio::time::sleep(std::time::Duration::from_millis(25 * u64::from(attempt)))
                        .await;
                    continue;
                }
                return Err(err);
            }
        }
    }

    Err(DbError::Unavailable(
        "Transaction failed after maximum retry attempts".to_string(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{DbTarget, MigrationsMode};
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn commit_runs_after_commit_and_rollback_skips_it() {
        let db = Db::open(DbTarget::Memory, MigrationsMode::Auto)
            .await
            .expect("open memory db");

        let fired = Arc::new(AtomicUsize::new(0));

        // Rolled-back transaction must not persist data or run after_commit.
        let fired_rb = Arc::clone(&fired);
        let res: Result<(), DbError> = db
            .transaction(Some("user:rb"), |tx| {
                let fired_rb = Arc::clone(&fired_rb);
                async move {
                    tx.execute(
                        "INSERT INTO users(id, email, password, role, verified, created) VALUES(?,?,?,?,?,?)",
                        &[
                            "u_rb".into(),
                            "rb@example.com".into(),
                            "pw".into(),
                            "USER".into(),
                            0i64.into(),
                            100i64.into(),
                        ],
                    )
                    .await?;
                    tx.after_commit(Box::new(move || {
                        fired_rb.fetch_add(1, Ordering::SeqCst);
                    }));
                    Err(DbError::Validation("intentional rollback".into()))
                }
            })
            .await;

        assert!(res.is_err());
        assert_eq!(fired.load(Ordering::SeqCst), 0);
        let row = db
            .query_one("SELECT id FROM users WHERE id = ?", &["u_rb".into()])
            .await
            .unwrap();
        assert!(row.is_none());

        // Committed transaction persists data and runs after_commit.
        let fired_ok = Arc::clone(&fired);
        db.transaction(Some("user:ok"), |tx| {
            let fired_ok = Arc::clone(&fired_ok);
            async move {
                assert_eq!(tx.lifecycle(), TxLifecycle::Active);
                tx.execute(
                    "INSERT INTO users(id, email, password, role, verified, created) VALUES(?,?,?,?,?,?)",
                    &[
                        "u_ok".into(),
                        "ok@example.com".into(),
                        "pw".into(),
                        "USER".into(),
                        1i64.into(),
                        200i64.into(),
                    ],
                )
                .await?;
                tx.after_commit(Box::new(move || {
                    fired_ok.fetch_add(1, Ordering::SeqCst);
                }));
                Ok(())
            }
        })
        .await
        .expect("commit succeeds");

        assert_eq!(fired.load(Ordering::SeqCst), 1);
        let row = db
            .query_one("SELECT email FROM users WHERE id = ?", &["u_ok".into()])
            .await
            .unwrap()
            .expect("row persisted");
        assert_eq!(row.get_str("email").unwrap(), "ok@example.com");
    }

    #[tokio::test]
    async fn keyed_locks_serialize_same_key_transactions() {
        let db = Db::open(DbTarget::Memory, MigrationsMode::Auto)
            .await
            .expect("open memory db");

        let db1 = db.clone();
        let db2 = db.clone();
        let order = Arc::new(StdMutex::new(Vec::<u32>::new()));
        let o1 = Arc::clone(&order);
        let o2 = Arc::clone(&order);

        let h1 = tokio::spawn(async move {
            db1.transaction(Some("league:42"), |tx| {
                let o1 = Arc::clone(&o1);
                async move {
                    o1.lock().unwrap().push(1);
                    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
                    let _ = tx.query_one("SELECT 1 AS n", &[]).await?;
                    o1.lock().unwrap().push(2);
                    Ok(())
                }
            })
            .await
            .unwrap();
        });

        tokio::time::sleep(std::time::Duration::from_millis(5)).await;

        let h2 = tokio::spawn(async move {
            db2.transaction(Some("league:42"), |tx| {
                let o2 = Arc::clone(&o2);
                async move {
                    o2.lock().unwrap().push(3);
                    let _ = tx.query_one("SELECT 1 AS n", &[]).await?;
                    o2.lock().unwrap().push(4);
                    Ok(())
                }
            })
            .await
            .unwrap();
        });

        h1.await.unwrap();
        h2.await.unwrap();

        let recorded = order.lock().unwrap().clone();
        assert_eq!(recorded, vec![1, 2, 3, 4]);
    }
}
