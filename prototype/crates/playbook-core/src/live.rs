use crate::js;
use crate::state_machines::{GameDayWindowState, LiveEstimatePhase, LiveHeartbeatStatus};
use chrono::{DateTime, Datelike, NaiveDate, TimeZone, Utc, Weekday};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::HashSet;
use std::sync::LazyLock;

pub const HEARTBEAT_MAX_AGE_MS: i64 = 90_000;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveEstimate {
    pub value: Option<f64>,
    pub fraction_remaining: Option<f64>,
    pub phase: LiveEstimatePhase,
}

/// The scoreboard fields that drive a live estimate, as the live feed supplies them.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct GameClock<'a> {
    pub state: &'a str,
    pub completed: bool,
    pub period: Option<f64>,
    pub clock: &'a str,
    pub detail: &'a str,
}

impl<'a> GameClock<'a> {
    pub fn from_json(game: &'a Value) -> Self {
        let text = |key: &str| game[key].as_str().unwrap_or("");
        Self {
            state: text("state"),
            completed: game["completed"].as_bool().unwrap_or(false),
            period: game["period"].as_f64(),
            clock: text("clock"),
            detail: text("detail"),
        }
    }

    fn phase(&self, out_for_game: bool) -> LiveEstimatePhase {
        if out_for_game && self.state == "in" {
            return LiveEstimatePhase::InGameOut;
        }
        if self.completed || self.state == "post" {
            return LiveEstimatePhase::Final;
        }
        match self.state {
            "pre" => LiveEstimatePhase::Pregame,
            "in" => match self.period {
                Some(p) if p > 4.0 => LiveEstimatePhase::InGameOvertime,
                _ if self.detail.to_ascii_lowercase().contains("halftime") => {
                    LiveEstimatePhase::InGameHalftime
                }
                Some(p) if p >= 1.0 && p.fract() == 0.0 => match parse_clock_seconds(self.clock) {
                    Some(clock_seconds) => LiveEstimatePhase::InGameRegulation {
                        period: p as u8,
                        clock_seconds,
                    },
                    None => LiveEstimatePhase::MissingClock,
                },
                _ => LiveEstimatePhase::MissingClock,
            },
            _ => LiveEstimatePhase::Missing,
        }
    }
}

/// Reads `m:ss` or `mm:ss` up to `15:00`.
fn parse_clock_seconds(clock: &str) -> Option<u32> {
    let (minutes, seconds) = clock.split_once(':')?;
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if !(1..=2).contains(&minutes.len())
        || seconds.len() != 2
        || !digits(minutes)
        || !digits(seconds)
    {
        return None;
    }
    let (min, sec): (u32, u32) = (minutes.parse().ok()?, seconds.parse().ok()?);
    let total = min * 60 + sec;
    (sec < 60 && total <= 900).then_some(total)
}

/// Estimates live fantasy points from actual points, the frozen pregame baseline and the game clock:
/// `actual + baseline * regulation seconds left / 3600`.
pub fn estimate_from_clock(
    actual: Option<f64>,
    baseline: Option<f64>,
    game: &GameClock,
    out_for_game: bool,
) -> LiveEstimate {
    let actual = actual.filter(|v| v.is_finite());
    let baseline = baseline.filter(|v| v.is_finite());
    let phase = game.phase(out_for_game);
    let fraction = match phase {
        LiveEstimatePhase::InGameOut
        | LiveEstimatePhase::Final
        | LiveEstimatePhase::InGameOvertime => Some(0.0),
        LiveEstimatePhase::Pregame => Some(1.0),
        LiveEstimatePhase::InGameHalftime => Some(0.5),
        LiveEstimatePhase::InGameRegulation {
            period,
            clock_seconds,
        } => Some(f64::from(u32::from(4 - period) * 900 + clock_seconds) / 3600.0),
        LiveEstimatePhase::MissingClock | LiveEstimatePhase::Missing => None,
    };
    let value = match fraction {
        _ if game.state == "pre" => baseline,
        Some(0.0) => actual,
        Some(f) => actual.zip(baseline).map(|(a, b)| a + b * f),
        None => None,
    };
    LiveEstimate {
        value,
        fraction_remaining: fraction,
        phase,
    }
}

