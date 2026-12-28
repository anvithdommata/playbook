//! One player's public statistics, schedule, reference projections and news.
//!
//! Every row must carry the exact player ID, season and week that was asked for. A missing value
//! stays `null`; a zero stays zero.

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::FutureExt;
use playbook_core::js as core_js;
use playbook_core::state_machines::CachedSourcePhase;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::source::{CachedSource, SharedCopy};
use super::trending::player_map_file;
use super::{either, finite, football, iso, iso_ms, js, list, num, or_null, team};
use super::{Clock, FeedError, FeedsOptions, FetchError, Fetcher};
use crate::metrics_log::AppMetrics;
use crate::redis_link::RedisLink;

const MAX_SOURCES: usize = 500;
const STAT_KEYS: [(&str, &str); 17] = [
    ("passYards", "pass_yd"),
    ("passTD", "pass_td"),
    ("interceptions", "pass_int"),
    ("passAttempts", "pass_att"),
    ("passCompletions", "pass_cmp"),
    ("rushYards", "rush_yd"),
    ("rushTD", "rush_td"),
    ("rushAttempts", "rush_att"),
    ("receptions", "rec"),
    ("receiveYards", "rec_yd"),
    ("receiveTD", "rec_td"),
    ("targets", "rec_tgt"),
    ("fumblesLost", "fum_lost"),
    ("fumbles", "fum"),
    ("twoPoint", "pass_2pt"),
    ("gamesPlayed", "gp"),
    ("offensiveSnaps", "off_snp"),
];

/// The catalog fields research needs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogPlayerRow {
    pub id: String,
    pub name: String,
    pub position: String,
    pub team: String,
    pub sleeper: Option<String>,
    pub espn: Option<String>,
}

pub fn normalize_stats(stats: &Value) -> Value {
    let mut out: Map<String, Value> =
        STAT_KEYS.iter().map(|(key, source)| ((*key).to_string(), finite(&stats[*source]))).collect();
    let two_point: Vec<f64> = ["pass_2pt", "rush_2pt", "rec_2pt"]
        .iter()
        .filter_map(|key| stats[*key].as_f64())
        .collect();
    let total = if two_point.is_empty() { Value::Null } else { num(two_point.iter().sum()) };
    out.insert("twoPoint".into(), total);
    Value::Object(out)
}

fn text(value: &Value) -> Value {
    value.as_str().map_or(Value::Null, |t| json!(core_js::truncate(t, 500)))
}

fn numeric(value: &Value) -> Value {
    if value.is_null() || value == "" {
        return Value::Null;
    }
    let n = js::number(value);
    if n.is_finite() { num(n) } else { Value::Null }
}

/// `a ?? b`
fn or_else(a: Value, b: impl FnOnce() -> Value) -> Value {
    if a.is_null() { b() } else { a }
}

/// An `https` address in its normal form, or `null`.
fn safe_url(value: &Value) -> Value {
    value
        .as_str()
        .and_then(|url| reqwest::Url::parse(url).ok())
        .filter(|url| url.scheme() == "https")
        .map_or(Value::Null, |url| json!(url.as_str()))
}

fn same_player_season(row: &Value, id: &str, season: i64) -> bool {
    js::string(&row["player_id"]) == id
        && js::number(&row["season"]) == season as f64
        && row["season_type"] == "regular"
}

fn is_week(value: &Value, week: i64) -> bool {
    !value.is_null() && js::number(value) == week as f64
}

/// Weekly rows of an object keyed by week number, for this player and season only.
fn weekly_rows<'a>(data: &'a Value, id: &str, season: i64, last: i64) -> Vec<(i64, &'a Value)> {
    let mut rows: Vec<(i64, &Value)> = data
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(key, row)| Some((js::integer(js::number_str(key), 1, last)?, row)))
        .filter(|(week, row)| same_player_season(row, id, season) && is_week(&row["week"], *week))
        .collect();
    rows.sort_by_key(|(week, _)| *week);
    rows
}

/// The points of the one row for this week and opponent.
fn points_for(rows: &[Value], game: &Value) -> Value {
    rows.iter()
        .find(|r| r["week"] == game["week"] && r["opponent"] == game["opponent"])
        .map_or(Value::Null, |r| r["points"].clone())
}

/// One provider answer with when it was fetched.
struct Provided {
    data: Value,
    as_of: Value,
    stale: bool,
}

