//! Live reference scores for the sample league. Values come from the screenshot
//! first and are replaced only by an exact Sleeper match for the sample week.

use std::collections::{BTreeMap, HashMap};

use playbook_core::sample::{sample_catalog, PracticeSeasonView, ScreenshotPlayer, SAMPLE_PLAYERS};
use serde_json::{json, Map, Value};

use crate::saved::util::{millis, to_number, Json};
use crate::state::SAMPLE_WEEK;

pub const BASELINES_KEY: &str = "pb-live-projection-baselines-v1";
const SEASON: f64 = 2026.0;
const PROVIDER: &str = "ESPN schedule/news; Sleeper PPR stats/projections (unofficial endpoints)";

/// One player of the sample workspace: catalog identity plus demo numbers, if any.
#[derive(Debug, Clone, PartialEq)]
pub struct Player {
    pub id: String,
    pub name: String,
    pub team: String,
    pub pos: String,
    pub projection: Option<f64>,
}

thread_local! {
    static PLAYERS: Vec<Player> = {
        let catalog = sample_catalog();
        catalog
            .iter()
            .map(|p| Player { id: p.id.clone(), name: p.name.clone(), team: p.team.clone(), pos: p.pos.clone(), projection: None })
            .chain(SAMPLE_PLAYERS.iter().filter(|d| !catalog.iter().any(|p| p.id == d.id)).map(|d| Player {
                id: d.id.into(),
                name: d.name.into(),
                team: d.team.into(),
                pos: d.pos.into(),
                projection: Some(d.projection),
            }))
            .collect()
    };
}

pub fn with_players<T>(f: impl FnOnce(&[Player]) -> T) -> T {
    PLAYERS.with(|p| f(p))
}

pub fn player(id: &str) -> Option<Player> {
    with_players(|all| all.iter().find(|p| p.id == id).cloned())
}

pub fn player_name(id: &str) -> String {
    player(id).map_or_else(|| id.to_string(), |p| p.name)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GameState {
    Scheduled,
    Live,
    Final,
}

#[derive(Debug, Clone, PartialEq)]
pub struct InjuryNote {
    pub status: String,
    pub label: Option<String>,
    pub source: String,
}

/// What is known about one player this week. `None` means the source has no value.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Score {
    pub actual: Option<f64>,
    pub projection: Option<f64>,
    pub host_projection: Option<f64>,
    pub game: Option<(GameState, String)>,
    pub stat_line: Option<String>,
    pub out_for_game: bool,
    pub injury: Option<InjuryNote>,
    pub baseline: Option<Baseline>,
    pub fraction_remaining: Option<f64>,
    /// True once an exact live row replaced the screenshot value.
    pub from_live_feed: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Baseline {
    pub value: f64,
    pub before_kickoff: bool,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Coverage {
    pub total: Option<f64>,
    pub subtotal: Option<f64>,
    pub covered: usize,
    pub required: usize,
}

impl Coverage {
    pub fn missing(&self) -> usize {
        self.required - self.covered
    }

    /// The full total, or the part that is covered.
    pub fn best(&self) -> Option<f64> {
        self.total.or(self.subtotal)
    }
}

pub struct LiveSeason {
    pub view: PracticeSeasonView,
    pub scores: BTreeMap<String, Score>,
    pub home: Coverage,
    pub away: Coverage,
    pub home_host: Coverage,
    pub away_host: Coverage,
}

fn round(n: f64, digits: i32) -> f64 {
    let scale = 10f64.powi(digits);
    playbook_core::js::round(n * scale) / scale
}

fn coverage(ids: &[Option<&str>], required: usize, digits: i32, value: impl Fn(&str) -> Option<f64>) -> Coverage {
    let points: Vec<f64> = ids
        .iter()
        .take(required)
        .filter_map(|id| value((*id)?))
        .map(|v| playbook_core::js::fixed(v, digits as usize))
        .collect();
    let sum = (!points.is_empty()).then(|| round(points.iter().sum(), digits));
    Coverage {
        total: sum.filter(|_| points.len() == required),
        subtotal: sum,
        covered: points.len(),
        required,
    }
}

fn from_screenshot(shot: &ScreenshotPlayer) -> Score {
    let state = match shot.game_state.as_str() {
        "in" => GameState::Live,
        "scheduled" => GameState::Scheduled,
        _ => GameState::Final,
    };
    Score {
        actual: shot.actual,
        host_projection: Some(shot.host_projection).filter(|v| v.is_finite()),
        game: (!shot.game_text.is_empty()).then(|| (state, shot.game_text.clone())),
        stat_line: Some(shot.stat_line.clone()).filter(|s| !s.is_empty()),
        injury: shot.injury.as_ref().map(|i| InjuryNote {
            status: i.status.clone(),
            label: Some(i.label.clone()).filter(|l| !l.is_empty()),
            source: i.source.clone(),
        }),
        ..Score::default()
    }
}

pub fn live_season(
    view: PracticeSeasonView,
    screenshot: &BTreeMap<String, ScreenshotPlayer>,
    feed: Option<&Value>,
    baselines: &Map<String, Value>,
) -> LiveSeason {
    let mut scores: BTreeMap<String, Score> =
        screenshot.iter().map(|(id, shot)| (id.clone(), from_screenshot(shot))).collect();
    if let Some(feed) = feed {
        apply_feed(&mut scores, feed, baselines);
    }
    let slots = view.slots.len();
    let home: Vec<Option<&str>> = view.lineup.iter().map(|id| Some(id.as_str())).collect();
    let away: Vec<Option<&str>> = view.opponent_lineup.iter().map(|id| id.as_deref()).collect();
    let actual = |id: &str| scores.get(id)?.actual;
    let host = |id: &str| scores.get(id)?.host_projection;
    let (home_actual, away_actual) = (coverage(&home, slots, 1, actual), coverage(&away, slots, 1, actual));
    let (home_host, away_host) = (coverage(&home, slots, 2, host), coverage(&away, slots, 2, host));
    LiveSeason { home: home_actual, away: away_actual, home_host, away_host, view, scores }
}

struct FeedIndex<'a> {
    feed: &'a Value,
    actuals: HashMap<String, Vec<&'a Value>>,
    projections: HashMap<String, Vec<&'a Value>>,
}

fn by_player<'a>(rows: &'a Value) -> HashMap<String, Vec<&'a Value>> {
    let mut map: HashMap<String, Vec<&Value>> = HashMap::new();
    for row in rows.list() {
        map.entry(row.s("id")).or_default().push(row);
    }
    map
}

