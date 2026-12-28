//! Sleeper add/drop activity across all Sleeper leagues.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use futures_util::FutureExt;
use serde_json::{json, Value};

use super::source::CachedSource;
use super::{iso_ms, js, list, object, shared_copy, Clock, FeedsOptions, FetchError, Fetcher};

const SLEEPER: &str = "https://api.sleeper.app/v1/players/nfl";
const DAY_MS: i64 = 86_400_000;

pub fn player_map_file(data_dir: &Path) -> PathBuf {
    data_dir.join("sleeper-player-map.json")
}

async fn read(fetcher: &Fetcher, url: String) -> Result<Value, String> {
    fetcher(url, Duration::from_secs(8)).await.map_err(|error| match error {
        FetchError::Status(_) => "Sleeper feed unavailable".into(),
        FetchError::Failed(message) => message,
    })
}

/// Sleeper's whole player directory, saved on disk for a day.
async fn player_map(fetcher: &Fetcher, now: &Clock, file: &Path) -> Result<Value, String> {
    if let Ok(text) = tokio::fs::read(file).await {
        if let Ok(mut stored) = serde_json::from_slice::<Value>(&text) {
            if stored["time"].as_i64().is_some_and(|time| now() - time < DAY_MS) {
                return Ok(stored["players"].take());
            }
        }
    }
    let players = read(fetcher, SLEEPER.into()).await?;
    let saved = json!({"time": now(), "players": players});
    tokio::fs::write(file, saved.to_string()).await.map_err(|e| e.to_string())?;
    Ok(players)
}

pub fn source(options: &FeedsOptions) -> CachedSource {
    let (fetcher, now) = (options.fetcher.clone(), options.now.clone());
    let file = player_map_file(&options.data_dir);
    CachedSource::new(
        Arc::new(move || {
            let (fetcher, now, file) = (fetcher.clone(), now.clone(), file.clone());
            async move {
                let trend = |kind| format!("{SLEEPER}/trending/{kind}?lookback_hours=24&limit=8");
                let (players, adds, drops) = tokio::try_join!(
                    player_map(&fetcher, &now, &file),
                    read(&fetcher, trend("add")),
                    read(&fetcher, trend("drop")),
                )?;
                let format = |rows: &Value| -> Vec<Value> {
                    list(rows)
                        .iter()
                        .map(|r| {
                            let id = js::string(&r["player_id"]);
                            let player = &players[id.as_str()];
                            let name = player["full_name"].as_str().filter(|n| !n.is_empty());
                            object([
                                ("id", r.get("player_id").cloned()),
                                ("name", Some(json!(name.map_or(format!("Player {id}"), str::to_string)))),
                                ("position", Some(json!(js::string_or_empty(player.get("position"))))),
                                ("count", r.get("count").cloned()),
                            ])
                        })
                        .collect()
                };
                Ok(json!({
                    "time": now(),
                    "retrievedAt": iso_ms(now()),
                    "provider": "Sleeper",
                    "lookbackHours": 24,
                    "adds": format(&adds),
                    "drops": format(&drops),
                    "note": "Add/drop activity across Sleeper leagues. Not performance, injury news, projections, or availability in your league.",
                }))
            }
            .boxed()
        }),
        Arc::new(|_| 300_000),
        options.now.clone(),
        shared_copy(options, "trending".into()),
    )
}

#[cfg(test)]
mod tests {
    use super::super::testing::{offline, stub};
    use super::super::FeedsService;
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicI64, Ordering::SeqCst};

    #[tokio::test]
    async fn serves_the_last_list_as_stale_when_sleeper_fails() {
        let dir = std::env::temp_dir().join(format!("playbook-trending-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let time = Arc::new(AtomicI64::new(1_000));
        let fail = Arc::new(AtomicBool::new(false));
        let (t, f) = (time.clone(), fail.clone());
        let (fetcher, calls) = stub(move |url| match url {
            _ if f.load(SeqCst) => Err(offline()),
            _ if url.contains("trending/add") => Ok(json!([
                {"player_id": "1", "count": 900}, {"player_id": "2", "count": 5}])),
            _ if url.contains("trending/drop") => Ok(json!([])),
            _ => Ok(json!({"1": {"full_name": "A", "position": "WR"}})),
        });
        let options = || FeedsOptions {
            data_dir: dir.clone(),
            fetcher: fetcher.clone(),
            now: Arc::new({
                let t = t.clone();
                move || t.load(SeqCst)
            }),
            shared: None,
        };
        let feeds = FeedsService::with_options(options());
        let first = feeds.get_trending().await.unwrap();
        assert_eq!(first["stale"], false);
        assert_eq!(first["adds"], json!([
            {"id": "1", "name": "A", "position": "WR", "count": 900},
            {"id": "2", "name": "Player 2", "position": "", "count": 5}]));
        assert_eq!(calls.lock().unwrap().len(), 3);
        // Another process start reuses the saved directory.
        FeedsService::with_options(options()).get_trending().await.unwrap();
        assert_eq!(calls.lock().unwrap().len(), 5);

        time.store(301_000, SeqCst);
        fail.store(true, SeqCst);
        let stale = feeds.get_trending().await.unwrap();
        assert_eq!(stale["stale"], true);
        assert_eq!(stale["retrievedAt"], first["retrievedAt"]);
        let error = FeedsService::with_options(options()).get_trending().await.unwrap_err();
        assert_eq!(error, super::super::FeedError::new(503, "offline"));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