#[derive(Default)]
struct Sources {
    by_url: HashMap<String, CachedSource>,
    oldest_first: VecDeque<String>,
}

pub struct PlayerResearch {
    fetcher: Fetcher,
    now: Clock,
    shared: Option<(RedisLink, Arc<AppMetrics>)>,
    directory: CachedSource,
    sources: Mutex<Sources>,
}

impl PlayerResearch {
    pub fn new(options: &FeedsOptions) -> Self {
        let file = player_map_file(&options.data_dir);
        let directory = CachedSource::new(
            Arc::new(move || {
                let file = file.clone();
                async move {
                    let text = tokio::fs::read(file).await.map_err(|e| e.to_string())?;
                    serde_json::from_slice(&text).map_err(|e| e.to_string())
                }
                .boxed()
            }),
            Arc::new(|_| 60_000),
            options.now.clone(),
            None,
        );
        Self {
            fetcher: options.fetcher.clone(),
            now: options.now.clone(),
            shared: options.shared.clone(),
            directory,
            sources: Mutex::default(),
        }
    }

    fn source(&self, url: &str, ttl: i64) -> CachedSource {
        let mut sources = self.sources.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(found) = sources.by_url.get(url) {
            return found.clone();
        }
        if sources.by_url.len() >= MAX_SOURCES {
            if let Some(oldest) = sources.oldest_first.pop_front() {
                sources.by_url.remove(&oldest);
            }
        }
        let (fetcher, now, address) = (self.fetcher.clone(), self.now.clone(), url.to_string());
        let source = CachedSource::new(
            Arc::new(move || {
                let (request, now) = (fetcher(address.clone(), Duration::from_secs(10)), now.clone());
                async move {
                    let data = request.await.map_err(|error| match error {
                        FetchError::Status(status) => format!("Provider returned {status}"),
                        FetchError::Failed(message) => message,
                    })?;
                    Ok(json!({"data": data, "asOf": iso_ms(now())}))
                }
                .boxed()
            }),
            Arc::new(move |_| ttl),
            self.now.clone(),
            self.shared.clone().map(|(redis, metrics)| SharedCopy {
                redis,
                metrics,
                name: format!("research:{url}"),
            }),
        );
        sources.by_url.insert(url.to_string(), source.clone());
        sources.oldest_first.push_back(url.to_string());
        source
    }

    /// `Ok(None)` when there is nothing to ask; `Err` when the provider gave no data.
    async fn read(&self, url: Option<&str>, ttl: i64) -> Result<Option<Provided>, ()> {
        let Some(url) = url else { return Ok(None) };
        let found = self.source(url, ttl).get().await;
        let data = found.data.ok_or(())?;
        Ok(Some(Provided {
            data: data["data"].clone(),
            as_of: data["asOf"].clone(),
            stale: found.status == CachedSourcePhase::Stale,
        }))
    }

