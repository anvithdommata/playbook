//! Dual-backend database crate for Playbook (`SQLite` embedded and `PostgreSQL` server).
//!
//! All SQL queries are authored with `?` placeholders and automatically rewritten to
//! `$1..$N` (skipping single-quoted SQL string literals) when executing against PostgreSQL.

pub mod catalog;
pub mod legacy_import;
pub mod migrations;
pub mod transaction;

use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions, PgRow};
use sqlx::sqlite::{SqliteConnectOptions, SqliteJournalMode, SqlitePoolOptions, SqliteRow};
use sqlx::{Column, PgPool, Row, SqlitePool, TypeInfo, ValueRef};
use thiserror::Error;

use crate::transaction::{DbTx, LockMap};

/// Explicit database lifecycle state.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DbLifecycle {
    Open,
    Closed,
}

/// Controls how [`Db::open`] applies or validates schema migrations.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MigrationsMode {
    /// Embedded SQLite migrates automatically; PostgreSQL verifies the schema is current.
    Auto,
    /// Require the database schema to already be at [`migrations::CURRENT_SCHEMA_VERSION`].
    RequireCurrent,
    /// Skip all migration checks and execution.
    None,
}

/// Database connection target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DbTarget {
    /// Private in-memory SQLite database (single connection so state persists).
    Memory,
    /// File-backed SQLite database protected by a sibling `.lock` file.
    SqliteFile(PathBuf),
    /// Remote PostgreSQL server connection URL.
    PostgresUrl(String),
}

pub const DEFAULT_SQLITE_PATH: &str = "data/playbook-rust.sqlite";

impl DbTarget {
    /// Resolve target from `DATABASE_URL`, `DATABASE_PATH`, or default `data/playbook-rust.sqlite`.
    pub fn from_env() -> Result<Self, DbError> {
        let raw = std::env::var("DATABASE_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                std::env::var("DATABASE_PATH")
                    .ok()
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or_else(|| DEFAULT_SQLITE_PATH.to_string());
        Self::parse(&raw)
    }

    /// Parse a target string, enforcing `postgres://` when `NODE_ENV=production` or
    /// `PLAYBOOK_ENV=production`.
    pub fn parse(raw: &str) -> Result<Self, DbError> {
        let trimmed = raw.trim();
        let is_postgres =
            trimmed.starts_with("postgres://") || trimmed.starts_with("postgresql://");

        let is_prod = matches!(std::env::var("NODE_ENV").as_deref(), Ok("production"))
            || matches!(std::env::var("PLAYBOOK_ENV").as_deref(), Ok("production"));

        if is_prod && !is_postgres {
            return Err(DbError::Validation(
                "Production requires a postgres:// DATABASE_URL".to_string(),
            ));
        }

        if is_postgres {
            return Ok(DbTarget::PostgresUrl(trimmed.to_string()));
        }

        if trimmed == ":memory:" || trimmed == "sqlite::memory:" {
            return Ok(DbTarget::Memory);
        }

        let path_str = trimmed
            .strip_prefix("sqlite://")
            .or_else(|| trimmed.strip_prefix("sqlite:"))
            .unwrap_or(trimmed);

        Ok(DbTarget::SqliteFile(PathBuf::from(path_str)))
    }
}

/// Structured database errors mapped to HTTP status codes and API error codes.
#[derive(Debug, Error)]
pub enum DbError {
    #[error("{0}")]
    Conflict(String),
    #[error("{0}")]
    Validation(String),
    #[error("{0}")]
    Unavailable(String),
    #[error("{0}")]
    NotFound(String),
    #[error("{0}")]
    Internal(String),
}

impl DbError {
    pub fn status_code(&self) -> u16 {
        match self {
            DbError::Conflict(_) => 409,
            DbError::Validation(_) => 400,
            DbError::Unavailable(_) => 503,
            DbError::NotFound(_) => 404,
            DbError::Internal(_) => 500,
        }
    }

    pub fn error_code(&self) -> &'static str {
        match self {
            DbError::Conflict(_) => "CONFLICT",
            DbError::Validation(_) => "VALIDATION",
            DbError::Unavailable(_) => "UNAVAILABLE",
            DbError::NotFound(_) => "NOT_FOUND",
            DbError::Internal(_) => "INTERNAL",
        }
    }
}

/// Connection pool statistics.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PoolStats {
    pub max: u32,
    pub active: u32,
    pub idle: u32,
    pub waiting: u32,
}

/// Atomic PID lockfile guard (`<path>.lock`) preventing concurrent embedded database writers.
#[derive(Debug)]
pub struct DirLockGuard {
    lock_path: PathBuf,
    released: AtomicBool,
}

