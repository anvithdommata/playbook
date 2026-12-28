//! Schedule and news from ESPN with Sleeper PPR points, cached for the whole app.

use std::sync::Arc;
use std::time::Duration;

use futures_util::FutureExt;
use playbook_core::state_machines::CachedSourcePhase;
use serde_json::{json, Value};

use super::source::CachedSource;
use super::{finite, iso_ms, js, list, num, object, or_null, shared_copy};
use super::{FeedError, FeedsOptions, FetchError, Fetcher};

const ESPN: &str = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/";
const TIMEOUT: Duration = Duration::from_secs(12);

async fn read(fetcher: &Fetcher, url: String) -> Result<Value, String> {
    let espn = url.starts_with(ESPN);
    fetcher(url, TIMEOUT).await.map_err(|error| match error {
        FetchError::Status(status) if espn => format!("Public operation unavailable: {status}"),
        FetchError::Status(status) => format!("Public football source returned {status}"),
        FetchError::Failed(message) => message,
    })
}

fn records(rows: &Value) -> Vec<Value> {
    list(rows)
        .iter()
        .map(|r| {
            let player = &r["player"];
            let name: Vec<String> = [&player["first_name"], &player["last_name"]]
                .into_iter()
                .filter(|part| js::truthy(part))
                .map(js::string)
                .collect();
            let updated = super::either(&r["updated_at"], &r["last_modified"]);
            object([
                ("id", r.get("player_id").cloned()),
                ("name", Some(json!(name.join(" ")))),
                ("position", player.get("position").cloned()),
                ("team", r.get("team").cloned()),
                ("opponent", r.get("opponent").cloned()),
                ("week", r.get("week").cloned()),
                ("season", Some(r.get("season").map_or(Value::Null, |s| num(js::number(s))))),
                ("points", Some(finite(&r["stats"]["pts_ppr"]))),
                ("injury", Some(or_null(&player["injury_status"]))),
                ("updatedAt", Some(or_null(updated))),
            ])
        })
        .collect()
}

pub fn normalize(board: &Value, news: &Value, projections: &Value, actuals: &Value, now: i64) -> Value {
    let games: Vec<Value> = list(&board["events"])
        .iter()
        .map(|e| {
            let (status, kind) = (&e["status"], &e["status"]["type"]);
            let teams: Vec<Value> = list(&e["competitions"][0]["competitors"])
                .iter()
                .map(|t| {
                    object([
                        ("team", t["team"].get("abbreviation").cloned()),
                        ("score", t.get("score").cloned()),
                        ("homeAway", t.get("homeAway").cloned()),
                    ])
                })
                .collect();
            object([
                ("id", e.get("id").cloned()),
                ("name", e.get("name").cloned()),
                ("kickoff", e.get("date").cloned()),
                ("state", kind.get("state").cloned()),
                ("detail", kind.get("shortDetail").cloned()),
                ("period", status.get("period").cloned()),
                ("clock", status.get("displayClock").cloned()),
                ("completed", Some(json!(js::truthy(&kind["completed"])))),
                ("teams", Some(json!(teams))),
            ])
        })
        .collect();
    let articles: Vec<Value> = list(&news["articles"])
        .iter()
        .take(30)
        .filter(|a| {
            let url = a["links"]["web"]["href"].as_str().unwrap_or_default();
            js::truthy(&a["headline"]) && url.starts_with("https://")
        })
        .map(|a| {
            object([
                ("headline", a.get("headline").cloned()),
                ("url", Some(a["links"]["web"]["href"].clone())),
                ("published", a.get("published").cloned()),
            ])
        })
        .collect();
    json!({
        "retrievedAt": iso_ms(now),
        "season": board["season"]["year"],
        "week": board["week"]["number"],
        "provider": "ESPN schedule/news; Sleeper PPR stats/projections (unofficial endpoints)",
        "games": games,
        "articles": articles,
        "projections": records(projections),
        "actuals": records(actuals),
    })
}