    pub async fn get(
        &self,
        id: &str,
        season: i32,
        week: i32,
        catalog: &[CatalogPlayerRow],
        football: Option<&CachedSource>,
    ) -> Result<Value, FeedError> {
        if !(2000..=2100).contains(&season) || !(1..=18).contains(&week) {
            return Err(FeedError::new(400, "Choose a regular-season year and week"));
        }
        // Only catalog players exist, so an unusual ID is simply not found.
        let Some(p) = catalog.iter().find(|p| p.id == id) else {
            return Err(FeedError::new(404, "Player not found"));
        };
        let (season, week) = (i64::from(season), i64::from(week));
        let own_team = team(&json!(p.team));
        let mut missing: Vec<String> = Vec::new();
        let mut sources: Vec<Value> = Vec::new();

        let mut profile = Value::Null;
        let mut profile_as_of = Value::Null;
        match self.directory.get().await.data {
            Some(map) => {
                let found = p.sleeper.as_deref().map_or(&Value::Null, |id| &map["players"][id]);
                if p.sleeper.as_deref() == Some(&js::string(&found["player_id"]))
                    && found["position"] == p.position.as_str()
                {
                    profile = found.clone();
                    profile_as_of = iso(&map["time"]);
                    let stale = (self.now)() as f64 - js::number(&map["time"]) > 86_400_000.0;
                    sources.push(json!({"provider": "Sleeper player directory", "kind": "profile",
                        "asOf": profile_as_of, "stale": stale}));
                }
            }
            None => missing.push("Player directory unavailable".into()),
        }

        let digits = |id: &&str| !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit());
        let sleeper_id = p.sleeper.as_deref().filter(digits);
        let sid = sleeper_id.unwrap_or_default();
        let season_url = sleeper_id.map(|id| {
            format!("https://api.sleeper.app/stats/nfl/player/{id}?season_type=regular&season={season}")
        });
        let weekly_url = season_url.as_ref().map(|url| format!("{url}&grouping=week"));
        let known_team =
            (2..=3).contains(&p.team.len()) && p.team.bytes().all(|b| b.is_ascii_uppercase());
        let schedule_url = known_team.then(|| {
            format!(
                "https://site.api.espn.com/apis/site/v2/sports/football/nfl/teams/{}/schedule?season={season}&seasontype=2",
                p.team.to_lowercase()
            )
        });
        let news_url = "https://site.api.espn.com/apis/site/v2/sports/football/nfl/news?limit=100";
        let projection_url = sleeper_id.map(|id| {
            format!("https://api.sleeper.app/projections/nfl/player/{id}?season_type=regular&season={season}&grouping=week")
        });
        let read_feed = async {
            match football {
                Some(source) => football::get(source).await.map(Some),
                None => Ok(None),
            }
        };
        let (weekly, aggregate, schedule_data, news_data, projection_data, feed) = tokio::join!(
            self.read(weekly_url.as_deref(), 300_000),
            self.read(season_url.as_deref(), 3_600_000),
            self.read(schedule_url.as_deref(), 3_600_000),
            self.read(Some(news_url), 300_000),
            self.read(projection_url.as_deref(), 300_000),
            read_feed,
        );
        for (label, failed) in [
            ("Weekly stats", weekly.is_err()),
            ("Season statistics", aggregate.is_err()),
            ("Team schedule", schedule_data.is_err()),
            ("NFL news", news_data.is_err()),
            ("Weekly reference projections", projection_data.is_err()),
            ("Current NFL feed", feed.is_err()),
        ] {
            if failed {
                missing.push(format!("{label} unavailable"));
            }
        }
        let mut open = |provider: &str, url: Option<&str>, kind: &str, found: Result<Option<Provided>, ()>| {
            let Ok(Some(found)) = found else { return Value::Null };
            sources.push(json!({"provider": provider, "url": url, "kind": kind,
                "asOf": found.as_of, "retrievedAt": found.as_of, "providerUpdatedAt": null,
                "stale": found.stale,
                "scoring": if provider == "Sleeper" { json!("sleeper:pts_ppr") } else { Value::Null }}));
            found.data
        };
        let weekly = open("Sleeper", weekly_url.as_deref(), "weekly statistics", weekly);
        let aggregate = open("Sleeper", season_url.as_deref(), "season statistics", aggregate);
        let schedule_data = open("ESPN", schedule_url.as_deref(), "team schedule", schedule_data);
        let news_data = open("ESPN", Some(news_url), "NFL news", news_data);
        let projection_data =
            open("Sleeper", projection_url.as_deref(), "weekly reference projections", projection_data);
        let feed = feed.ok().flatten().unwrap_or_default();

        let mut schedule = team_schedule(&schedule_data, &own_team, season);
        let mut history: Vec<Value> = weekly_rows(&weekly, sid, season, week)
            .into_iter()
            .filter(|(_, row)| {
                let played = row["stats"].as_object().is_some_and(|stats| {
                    !stats.is_empty() || js::truthy(&row["game_id"])
                });
                played && row["game_id"] != "season"
            })
            .map(|(w, row)| {
                let opponent = team(&row["opponent"]);
                let game = schedule.iter().find(|g| g["week"] == w && g["opponent"] == opponent);
                let from_game = |key: &str| game.map_or(Value::Null, |g| g[key].clone());
                let home_away = match row["is_away_team"].as_bool() {
                    Some(true) => json!("away"),
                    Some(false) => json!("home"),
                    None => from_game("homeAway"),
                };
                let game_id = &row["game_id"];
                json!({
                    "week": w, "points": finite(&row["stats"]["pts_ppr"]),
                    "stats": normalize_stats(&row["stats"]),
                    "opponent": or_null(&opponent), "team": or_null(&team(&row["team"])),
                    "gameId": js::truthy(game_id).then(|| js::string(game_id)),
                    "kickoff": from_game("kickoff"), "homeAway": home_away,
                    "source": "Sleeper pts_ppr reference",
                    "asOf": iso(either(&row["updated_at"], &row["last_modified"])),
                    "completed": from_game("completed"),
                })
            })
            .collect();
        let projections: Vec<Value> = weekly_rows(&projection_data, sid, season, 18)
            .into_iter()
            .map(|(w, row)| {
                json!({
                    "week": w, "points": finite(&row["stats"]["pts_ppr"]),
                    "stats": normalize_stats(&row["stats"]),
                    "opponent": or_null(&team(&row["opponent"])),
                    "asOf": iso(either(&row["updated_at"], &row["last_modified"])),
                    "source": "Sleeper pts_ppr reference projection",
                })
            })
            .collect();
        for game in &mut schedule {
            game["projection"] = points_for(&projections, game);
            game["actual"] = points_for(&history, game);
        }
        for row in &mut history {
            row["projection"] = points_for(&projections, row);
        }