impl DirLockGuard {
    /// Acquire `<path>.lock` atomically, reclaiming stale lockfiles whose owning PID is no longer running.
    pub fn acquire(target_path: &Path) -> Result<Self, DbError> {
        if let Some(parent) = target_path.parent() {
            if !parent.as_os_str().is_empty() {
                fs::create_dir_all(parent).map_err(|e| {
                    DbError::Internal(format!(
                        "Failed to create database directory {}: {e}",
                        parent.display()
                    ))
                })?;
            }
        }

        let mut lock_os = target_path.as_os_str().to_os_string();
        lock_os.push(".lock");
        let lock_path = PathBuf::from(lock_os);
        let pid_str = std::process::id().to_string();

        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock_path)
        {
            Ok(mut file) => {
                file.write_all(pid_str.as_bytes()).map_err(|e| {
                    DbError::Internal(format!(
                        "Failed to write lockfile {}: {e}",
                        lock_path.display()
                    ))
                })?;
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                let existing = fs::read_to_string(&lock_path).unwrap_or_default();
                let owner_pid: u32 = existing.trim().parse().unwrap_or(0);
                if owner_pid > 0 && is_pid_running(owner_pid) {
                    return Err(DbError::Unavailable(format!(
                        "The database is in use by process {owner_pid}. Stop the app first (lock: {}).",
                        lock_path.display()
                    )));
                }
                fs::write(&lock_path, pid_str.as_bytes()).map_err(|e| {
                    DbError::Internal(format!(
                        "Failed to reclaim stale lockfile {}: {e}",
                        lock_path.display()
                    ))
                })?;
            }
            Err(err) => {
                return Err(DbError::Internal(format!(
                    "Failed to create lockfile {}: {err}",
                    lock_path.display()
                )));
            }
        }

        Ok(Self {
            lock_path,
            released: AtomicBool::new(false),
        })
    }

    /// Release the lockfile immediately (idempotent).
    pub fn release(&self) {
        if !self.released.swap(true, Ordering::SeqCst) {
            let _ = fs::remove_file(&self.lock_path);
        }
    }

    pub fn path(&self) -> &Path {
        &self.lock_path
    }
}

impl Drop for DirLockGuard {
    fn drop(&mut self) {
        self.release();
    }
}

fn is_pid_running(pid: u32) -> bool {
    if pid == std::process::id() {
        return true;
    }
    #[cfg(windows)]
    {
        std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
            .output()
            .map(|out| {
                let stdout = String::from_utf8_lossy(&out.stdout);
                stdout.contains(&format!("\"{pid}\""))
            })
            .unwrap_or(false)
    }
    #[cfg(unix)]
    {
        if Path::new(&format!("/proc/{pid}")).exists() {
            return true;
        }
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }
    #[cfg(not(any(windows, unix)))]
    {
        let _ = pid;
        false
    }
}

/// Active database backend variant.
#[derive(Debug)]
pub enum DbBackend {
    Sqlite {
        pool: SqlitePool,
        embedded_memory: bool,
        lock_guard: Option<Arc<DirLockGuard>>,
    },
    Postgres {
        pool: PgPool,
    },
}

/// Typed SQL parameter for unified SQLite/PostgreSQL binding.
#[derive(Debug, Clone, PartialEq)]
pub enum SqlParam {
    Null,
    Int(i64),
    Float(f64),
    Text(String),
    Bool(bool),
}

impl From<i64> for SqlParam {
    fn from(v: i64) -> Self {
        SqlParam::Int(v)
    }
}

impl From<i32> for SqlParam {
    fn from(v: i32) -> Self {
        SqlParam::Int(i64::from(v))
    }
}

impl From<usize> for SqlParam {
    fn from(v: usize) -> Self {
        SqlParam::Int(v as i64)
    }
}

impl From<f64> for SqlParam {
    fn from(v: f64) -> Self {
        SqlParam::Float(v)
    }
}

impl From<String> for SqlParam {
    fn from(v: String) -> Self {
        SqlParam::Text(v)
    }
}

impl From<&str> for SqlParam {
    fn from(v: &str) -> Self {
        SqlParam::Text(v.to_string())
    }
}

impl From<bool> for SqlParam {
    fn from(v: bool) -> Self {
        SqlParam::Bool(v)
    }
}

impl<T: Into<SqlParam>> From<Option<T>> for SqlParam {
    fn from(v: Option<T>) -> Self {
        match v {
            Some(inner) => inner.into(),
            None => SqlParam::Null,
        }
    }
}

