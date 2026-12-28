use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::sync::atomic::{AtomicI64, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use axum::extract::State;
use axum::http::{header, StatusCode};
use axum::response::IntoResponse;
use axum::routing::get;
use axum::Router;
use uuid::Uuid;

/// Extracts a valid 32-lowercase-hex `X-Request-ID` when `trust_proxy` is enabled;
/// otherwise generates a fresh 32-hex UUIDv4 string.
pub fn extract_or_generate_request_id(header: Option<&str>, trust_proxy: bool) -> String {
    if trust_proxy {
        if let Some(id) = header {
            if is_valid_request_id(id) {
                return id.to_string();
            }
        }
    }
    Uuid::new_v4().simple().to_string()
}

pub fn is_valid_request_id(id: &str) -> bool {
    id.len() == 32 && id.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Explicit state machine for service availability flap collapsing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AvailabilityFlapState {
    Healthy,
    OutageCooldown {
        until_ms: i64,
    },
    FlappingPending {
        target_up: bool,
        changes: u64,
        until_ms: i64,
        last_error: Option<String>,
    },
}

/// Event emitted when `AvailabilityFlapTracker` reports an outage or recovery.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AvailabilityEvent {
    pub service: String,
    pub event_name: String,
    pub up: bool,
    pub collapsed_changes: u64,
    pub error: Option<String>,
}

/// Collapses rapid up/down transitions within a cooldown window into a single log event.
#[derive(Debug, Clone)]
pub struct AvailabilityFlapTracker {
    service: String,
    cooldown_ms: i64,
    state: AvailabilityFlapState,
    reported_up: bool,
}

impl AvailabilityFlapTracker {
    pub fn new(service: impl Into<String>, cooldown_ms: i64) -> Self {
        Self {
            service: service.into(),
            cooldown_ms: cooldown_ms.max(0),
            state: AvailabilityFlapState::Healthy,
            reported_up: true,
        }
    }

    pub fn state(&self) -> &AvailabilityFlapState {
        &self.state
    }

    /// Records a health observation. Reports the first outage or recovery immediately,
    /// and collapses rapid flaps during cooldown into `FlappingPending`.
    pub fn record(
        &mut self,
        up: bool,
        now_ms: i64,
        cause: Option<String>,
    ) -> Option<AvailabilityEvent> {
        match &mut self.state {
            AvailabilityFlapState::Healthy => {
                if up {
                    return None;
                }
                self.reported_up = false;
                self.state = AvailabilityFlapState::OutageCooldown {
                    until_ms: now_ms + self.cooldown_ms,
                };
                Some(self.make_event(false, 0, cause))
            }
            AvailabilityFlapState::OutageCooldown { until_ms } => {
                if up == self.reported_up {
                    return None;
                }
                if up || now_ms >= *until_ms {
                    self.reported_up = up;
                    self.state = if up {
                        AvailabilityFlapState::Healthy
                    } else {
                        AvailabilityFlapState::OutageCooldown {
                            until_ms: now_ms + self.cooldown_ms,
                        }
                    };
                    Some(self.make_event(up, 0, if up { None } else { cause }))
                } else {
                    let until = *until_ms;
                    self.state = AvailabilityFlapState::FlappingPending {
                        target_up: up,
                        changes: 1,
                        until_ms: until,
                        last_error: cause,
                    };
                    None
                }
            }
            AvailabilityFlapState::FlappingPending {
                target_up,
                changes,
                last_error,
                ..
            } => {
                if up == *target_up {
                    return None;
                }
                *target_up = up;
                *changes += 1;
                if cause.is_some() {
                    *last_error = cause;
                }
                None
            }
        }
    }

    /// Flushes any pending flapping summary whose cooldown deadline has elapsed.
    pub fn flush(&mut self, now_ms: i64) -> Option<AvailabilityEvent> {
        let pending = match &self.state {
            AvailabilityFlapState::FlappingPending {
                target_up,
                changes,
                until_ms,
                last_error,
            } if now_ms >= *until_ms => Some((*target_up, *changes, last_error.clone())),
            _ => None,
        }?;

        let (up, changes, err) = pending;
        self.reported_up = up;
        self.state = if up {
            AvailabilityFlapState::Healthy
        } else {
            AvailabilityFlapState::OutageCooldown {
                until_ms: now_ms + self.cooldown_ms,
            }
        };
        Some(self.make_event(up, changes, if up { None } else { err }))
    }

    fn make_event(&self, up: bool, collapsed_changes: u64, error: Option<String>) -> AvailabilityEvent {
        AvailabilityEvent {
            service: self.service.clone(),
            event_name: format!(
                "{}.{}",
                self.service,
                if up { "recovered" } else { "unavailable" }
            ),
            up,
            collapsed_changes,
            error,
        }
    }
}

/// Normalizes dynamic path segments so Prometheus labels stay low-cardinality.
pub fn normalize_route_for_metrics(route: &str) -> String {
    if route.starts_with("/api/leagues/") && route != "/api/leagues/join" {
        if let Some(last) = route.rsplit('/').next() {
            return format!("/api/leagues/:id/{last}");
        }
    } else if route.starts_with("/api/players/") {
        return "/api/players/:id/research".to_string();
    } else if route.starts_with("/api/stats/") {
        return "/api/stats/:id".to_string();
    }
    route.to_string()
}

const SECONDS: [f64; 12] = [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1.0, 2.5, 5.0, 10.0];
const LAG_SECONDS: [f64; 15] = [
    0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1.0, 2.5, 5.0, 10.0, 20.0, 30.0, 60.0,
];

/// Label values in the order of the metric's label names.
type Labels = Vec<String>;

#[derive(Debug)]
struct Histogram {
    buckets: &'static [f64],
    series: Mutex<BTreeMap<Labels, HistogramSeries>>,
}

#[derive(Debug, Clone)]
struct HistogramSeries {
    /// Observations at or below each bucket bound.
    at_or_below: Vec<u64>,
    count: u64,
    sum: f64,
}

impl Histogram {
    fn new(buckets: &'static [f64]) -> Self {
        Self { buckets, series: Mutex::default() }
    }

    fn observe(&self, labels: Labels, seconds: f64) {
        let mut all = lock(&self.series);
        let series = all.entry(labels).or_insert_with(|| HistogramSeries {
            at_or_below: vec![0; self.buckets.len()],
            count: 0,
            sum: 0.0,
        });
        for (bound, total) in self.buckets.iter().zip(&mut series.at_or_below) {
            if seconds <= *bound {
                *total += 1;
            }
        }
        series.count += 1;
        series.sum += seconds;
    }

    fn render(&self, out: &mut String, name: &str, help: &str, label_names: &[&str]) {
        header_lines(out, name, help, "histogram");
        for (labels, series) in lock(&self.series).iter() {
            let bounds = self.buckets.iter().map(f64::to_string).chain(["+Inf".to_string()]);
            let totals = series.at_or_below.iter().copied().chain([series.count]);
            for (bound, total) in bounds.zip(totals) {
                let mut names = vec!["le"];
                names.extend(label_names);
                let mut values = vec![bound];
                values.extend(labels.iter().cloned());
                let _ = writeln!(out, "playbook_{name}_bucket{} {total}", label_text(&names, &values));
            }
            let text = label_text(label_names, labels);
            let _ = writeln!(out, "playbook_{name}_sum{text} {}", series.sum);
            let _ = writeln!(out, "playbook_{name}_count{text} {}", series.count);
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn header_lines(out: &mut String, name: &str, help: &str, kind: &str) {
    let _ = writeln!(out, "# HELP playbook_{name} {help}\n# TYPE playbook_{name} {kind}");
}

fn label_text(names: &[&str], values: &[String]) -> String {
    if names.is_empty() {
        return String::new();
    }
    let pairs: Vec<String> = names
        .iter()
        .zip(values)
        .map(|(name, value)| format!("{name}=\"{}\"", escape_label(value)))
        .collect();
    format!("{{{}}}", pairs.join(","))
}

fn render_family<T: std::fmt::Display>(
    out: &mut String,
    (name, help, kind): (&str, &str, &str),
    label_names: &[&str],
    values: &Mutex<BTreeMap<Labels, T>>,
) {
    header_lines(out, name, help, kind);
    for (labels, value) in lock(values).iter() {
        let _ = writeln!(out, "playbook_{name}{} {value}", label_text(label_names, labels));
    }
}

/// Application metrics. Names, labels and buckets are a contract with the dashboards.
#[derive(Debug)]
pub struct AppMetrics {
    http_duration: Histogram,
    http_in_flight: AtomicI64,
    http_shed_total: AtomicU64,
    rate_limited: Mutex<BTreeMap<Labels, u64>>,
    cache_requests: Mutex<BTreeMap<Labels, u64>>,
    redis_up: AtomicI64,
    db_pool: Mutex<BTreeMap<Labels, i64>>,
    ws_connections: AtomicI64,
    ws_messages_in: AtomicU64,
    ws_messages_out: AtomicU64,
    pick_delivery: Histogram,
    jobs_total: Mutex<BTreeMap<Labels, u64>>,
    job_duration: Histogram,
    job_lag: Histogram,
    jobs_waiting: Mutex<BTreeMap<Labels, i64>>,
}

impl AppMetrics {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            http_duration: Histogram::new(&SECONDS),
            http_in_flight: AtomicI64::default(),
            http_shed_total: AtomicU64::default(),
            rate_limited: Mutex::default(),
            cache_requests: Mutex::default(),
            redis_up: AtomicI64::default(),
            db_pool: Mutex::default(),
            ws_connections: AtomicI64::default(),
            ws_messages_in: AtomicU64::default(),
            ws_messages_out: AtomicU64::default(),
            pick_delivery: Histogram::new(&SECONDS),
            jobs_total: Mutex::default(),
            job_duration: Histogram::new(&SECONDS),
            job_lag: Histogram::new(&LAG_SECONDS),
            jobs_waiting: Mutex::default(),
        })
    }

    pub fn inc_http_in_flight(&self) {
        self.http_in_flight.fetch_add(1, Ordering::Relaxed);
    }

    pub fn dec_http_in_flight(&self) {
        self.http_in_flight.fetch_sub(1, Ordering::Relaxed);
    }

    pub fn inc_http_shed(&self) {
        self.http_shed_total.fetch_add(1, Ordering::Relaxed);
    }

    pub fn observe_http_request(&self, method: &str, route: &str, status: u16, took: Duration) {
        let method = match method {
            "GET" | "POST" | "HEAD" | "OPTIONS" | "PUT" | "DELETE" | "PATCH" => method,
            _ => "other",
        };
        self.http_duration.observe(
            vec![normalize_route_for_metrics(route), method.into(), status.to_string()],
            took.as_secs_f64(),
        );
    }

    pub fn inc_rate_limited(&self, scope: &str) {
        *lock(&self.rate_limited).entry(vec![scope.into()]).or_insert(0) += 1;
    }

    pub fn inc_cache(&self, cache: &str, result: &str) {
        *lock(&self.cache_requests).entry(vec![cache.into(), result.into()]).or_insert(0) += 1;
    }

    pub fn set_redis_up(&self, up: bool) {
        self.redis_up.store(i64::from(up), Ordering::Relaxed);
    }

    pub fn set_db_pool_connections(&self, active: i64, idle: i64, waiting: i64, max: i64) {
        let mut pool = lock(&self.db_pool);
        for (state, count) in [("active", active), ("idle", idle), ("waiting", waiting), ("max", max)] {
            pool.insert(vec![state.into()], count);
        }
    }

    pub fn inc_ws_connections(&self) {
        self.ws_connections.fetch_add(1, Ordering::Relaxed);
    }

    pub fn dec_ws_connections(&self) {
        self.ws_connections.fetch_sub(1, Ordering::Relaxed);
    }

    pub fn inc_ws_message(&self, inbound: bool) {
        let counter = if inbound { &self.ws_messages_in } else { &self.ws_messages_out };
        counter.fetch_add(1, Ordering::Relaxed);
    }

    /// Time from a pick being saved to it being sent to one browser.
    pub fn observe_pick_delivery(&self, took: Duration) {
        self.pick_delivery.observe(vec![], took.as_secs_f64());
    }

    pub fn inc_job_finished(&self, kind: &str, result: &str) {
        *lock(&self.jobs_total).entry(vec![kind.into(), result.into()]).or_insert(0) += 1;
    }

    /// How long a job ran and, unless it failed, how long after its deadline it finished.
    pub fn observe_job(&self, kind: &str, took: Duration, lag: Option<Duration>) {
        self.job_duration.observe(vec![kind.into()], took.as_secs_f64());
        if let Some(lag) = lag {
            self.job_lag.observe(vec![kind.into()], lag.as_secs_f64());
        }
    }

    pub fn set_jobs_waiting(&self, kind: &str, state: &str, count: i64) {
        lock(&self.jobs_waiting).insert(vec![kind.into(), state.into()], count);
    }

    /// Renders all metrics in Prometheus text exposition format (version 0.0.4).
    pub fn render_prometheus(&self) -> String {
        let mut out = String::with_capacity(8192);
        self.http_duration.render(
            &mut out, "http_request_duration_seconds", "API time by route pattern",
            &["route", "method", "status"],
        );
        let single = |out: &mut String, name: &str, help: &str, kind: &str, value: i64| {
            header_lines(out, name, help, kind);
            let _ = writeln!(out, "playbook_{name} {value}");
        };
        single(&mut out, "http_in_flight", "API requests being worked on", "gauge",
            self.http_in_flight.load(Ordering::Relaxed));
        single(&mut out, "http_shed_total", "Requests refused with 503 because the server was full", "counter",
            self.http_shed_total.load(Ordering::Relaxed) as i64);
        render_family(&mut out, ("rate_limited_total", "Requests refused with 429", "counter"),
            &["scope"], &self.rate_limited);
        render_family(&mut out, ("cache_requests_total", "Cache lookups", "counter"),
            &["cache", "result"], &self.cache_requests);
        single(&mut out, "redis_up", "1 when Redis answers", "gauge", self.redis_up.load(Ordering::Relaxed));
        render_family(&mut out, ("db_pool_connections", "Database connections", "gauge"),
            &["state"], &self.db_pool);
        single(&mut out, "ws_connections", "Open live-draft connections", "gauge",
            self.ws_connections.load(Ordering::Relaxed));
        header_lines(&mut out, "ws_messages_total", "Live-draft messages", "counter");
        for (direction, count) in [("in", &self.ws_messages_in), ("out", &self.ws_messages_out)] {
            let _ = writeln!(out, "playbook_ws_messages_total{{direction=\"{direction}\"}} {}",
                count.load(Ordering::Relaxed));
        }
        self.pick_delivery.render(&mut out, "draft_pick_delivery_seconds",
            "Pick saved to pick sent to a browser", &[]);
        render_family(&mut out, ("jobs_total", "League jobs finished", "counter"),
            &["kind", "result"], &self.jobs_total);
        self.job_duration.render(&mut out, "job_duration_seconds", "League job time", &["kind"]);
        self.job_lag.render(&mut out, "job_lag_seconds", "Deadline to job finished", &["kind"]);
        render_family(&mut out, ("jobs_waiting", "Jobs in the queue", "gauge"),
            &["kind", "state"], &self.jobs_waiting);
        out
    }
}

fn escape_label(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
}

async fn metrics_handler(State(metrics): State<Arc<AppMetrics>>) -> impl IntoResponse {
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "text/plain; version=0.0.4; charset=utf-8")],
        metrics.render_prometheus(),
    )
}

