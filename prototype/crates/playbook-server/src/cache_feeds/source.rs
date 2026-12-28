//! One cached upstream resource with an explicit lifecycle.
//!
//! ```text
//! empty ─get─▶ loading ─ok─▶ fresh ─ttl─▶ refreshing ─ok─▶ fresh
//!                 │                           │
//!                 └─error─▶ failed            └─error─▶ stale (keeps the last data)
//! ```
//!
//! `failed` has no data, so the next `get` retries at once. `fresh` and `stale` are served from
//! memory until the TTL (chosen from the data itself) runs out. Concurrent callers share one
//! request, which finishes even when the caller that started it goes away.

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use futures_util::future::{BoxFuture, Shared};
use futures_util::FutureExt;
use playbook_core::state_machines::{CachedSourceEvent, CachedSourcePhase, TransitionError};
use serde_json::{json, Value};
use tokio::sync::oneshot;
use tokio::time::{sleep, Instant};
use uuid::Uuid;

use super::Clock;
use crate::metrics_log::AppMetrics;
use crate::redis_link::RedisLink;

/// Claim and read together so a completed refresh cannot race a new owner.
const CLAIM: &str = "
 local value=redis.call('get',KEYS[1])
 if value then return value end
 if redis.call('set',KEYS[2],ARGV[1],'NX','PX',30000) then return 1 end
 return 0";
const FINISH: &str = "
 if redis.call('get',KEYS[2])==ARGV[1] then
  if ARGV[2] then redis.call('set',KEYS[1],ARGV[2],'PX',ARGV[3]) end
  redis.call('del',KEYS[2])
 end";
const LOCK_WAIT: Duration = Duration::from_secs(30);

pub type Load = Arc<dyn Fn() -> BoxFuture<'static, Result<Value, String>> + Send + Sync>;
pub type Ttl = Arc<dyn Fn(&Value) -> i64 + Send + Sync>;
type Flight = Shared<oneshot::Receiver<Snapshot>>;

/// What a caller sees.
#[derive(Debug, Clone)]
pub struct Snapshot {
    pub status: CachedSourcePhase,
    pub data: Option<Arc<Value>>,
    pub error: Option<String>,
    pub attempted_at: i64,
}

enum State {
    Empty,
    Loading(Flight),
    Fresh(Arc<Value>),
    Refreshing(Arc<Value>, Flight),
    Stale(Arc<Value>, String),
    Failed(String),
}

enum Change {
    Begin(Flight),
    Loaded(Value),
    LoadFailed(String),
}

impl State {
    fn phase(&self) -> CachedSourcePhase {
        match self {
            Self::Empty => CachedSourcePhase::Empty,
            Self::Loading(_) => CachedSourcePhase::Loading,
            Self::Fresh(_) => CachedSourcePhase::Fresh,
            Self::Refreshing(..) => CachedSourcePhase::Refreshing,
            Self::Stale(..) => CachedSourcePhase::Stale,
            Self::Failed(_) => CachedSourcePhase::Failed,
        }
    }

    fn data(&self) -> Option<&Arc<Value>> {
        match self {
            Self::Fresh(data) | Self::Refreshing(data, _) | Self::Stale(data, _) => Some(data),
            Self::Empty | Self::Loading(_) | Self::Failed(_) => None,
        }
    }

    fn error(&self) -> Option<&String> {
        match self {
            Self::Stale(_, error) | Self::Failed(error) => Some(error),
            Self::Empty | Self::Loading(_) | Self::Fresh(_) | Self::Refreshing(..) => None,
        }
    }

    /// The only way a source changes state; `CachedSourcePhase` decides which moves are legal.
    fn apply(&mut self, change: Change) -> Result<(), TransitionError> {
        let last = self.data().cloned();
        let event = match (&change, &last) {
            (Change::Begin(_), None) => CachedSourceEvent::BeginLoad,
            (Change::Begin(_), Some(_)) => CachedSourceEvent::BeginRefresh,
            (Change::Loaded(_), _) => CachedSourceEvent::LoadOk,
            (Change::LoadFailed(_), _) => CachedSourceEvent::LoadErr,
        };
        self.phase().transition(event)?;
        *self = match (change, last) {
            (Change::Begin(flight), None) => Self::Loading(flight),
            (Change::Begin(flight), Some(data)) => Self::Refreshing(data, flight),
            (Change::Loaded(data), _) => Self::Fresh(Arc::new(data)),
            (Change::LoadFailed(error), None) => Self::Failed(error),
            (Change::LoadFailed(error), Some(data)) => Self::Stale(data, error),
        };
        Ok(())
    }
}