        let feed_matches = js::number(&feed["season"]) == season as f64 && is_week(&feed["week"], week);
        let lookup = |kind: &str| -> Value {
            if !feed_matches {
                return Value::Null;
            }
            let rows: Vec<&Value> = list(&feed[kind])
                .iter()
                .filter(|r| {
                    sleeper_id == Some(&js::string(&r["id"]))
                        && js::number(&r["season"]) == season as f64
                        && is_week(&r["week"], week)
                        && r["position"] == p.position.as_str()
                        && team(&r["team"]) == own_team
                })
                .collect();
            if let [row] = rows[..] { row.clone() } else { Value::Null }
        };
        let (actual, projection) = (lookup("actuals"), lookup("projections"));
        let week_row = history.iter().find(|r| r["week"] == week);
        let current_games: Vec<&Value> = list(&feed["games"])
            .iter()
            .filter(|g| feed_matches && list(&g["teams"]).iter().any(|t| team(&t["team"]) == own_team))
            .collect();
        let mut game = if let [game] = current_games[..] {
            game.clone()
        } else {
            schedule.iter().find(|g| g["week"] == week).cloned().unwrap_or_default()
        };
        let game_id = js::string(either(&game["id"], &game["gameId"]));
        let scheduled = schedule.iter().find(|g| !game.is_null() && g["gameId"] == game_id.as_str());
        if let Some(scheduled) = scheduled {
            if list(&scheduled["teams"]).len() == 2 && list(&game["teams"]).len() < 2 {
                game["teams"] = scheduled["teams"].clone();
            }
        }
        let from_week = |key: &str| week_row.map_or(Value::Null, |r| r[key].clone());
        let injury = [&actual["injury"], &projection["injury"], &profile["injury_status"]]
            .into_iter()
            .find(|v| !v.is_null())
            .cloned()
            .unwrap_or_default();
        let current = json!({
            "actual": or_else(finite(&actual["points"]), || from_week("points")),
            "baseline": or_else(finite(&projection["points"]), || {
                week_row.map_or(Value::Null, |row| points_for(&projections, row))
            }),
            "stats": or_else(from_week("stats"), || normalize_stats(&Value::Null)),
            "game": game,
            "injury": injury,
            "asOf": or_else(iso(&actual["updatedAt"]), || from_week("asOf")),
        });
        if feed_matches {
            sources.push(json!({"provider": "ESPN schedule/news; Sleeper PPR stats/projections",
                "kind": "current week references", "asOf": or_null(&feed["retrievedAt"]),
                "stale": js::truthy(&feed["stale"]), "scoring": "sleeper:pts_ppr"}));
        }

