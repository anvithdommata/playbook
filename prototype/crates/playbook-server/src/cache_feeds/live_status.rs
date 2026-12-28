//! Status of the optional local score collector, read from the heartbeat file it writes.

use std::path::Path;

use playbook_core::js::parse_date;
use playbook_core::live::primary_healthy;
use playbook_core::state_machines::LiveHeartbeatStatus;
use serde_json::{json, Value};

/// Only the fields listed here leave the server; anything else in the file stays private.
pub async fn read_live_status(data_dir: &Path, now: i64) -> Value {
    let file = tokio::fs::read(data_dir.join("primary-heartbeat.json")).await;
    let saved = file.ok().and_then(|text| serde_json::from_slice::<Value>(&text).ok());
    let Some(saved) = saved else {
        return json!({"status": "not-started", "primaryFresh": false, "heartbeatAt": null,
            "collectedAt": null, "complete": false});
    };
    let time = |key: &str| saved[key].as_str().and_then(|t| Some((t, parse_date(t)?)));
    let (heartbeat, collected) = (time("heartbeatAt"), time("collectedAt"));
    let status = saved["status"].as_str().unwrap_or_default();
    let (shown, state) = match status {
        "ready" => (status, LiveHeartbeatStatus::Ready),
        "raw-collected" => (status, LiveHeartbeatStatus::RawCollected),
        "idle" => (status, LiveHeartbeatStatus::Idle),
        "needs-login" => (status, LiveHeartbeatStatus::NeedsLogin),
        "source-error" => (status, LiveHeartbeatStatus::SourceError),
        _ => ("unverified", LiveHeartbeatStatus::Unverified),
    };
    let complete = saved["complete"] == true;
    let fresh = heartbeat.zip(collected).is_some_and(|((_, heartbeat), (_, collected))| {
        primary_healthy(state, complete, heartbeat, collected, now)
    });
    json!({
        "status": shown,
        "heartbeatAt": heartbeat.map(|(text, _)| text),
        "collectedAt": collected.map(|(text, _)| text),
        "complete": complete,
        "primaryFresh": fresh,
    })
}

#[cfg(test)]
mod tests {
    use super::super::iso_ms;
    use super::*;

    #[tokio::test]
    async fn hides_private_fields_and_needs_fresh_collection() {
        let dir = std::env::temp_dir().join(format!("playbook-live-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let now = 1_790_000_000_000;
        let date = |age: i64| iso_ms(now - age).unwrap();
        assert_eq!(read_live_status(&dir, now).await["status"], "not-started");
        let read = |saved: Value| {
            std::fs::write(dir.join("primary-heartbeat.json"), saved.to_string()).unwrap();
            read_live_status(&dir, now)
        };
        let raw = read(json!({"status": "raw-collected", "heartbeatAt": date(0), "collectedAt": date(0),
            "complete": true, "url": "PRIVATE", "cookie": "SECRET"})).await;
        assert_eq!(raw, json!({"status": "raw-collected", "heartbeatAt": date(0), "collectedAt": date(0),
            "complete": true, "primaryFresh": false}));
        let ready = |collected: String| {
            json!({"status": "ready", "heartbeatAt": date(0), "collectedAt": collected, "complete": true})
        };
        assert_eq!(read(ready(date(0))).await["primaryFresh"], true);
        assert_eq!(read(ready(date(100_000))).await["primaryFresh"], false);
        assert_eq!(read(ready(date(-1))).await["primaryFresh"], false);
        assert_eq!(read(json!({"status": "odd"})).await["status"], "unverified");
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
