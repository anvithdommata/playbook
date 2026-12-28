//! Background worker supervisor for draft autopicks, FAAB waiver settlement,
//! expired/idle session cleanup, and periodic NFL data refresh.
//!
//! Mirrors `prototype/backend/league-jobs.mjs` and `prototype/server.mjs` tick/refresh loops,
//! using explicit `WorkerHealth`, `JobAttemptState`, and `ServerLifecycle` state machines.

use crate::redis_link::RedisLink;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex, RwLock};
use std::time::Duration;

use chrono::Utc;
pub use playbook_core::state_machines::{
    JobAttemptEvent, JobAttemptState, ServerEvent, ServerLifecycle, WorkerHealth, WorkerHealthEvent,
};
use tokio::sync::{watch, Mutex as AsyncMutex, Semaphore};
use tokio::task::JoinHandle;

use crate::config::ServerConfig;
use crate::league_service::{ApiErr, DueJob, LeagueService};
use crate::metrics_log::AppMetrics;

const RETRY_DELAYS_MS: [u64; 3] = [1_000, 5_000, 15_000];
const BUSY_DELAY_MS: i64 = 5_000;
const FAILED_COOLDOWN_MS: i64 = 600_000;
const SESSION_CLEANUP_INTERVAL_MS: i64 = 60_000;
const WORKER_HEALTH_STALE_MS: i64 = 30_000;
const NFL_REFRESH_POLL_SECS: u64 = 60;

#[derive(Debug, Clone)]
struct JobBackoffEntry {
    deadline: i64,
    attempts: u8,
    retry_after_ms: i64,
    state: JobAttemptState,
}

/// Supervises due league jobs (`autopick` and `waiver`), session cleanup, and NFL data refreshes.
pub struct WorkerSupervisor {
    service: Arc<LeagueService>,
    metrics: Arc<AppMetrics>,
    config: Arc<ServerConfig>,
    autopick_sem: Arc<Semaphore>,
    waiver_sem: Arc<Semaphore>,
    tick_lock: AsyncMutex<()>,
    health: RwLock<WorkerHealth>,
    lifecycle: RwLock<ServerLifecycle>,
    backoff: Arc<StdMutex<HashMap<String, JobBackoffEntry>>>,
    next_session_purge_ms: AtomicI64,
}

impl WorkerSupervisor {
    pub fn new(
        service: Arc<LeagueService>,
        metrics: Arc<AppMetrics>,
        config: Arc<ServerConfig>,
    ) -> Self {
        let concurrency = config.worker_concurrency.max(1);
        let autopick_sem = Arc::new(Semaphore::new(1));
        let waiver_sem = if concurrency == 1 {
            autopick_sem.clone()
        } else {
            Arc::new(Semaphore::new(concurrency - 1))
        };
        Self {
            service,
            metrics,
            config,
            autopick_sem,
            waiver_sem,
            tick_lock: AsyncMutex::new(()),
            health: RwLock::new(WorkerHealth::Starting),
            lifecycle: RwLock::new(ServerLifecycle::Running),
            backoff: Arc::new(StdMutex::new(HashMap::new())),
            next_session_purge_ms: AtomicI64::new(0),
        }
    }

    pub fn health(&self) -> WorkerHealth {
        *self.health.read().unwrap_or_else(|e| e.into_inner())
    }

    pub fn lifecycle(&self) -> ServerLifecycle {
        *self.lifecycle.read().unwrap_or_else(|e| e.into_inner())
    }

    pub fn last_tick_at(&self) -> Option<i64> {
        match self.health() {
            WorkerHealth::Starting => None,
            WorkerHealth::Healthy { last_tick_at } => Some(last_tick_at),
            WorkerHealth::Degraded { last_tick_at } => last_tick_at,
        }
    }

    pub fn is_healthy(&self, now_ms: i64) -> bool {
        match self.health() {
            WorkerHealth::Healthy { last_tick_at } => {
                now_ms - last_tick_at <= WORKER_HEALTH_STALE_MS
            }
            _ => false,
        }
    }