/// Generic database row represented as a column-name map of JSON values.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct DbRow(pub BTreeMap<String, Value>);

impl DbRow {
    pub fn get(&self, col: &str) -> Option<&Value> {
        self.0.get(col)
    }

    pub fn get_str(&self, col: &str) -> Result<&str, DbError> {
        self.get_opt_str(col)
            .ok_or_else(|| DbError::Internal(format!("Missing or non-string column '{col}'")))
    }

    pub fn get_opt_str(&self, col: &str) -> Option<&str> {
        self.0.get(col).and_then(|v| v.as_str())
    }

    pub fn get_i64(&self, col: &str) -> Result<i64, DbError> {
        self.get_opt_i64(col)
            .ok_or_else(|| DbError::Internal(format!("Missing or non-integer column '{col}'")))
    }

    pub fn get_opt_i64(&self, col: &str) -> Option<i64> {
        self.0.get(col).and_then(|v| match v {
            Value::Number(n) => n.as_i64().or_else(|| n.as_f64().map(|f| f as i64)),
            Value::String(s) => s.parse::<i64>().ok(),
            Value::Bool(b) => Some(if *b { 1 } else { 0 }),
            _ => None,
        })
    }

    pub fn get_f64(&self, col: &str) -> Result<f64, DbError> {
        self.0
            .get(col)
            .and_then(|v| match v {
                Value::Number(n) => n.as_f64(),
                Value::String(s) => s.parse::<f64>().ok(),
                _ => None,
            })
            .ok_or_else(|| DbError::Internal(format!("Missing or non-float column '{col}'")))
    }

    pub fn get_bool(&self, col: &str) -> Result<bool, DbError> {
        self.0
            .get(col)
            .and_then(|v| match v {
                Value::Bool(b) => Some(*b),
                Value::Number(n) => n.as_i64().map(|i| i != 0),
                Value::String(s) => match s.as_str() {
                    "true" | "1" | "t" | "TRUE" => Some(true),
                    "false" | "0" | "f" | "FALSE" => Some(false),
                    _ => None,
                },
                _ => None,
            })
            .ok_or_else(|| DbError::Internal(format!("Missing or non-boolean column '{col}'")))
    }

    pub fn to_json(&self) -> Value {
        let mut obj = serde_json::Map::with_capacity(self.0.len());
        for (k, v) in &self.0 {
            obj.insert(k.clone(), v.clone());
        }
        Value::Object(obj)
    }

    pub fn into_inner(self) -> BTreeMap<String, Value> {
        self.0
    }
}

struct DbInner {
    backend: DbBackend,
    lifecycle: RwLock<DbLifecycle>,
    max_connections: u32,
    locks: Arc<LockMap>,
}

/// Cheaply cloneable dual-backend database handle.
#[derive(Clone)]
pub struct Db {
    inner: Arc<DbInner>,
}

impl std::fmt::Debug for Db {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Db")
            .field("storage", &self.storage_label())
            .field("lifecycle", &self.lifecycle())
            .finish()
    }
}