        let news = player_news(&news_data, p);
        let scored: Vec<f64> = history.iter().filter_map(|r| r["points"].as_f64()).collect();
        let total: f64 = scored.iter().sum();
        let when_scored = |n: f64| if scored.is_empty() { Value::Null } else { num(n) };
        let season_row = same_player_season(&aggregate, sid, season)
            && aggregate.get("week").is_some_and(Value::is_null);
        let metrics = json!({
            "seasonPoints": when_scored(total),
            "averagePoints": when_scored(total / scored.len() as f64),
            "recordedWeeks": scored.len(),
            "positionRank": if season_row { finite(&aggregate["stats"]["pos_rank_ppr"]) } else { Value::Null },
            "positionRankAsOf": iso(either(&aggregate["updated_at"], &aggregate["last_modified"])),
            "rosteredPercent": null, "startedPercent": null,
        });
        if sleeper_id.is_none() {
            missing.push("Sleeper player identity unavailable".into());
        }
        if history.is_empty() {
            missing.push("No supplied weekly statistics for this season through the selected week".into());
        }
        missing.push("Rostered and started percentages are not supplied by these sources".into());
        let player = json!({
            "id": p.id, "name": p.name, "pos": p.position, "team": p.team, "sleeperId": sleeper_id,
            "espnId": p.espn.as_deref().filter(|id| !id.is_empty()),
            "number": numeric(&profile["number"]), "age": numeric(&profile["age"]),
            "height": numeric(&profile["height"]), "weight": numeric(&profile["weight"]),
            "college": text(&profile["college"]), "experience": numeric(&profile["years_exp"]),
            "status": text(&profile["status"]), "injury": current["injury"],
            "bye": numeric(&schedule_data["byeWeek"]), "metadataAsOf": profile_as_of,
        });
        let stale = sources.iter().any(|s| s["stale"] == true);
        Ok(json!({
            "player": player, "season": season, "week": week, "asOf": iso_ms((self.now)()),
            "current": current, "history": history, "schedule": schedule,
            "projections": projections, "news": news, "metrics": metrics, "sources": sources,
            "missing": missing, "stale": stale, "scoring": "sleeper:pts_ppr", "modelProjection": null,
        }))
    }
}

fn team_schedule(data: &Value, own_team: &Value, season: i64) -> Vec<Value> {
    let is_season = |value: &Value| js::number(value) == season as f64;
    if !is_season(&data["season"]["year"])
        && !is_season(&data["requestedSeason"]["year"])
        && !is_season(&data["requestedSeason"])
    {
        return Vec::new();
    }
    let mut games = Vec::new();
    for e in list(&data["events"]) {
        let competition = &e["competitions"][0];
        let competitors = list(&competition["competitors"]);
        let name = |c: &Value| team(&c["team"]["abbreviation"]);
        let own = competitors.iter().find(|c| name(c) == *own_team);
        let other = competitors.iter().find(|c| name(c) != *own_team);
        let week = js::integer(js::number(&e["week"]["number"]), 1, 18);
        let year = &e["season"]["year"];
        let (Some(own), Some(other), Some(week)) = (own, other, week) else { continue };
        if js::truthy(year) && !is_season(year) {
            continue;
        }
        let status = either(&e["status"], &competition["status"]);
        let kind = &status["type"];
        let teams: Vec<Value> = competitors
            .iter()
            .map(|c| {
                let score = &c["score"];
                let shown = if score.is_object() {
                    or_else(text(&score["displayValue"]), || finite(&score["value"]))
                } else {
                    or_else(text(score), || finite(score))
                };
                json!({"team": name(c), "homeAway": or_null(&c["homeAway"]), "score": shown})
            })
            .collect();
        let id = js::string(&e["id"]);
        games.push(json!({
            "week": week, "gameId": id, "id": id, "name": text(&e["name"]), "kickoff": iso(&e["date"]),
            "opponent": name(other), "homeAway": or_null(&own["homeAway"]),
            "completed": kind["completed"] == true, "state": or_null(&kind["state"]),
            "detail": or_null(&kind["shortDetail"]), "period": finite(&status["period"]),
            "clock": text(&status["displayClock"]), "teams": teams,
        }));
    }
    games.sort_by_key(|g| g["week"].as_i64());
    games
}