pub fn source(options: &FeedsOptions) -> CachedSource {
    let (fetcher, now) = (options.fetcher.clone(), options.now.clone());
    CachedSource::new(
        Arc::new(move || {
            let (fetcher, now) = (fetcher.clone(), now.clone());
            async move {
                let (board, news) = tokio::try_join!(
                    read(&fetcher, format!("{ESPN}scoreboard")),
                    read(&fetcher, format!("{ESPN}news")),
                )?;
                let year = board["season"]["year"].as_i64();
                let week = board["week"]["number"].as_i64();
                let (Some(year), Some(week)) = (year, week) else {
                    return Err("Schedule season/week unavailable".into());
                };
                let sleeper = |kind: &str| {
                    format!("https://api.sleeper.app/{kind}/nfl/{year}/{week}?season_type=regular")
                };
                let (projections, actuals) = tokio::join!(
                    read(&fetcher, sleeper("projections")),
                    read(&fetcher, sleeper("stats")),
                );
                let partial = projections.is_err() || actuals.is_err();
                let mut feed = normalize(
                    &board,
                    &news,
                    &projections.unwrap_or_default(),
                    &actuals.unwrap_or_default(),
                    now(),
                );
                feed["partial"] = json!(partial);
                Ok(feed)
            }
            .boxed()
        }),
        // Live games refresh every minute; otherwise every 15 minutes.
        Arc::new(|feed| {
            let live = list(&feed["games"]).iter().any(|g| g["state"] == "in");
            if live { 60_000 } else { 900_000 }
        }),
        options.now.clone(),
        shared_copy(options, "football".into()),
    )
}

pub async fn get(source: &CachedSource) -> Result<Value, FeedError> {
    let found = source.get().await;
    let Some(data) = found.data else {
        return Err(FeedError::new(503, "Football sources unavailable. Retry later."));
    };
    let mut feed = (*data).clone();
    feed["stale"] = json!(found.status == CachedSourcePhase::Stale);
    feed["error"] = json!(found.error);
    Ok(feed)
}

#[cfg(test)]
mod tests {
    use super::super::testing::{offline, stub};
    use super::*;
    use std::sync::atomic::{AtomicBool, AtomicI64, Ordering::SeqCst};

    fn board() -> Value {
        json!({"season": {"year": 2026}, "week": {"number": 8}, "events": [{
            "id": "g", "date": "2026-10-30T00:15Z",
            "status": {"type": {"state": "in", "completed": false}, "period": 2, "displayClock": "4:00"},
            "competitions": [{"competitors": [{"team": {"abbreviation": "BUF"}, "score": "0"}]}],
        }]})
    }

    fn rows() -> Value {
        json!([{"player_id": "x", "player": {"first_name": "Test", "last_name": "Player", "position": "QB"},
            "season": "2026", "week": 8, "stats": {"pts_ppr": 0}}])
    }

    #[test]
    fn keeps_zero_apart_from_missing() {
        let feed = normalize(&board(), &json!({"articles": []}), &rows(), &json!([]), 0);
        assert_eq!(feed["retrievedAt"], "1970-01-01T00:00:00.000Z");
        assert_eq!(feed["projections"][0]["points"], 0);
        assert_eq!(feed["projections"][0]["name"], "Test Player");
        assert_eq!(feed["projections"][0]["season"], 2026);
        assert_eq!(feed["games"][0]["teams"][0], json!({"team": "BUF", "score": "0"}));
        assert_eq!(feed["actuals"], json!([]));
    }

    #[tokio::test]
    async fn shares_requests_and_serves_the_last_feed_when_a_source_fails() {
        let time = Arc::new(AtomicI64::new(0));
        let fail = Arc::new(AtomicBool::new(false));
        let (t, f) = (time.clone(), fail.clone());
        let (fetcher, calls) = stub(move |url| match url {
            _ if f.load(SeqCst) => Err(offline()),
            _ if url.contains("scoreboard") => Ok(board()),
            _ if url.contains("news") => Ok(json!({"articles": []})),
            _ => Ok(rows()),
        });
        let options = FeedsOptions {
            data_dir: "unused".into(),
            fetcher,
            now: Arc::new(move || t.load(SeqCst)),
            shared: None,
        };
        let feed = source(&options);
        let (a, b) = tokio::join!(get(&feed), get(&feed));
        let (a, b) = (a.unwrap(), b.unwrap());
        assert_eq!(calls.lock().unwrap().len(), 4);
        assert_eq!(a["retrievedAt"], b["retrievedAt"]);
        assert_eq!((&a["stale"], &a["error"], &a["partial"]), (&json!(false), &Value::Null, &json!(false)));
        get(&feed).await.unwrap();
        assert_eq!(calls.lock().unwrap().len(), 4);

        time.store(61_000, SeqCst);
        fail.store(true, SeqCst);
        let stale = get(&feed).await.unwrap();
        assert_eq!(stale["stale"], true);
        assert_eq!(stale["projections"][0]["points"], 0);
        assert_eq!(stale["error"], "offline");

        let empty = get(&source(&options)).await.unwrap_err();
        assert_eq!(empty, FeedError::new(503, "Football sources unavailable. Retry later."));
    }
}