/// The only routes on the metrics port, so the public address can never serve them.
pub fn metrics_router(metrics: Arc<AppMetrics>) -> Router {
    Router::new().route("/metrics", get(metrics_handler)).with_state(metrics)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_id_respects_trust_proxy() {
        let incoming = "0123456789abcdef0123456789abcdef";
        assert_eq!(extract_or_generate_request_id(Some(incoming), true), incoming);

        let untrusted = extract_or_generate_request_id(Some(incoming), false);
        assert_ne!(untrusted, incoming);
        assert!(is_valid_request_id(&untrusted));

        let invalid = extract_or_generate_request_id(Some("not-hex"), true);
        assert!(is_valid_request_id(&invalid));
    }

    #[test]
    fn flap_tracker_collapses_rapid_transitions() {
        let mut tracker = AvailabilityFlapTracker::new("redis", 5_000);
        assert_eq!(tracker.state(), &AvailabilityFlapState::Healthy);

        // First outage reported immediately
        let ev1 = tracker
            .record(false, 1_000, Some("timeout".into()))
            .expect("first outage reported");
        assert_eq!(ev1.event_name, "redis.unavailable");
        assert!(!ev1.up);

        // Recovery reported immediately
        let ev2 = tracker.record(true, 2_000, None).expect("recovery reported");
        assert_eq!(ev2.event_name, "redis.recovered");
        assert!(ev2.up);

        // Another outage immediately reported
        let ev3 = tracker
            .record(false, 2_500, Some("eof".into()))
            .expect("outage reported");
        assert!(!ev3.up);
        assert_eq!(
            tracker.state(),
            &AvailabilityFlapState::OutageCooldown { until_ms: 7_500 }
        );
    }

    #[test]
    fn prometheus_rendering_contains_expected_metrics() {
        let m = AppMetrics::new();
        m.inc_http_in_flight();
        m.observe_http_request("GET", "/api/leagues/abc123/draft-state", 200, Duration::from_millis(42));
        m.observe_job("autopick", Duration::from_millis(3), Some(Duration::from_secs(15)));
        m.inc_rate_limited("auth");
        m.inc_cache("trending", "hit");
        m.set_db_pool_connections(2, 8, 0, 10);
        m.inc_ws_connections();

        let text = m.render_prometheus();
        assert!(text.contains("playbook_http_in_flight 1"));
        let labels = "route=\"/api/leagues/:id/draft-state\",method=\"GET\",status=\"200\"";
        for line in [
            format!("playbook_http_request_duration_seconds_bucket{{le=\"0.025\",{labels}}} 0"),
            format!("playbook_http_request_duration_seconds_bucket{{le=\"0.05\",{labels}}} 1"),
            format!("playbook_http_request_duration_seconds_bucket{{le=\"+Inf\",{labels}}} 1"),
            format!("playbook_http_request_duration_seconds_count{{{labels}}} 1"),
            "playbook_job_lag_seconds_bucket{le=\"20\",kind=\"autopick\"} 1".to_string(),
        ] {
            assert!(text.contains(&line), "{line} missing from\n{text}");
        }
        assert!(text.contains("playbook_rate_limited_total{scope=\"auth\"} 1"));
        assert!(text.contains("playbook_cache_requests_total{cache=\"trending\",result=\"hit\"} 1"));
        assert!(text.contains("playbook_db_pool_connections{state=\"active\"} 2"));
        assert!(text.contains("playbook_ws_connections 1"));
    }
}
