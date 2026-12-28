//! Forecast lookups and the lineup check. Missing values stay missing with a reason;
//! nothing here estimates points.

use serde_json::Value;

use super::util::{esc, fixed, short_time, to_number, when, Json};

const PROVIDER: &str = "ESPN schedule/news; Sleeper PPR stats/projections (unofficial endpoints)";

#[derive(Debug, Clone, PartialEq)]
pub struct Forecast {
    pub points: Option<f64>,
    /// Short text shown under the number.
    pub note: String,
    /// Full source description.
    pub text: String,
}

impl Forecast {
    fn missing(reason: impl Into<String>) -> Self {
        let reason = reason.into();
        Self { points: None, note: reason.clone(), text: reason }
    }
}

#[derive(Clone, Copy)]
pub enum Metric {
    Projections,
    Actuals,
}

impl Metric {
    fn key(self) -> &'static str {
        match self {
            Self::Projections => "projections",
            Self::Actuals => "actuals",
        }
    }
}

fn same_number(a: &Value, b: f64) -> bool {
    to_number(a) == b
}

fn sleeper_matches(players: &[Value], id: &str) -> usize {
    players.iter().filter(|p| p.s("sleeperId") == id).count()
}

/// Sleeper points for one player, only when the feed, week and identity all match exactly.
pub fn reference(player: &Value, players: &[Value], feed: &Value, season: f64, week: f64, metric: Metric) -> Forecast {
    match reference_row(player, players, feed, season, week, metric) {
        Err(reason) => Forecast::missing(reason),
        Ok(row) => {
            let or_unknown = |v: &Value| if v.yes() { v.text() } else { "unknown".into() };
            let text = format!(
                "Sleeper pts_ppr reference; updated {}; retrieved {}",
                or_unknown(row.at("updatedAt")),
                or_unknown(feed.at("retrievedAt"))
            );
            Forecast { points: row.n("points"), note: text.clone(), text }
        }
    }
}

/// The matching Sleeper row, or the reason there is none.
pub fn reference_row<'a>(
    player: &Value,
    players: &[Value],
    feed: &'a Value,
    season: f64,
    week: f64,
    metric: Metric,
) -> Result<&'a Value, &'static str> {
    if !feed.yes() {
        return Err("Football feed unavailable");
    }
    if feed.s("provider") != PROVIDER {
        return Err("Unsupported forecast source");
    }
    if feed.has("stale") {
        return Err("Football feed stale");
    }
    if !same_number(feed.at("season"), season) || !same_number(feed.at("week"), week) {
        return Err("Feed season/week mismatch");
    }
    if !player.has("sleeperId") {
        return Err("Sleeper identity unavailable");
    }
    let id = player.s("sleeperId");
    if sleeper_matches(players, &id) != 1 {
        return Err("Ambiguous catalog identity");
    }
    let rows: Vec<&Value> = feed.at(metric.key()).list().iter().filter(|r| r.s("id") == id).collect();
    let row = match rows.as_slice() {
        [row] => *row,
        [] => return Err("Provider row unavailable"),
        _ => return Err("Ambiguous provider identity"),
    };
    if !same_number(row.at("season"), season) || !same_number(row.at("week"), week) {
        return Err("Row season/week mismatch");
    }
    if row.at("position") != player.at("pos") || row.at("team") != player.at("team") {
        return Err("Provider context mismatch");
    }
    if row.n("points").is_none() {
        return Err("Provider points unavailable");
    }
    Ok(row)
}

#[derive(Debug, Clone, PartialEq)]
pub struct Coverage {
    /// Set only when every starting slot has points.
    pub total: Option<f64>,
    pub subtotal: Option<f64>,
    pub covered: usize,
    pub required: usize,
}

pub fn coverage(slots: &[Option<f64>]) -> Coverage {
    let covered: Vec<f64> = slots.iter().copied().flatten().collect();
    let subtotal = (!covered.is_empty()).then(|| covered.iter().sum());
    Coverage {
        total: subtotal.filter(|_| covered.len() == slots.len()),
        subtotal,
        covered: covered.len(),
        required: slots.len(),
    }
}

impl Coverage {
    pub fn text(&self) -> String {
        let missing = self.required - self.covered;
        let partial = match self.subtotal {
            Some(n) if missing > 0 => format!("; partial subtotal {}", fixed(n, 1)),
            _ => String::new(),
        };
        format!("{}/{} starting slots covered; {missing} missing{partial}", self.covered, self.required)
    }
}