impl Db {
    /// Open a SQLite or PostgreSQL database and apply/verify migrations per `migrations_mode`.
    pub async fn open(target: DbTarget, migrations_mode: MigrationsMode) -> Result<Self, DbError> {
        let (backend, max_connections) = match target {
            DbTarget::Memory => {
                let opts = SqliteConnectOptions::from_str("sqlite::memory:")
                    .map_err(translate_sqlx_error)?
                    .foreign_keys(true)
                    .journal_mode(SqliteJournalMode::Memory)
                    .busy_timeout(Duration::from_millis(5000));
                let pool = SqlitePoolOptions::new()
                    .max_connections(1)
                    .min_connections(1)
                    .idle_timeout(None)
                    .max_lifetime(None)
                    .connect_with(opts)
                    .await
                    .map_err(translate_sqlx_error)?;
                (
                    DbBackend::Sqlite {
                        pool,
                        embedded_memory: true,
                        lock_guard: None,
                    },
                    1,
                )
            }
            DbTarget::SqliteFile(path) => {
                let lock_guard = Arc::new(DirLockGuard::acquire(&path)?);
                let opts = SqliteConnectOptions::new()
                    .filename(&path)
                    .create_if_missing(true)
                    .foreign_keys(true)
                    .journal_mode(SqliteJournalMode::Wal)
                    .busy_timeout(Duration::from_millis(5000));
                let max_conns = 4;
                let pool = match SqlitePoolOptions::new()
                    .max_connections(max_conns)
                    .connect_with(opts)
                    .await
                {
                    Ok(p) => p,
                    Err(e) => {
                        lock_guard.release();
                        return Err(translate_sqlx_error(e));
                    }
                };
                (
                    DbBackend::Sqlite {
                        pool,
                        embedded_memory: false,
                        lock_guard: Some(lock_guard),
                    },
                    max_conns,
                )
            }
            DbTarget::PostgresUrl(url) => {
                let max_conns = env_positive_u32("PG_POOL_MAX", 10)?;
                let connect_timeout_ms = env_positive_u64("PG_CONNECT_TIMEOUT_MS", 5000)?;
                let statement_timeout_ms = env_positive_u64("PG_STATEMENT_TIMEOUT_MS", 10000)?;
                let stmt_timeout_str = statement_timeout_ms.to_string();

                let opts = PgConnectOptions::from_str(&url)
                    .map_err(translate_sqlx_error)?
                    .options([
                        ("statement_timeout", stmt_timeout_str.as_str()),
                        ("idle_in_transaction_session_timeout", "15000"),
                    ]);

                let pool = PgPoolOptions::new()
                    .max_connections(max_conns)
                    .acquire_timeout(Duration::from_millis(connect_timeout_ms))
                    .connect_with(opts)
                    .await
                    .map_err(translate_sqlx_error)?;

                (DbBackend::Postgres { pool }, max_conns)
            }
        };

        let db = Self {
            inner: Arc::new(DbInner {
                backend,
                lifecycle: RwLock::new(DbLifecycle::Open),
                max_connections,
                locks: Arc::new(LockMap::default()),
            }),
        };

        let init_result = match migrations_mode {
            MigrationsMode::Auto => {
                if db.is_embedded() {
                    migrations::migrate(&db).await.map(|_| ())
                } else {
                    migrations::require_current_schema(&db).await
                }
            }
            MigrationsMode::RequireCurrent => migrations::require_current_schema(&db).await,
            MigrationsMode::None => Ok(()),
        };

        if let Err(err) = init_result {
            db.close().await;
            return Err(err);
        }

        Ok(db)
    }

    pub fn backend(&self) -> &DbBackend {
        &self.inner.backend
    }

    pub fn lifecycle(&self) -> DbLifecycle {
        *self
            .inner
            .lifecycle
            .read()
            .unwrap_or_else(|e| e.into_inner())
    }

    pub fn is_embedded(&self) -> bool {
        matches!(self.inner.backend, DbBackend::Sqlite { .. })
    }