fn only<'a>(rows: &HashMap<String, Vec<&'a Value>>, id: &str) -> Option<&'a Value> {
    match rows.get(id).map(Vec::as_slice) {
        Some([row]) => Some(row),
        _ => None,
    }
}

impl FeedIndex<'_> {
    fn covers_week(&self) -> bool {
        to_number(self.feed.at("season")) == SEASON && to_number(self.feed.at("week")) == f64::from(SAMPLE_WEEK)
    }

    /// The one row for this player, when season, week, position and team all agree.
    fn exact(&self, rows: &HashMap<String, Vec<&Value>>, sleeper: &str, p: &Player) -> Option<Value> {
        let row = only(rows, sleeper)?;
        (to_number(row.at("season")) == SEASON
            && to_number(row.at("week")) == f64::from(SAMPLE_WEEK)
            && row.s("position") == p.pos
            && row.s("team") == p.team)
            .then(|| row.clone())
    }

    fn injury(&self, sleeper: &str, p: &Player) -> Option<InjuryNote> {
        let row = only(&self.projections, sleeper)?;
        let status = row.at("injury").as_str()?.trim();
        (row.s("position") == p.pos && row.s("team") == p.team && !status.is_empty())
            .then(|| InjuryNote { status: status.into(), label: None, source: "Sleeper".into() })
    }
}

fn game_for<'a>(feed: &'a Value, team: &str) -> Option<&'a Value> {
    let mut games = feed.at("games").list().iter().filter(|g| g.at("teams").list().iter().any(|t| t.s("team") == team));
    let game = games.next()?;
    games.next().is_none().then_some(game)
}

fn apply_feed(scores: &mut BTreeMap<String, Score>, feed: &Value, baselines: &Map<String, Value>) {
    let index = FeedIndex { feed, actuals: by_player(feed.at("actuals")), projections: by_player(feed.at("projections")) };
    if !index.covers_week() {
        return;
    }
    let mut identities: HashMap<String, Vec<&Value>> = HashMap::new();
    for row in feed.at("identities").list() {
        identities.entry(row.s("id")).or_default().push(row);
    }
    let known = feed.s("provider") == PROVIDER;
    with_players(|players| {
        let sleeper_ids: Vec<Option<String>> = players
            .iter()
            .map(|p| {
                let mut matches = identities.get(&p.id)?.iter().filter(|i| i.s("team") == p.team && i.s("position") == p.pos);
                let id = matches.next()?.s("sleeperId");
                (matches.next().is_none() && !id.is_empty()).then_some(id)
            })
            .collect();
        let mut uses: HashMap<&str, usize> = HashMap::new();
        for id in sleeper_ids.iter().flatten() {
            *uses.entry(id).or_default() += 1;
        }
        for (p, sleeper) in players.iter().zip(&sleeper_ids) {
            let Some(sleeper) = sleeper else { continue };
            let unique = uses.get(sleeper.as_str()) == Some(&1);
            let game = game_for(feed, &p.team);
            let actual = (known && unique)
                .then(|| index.exact(&index.actuals, sleeper, p))
                .flatten()
                .and_then(|row| row.n("points"));
            let baseline = game
                .and_then(|g| baselines.get(&baseline_key(feed, g, sleeper)))
                .and_then(|b| Some(Baseline { value: b.n("value")?, before_kickoff: b.has("capturedPregame") }));
            let out_for_game = game.is_some_and(|g| out_for_game(&index, p, sleeper, g));
            let (projection, fraction_remaining) =
                estimate(actual, baseline.as_ref().map(|b| b.value), game.unwrap_or(&Value::Null), out_for_game);
            let injury = if unique { index.injury(sleeper, p) } else { None };
            if actual.is_none() && projection.is_none() && !out_for_game && injury.is_none() {
                continue;
            }
            let score = scores.entry(p.id.clone()).or_default();
            score.actual = actual.or(score.actual);
            score.injury = injury.or(score.injury.take());
            score.projection = projection;
            score.out_for_game = out_for_game;
            score.baseline = baseline;
            score.fraction_remaining = fraction_remaining;
            score.from_live_feed = true;
        }
    });
}

