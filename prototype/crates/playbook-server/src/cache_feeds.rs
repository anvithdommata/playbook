//! Public football data: cached provider feeds, player research, and the read-only model and
//! collector status files. Nothing here writes league data.

pub mod football;
pub mod live_status;
pub mod prediction_inputs;
pub mod readiness;
pub mod research;
pub mod source;
pub mod trending;

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, SecondsFormat, Utc};
use futures_util::future::BoxFuture;
use futures_util::FutureExt;
use playbook_core::js as core_js;
use serde_json::{json, Map, Value};

use crate::js;
use crate::metrics_log::AppMetrics;
use crate::redis_link::RedisLink;
use source::{CachedSource, SharedCopy};

pub use live_status::read_live_status;
pub use prediction_inputs::{build_prediction_inputs, read_prediction_catalog};
pub use readiness::model_readiness;
pub use research::CatalogPlayerRow;

/// Milliseconds since 1970.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

/// Why a provider gave no JSON.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchError {
    Status(u16),
    Failed(String),
}

/// Reads JSON from a URL within a time limit. Tests supply their own.
pub type Fetcher =
    Arc<dyn Fn(String, Duration) -> BoxFuture<'static, Result<Value, FetchError>> + Send + Sync>;

pub fn system_clock() -> Clock {
    Arc::new(|| Utc::now().timestamp_millis())
}

pub fn http_fetcher() -> Fetcher {
    let client = reqwest::Client::new();
    Arc::new(move |url, limit| {
        let request = client
            .get(url)
            .header("accept", "application/json")
            .timeout(limit);
        async move {
            let failed = |e: reqwest::Error| {
                FetchError::Failed(if e.is_timeout() {
                    "The operation was aborted due to timeout".into()
                } else {
                    "fetch failed".into()
                })
            };
            let response = request.send().await.map_err(failed)?;
            if !response.status().is_success() {
                return Err(FetchError::Status(response.status().as_u16()));
            }
            response.json().await.map_err(failed)
        }
        .boxed()
    })
}

/// A failure the caller may show as it is.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{message}")]
pub struct FeedError {
    pub status: u16,
    pub message: String,
}

impl FeedError {
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
}

pub struct FeedsOptions {
    pub data_dir: PathBuf,
    pub fetcher: Fetcher,
    pub now: Clock,
    /// Set when Redis is configured, so all instances share one copy of each feed.
    pub shared: Option<(RedisLink, Arc<AppMetrics>)>,
}

pub struct FeedsService {
    pub(crate) fetcher: Fetcher,
    pub(crate) redis: Option<RedisLink>,
    data_dir: PathBuf,
    trending: CachedSource,
    football: CachedSource,
    research: research::PlayerResearch,
}

impl FeedsService {
    pub fn new(data_dir: PathBuf) -> Result<Self, FeedError> {
        Ok(Self::with_options(FeedsOptions {
            data_dir,
            fetcher: http_fetcher(),
            now: system_clock(),
            shared: None,
        }))
    }

    pub fn with_options(options: FeedsOptions) -> Self {
        Self {
            fetcher: options.fetcher.clone(),
            redis: options.shared.as_ref().map(|(link, _)| link.clone()),
            trending: trending::source(&options),
            football: football::source(&options),
            research: research::PlayerResearch::new(&options),
            data_dir: options.data_dir,
        }
    }

    /// Sleeper's most added and dropped players. A failed refresh serves the last list as `stale`.
    pub async fn get_trending(&self) -> Result<Value, FeedError> {
        let found = self.trending.get().await;
        let Some(data) = found.data else {
            return Err(FeedError::new(503, found.error.unwrap_or_default()));
        };
        let mut out = (*data).clone();
        out["stale"] = json!(found.error.is_some());
        Ok(out)
    }

    pub async fn get_football_feed(&self) -> Result<Value, FeedError> {
        football::get(&self.football).await
    }

    pub async fn get_player_research(
        &self,
        player_id: &str,
        season: i32,
        week: i32,
        catalog: &[CatalogPlayerRow],
    ) -> Result<Value, FeedError> {
        self.research
            .get(player_id, season, week, catalog, Some(&self.football))
            .await
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }
}

fn shared_copy(options: &FeedsOptions, name: String) -> Option<SharedCopy> {
    options.shared.clone().map(|(redis, metrics)| SharedCopy {
        redis,
        metrics,
        name,
    })
}

// ---- JavaScript value rules used by the feeds ----

/// `value` as JSON: whole numbers without a fraction, `null` when not finite.
pub(crate) fn num(value: f64) -> Value {
    if value.fract() == 0.0 && value.abs() < 9e15 {
        json!(value as i64)
    } else {
        json!(value)
    }
}

/// `Number.isFinite(value) ? value : null`
pub(crate) fn finite(value: &Value) -> Value {
    if value.is_number() {
        value.clone()
    } else {
        Value::Null
    }
}

/// `value || null`
pub(crate) fn or_null(value: &Value) -> Value {
    if js::truthy(value) {
        value.clone()
    } else {
        Value::Null
    }
}

/// `a || b`
pub(crate) fn either<'a>(a: &'a Value, b: &'a Value) -> &'a Value {
    if js::truthy(a) {
        a
    } else {
        b
    }
}

pub(crate) fn iso_ms(at: i64) -> Option<String> {
    DateTime::from_timestamp_millis(at).map(|t| t.to_rfc3339_opts(SecondsFormat::Millis, true))
}

/// A date in any accepted form as an ISO string, or `null`.
pub(crate) fn iso(value: &Value) -> Value {
    let at = match value {
        Value::Number(n) => n.as_f64().map(|n| n as i64),
        Value::String(text) => core_js::parse_date(text),
        Value::Null | Value::Bool(_) | Value::Array(_) | Value::Object(_) => None,
    };
    at.and_then(iso_ms).map_or(Value::Null, Value::String)
}

/// One name per NFL team across providers.
pub(crate) fn team(value: &Value) -> Value {
    match value.as_str() {
        Some("WSH") => json!("WAS"),
        Some("JAC") => json!("JAX"),
        Some("LA") => json!("LAR"),
        Some(_) | None => value.clone(),
    }
}

pub(crate) fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

/// An object without the fields the provider did not send.
pub(crate) fn object<const N: usize>(fields: [(&str, Option<Value>); N]) -> Value {
    Value::Object(
        fields
            .into_iter()
            .filter_map(|(key, value)| Some((key.to_string(), value?)))
            .collect::<Map<_, _>>(),
    )
}

#[cfg(test)]
pub(crate) mod testing {
    use super::*;
    use std::sync::Mutex;

    /// A fetcher that answers from a function and records every URL.
    pub fn stub(
        answer: impl Fn(&str) -> Result<Value, FetchError> + Send + Sync + 'static,
    ) -> (Fetcher, Arc<Mutex<Vec<String>>>) {
        let calls = Arc::new(Mutex::new(Vec::new()));
        let seen = calls.clone();
        let fetcher: Fetcher = Arc::new(move |url, _| {
            let result = answer(&url);
            seen.lock().unwrap().push(url);
            async move { result }.boxed()
        });
        (fetcher, calls)
    }

    pub fn offline() -> FetchError {
        FetchError::Failed("offline".into())
    }
}