/// Returns true iff the primary live collector is `Ready`, `complete`, and both timestamps are within `0..=90_000ms`.
pub fn primary_healthy(
    status: LiveHeartbeatStatus,
    complete: bool,
    heartbeat_at_ms: i64,
    collected_at_ms: i64,
    now_ms: i64,
) -> bool {
    if status != LiveHeartbeatStatus::Ready || !complete {
        return false;
    }
    let hb_age = now_ms.checked_sub(heartbeat_at_ms);
    let col_age = now_ms.checked_sub(collected_at_ms);
    matches!(
        (hb_age, col_age),
        (Some(h), Some(c)) if (0..=HEARTBEAT_MAX_AGE_MS).contains(&h) && (0..=HEARTBEAT_MAX_AGE_MS).contains(&c)
    )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameEventRef {
    pub kickoff_ms: i64,
    pub state: String,
    pub completed: bool,
    pub canceled_or_postponed: bool,
}

fn nth_sunday(year: i32, month: u32, nth: u32) -> NaiveDate {
    let first = NaiveDate::from_ymd_opt(year, month, 1).expect("valid first-of-month");
    let offset =
        (Weekday::Sun.num_days_from_monday() + 7 - first.weekday().num_days_from_monday()) % 7;
    let day = 1 + offset + 7 * (nth - 1);
    NaiveDate::from_ymd_opt(year, month, day).expect("valid nth sunday")
}

/// Converts a UTC epoch millisecond timestamp to its `(year, month, day)` in `America/New_York`
/// using US Eastern DST rules (2nd Sunday in March 07:00 UTC to 1st Sunday in November 06:00 UTC).
fn eastern_date(ms: i64) -> Option<(i32, u32, u32)> {
    let dt: DateTime<Utc> = DateTime::from_timestamp_millis(ms)?;
    let year = dt.year();
    let dst_start = Utc
        .from_utc_datetime(&nth_sunday(year, 3, 2).and_hms_opt(7, 0, 0)?)
        .timestamp_millis();
    let dst_end = Utc
        .from_utc_datetime(&nth_sunday(year, 11, 1).and_hms_opt(6, 0, 0)?)
        .timestamp_millis();
    let offset_ms: i64 = if ms >= dst_start && ms < dst_end {
        -4 * 3_600_000
    } else {
        -5 * 3_600_000
    };
    let local = DateTime::from_timestamp_millis(ms.checked_add(offset_ms)?)?;
    Some((local.year(), local.month(), local.day()))
}

/// NFL game days follow Eastern time; carries a late game across midnight until final.
pub fn game_day_is_open(events: &[GameEventRef], now_ms: i64) -> GameDayWindowState {
    let Some(current_day) = eastern_date(now_ms) else {
        return GameDayWindowState::Closed;
    };
    let mut days = HashSet::new();
    days.insert(current_day);
    for e in events {
        if e.state == "in" {
            if let Some(d) = eastern_date(e.kickoff_ms) {
                days.insert(d);
            }
        }
    }
    for date in days {
        let mut any_game = false;
        let mut any_started = false;
        let mut any_incomplete = false;
        for e in events {
            if e.canceled_or_postponed {
                continue;
            }
            if eastern_date(e.kickoff_ms) == Some(date) {
                any_game = true;
                if e.kickoff_ms <= now_ms {
                    any_started = true;
                }
                if !e.completed {
                    any_incomplete = true;
                }
            }
        }
        if any_game && any_started && any_incomplete {
            return GameDayWindowState::Open;
        }
    }
    GameDayWindowState::Closed
}

/// Reads a JSON value the way `Number(value)` does.
fn number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => js::to_number(s),
        Value::Array(_) | Value::Object(_) => f64::NAN,
    }
}

fn text(value: &Value) -> String {
    value
        .as_str()
        .map_or_else(|| value.to_string(), str::to_string)
}

fn list<'a>(value: &'a Value, key: &str) -> &'a [Value] {
    value[key].as_array().map_or(&[], Vec::as_slice)
}

pub fn baseline_key(feed: &Value, game: &Value, player_id: &str) -> String {
    format!(
        "{}:{}:{}:{player_id}",
        text(&feed["season"]),
        text(&feed["week"]),
        text(&game["id"])
    )
}

/// Adds the feed's projections to `baselines`, once per player and game. A stale feed, a duplicated
/// player, another week's row or a team without exactly one game adds nothing.
pub fn freeze_baselines(feed: &Value, baselines: &mut Map<String, Value>) {
    if feed["stale"].as_bool().unwrap_or(false) {
        return;
    }
    let projections = list(feed, "projections");
    for row in projections {
        let id = text(&row["id"]);
        let Some(points) = row["points"].as_f64() else {
            continue;
        };
        if projections.iter().filter(|p| text(&p["id"]) == id).count() != 1
            || number(&row["season"]) != number(&feed["season"])
            || number(&row["week"]) != number(&feed["week"])
        {
            continue;
        }
        let mut games = list(feed, "games")
            .iter()
            .filter(|g| list(g, "teams").iter().any(|t| t["team"] == row["team"]));
        let (Some(game), None) = (games.next(), games.next()) else {
            continue;
        };
        let captured = js::parse_date(&text(&feed["retrievedAt"]));
        let kickoff = js::parse_date(&text(&game["kickoff"]));
        baselines
            .entry(baseline_key(feed, game, &id))
            .or_insert_with(|| {
                json!({
                    "value": points,
                    "capturedAt": feed["retrievedAt"],
                    "gameId": game["id"],
                    "capturedPregame": game["state"] == "pre"
                        && captured.zip(kickoff).is_some_and(|(at, start)| at < start),
                })
            });
    }
}

/// True when the live feed rules `player` out of a game in progress.
pub fn player_out_for_game(player: &Value, feed: &Value, game: &Value, week: f64) -> bool {
    static OUT: LazyLock<Regex> = LazyLock::new(|| js::regex(r"^(?i:out(?: for (?:the )?game)?)$"));
    let sleeper_id = text(&player["sleeperId"]);
    if game["state"] != "in"
        || number(&feed["week"]) != week
        || player["sleeperId"].is_null()
        || sleeper_id.is_empty()
    {
        return false;
    }
    let mut matching = list(feed, "actuals")
        .iter()
        .filter(|r| text(&r["id"]) == sleeper_id);
    let (Some(row), None) = (matching.next(), matching.next()) else {
        return false;
    };
    let updated = row["updatedAt"]
        .as_i64()
        .or_else(|| js::parse_date(row["updatedAt"].as_str()?));
    let kickoff = js::parse_date(&text(&game["kickoff"]));
    let retrieved = js::parse_date(&text(&feed["retrievedAt"]));
    let (Some(updated), Some(kickoff), Some(retrieved)) = (updated, kickoff, retrieved) else {
        return false;
    };
    row["team"] == player["team"]
        && row["position"] == player["pos"]
        && number(&row["week"]) == week
        && number(&row["season"]) == number(&feed["season"])
        && OUT.is_match(js::trim(row["injury"].as_str().unwrap_or("")))
        && row["points"].is_number()
        && (kickoff..=retrieved + 300_000).contains(&updated)
}