fn baseline_key(feed: &Value, game: &Value, id: &str) -> String {
    format!("{}:{}:{}:{id}", feed.s("season"), feed.s("week"), game.s("id"))
}

/// Keeps the first projection seen for each game, so live estimates have a fixed start.
pub fn freeze_baselines(feed: &Value, baselines: &mut Map<String, Value>) {
    if feed.has("stale") {
        return;
    }
    let rows = by_player(feed.at("projections"));
    for row in feed.at("projections").list() {
        let id = row.s("id");
        let same_week = to_number(row.at("season")) == to_number(feed.at("season"))
            && to_number(row.at("week")) == to_number(feed.at("week"));
        let (Some(_), Some(points), true) = (only(&rows, &id), row.n("points"), same_week) else { continue };
        let Some(game) = game_for(feed, &row.s("team")) else { continue };
        let captured = feed.at("retrievedAt");
        let before_kickoff = game.s("state") == "pre"
            && matches!((millis(captured), millis(game.at("kickoff"))), (Some(c), Some(k)) if c < k);
        baselines.entry(baseline_key(feed, game, &id)).or_insert_with(|| {
            json!({"value": points, "capturedAt": captured, "gameId": game.at("id"), "capturedPregame": before_kickoff})
        });
    }
}

fn out_for_game(index: &FeedIndex<'_>, p: &Player, sleeper: &str, game: &Value) -> bool {
    if game.s("state") != "in" {
        return false;
    }
    let Some(row) = index.exact(&index.actuals, sleeper, p) else { return false };
    let status = row.s("injury").trim().to_lowercase();
    let listed_out = matches!(status.as_str(), "out" | "out for game" | "out for the game");
    let updated = millis(row.at("updatedAt"));
    listed_out
        && row.n("points").is_some()
        && matches!(
            (updated, millis(game.at("kickoff")), millis(index.feed.at("retrievedAt"))),
            (Some(u), Some(k), Some(r)) if u >= k && u <= r + 300_000.0
        )
}

/// Current points plus the frozen baseline for the regulation time that is left.
fn estimate(actual: Option<f64>, baseline: Option<f64>, game: &Value, out: bool) -> (Option<f64>, Option<f64>) {
    let state = game.s("state");
    let fraction = if state == "in" && out || game.has("completed") || state == "post" {
        Some(0.0)
    } else if state == "pre" {
        Some(1.0)
    } else if state == "in" {
        fraction_left(game)
    } else {
        None
    };
    let value = match fraction {
        _ if state == "pre" => baseline,
        Some(0.0) => actual,
        Some(f) => actual.zip(baseline).map(|(a, b)| a + b * f),
        None => None,
    };
    (value, fraction)
}

fn fraction_left(game: &Value) -> Option<f64> {
    let period = game.n("period");
    if period.is_some_and(|p| p > 4.0) {
        return Some(0.0);
    }
    if game.s("detail").to_lowercase().contains("halftime") {
        return Some(0.5);
    }
    let period = period.filter(|p| p.fract() == 0.0 && *p >= 1.0)?;
    let clock = game.s("clock");
    let (minutes, seconds) = clock.split_once(':')?;
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if !digits(minutes) || minutes.len() > 2 || !digits(seconds) || seconds.len() != 2 {
        return None;
    }
    let (m, s): (f64, f64) = (minutes.parse().ok()?, seconds.parse().ok()?);
    (m <= 15.0 && s < 60.0 && (m < 15.0 || s == 0.0)).then(|| ((4.0 - period) * 900.0 + m * 60.0 + s) / 3600.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_live_estimate_uses_the_time_left() {
        let game = json!({"state": "in", "period": 3, "clock": "15:00"});
        assert_eq!(estimate(Some(10.0), Some(20.0), &game, false), (Some(20.0), Some(0.5)));
        assert_eq!(estimate(Some(10.0), Some(20.0), &game, true), (Some(10.0), Some(0.0)));
        assert_eq!(estimate(Some(10.0), None, &game, false).0, None);
        assert_eq!(estimate(None, Some(9.0), &json!({"state": "pre"}), false).0, Some(9.0));
        assert_eq!(fraction_left(&json!({"period": 2, "clock": "15:30"})), None);
        assert_eq!(fraction_left(&json!({"period": 2, "detail": "Halftime"})), Some(0.5));
        assert_eq!(fraction_left(&json!({"period": 5})), Some(0.0));
    }

    #[test]
    fn partial_lineups_have_a_subtotal_only() {
        let c = coverage(&[Some("a"), None, Some("b")], 3, 1, |id| (id == "a").then_some(1.25));
        assert_eq!((c.total, c.subtotal, c.covered, c.missing()), (None, Some(1.3), 1, 2));
    }
}