    pub fn storage_label(&self) -> &'static str {
        match self.inner.backend {
            DbBackend::Sqlite { .. } => "sqlite-embedded",
            DbBackend::Postgres { .. } => "postgres",
        }
    }

    pub fn pool_stats(&self) -> PoolStats {
        let (size, idle) = match &self.inner.backend {
            DbBackend::Sqlite { pool, .. } => (pool.size(), pool.num_idle() as u32),
            DbBackend::Postgres { pool } => (pool.size(), pool.num_idle() as u32),
        };
        PoolStats {
            max: self.inner.max_connections,
            active: size.saturating_sub(idle),
            idle,
            waiting: 0,
        }
    }

    pub async fn probe(&self) -> Result<(), DbError> {
        self.ensure_open()?;
        let _ = self.query_one("SELECT 1 AS ok", &[]).await?;
        Ok(())
    }

    pub async fn close(&self) {
        {
            let mut state = self
                .inner
                .lifecycle
                .write()
                .unwrap_or_else(|e| e.into_inner());
            if *state == DbLifecycle::Closed {
                return;
            }
            *state = DbLifecycle::Closed;
        }

        match &self.inner.backend {
            DbBackend::Sqlite {
                pool, lock_guard, ..
            } => {
                pool.close().await;
                if let Some(guard) = lock_guard {
                    guard.release();
                }
            }
            DbBackend::Postgres { pool } => {
                pool.close().await;
            }
        }
    }

    pub async fn query_all(&self, sql: &str, params: &[SqlParam]) -> Result<Vec<DbRow>, DbError> {
        self.ensure_open()?;
        match &self.inner.backend {
            DbBackend::Sqlite { pool, .. } => {
                let q = bind_sqlite_params(sqlx::query(sql), params);
                let rows = q.fetch_all(pool).await.map_err(translate_sqlx_error)?;
                Ok(rows.iter().map(sqlite_row_to_db_row).collect())
            }
            DbBackend::Postgres { pool } => {
                let rewritten = rewrite_placeholders_for_postgres(sql);
                let q = bind_pg_params(sqlx::query(&rewritten), params);
                let rows = q.fetch_all(pool).await.map_err(translate_sqlx_error)?;
                Ok(rows.iter().map(pg_row_to_db_row).collect())
            }
        }
    }

    pub async fn query_one(
        &self,
        sql: &str,
        params: &[SqlParam],
    ) -> Result<Option<DbRow>, DbError> {
        self.ensure_open()?;
        match &self.inner.backend {
            DbBackend::Sqlite { pool, .. } => {
                let q = bind_sqlite_params(sqlx::query(sql), params);
                let row = q.fetch_optional(pool).await.map_err(translate_sqlx_error)?;
                Ok(row.as_ref().map(sqlite_row_to_db_row))
            }
            DbBackend::Postgres { pool } => {
                let rewritten = rewrite_placeholders_for_postgres(sql);
                let q = bind_pg_params(sqlx::query(&rewritten), params);
                let row = q.fetch_optional(pool).await.map_err(translate_sqlx_error)?;
                Ok(row.as_ref().map(pg_row_to_db_row))
            }
        }
    }

    pub async fn execute(&self, sql: &str, params: &[SqlParam]) -> Result<u64, DbError> {
        self.ensure_open()?;
        match &self.inner.backend {
            DbBackend::Sqlite { pool, .. } => {
                let q = bind_sqlite_params(sqlx::query(sql), params);
                let res = q.execute(pool).await.map_err(translate_sqlx_error)?;
                Ok(res.rows_affected())
            }
            DbBackend::Postgres { pool } => {
                let rewritten = rewrite_placeholders_for_postgres(sql);
                let q = bind_pg_params(sqlx::query(&rewritten), params);
                let res = q.execute(pool).await.map_err(translate_sqlx_error)?;
                Ok(res.rows_affected())
            }
        }
    }

    pub async fn exec_batch(&self, sql: &str) -> Result<(), DbError> {
        self.ensure_open()?;
        match &self.inner.backend {
            DbBackend::Sqlite { pool, .. } => {
                sqlx::raw_sql(sql)
                    .execute(pool)
                    .await
                    .map_err(translate_sqlx_error)?;
                Ok(())
            }
            DbBackend::Postgres { pool } => {
                sqlx::raw_sql(sql)
                    .execute(pool)
                    .await
                    .map_err(translate_sqlx_error)?;
                Ok(())
            }
        }
    }

    /// Run `f` inside a database transaction, optionally serialized under `lock_key`.
    pub async fn transaction<F, Fut, T>(&self, lock_key: Option<&str>, f: F) -> Result<T, DbError>
    where
        F: FnMut(DbTx) -> Fut,
        Fut: std::future::Future<Output = Result<T, DbError>>,
    {
        self.ensure_open()?;
        transaction::run_transaction(self, lock_key, f).await
    }

    pub(crate) fn locks(&self) -> &Arc<LockMap> {
        &self.inner.locks
    }

    fn ensure_open(&self) -> Result<(), DbError> {
        if self.lifecycle() == DbLifecycle::Closed {
            return Err(DbError::Unavailable("Database connection is closed".into()));
        }
        Ok(())
    }
}

/// Rewrite `?` placeholders to `$1`, `$2`, ... for PostgreSQL while preserving single-quoted
/// SQL string literals (including `''` escaped quotes) and `--` line comments.
pub fn rewrite_placeholders_for_postgres(sql: &str) -> String {
    let mut out = String::with_capacity(sql.len() + 16);
    let mut chars = sql.chars().peekable();
    let mut in_single_quote = false;
    let mut in_line_comment = false;
    let mut param_index: usize = 0;

    while let Some(ch) = chars.next() {
        if in_line_comment {
            out.push(ch);
            if ch == '\n' {
                in_line_comment = false;
            }
            continue;
        }

        if in_single_quote {
            out.push(ch);
            if ch == '\'' {
                if chars.peek() == Some(&'\'') {
                    out.push(chars.next().unwrap());
                } else {
                    in_single_quote = false;
                }
            }
            continue;
        }

        if ch == '-' && chars.peek() == Some(&'-') {
            out.push(ch);
            out.push(chars.next().unwrap());
            in_line_comment = true;
            continue;
        }

        if ch == '\'' {
            in_single_quote = true;
            out.push(ch);
        } else if ch == '?' {
            param_index += 1;
            out.push('$');
            out.push_str(&param_index.to_string());
        } else {
            out.push(ch);
        }
    }

    out
}

/// Untyped PostgreSQL `NULL` binding (`unknown` OID 705) so Postgres infers the column type.
struct PgUntypedNull;