    /// Clears backoff state for a specific `(kind, league)` pair when a user action mutates it.
    pub fn clear_backoff(&self, kind: &str, league_id: &str) {
        let key = format!("{kind}:{league_id}");
        self.backoff
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&key);
    }

    /// Runs a single worker tick:
    /// 1. Purges expired/idle sessions at most once every 60s.
    /// 2. Refreshes the in-memory `CatalogIndex` (throttled to 1s).
    /// 3. Queries `find_due(now)` and dispatches `autopick` and `waiver` jobs through
    ///    separate concurrency semaphores with per-job backoff and `worker.failure` auditing.
    /// 4. Updates `WorkerHealth` (`Healthy` / `Degraded`).
    pub async fn tick_once(&self) -> Result<(), ApiErr> {
        let _guard = self.tick_lock.lock().await;
        if self.lifecycle() != ServerLifecycle::Running {
            return Ok(());
        }

        let now = Utc::now().timestamp_millis();
        let res = self.run_tick_inner(now).await;
        let finished_at = Utc::now().timestamp_millis();

        let mut h = self.health.write().unwrap_or_else(|e| e.into_inner());
        let event = match &res {
            Ok(()) => WorkerHealthEvent::TickSucceeded { at_ms: finished_at },
            Err(_) => WorkerHealthEvent::TickFailed,
        };
        *h = h
            .transition(event)
            .expect("all worker health states accept tick results");
        res
    }

    async fn run_tick_inner(&self, now: i64) -> Result<(), ApiErr> {
        // 1. Periodic 60s session cleanup
        let next_purge = self.next_session_purge_ms.load(Ordering::Relaxed);
        if now >= next_purge {
            let _ = self.service.purge_expired_sessions(now).await?;
            self.next_session_purge_ms
                .store(now + SESSION_CLEANUP_INTERVAL_MS, Ordering::Relaxed);
        }

        // 2. Refresh player catalog cache
        self.service.catalog().refresh(false).await?;

        // 3. Find due jobs
        let due = self.service.find_due(now).await?;
        self.prune_expired_backoffs(now, &due);

        let mut autopick_jobs = Vec::new();
        let mut waiver_jobs = Vec::new();
        for job in due {
            if self.is_in_backoff(&job, now) {
                continue;
            }
            if job.kind == "autopick" {
                autopick_jobs.push(job);
            } else if job.kind == "waiver" {
                waiver_jobs.push(job);
            }
        }

        self.metrics
            .set_jobs_waiting("autopick", "waiting", autopick_jobs.len() as i64);
        self.metrics
            .set_jobs_waiting("waiver", "waiting", waiver_jobs.len() as i64);

        let mut handles = Vec::with_capacity(autopick_jobs.len() + waiver_jobs.len());

        for job in autopick_jobs {
            handles.push(self.dispatch_job(job, Arc::clone(&self.autopick_sem)));
        }
        for job in waiver_jobs {
            handles.push(self.dispatch_job(job, Arc::clone(&self.waiver_sem)));
        }

        for h in handles {
            h.await
                .map_err(|_| ApiErr::internal("Worker task failed"))?;
        }

        Ok(())
    }

    fn dispatch_job(&self, job: DueJob, sem: Arc<Semaphore>) -> JoinHandle<()> {
        let service = Arc::clone(&self.service);
        let metrics = Arc::clone(&self.metrics);
        let backoff = Arc::clone(&self.backoff);
        tokio::spawn(async move {
            let _ = run_job_with_backoff(&service, &metrics, &backoff, sem, &job).await;
        })
    }

    /// Executes a single due job directly with full `JobAttemptState` tracking and per-job backoff.
    pub async fn execute_job_with_backoff(&self, job: &DueJob) -> JobAttemptState {
        let sem = if job.kind == "autopick" {
            Arc::clone(&self.autopick_sem)
        } else {
            Arc::clone(&self.waiver_sem)
        };
        run_job_with_backoff(&self.service, &self.metrics, &self.backoff, sem, job).await
    }

    fn prune_expired_backoffs(&self, now: i64, due: &[DueJob]) {
        let mut map = self.backoff.lock().unwrap_or_else(|e| e.into_inner());
        // Preserve attempt counts across retry deadlines, but discard superseded jobs.
        let current: HashMap<_, _> = due
            .iter()
            .map(|j| (format!("{}:{}", j.kind, j.league), j.deadline))
            .collect();
        map.retain(|key, entry| {
            current.get(key) == Some(&entry.deadline)
                && (entry.retry_after_ms > now || entry.state != JobAttemptState::Failed)
        });
    }

    fn is_in_backoff(&self, job: &DueJob, now: i64) -> bool {
        let key = format!("{}:{}", job.kind, job.league);
        let map = self.backoff.lock().unwrap_or_else(|e| e.into_inner());
        map.get(&key)
            .is_some_and(|e| e.deadline == job.deadline && e.retry_after_ms > now)
    }

    /// Spawns the 1s worker tick loop (which includes 60s session cleanup) and,
    /// when `config.auto_stats` is true, the periodic NFL data refresh loop (throttled to 15m).
    /// Both loops respect `shutdown_rx` and transition `ServerLifecycle` cleanly.
    pub fn spawn_loops(
        self: &Arc<Self>,
        shutdown_rx: watch::Receiver<bool>,
    ) -> Vec<JoinHandle<()>> {
        let mut handles = Vec::new();
        let remaining = Arc::new(AtomicUsize::new(if self.config.auto_stats { 2 } else { 1 }));

        // 1-second worker tick loop
        {
            let sup = Arc::clone(self);
            let mut rx = shutdown_rx.clone();
            let remaining = remaining.clone();
            handles.push(tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(1));
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                loop {
                    tokio::select! {
                        changed = rx.changed() => {
                            if changed.is_err() || *rx.borrow() {
                                sup.mark_stopping();
                                break;
                            }
                        }
                        _ = ticker.tick() => {
                            if *rx.borrow() {
                                sup.mark_stopping();
                                break;
                            }
                            if let Err(err) = sup.tick_once().await {
                                tracing::warn!(code = %err.code, error = %err.message, "worker.tick_failed");
                            }
                        }
                    }
                }
                if remaining.fetch_sub(1, Ordering::AcqRel) == 1 { sup.mark_closed(); }
            }));
        }

        // Periodic NFL data refresh loop (polled every 60s, throttled to 15m inside refresh_nfl_data)
        if self.config.auto_stats {
            let sup = Arc::clone(self);
            let mut rx = shutdown_rx;
            handles.push(tokio::spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(NFL_REFRESH_POLL_SECS));
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                loop {
                    tokio::select! {
                        changed = rx.changed() => {
                            if changed.is_err() || *rx.borrow() {
                                break;
                            }
                        }
                        _ = ticker.tick() => {
                            if *rx.borrow() {
                                break;
                            }
                            if let Err(err) = sup.service.refresh_nfl_data().await {
                                tracing::warn!(code = %err.code, error = %err.message, "worker.refresh_failed");
                            }
                        }
                    }
                }
                sup.mark_stopping();
                if remaining.fetch_sub(1, Ordering::AcqRel) == 1 { sup.mark_closed(); }
            }));
        }

        handles
    }

    fn mark_stopping(&self) {
        let mut lc = self.lifecycle.write().unwrap_or_else(|e| e.into_inner());
        if *lc == ServerLifecycle::Running {
            if let Ok(next) = lc.transition(ServerEvent::Stop) {
                *lc = next;
            }
        }
    }

    fn mark_closed(&self) {
        let mut lc = self.lifecycle.write().unwrap_or_else(|e| e.into_inner());
        if *lc == ServerLifecycle::Draining {
            if let Ok(next) = lc.transition(ServerEvent::Close) {
                *lc = next;
            }
        }
    }
}