struct Inner {
    state: State,
    attempted_at: i64,
}

impl Inner {
    fn snapshot(&self) -> Snapshot {
        Snapshot {
            status: self.state.phase(),
            data: self.state.data().cloned(),
            error: self.state.error().cloned(),
            attempted_at: self.attempted_at,
        }
    }
}

/// The Redis copy that all instances share.
pub struct SharedCopy {
    pub redis: RedisLink,
    pub metrics: Arc<AppMetrics>,
    pub name: String,
}

struct Source {
    inner: Mutex<Inner>,
    load: Load,
    ttl: Ttl,
    now: Clock,
    shared: Option<SharedCopy>,
}

#[derive(Clone)]
pub struct CachedSource(Arc<Source>);

impl CachedSource {
    pub fn new(load: Load, ttl: Ttl, now: Clock, shared: Option<SharedCopy>) -> Self {
        let inner = Mutex::new(Inner { state: State::Empty, attempted_at: 0 });
        Self(Arc::new(Source { inner, load, ttl, now, shared }))
    }

    pub fn peek(&self) -> Snapshot {
        self.0.lock().snapshot()
    }

    pub async fn get(&self) -> Snapshot {
        let flight = {
            let mut inner = self.0.lock();
            let now = (self.0.now)();
            match &inner.state {
                State::Loading(flight) | State::Refreshing(_, flight) => flight.clone(),
                State::Fresh(data) | State::Stale(data, _)
                    if now - inner.attempted_at < (self.0.ttl)(data) =>
                {
                    return inner.snapshot();
                }
                State::Empty | State::Failed(_) | State::Fresh(_) | State::Stale(..) => {
                    let (done, flight) = oneshot::channel();
                    let flight = flight.shared();
                    inner.attempted_at = now;
                    inner
                        .state
                        .apply(Change::Begin(flight.clone()))
                        .expect("a source at rest can start loading");
                    let source = self.0.clone();
                    tokio::spawn(async move {
                        // Nobody may be waiting any more; the result is stored either way.
                        let _ = done.send(source.refresh().await);
                    });
                    flight
                }
            }
        };
        flight.await.expect("the refresh task always reports")
    }
}

impl Source {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    async fn refresh(self: Arc<Self>) -> Snapshot {
        let worker = self.clone();
        let result = tokio::spawn(async move { worker.fetch().await })
            .await
            .unwrap_or_else(|_| Err("Source loader stopped unexpectedly".into()));
        let mut inner = self.lock();
        let change = match result {
            Ok((data, at)) => {
                inner.attempted_at = at.unwrap_or(inner.attempted_at);
                Change::Loaded(data)
            }
            Err(error) => Change::LoadFailed(error),
        };
        inner.state.apply(change).expect("only a loading source finishes a load");
        inner.snapshot()
    }

    /// The data, and when it was fetched if it came through Redis.
    async fn fetch(&self) -> Result<(Value, Option<i64>), String> {
        match &self.shared {
            Some(shared) if shared.redis.ok() => {
                self.fetch_shared(shared).await.map(|(data, at)| (data, Some(at)))
            }
            Some(_) | None => Ok(((self.load)().await?, None)),
        }
    }