/// Sleeper injury status under the same strict identity rules. No match means no status.
pub fn injury_status(player: &Value, players: &[Value], feed: &Value, season: f64, week: f64) -> Option<String> {
    if !feed.yes()
        || feed.has("stale")
        || !same_number(feed.at("season"), season)
        || !same_number(feed.at("week"), week)
        || !player.has("sleeperId")
    {
        return None;
    }
    let id = player.s("sleeperId");
    if sleeper_matches(players, &id) != 1 {
        return None;
    }
    let rows: Vec<&Value> = feed.at("projections").list().iter().filter(|r| r.s("id") == id).collect();
    let [row] = rows.as_slice() else { return None };
    if row.at("position") != player.at("pos") || row.at("team") != player.at("team") {
        return None;
    }
    let status = row.at("injury").as_str().unwrap_or("").trim();
    (!status.is_empty()).then(|| status.to_string())
}

/// The Playbook model's forecast. Never mixed with Sleeper numbers.
pub fn model(forecast: &Value, id: &str, position: &str) -> Forecast {
    if !forecast.yes() {
        return Forecast::missing("No Playbook model forecast for this week");
    }
    let Some(row) = forecast.at("players").get(id).filter(|r| r.yes()) else {
        return Forecast::missing("Not in the Playbook model forecast");
    };
    let Some(points) = row.n("points") else {
        let reason = if row.has("reason") { row.s("reason") } else { "not provided".into() };
        return Forecast::missing(format!("No model forecast: {}", reason.replace('_', " ").to_lowercase()));
    };
    let range = match (row.n("low"), row.n("high")) {
        (Some(low), Some(high)) => format!("Range {}\u{2013}{}", fixed(low, 1), fixed(high, 1)),
        _ => "No range provided".into(),
    };
    let version = forecast.at("models").get(position).map(|m| m.s("version")).filter(|v| !v.is_empty());
    let text = format!(
        "Playbook model {}; issued {}. {range}",
        version.as_deref().unwrap_or("version unknown"),
        short_time(forecast.at("issuedAt"))
    );
    Forecast { points: Some(points), note: range, text }
}

pub fn model_note(forecast: &Value) -> String {
    if !forecast.yes() {
        return "No Playbook model forecast has been published for this week.".into();
    }
    format!("Playbook model forecast issued {}. PPR points if the player plays; injuries can remove a player but do not adjust points. Blank means no forecast, not zero. Each player card shows the model version.", short_time(forecast.at("issuedAt")))
}

// --- Lineup check ---------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Level {
    Bad,
    Warn,
    Info,
}