impl sqlx::Type<sqlx::Postgres> for PgUntypedNull {
    fn type_info() -> sqlx::postgres::PgTypeInfo {
        sqlx::postgres::PgTypeInfo::with_name("unknown")
    }
}

impl<'q> sqlx::Encode<'q, sqlx::Postgres> for PgUntypedNull {
    fn encode_by_ref(
        &self,
        _buf: &mut sqlx::postgres::PgArgumentBuffer,
    ) -> Result<sqlx::encode::IsNull, sqlx::error::BoxDynError> {
        Ok(sqlx::encode::IsNull::Yes)
    }
}

pub(crate) fn bind_sqlite_params<'q>(
    mut q: sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments<'q>>,
    params: &'q [SqlParam],
) -> sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments<'q>> {
    for param in params {
        q = match param {
            SqlParam::Null => q.bind(Option::<String>::None),
            SqlParam::Int(v) => q.bind(*v),
            SqlParam::Float(v) => q.bind(*v),
            SqlParam::Text(v) => q.bind(v.as_str()),
            SqlParam::Bool(v) => q.bind(*v),
        };
    }
    q
}

pub(crate) fn bind_pg_params<'q>(
    mut q: sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments>,
    params: &'q [SqlParam],
) -> sqlx::query::Query<'q, sqlx::Postgres, sqlx::postgres::PgArguments> {
    for param in params {
        q = match param {
            SqlParam::Null => q.bind(PgUntypedNull),
            SqlParam::Int(v) => q.bind(*v),
            SqlParam::Float(v) => q.bind(*v),
            SqlParam::Text(v) => q.bind(v.as_str()),
            SqlParam::Bool(v) => q.bind(*v),
        };
    }
    q
}

pub(crate) fn sqlite_row_to_db_row(row: &SqliteRow) -> DbRow {
    let mut map = BTreeMap::new();
    for (i, col) in row.columns().iter().enumerate() {
        let name = col.name().to_string();
        let value = match row.try_get_raw(i) {
            Ok(raw) if raw.is_null() => Value::Null,
            Ok(raw) => match raw.type_info().name() {
                "BOOLEAN" => row
                    .try_get::<bool, _>(i)
                    .map(Value::Bool)
                    .unwrap_or(Value::Null),
                "INTEGER" | "INT" | "BIGINT" | "INT8" | "INT4" => row
                    .try_get::<i64, _>(i)
                    .map(|v| Value::Number(v.into()))
                    .unwrap_or(Value::Null),
                "REAL" | "FLOAT" | "DOUBLE" | "NUMERIC" => row
                    .try_get::<f64, _>(i)
                    .ok()
                    .and_then(serde_json::Number::from_f64)
                    .map(Value::Number)
                    .unwrap_or(Value::Null),
                "TEXT" | "VARCHAR" | "CHAR" => row
                    .try_get::<String, _>(i)
                    .map(Value::String)
                    .unwrap_or(Value::Null),
                "BLOB" => row
                    .try_get::<Vec<u8>, _>(i)
                    .map(|bytes| {
                        String::from_utf8(bytes)
                            .map(Value::String)
                            .unwrap_or_else(|e| {
                                Value::Array(
                                    e.into_bytes()
                                        .into_iter()
                                        .map(|b| Value::Number(b.into()))
                                        .collect(),
                                )
                            })
                    })
                    .unwrap_or(Value::Null),
                _ => {
                    if let Ok(v) = row.try_get::<i64, _>(i) {
                        Value::Number(v.into())
                    } else if let Ok(v) = row.try_get::<f64, _>(i) {
                        serde_json::Number::from_f64(v)
                            .map(Value::Number)
                            .unwrap_or(Value::Null)
                    } else if let Ok(v) = row.try_get::<String, _>(i) {
                        Value::String(v)
                    } else if let Ok(v) = row.try_get::<bool, _>(i) {
                        Value::Bool(v)
                    } else {
                        Value::Null
                    }
                }
            },
            Err(_) => Value::Null,
        };
        map.insert(name, value);
    }
    DbRow(map)
}