// The due rows are the durable queue. Redis only coordinates claims and delays across
// workers. A dead worker loses its lease, and the database verifies the deadline again
// under the league lock before changing anything, including during a Redis outage.
struct JobLease<'a> {
    link: &'a RedisLink,
    key: String,
    token: String,
}

enum Dispatch<'a> {
    Local,
    Taken,
    Claimed(JobLease<'a>, u8),
}

impl<'a> JobLease<'a> {
    async fn claim(link: Option<&'a RedisLink>, job: &DueJob) -> Dispatch<'a> {
        let Some(link) = link.filter(|r| r.ok()) else {
            return Dispatch::Local;
        };
        let id = Sha256::digest(format!("{}:{}:{}", job.kind, job.league, job.deadline).as_bytes());
        let key = format!("pb:job:{{{}}}", hex::encode(id));
        let token = uuid::Uuid::new_v4().to_string();
        let mut cmd = redis::cmd("EVAL");
        cmd.arg(
            r#"
            if not redis.call('SET',KEYS[1],ARGV[1],'NX','PX',30000) then return -1 end
            return tonumber(redis.call('GET',KEYS[2]) or '0')
        "#,
        )
        .arg(2)
        .arg(&key)
        .arg(format!("{key}:attempts"))
        .arg(&token);
        match link.run::<i64>(&cmd).await {
            Ok(-1) => Dispatch::Taken,
            Ok(attempts) => {
                Dispatch::Claimed(Self { link, key, token }, attempts.clamp(0, 3) as u8)
            }
            Err(_) => Dispatch::Local,
        }
    }

    async fn finish(self, state: JobAttemptState) {
        let (delay, attempts) = match state {
            JobAttemptState::RetryBackoff { attempt, delay_ms } => (delay_ms, i64::from(attempt)),
            JobAttemptState::DelayedBusy => (BUSY_DELAY_MS as u64, -1),
            JobAttemptState::Failed => (FAILED_COOLDOWN_MS as u64, 0),
            _ => (0, 0),
        };
        let mut cmd = redis::cmd("EVAL");
        cmd.arg(
            r#"
            if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end
            if tonumber(ARGV[2]) == 0 then redis.call('DEL',KEYS[1])
            else redis.call('PEXPIRE',KEYS[1],ARGV[2]) end
            if tonumber(ARGV[3]) == 0 then redis.call('DEL',KEYS[2])
            elseif tonumber(ARGV[3]) > 0 then redis.call('SET',KEYS[2],ARGV[3],'PX',600000) end
            return 1
        "#,
        )
        .arg(2)
        .arg(&self.key)
        .arg(format!("{}:attempts", self.key))
        .arg(self.token)
        .arg(delay)
        .arg(attempts);
        let _ = self.link.run::<i64>(&cmd).await;
    }
}

async fn run_job_with_backoff(
    service: &Arc<LeagueService>,
    metrics: &Arc<AppMetrics>,
    backoff: &Arc<StdMutex<HashMap<String, JobBackoffEntry>>>,
    sem: Arc<Semaphore>,
    job: &DueJob,
) -> JobAttemptState {
    let Ok(_permit) = sem.acquire_owned().await else {
        return JobAttemptState::Failed;
    };

    let key = format!("{}:{}", job.kind, job.league);
    let (prev_attempts, previous) = {
        let map = backoff.lock().unwrap_or_else(|e| e.into_inner());
        match map.get(&key).filter(|e| e.deadline == job.deadline) {
            Some(e) if e.retry_after_ms > Utc::now().timestamp_millis() => return e.state,
            Some(e) if e.state != JobAttemptState::Failed => (e.attempts, e.state),
            _ => (0, JobAttemptState::Pending),
        }
    };

    let (lease, prev_attempts) = match JobLease::claim(service.feeds().redis.as_ref(), job).await {
        Dispatch::Taken => return JobAttemptState::Pending,
        Dispatch::Local => (None, prev_attempts),
        Dispatch::Claimed(lease, attempts) => (Some(lease), attempts),
    };
    let running = previous
        .transition(JobAttemptEvent::Start)
        .unwrap_or(JobAttemptState::Running);

    let started = std::time::Instant::now();
    let result = match &job.request_id {
        Some(id) => {
            crate::logging::REQUEST_ID
                .scope(id.clone(), service.run_due_job(job))
                .await
        }
        None => service.run_due_job(job).await,
    };
    let lag = (Utc::now().timestamp_millis() - job.deadline).max(0);
    metrics.observe_job(
        &job.kind,
        started.elapsed(),
        matches!(result, Ok(true)).then(|| Duration::from_millis(lag as u64)),
    );
    let outcome = match result {
        Ok(true) => {
            backoff
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&key);
            metrics.inc_job_finished(&job.kind, "success");
            running
                .transition(JobAttemptEvent::Succeed)
                .unwrap_or(JobAttemptState::Succeeded)
        }
        Ok(false) => {
            backoff
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&key);
            metrics.inc_job_finished(&job.kind, "stale");
            running
                .transition(JobAttemptEvent::MarkStale)
                .unwrap_or(JobAttemptState::Stale)
        }
        Err(err) => {
            metrics.inc_job_finished(&job.kind, "error");
            let now = Utc::now().timestamp_millis();
            if err.status == 503 {
                tracing::warn!(kind = %job.kind, league = %job.league, "job.unavailable");
                let next_state = running
                    .transition(JobAttemptEvent::Busy)
                    .unwrap_or(JobAttemptState::DelayedBusy);
                backoff.lock().unwrap_or_else(|e| e.into_inner()).insert(
                    key,
                    JobBackoffEntry {
                        deadline: job.deadline,
                        attempts: prev_attempts,
                        retry_after_ms: now + BUSY_DELAY_MS,
                        state: next_state,
                    },
                );
                next_state
            } else {
                let next_attempt = prev_attempts.saturating_add(1);
                // The local JS tick audits immediately. Queued mode retries before auditing.
                if let Some(&delay_ms) = RETRY_DELAYS_MS
                    .get((next_attempt - 1) as usize)
                    .filter(|_| lease.is_some())
                {
                    tracing::warn!(
                        kind = %job.kind,
                        league = %job.league,
                        attempt = next_attempt,
                        delay_ms,
                        error = %err.message,
                        "job.retry"
                    );
                    let next_state = running
                        .transition(JobAttemptEvent::ScheduleRetry {
                            attempt: next_attempt,
                            delay_ms,
                        })
                        .unwrap_or(JobAttemptState::RetryBackoff {
                            attempt: next_attempt,
                            delay_ms,
                        });
                    backoff.lock().unwrap_or_else(|e| e.into_inner()).insert(
                        key,
                        JobBackoffEntry {
                            deadline: job.deadline,
                            attempts: next_attempt,
                            retry_after_ms: now + (delay_ms as i64),
                            state: next_state,
                        },
                    );
                    next_state
                } else {
                    tracing::error!(
                        kind = %job.kind,
                        league = %job.league,
                        code = %err.code,
                        error = %err.message,
                        "job.failed"
                    );
                    let next_state = running
                        .transition(JobAttemptEvent::Fail)
                        .unwrap_or(JobAttemptState::Failed);
                    backoff.lock().unwrap_or_else(|e| e.into_inner()).insert(
                        key,
                        JobBackoffEntry {
                            deadline: job.deadline,
                            attempts: next_attempt,
                            retry_after_ms: now + FAILED_COOLDOWN_MS,
                            state: next_state,
                        },
                    );
                    service
                        .record_worker_failure(&job.league, &job.kind, &err.code)
                        .await;
                    next_state
                }
            }
        }
    };
    if let Some(lease) = lease {
        lease.finish(outcome).await;
    }
    outcome
}