impl Level {
    fn key(self) -> &'static str {
        match self {
            Self::Bad => "bad",
            Self::Warn => "warn",
            Self::Info => "info",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Alert {
    pub level: Level,
    pub slot: String,
    pub text: String,
    pub source: Option<String>,
}

pub struct Injury {
    pub status: String,
    pub source: String,
}

pub struct Starter {
    pub slot: String,
    pub player: Option<Value>,
    pub injury: Option<Injury>,
    pub out_for_game: bool,
}

const SEVERE: [&str; 9] = ["out", "o", "ir", "injured reserve", "pup", "suspended", "sus", "nfi", "cov"];

pub fn lineup_alerts(starters: &[Starter], week: u8) -> Vec<Alert> {
    let mut alerts: Vec<Alert> = starters.iter().filter_map(|s| starter_alert(s, week)).collect();
    alerts.sort_by_key(|a| a.level);
    alerts
}

fn starter_alert(starter: &Starter, week: u8) -> Option<Alert> {
    let slot = &starter.slot;
    let alert = |level, text: String, source| Some(Alert { level, slot: slot.clone(), text, source });
    let Some(player) = &starter.player else {
        return alert(Level::Bad, format!("{slot} slot is empty"), None);
    };
    let name = player.s("name");
    if player.n("bye") == Some(f64::from(week)) {
        return alert(Level::Bad, format!("{name} is on bye in week {week}"), None);
    }
    if starter.out_for_game {
        return alert(Level::Bad, format!("{name} is out for this game (live source)"), None);
    }
    let injury = starter.injury.as_ref()?;
    let status = injury.status.to_lowercase();
    let source = Some(injury.source.clone());
    if SEVERE.iter().any(|s| status.starts_with(s)) {
        alert(Level::Bad, format!("{name} is listed {}", injury.status), source)
    } else if matches!(status.as_str(), "doubtful" | "d") {
        alert(Level::Warn, format!("{name} is listed doubtful"), source)
    } else if matches!(status.as_str(), "questionable" | "q") {
        alert(Level::Info, format!("{name} is listed questionable"), source)
    } else {
        alert(Level::Info, format!("{name}: {}", injury.status), source)
    }
}

pub fn lineup_check_html(alerts: &[Alert], starters: &[Starter], feed_note: &str) -> String {
    let total = starters.len();
    let filled = starters.iter().filter(|s| s.player.is_some()).count();
    let note = when(!feed_note.is_empty(), format!(" {}", esc(feed_note)));
    if alerts.is_empty() {
        return format!("<section class=\"pb-lineup-check is-clear\" aria-label=\"Lineup check\"><span class=\"pb-lc-dot\" aria-hidden=\"true\"></span><div><strong>Lineup check</strong><p>All {total} starting slots are filled. No bye weeks or reported injuries among your starters.{note}</p></div></section>");
    }
    let tone = if alerts.iter().any(|a| a.level == Level::Bad) { " is-bad" } else { " is-warn" };
    let items: String = alerts
        .iter()
        .map(|a| {
            format!(
                "<li data-level=\"{}\"><span class=\"pb-lc-slot\">{}</span>{}{}</li>",
                a.level.key(),
                esc(&a.slot),
                esc(&a.text),
                a.source.as_ref().map(|s| format!(" <small>{}</small>", esc(s))).unwrap_or_default()
            )
        })
        .collect();
    format!(
        "<section class=\"pb-lineup-check{tone}\" aria-label=\"Lineup check\"><span class=\"pb-lc-dot\" aria-hidden=\"true\"></span><div><strong>Lineup check · {} {}</strong><ul>{items}</ul><p class=\"source-note\">{filled}/{total} slots filled.{note}</p></div></section>",
        alerts.len(),
        if alerts.len() == 1 { "issue" } else { "issues" }
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn feed() -> Value {
        json!({"provider": PROVIDER, "season": 2026, "week": 3, "retrievedAt": "t",
            "projections": [{"id": "9", "season": 2026, "week": 3, "position": "WR", "team": "GB", "points": 11.5, "injury": " Questionable "}]})
    }

    #[test]
    fn reference_needs_an_exact_match() {
        let player = json!({"id": "a", "sleeperId": "9", "pos": "WR", "team": "GB"});
        let players = [player.clone()];
        let get = |feed: &Value, week| reference(&player, &players, feed, 2026.0, week, Metric::Projections);
        assert_eq!(get(&feed(), 3.0).points, Some(11.5));
        assert_eq!(get(&feed(), 4.0).note, "Feed season/week mismatch");
        assert_eq!(get(&Value::Null, 3.0).note, "Football feed unavailable");
        let twice = [player.clone(), player.clone()];
        assert_eq!(reference(&player, &twice, &feed(), 2026.0, 3.0, Metric::Projections).note, "Ambiguous catalog identity");
        assert_eq!(injury_status(&player, &players, &feed(), 2026.0, 3.0).as_deref(), Some("Questionable"));
    }

    #[test]
    fn a_partial_lineup_has_no_total() {
        let c = coverage(&[Some(10.0), None]);
        assert_eq!((c.total, c.subtotal), (None, Some(10.0)));
        assert_eq!(c.text(), "1/2 starting slots covered; 1 missing; partial subtotal 10.0");
        assert_eq!(coverage(&[Some(1.0), Some(2.0)]).total, Some(3.0));
    }

    #[test]
    fn alerts_put_the_worst_first() {
        let starter = |slot: &str, player: Option<Value>, status: Option<&str>| Starter {
            slot: slot.into(),
            player,
            injury: status.map(|s| Injury { status: s.into(), source: "Sleeper".into() }),
            out_for_game: false,
        };
        let alerts = lineup_alerts(
            &[starter("QB", Some(json!({"name": "A"})), Some("Questionable")), starter("RB", None, None), starter("WR", Some(json!({"name": "B", "bye": 4})), None)],
            4,
        );
        let texts: Vec<&str> = alerts.iter().map(|a| a.text.as_str()).collect();
        assert_eq!(texts, ["RB slot is empty", "B is on bye in week 4", "A is listed questionable"]);
    }
}