    async fn fetch_shared(&self, shared: &SharedCopy) -> Result<(Value, i64), String> {
        let key = format!("pb:source:{}", shared.name);
        let lock = format!("{key}:lock");
        let token = Uuid::new_v4().to_string();
        let cache = shared.name.split(':').next().unwrap_or_default();
        let until = Instant::now() + LOCK_WAIT;
        let mut delay = Duration::from_millis(40);
        loop {
            let mut claim = redis::cmd("EVAL");
            claim.arg(CLAIM).arg(2).arg(&key).arg(&lock).arg(&token);
            let found: Option<Value> = match shared.redis.run::<redis::Value>(&claim).await {
                Ok(redis::Value::Int(1)) => break,
                Ok(redis::Value::Int(_)) => None,
                Ok(value) => redis::from_redis_value::<String>(&value)
                    .ok()
                    .and_then(|text| serde_json::from_str(&text).ok()),
                // Redis gave no answer: load directly.
                Err(_) => return Ok(((self.load)().await?, (self.now)())),
            };
            if let Some(mut found) = found {
                shared.metrics.inc_cache(cache, "hit");
                let at = found["at"].as_i64().unwrap_or(0);
                return Ok((found["data"].take(), at));
            }
            if Instant::now() >= until {
                return Ok(((self.load)().await?, (self.now)()));
            }
            sleep(delay).await;
            delay = (delay * 2).min(Duration::from_millis(500));
        }

        shared.metrics.inc_cache(cache, "miss");
        let result = (self.load)().await.map(|data| (data, (self.now)()));
        let mut finish = redis::cmd("EVAL");
        finish.arg(FINISH).arg(2).arg(&key).arg(&lock).arg(&token);
        if let Ok((data, at)) = &result {
            finish.arg(json!({"data": data, "at": at}).to_string()).arg((self.ttl)(data));
        }
        // The lock runs out by itself when Redis cannot be told.
        let _ = shared.redis.run::<redis::Value>(&finish).await;
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicI64, Ordering::SeqCst};

    #[tokio::test]
    async fn moves_through_its_lifecycle_and_shares_one_request() {
        let time = Arc::new(AtomicI64::new(0));
        let calls = Arc::new(AtomicI64::new(0));
        let fail = Arc::new(AtomicBool::new(true));
        let (t, c, f) = (time.clone(), calls.clone(), fail.clone());
        let source = CachedSource::new(
            Arc::new(move || {
                let (n, fail) = (c.fetch_add(1, SeqCst) + 1, f.load(SeqCst));
                async move { if fail { Err("down".into()) } else { Ok(json!({"n": n})) } }.boxed()
            }),
            Arc::new(|_| 100),
            Arc::new(move || t.load(SeqCst)),
            None,
        );
        let n = |s: &Snapshot| s.data.as_ref().map(|d| d["n"].as_i64().unwrap());
        assert_eq!(source.peek().status, CachedSourcePhase::Empty);
        assert_eq!(source.get().await.status, CachedSourcePhase::Failed);
        assert_eq!(source.get().await.status, CachedSourcePhase::Failed);
        assert_eq!(calls.load(SeqCst), 2);

        fail.store(false, SeqCst);
        let (a, b) = tokio::join!(source.get(), source.get());
        assert_eq!(a.status, CachedSourcePhase::Fresh);
        assert_eq!((n(&b), calls.load(SeqCst)), (Some(3), 3));
        time.store(50, SeqCst);
        assert_eq!((n(&source.get().await), calls.load(SeqCst)), (Some(3), 3));

        time.store(100, SeqCst);
        fail.store(true, SeqCst);
        let mut pending = Box::pin(source.get());
        assert!(futures_util::poll!(&mut pending).is_pending());
        assert_eq!(source.peek().status, CachedSourcePhase::Refreshing);
        let stale = pending.await;
        assert_eq!((stale.status, n(&stale)), (CachedSourcePhase::Stale, Some(3)));
        assert_eq!(stale.error.as_deref(), Some("down"));
        time.store(150, SeqCst);
        assert_eq!(source.get().await.status, CachedSourcePhase::Stale);
        assert_eq!(calls.load(SeqCst), 4);
        time.store(200, SeqCst);
        fail.store(false, SeqCst);
        assert_eq!(source.get().await.status, CachedSourcePhase::Fresh);
    }

    #[tokio::test]
    async fn a_dropped_caller_does_not_stop_the_load() {
        let source = CachedSource::new(
            Arc::new(|| {
                async {
                    sleep(Duration::from_millis(20)).await;
                    Ok(json!(1))
                }
                .boxed()
            }),
            Arc::new(|_| 1000),
            Arc::new(|| 0),
            None,
        );
        let mut first = Box::pin(source.get());
        assert!(futures_util::poll!(&mut first).is_pending());
        drop(first);
        assert_eq!(source.get().await.status, CachedSourcePhase::Fresh);
    }
}