pub(crate) fn pg_row_to_db_row(row: &PgRow) -> DbRow {
    let mut map = BTreeMap::new();
    for (i, col) in row.columns().iter().enumerate() {
        let name = col.name().to_string();
        let value = match row.try_get_raw(i) {
            Ok(raw) if raw.is_null() => Value::Null,
            Ok(_) => match col.type_info().name() {
                "BOOL" => row
                    .try_get::<bool, _>(i)
                    .map(Value::Bool)
                    .unwrap_or(Value::Null),
                "INT2" => row
                    .try_get::<i16, _>(i)
                    .map(|v| Value::Number(i64::from(v).into()))
                    .unwrap_or(Value::Null),
                "INT4" => row
                    .try_get::<i32, _>(i)
                    .map(|v| Value::Number(i64::from(v).into()))
                    .unwrap_or(Value::Null),
                "INT8" => row
                    .try_get::<i64, _>(i)
                    .map(|v| Value::Number(v.into()))
                    .unwrap_or(Value::Null),
                "FLOAT4" => row
                    .try_get::<f32, _>(i)
                    .ok()
                    .and_then(|v| serde_json::Number::from_f64(f64::from(v)))
                    .map(Value::Number)
                    .unwrap_or(Value::Null),
                "FLOAT8" => row
                    .try_get::<f64, _>(i)
                    .ok()
                    .and_then(serde_json::Number::from_f64)
                    .map(Value::Number)
                    .unwrap_or(Value::Null),
                "JSON" | "JSONB" => row.try_get::<Value, _>(i).unwrap_or(Value::Null),
                "TIMESTAMPTZ" => row
                    .try_get::<chrono::DateTime<chrono::Utc>, _>(i)
                    .map(|dt| Value::String(dt.to_rfc3339()))
                    .unwrap_or(Value::Null),
                "TIMESTAMP" => row
                    .try_get::<chrono::NaiveDateTime, _>(i)
                    .map(|dt| Value::String(dt.to_string()))
                    .unwrap_or(Value::Null),
                "TEXT" | "VARCHAR" | "CHAR" | "BPCHAR" | "NAME" | "UNKNOWN" => row
                    .try_get::<String, _>(i)
                    .map(Value::String)
                    .unwrap_or(Value::Null),
                _ => {
                    if let Ok(v) = row.try_get::<String, _>(i) {
                        Value::String(v)
                    } else if let Ok(v) = row.try_get::<i64, _>(i) {
                        Value::Number(v.into())
                    } else if let Ok(v) = row.try_get::<i32, _>(i) {
                        Value::Number(i64::from(v).into())
                    } else if let Ok(v) = row.try_get::<f64, _>(i) {
                        serde_json::Number::from_f64(v)
                            .map(Value::Number)
                            .unwrap_or(Value::Null)
                    } else if let Ok(v) = row.try_get::<bool, _>(i) {
                        Value::Bool(v)
                    } else {
                        Value::Null
                    }
                }
            },
            Err(_) => Value::Null,
        };
        map.insert(name, value);
    }
    DbRow(map)
}

/// Translate `sqlx::Error` into structured [`DbError`] matching `prototype/backend/db.mjs`.
pub(crate) fn translate_sqlx_error(err: sqlx::Error) -> DbError {
    match err {
        sqlx::Error::Database(db_err) => {
            let code = db_err.code().map(|c| c.into_owned()).unwrap_or_default();
            let msg = db_err.message().to_string();

            if db_err.is_unique_violation()
                || code == "23505"
                || code == "1555"
                || code == "2067"
                || msg.contains("UNIQUE")
                || msg.contains("PRIMARY KEY constraint")
            {
                return DbError::Conflict(
                    "This was already saved. Refresh and try again.".to_string(),
                );
            }

            if code == "22021" || code == "22P05" {
                return DbError::Validation("Text contains unsupported characters".to_string());
            }

            if db_err.is_check_violation()
                || code == "23514"
                || code == "275"
                || msg.contains("CHECK constraint")
            {
                return DbError::Validation(msg);
            }

            if db_err.is_foreign_key_violation()
                || code == "23503"
                || code == "787"
                || msg.contains("CONSTRAINT")
            {
                return DbError::Conflict(msg);
            }

            if matches!(
                code.as_str(),
                "40P01" | "57014" | "53300" | "57P01" | "57P03" | "5" | "6"
            ) || msg.contains("database is locked")
                || msg.contains("database is busy")
            {
                return DbError::Unavailable("The service is busy. Try again shortly.".to_string());
            }

            DbError::Internal(msg)
        }
        sqlx::Error::PoolTimedOut
        | sqlx::Error::PoolClosed
        | sqlx::Error::Io(_)
        | sqlx::Error::Tls(_) => {
            DbError::Unavailable("The service is busy. Try again shortly.".to_string())
        }
        sqlx::Error::RowNotFound => DbError::NotFound("Record not found".to_string()),
        other => {
            let msg = other.to_string();
            if msg.contains("timeout")
                || msg.contains("Connection terminated")
                || msg.contains("ECONNREFUSED")
                || msg.contains("ECONNRESET")
            {
                DbError::Unavailable("The service is busy. Try again shortly.".to_string())
            } else {
                DbError::Internal(msg)
            }
        }
    }
}

