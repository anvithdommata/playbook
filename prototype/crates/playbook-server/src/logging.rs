//! One-line event log in the same format as the JS server.
//!
//! Only fixed event names, known route patterns and operational counters are written. Error
//! messages, league IDs and anything a person typed are never logged.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use chrono::{SecondsFormat, Utc};
use serde_json::{json, Map, Value};
use tracing::field::{Field, Visit};
use tracing::{Event, Subscriber};
use tracing_subscriber::layer::{Context, SubscriberExt};
use tracing_subscriber::util::SubscriberInitExt;
use tracing_subscriber::Layer;

tokio::task_local! {
    /// The request being worked on, so every event it causes carries its ID.
    pub static REQUEST_ID: String;
}

pub fn current_request_id() -> Option<String> {
    REQUEST_ID.try_with(Clone::clone).ok()
}

/// Events that can repeat many times a second. Each is written once per window with a count.
const SUMMARIZED: [&str; 6] = [
    "http.overload",
    "http.unavailable",
    "job.unavailable",
    "worker.tick_failed",
    "worker.refresh_failed",
    "redis.connection_failed",
];
const SUMMARY_WINDOW: Duration = Duration::from_secs(5);
/// Tracing field name, and the name it is written under.
const FIELDS: [(&str, &str); 10] = [
    ("route", "route"),
    ("status", "status"),
    ("ms", "ms"),
    ("lag_ms", "lagMs"),
    ("count", "count"),
    ("port", "port"),
    ("result", "result"),
    ("kind", "kind"),
    ("attempt", "attempt"),
    ("code", "error"),
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LogFormat {
    Pretty,
    Json,
}

struct EventLayer {
    role: &'static str,
    format: LogFormat,
    host: String,
}

/// Installs the event log. `LOG_FORMAT` overrides the default (`pretty` for a single process).
pub fn init(role: &'static str) {
    let format = match std::env::var("LOG_FORMAT").ok().filter(|v| !v.is_empty()) {
        Some(value) if value == "json" => LogFormat::Json,
        Some(_) => LogFormat::Pretty,
        None if role == "all" => LogFormat::Pretty,
        None => LogFormat::Json,
    };
    let host = gethostname::gethostname().to_string_lossy().into_owned();
    let layer = EventLayer { role, format, host };
    // A second call (tests) keeps the first log.
    let _ = tracing_subscriber::registry().with(layer).try_init();
}

#[derive(Default)]
struct EventFields {
    name: String,
    values: Map<String, Value>,
}

impl EventFields {
    fn put(&mut self, field: &Field, value: Value) {
        if let Some((_, written)) = FIELDS.iter().find(|(name, _)| *name == field.name()) {
            self.values.insert((*written).to_string(), value);
        }
    }
}

impl Visit for EventFields {
    fn record_debug(&mut self, field: &Field, value: &dyn fmt::Debug) {
        let text = format!("{value:?}");
        if field.name() == "message" {
            self.name = event_name(&text);
        } else {
            self.put(field, Value::String(text));
        }
    }
    fn record_str(&mut self, field: &Field, value: &str) {
        self.put(field, json!(value));
    }
    fn record_i64(&mut self, field: &Field, value: i64) {
        self.put(field, json!(value));
    }
    fn record_u64(&mut self, field: &Field, value: u64) {
        self.put(field, json!(value));
    }
}

/// The dotted name at the start of a message. Free text has none and is not logged.
fn event_name(message: &str) -> String {
    let end = message
        .find(|c: char| !(c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '.')))
        .unwrap_or(message.len());
    let name = message[..end].trim_end_matches('.');
    if name.contains('.') { name.to_string() } else { String::new() }
}

fn write_line(
    role: &str,
    host: &str,
    format: LogFormat,
    level: &str,
    event: &str,
    request_id: Option<&str>,
    values: &Map<String, Value>,
) {
    let time = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    match format {
        LogFormat::Json => {
            let mut line = json!({
                "time": time, "level": level, "event": event, "role": role, "host": host,
            });
            if let Some(id) = request_id {
                line["requestId"] = json!(id);
            }
            for (key, value) in values {
                line[key] = value.clone();
            }
            println!("{line}");
        }
        LogFormat::Pretty => {
            let mut line = format!("{time} {level} {role} {host} {event}");
            if let Some(id) = request_id {
                line.push_str(&format!(" requestId={id}"));
            }
            for (key, value) in values {
                match value {
                    Value::String(text) => line.push_str(&format!(" {key}={text}")),
                    other => line.push_str(&format!(" {key}={other}")),
                }
            }
            println!("{line}");
        }
    }
}

/// Events seen in the open window. A missing entry means no window is open for that event.
fn open_windows() -> &'static Mutex<HashMap<String, u64>> {
    static WINDOWS: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    WINDOWS.get_or_init(Default::default)
}

impl<S: Subscriber> Layer<S> for EventLayer {
    fn on_event(&self, event: &Event<'_>, _ctx: Context<'_, S>) {
        if !event.metadata().target().starts_with("playbook") {
            return;
        }
        let mut fields = EventFields::default();
        event.record(&mut fields);
        if fields.name.is_empty() {
            return;
        }
        let level = match *event.metadata().level() {
            tracing::Level::ERROR => "error",
            tracing::Level::WARN => "warn",
            _ => "info",
        };
        let request_id = current_request_id();
        if !SUMMARIZED.contains(&fields.name.as_str()) {
            write_line(
                self.role, &self.host, self.format, level, &fields.name,
                request_id.as_deref(), &fields.values,
            );
            return;
        }

        let mut windows = open_windows().lock().unwrap_or_else(|e| e.into_inner());
        let count = windows.entry(fields.name.clone()).or_insert(0);
        *count += 1;
        if *count > 1 {
            return;
        }
        drop(windows);
        // The first example's details stand for the whole window.
        let (role, host, format) = (self.role, self.host.clone(), self.format);
        tokio::spawn(async move {
            tokio::time::sleep(SUMMARY_WINDOW).await;
            let count = open_windows()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&fields.name)
                .unwrap_or(1);
            fields.values.insert("count".into(), json!(count));
            write_line(role, &host, format, "warn", &fields.name, request_id.as_deref(), &fields.values);
        });
    }
}

#[cfg(test)]
mod tests {
    use super::event_name;

    #[test]
    fn only_fixed_event_names_are_logged() {
        assert_eq!(event_name("worker.tick_failed"), "worker.tick_failed");
        assert_eq!(event_name("live_drafts.redis_stream_ended; reconnecting"), "live_drafts.redis_stream_ended");
        assert_eq!(event_name("user typed this"), "");
    }
}