/// Stories tagged with the player; only without any of those, stories naming them in the headline.
fn player_news(data: &Value, p: &CatalogPlayerRow) -> Vec<Value> {
    let articles = list(&data["articles"]);
    let tagged = |a: &&Value| {
        list(&a["categories"]).iter().any(|c| {
            let athlete = js::string(either(&c["athleteId"], &c["athlete"]["id"]));
            c["type"] == "athlete" && p.espn.as_deref() == Some(athlete.as_str())
        })
    };
    let name = p.name.to_lowercase();
    let named = |a: &&Value| a["headline"].as_str().is_some_and(|h| h.to_lowercase().contains(&name));
    let exact: Vec<&Value> = articles.iter().filter(tagged).collect();
    let (stories, reason) = if exact.is_empty() {
        (articles.iter().filter(named).collect(), "Exact full name in headline")
    } else {
        (exact, "ESPN athlete identity")
    };
    stories
        .into_iter()
        .take(12)
        .map(|a| {
            json!({"headline": text(&a["headline"]), "url": safe_url(&a["links"]["web"]["href"]),
                "published": iso(&a["published"]), "summary": text(&a["description"]), "match": reason})
        })
        .filter(|a| js::truthy(&a["headline"]) && js::truthy(&a["url"]))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::super::testing::{offline, stub};
    use super::*;

    const STAMP: i64 = 1_793_329_200_000; // 2026-10-30T03:00:00Z

    fn love() -> Vec<CatalogPlayerRow> {
        vec![CatalogPlayerRow {
            id: "love".into(),
            name: "Jordan Love".into(),
            position: "QB".into(),
            team: "GB".into(),
            sleeper: Some("6804".into()),
            espn: Some("4036378".into()),
        }]
    }

    fn answer(url: &str) -> Value {
        let row = |player: &str, week: i64, extra: Value| {
            let mut row = json!({"player_id": player, "season": "2026", "season_type": "regular", "week": week});
            row.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
            row
        };
        if url.contains("grouping=week") {
            return json!({
                "1": row("6804", 1, json!({"game_id": "sleeper1", "team": "GB", "opponent": "MIN",
                    "stats": {"pts_ppr": 0, "pass_yd": 0, "pass_cmp": 0}, "updated_at": STAMP - 100_000})),
                "2": row("6804", 2, json!({"game_id": "sleeper2", "team": "GB", "opponent": "CAR",
                    "stats": {"pts_ppr": 20, "pass_td": 2, "pass_yd": 300}, "updated_at": STAMP})),
                "3": row("WRONG", 3, json!({"stats": {"pts_ppr": 999}})),
                "9": row("6804", 9, json!({"stats": {"pts_ppr": 888}})),
            });
        }
        if url.contains("/stats/") {
            return json!({"player_id": "6804", "season": "2026", "season_type": "regular", "week": null,
                "stats": {"pos_rank_ppr": 8}, "updated_at": STAMP});
        }
        if url.contains("/schedule") {
            return json!({"season": {"year": 2026}, "byeWeek": 14, "events": [{
                "id": "espn1", "date": "2026-09-13T20:25Z", "week": {"number": 1}, "season": {"year": 2026},
                "competitions": [{"competitors": [
                    {"team": {"abbreviation": "GB"}, "homeAway": "away"},
                    {"team": {"abbreviation": "MIN"}, "homeAway": "home"}]}],
                "status": {"type": {"completed": true, "state": "post"}}}]});
        }
        if url.contains("news?limit=100") {
            return json!({"articles": [
                {"headline": "Jordan Love throws 3 TDs", "description": "A short supplied recap.",
                    "published": "2026-10-30T02:00Z", "categories": [{"type": "athlete", "athleteId": 4036378}],
                    "links": {"web": {"href": "https://www.espn.com/nfl/story/_/id/123/love"}}},
                {"headline": "Someone else", "categories": [{"type": "athlete", "athleteId": 123}],
                    "links": {"web": {"href": "https://www.espn.com/nfl/story/_/id/124/other"}}}]});
        }
        unreachable!("{url}")
    }

    fn research(dir: &std::path::Path, fetcher: Fetcher, players: Value) -> PlayerResearch {
        std::fs::create_dir_all(dir).unwrap();
        let map = json!({"time": STAMP - 60_000, "players": players});
        std::fs::write(player_map_file(dir), map.to_string()).unwrap();
        PlayerResearch::new(&FeedsOptions {
            data_dir: dir.into(),
            fetcher,
            now: Arc::new(|| STAMP),
            shared: None,
        })
    }

    fn football_feed() -> CachedSource {
        let feed = json!({"season": 2026, "week": 8, "retrievedAt": iso_ms(STAMP), "games": [],
            "actuals": [{"id": "6804", "season": 2026, "week": 8, "position": "QB", "team": "GB",
                "points": 0, "injury": "Questionable", "updatedAt": STAMP}],
            "projections": [{"id": "6804", "season": 2026, "week": 8, "position": "QB", "team": "GB",
                "points": 17.06}]});
        let load = move || std::future::ready(Ok(feed.clone())).boxed();
        CachedSource::new(Arc::new(load), Arc::new(|_| i64::MAX), Arc::new(|| STAMP), None)
    }

    #[tokio::test]
    async fn uses_exact_identities_and_keeps_zero_apart_from_missing() {
        let dir = std::env::temp_dir().join(format!("playbook-research-{}", uuid::Uuid::new_v4()));
        let (fetcher, calls) = stub(|url| Ok(answer(url)));
        let count = || calls.lock().unwrap().len();
        let service = research(&dir, fetcher, json!({"6804": {"player_id": "6804", "position": "QB",
            "number": 10, "age": 27, "height": "76", "weight": "219", "college": "Utah State",
            "years_exp": 6, "status": "Active", "injury_status": null, "privateUnknown": "must not leak"}}));
        let (feed, catalog) = (football_feed(), love());
        let get = |id: &'static str, season, week| service.get(id, season, week, &catalog, Some(&feed));

        let (p, _) = tokio::join!(get("love", 2026, 8), get("love", 2026, 8));
        let p = p.unwrap();
        assert_eq!(count(), 5, "simultaneous cards share five public sources");
        assert_eq!(p["history"].as_array().unwrap().len(), 2);
        for (path, expected) in [
            ("/history/0/points", json!(0)),
            ("/history/0/stats/passYards", json!(0)),
            ("/history/0/stats/rushYards", Value::Null),
            ("/history/0/kickoff", json!("2026-09-13T20:25:00.000Z")),
            ("/history/0/homeAway", json!("away")),
            ("/history/0/completed", json!(true)),
            ("/schedule/0/actual", json!(0)),
            ("/metrics/seasonPoints", json!(20)),
            ("/metrics/averagePoints", json!(10)),
            ("/metrics/positionRank", json!(8)),
            ("/metrics/positionRankAsOf", json!("2026-10-30T03:00:00.000Z")),
            ("/metrics/rosteredPercent", Value::Null),
            ("/player/number", json!(10)),
            ("/player/height", json!(76)),
            ("/player/bye", json!(14)),
            ("/player/injury", json!("Questionable")),
            ("/current/actual", json!(0)),
            ("/current/baseline", json!(17.06)),
            ("/news/0/match", json!("ESPN athlete identity")),
            ("/modelProjection", Value::Null),
        ] {
            assert_eq!(p.pointer(path), Some(&expected), "{path}");
        }
        assert_eq!(p["news"].as_array().unwrap().len(), 1);
        assert!(!p.to_string().contains("privateUnknown"));

        get("love", 2026, 8).await.unwrap();
        for (id, week, status) in [("unknown", 8, 404), ("../secret", 8, 404), ("love", 19, 400)] {
            assert_eq!(get(id, 2026, week).await.unwrap_err().status, status);
        }
        assert_eq!(count(), 5, "invalid requests never reach providers");

        let old = get("love", 2025, 8).await.unwrap();
        assert_eq!((&old["history"], &old["schedule"]), (&json!([]), &json!([])));
        assert_eq!(old["current"]["actual"], Value::Null);
        assert_eq!(old["current"]["baseline"], Value::Null);
        assert_eq!(old["metrics"]["positionRank"], Value::Null);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[tokio::test]
    async fn reports_what_is_unavailable() {
        let dir = std::env::temp_dir().join(format!("playbook-research-{}", uuid::Uuid::new_v4()));
        let (fetcher, _) = stub(|_| Err(offline()));
        let players = json!({"6804": {"player_id": "WRONG", "position": "QB", "number": 99}});
        let p = research(&dir, fetcher, players).get("love", 2026, 8, &love(), None).await.unwrap();
        assert_eq!(p["player"]["number"], Value::Null);
        assert_eq!(p["current"]["actual"], Value::Null);
        assert_eq!(p["history"], json!([]));
        assert!(list(&p["missing"]).contains(&json!("Weekly stats unavailable")));
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn statistics_must_be_numbers() {
        assert_eq!(normalize_stats(&json!({"pass_yd": 0}))["passYards"], 0);
        assert_eq!(normalize_stats(&json!({"pass_yd": "300"}))["passYards"], Value::Null);
        let two = json!({"pass_2pt": 1, "rush_2pt": 2, "rec_2pt": 0});
        assert_eq!(normalize_stats(&two)["twoPoint"], 3);
        assert_eq!(normalize_stats(&json!({}))["twoPoint"], Value::Null);
    }
}