pub(crate) fn is_retryable_sqlx_error(err: &sqlx::Error) -> bool {
    if let sqlx::Error::Database(db_err) = err {
        let code = db_err.code().map(|c| c.into_owned()).unwrap_or_default();
        let msg = db_err.message();
        return code == "40P01"
            || code == "5"
            || code == "6"
            || msg.contains("database is locked")
            || msg.contains("database is busy")
            || msg.contains("SQLITE_BUSY");
    }
    false
}

fn env_positive_u32(name: &str, fallback: u32) -> Result<u32, DbError> {
    match std::env::var(name) {
        Ok(raw) if !raw.trim().is_empty() => raw
            .trim()
            .parse::<u32>()
            .ok()
            .filter(|&v| v >= 1)
            .ok_or_else(|| DbError::Validation(format!("Invalid {name}"))),
        _ => Ok(fallback),
    }
}

fn env_positive_u64(name: &str, fallback: u64) -> Result<u64, DbError> {
    match std::env::var(name) {
        Ok(raw) if !raw.trim().is_empty() => raw
            .trim()
            .parse::<u64>()
            .ok()
            .filter(|&v| v >= 1)
            .ok_or_else(|| DbError::Validation(format!("Invalid {name}"))),
        _ => Ok(fallback),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_question_marks_skipping_string_literals_and_comments() {
        assert_eq!(
            rewrite_placeholders_for_postgres("SELECT * FROM users WHERE email = ? AND role = ?"),
            "SELECT * FROM users WHERE email = $1 AND role = $2"
        );
        assert_eq!(
            rewrite_placeholders_for_postgres(
                "SELECT 'what?' AS q, 'it''s ?' AS esc FROM t WHERE a = ? AND b = '?'"
            ),
            "SELECT 'what?' AS q, 'it''s ?' AS esc FROM t WHERE a = $1 AND b = '?'"
        );
        assert_eq!(
            rewrite_placeholders_for_postgres(
                "SELECT ? -- ignore ? in comment\nFROM t WHERE x = ?"
            ),
            "SELECT $1 -- ignore ? in comment\nFROM t WHERE x = $2"
        );
    }

    #[test]
    fn db_error_codes_and_statuses() {
        assert_eq!(DbError::Conflict("x".into()).status_code(), 409);
        assert_eq!(DbError::Conflict("x".into()).error_code(), "CONFLICT");
        assert_eq!(DbError::Validation("x".into()).status_code(), 400);
        assert_eq!(DbError::Validation("x".into()).error_code(), "VALIDATION");
        assert_eq!(DbError::Unavailable("x".into()).status_code(), 503);
        assert_eq!(DbError::Unavailable("x".into()).error_code(), "UNAVAILABLE");
        assert_eq!(DbError::NotFound("x".into()).status_code(), 404);
        assert_eq!(DbError::NotFound("x".into()).error_code(), "NOT_FOUND");
        assert_eq!(DbError::Internal("x".into()).status_code(), 500);
        assert_eq!(DbError::Internal("x".into()).error_code(), "INTERNAL");
    }

    #[tokio::test]
    async fn open_memory_probe_unique_conflict_and_close() {
        let db = Db::open(DbTarget::Memory, MigrationsMode::Auto)
            .await
            .expect("open memory db");
        assert!(db.is_embedded());
        assert_eq!(db.storage_label(), "sqlite-embedded");
        assert_eq!(db.lifecycle(), DbLifecycle::Open);
        db.probe().await.expect("probe succeeds");

        db.execute(
            "INSERT INTO users(id, email, password, role, verified, created) VALUES(?,?,?,?,?,?)",
            &[
                "u1".into(),
                "a@example.com".into(),
                "hash".into(),
                "USER".into(),
                1i64.into(),
                1000i64.into(),
            ],
        )
        .await
        .expect("insert user 1");

        let dup = db
            .execute(
                "INSERT INTO users(id, email, password, role, verified, created) VALUES(?,?,?,?,?,?)",
                &[
                    "u2".into(),
                    "a@example.com".into(),
                    "hash".into(),
                    "USER".into(),
                    1i64.into(),
                    1000i64.into(),
                ],
            )
            .await
            .expect_err("duplicate email must conflict");
        assert_eq!(dup.status_code(), 409);
        assert_eq!(dup.error_code(), "CONFLICT");

        db.close().await;
        assert_eq!(db.lifecycle(), DbLifecycle::Closed);
        assert!(db.probe().await.is_err());
    }
}
