//! The player card: a seven-tab dialog with research, live estimate, comparison,
//! league discussion and the watchlist button. One card is open at a time; its
//! state lives here and one set of document listeners serves every card.

use std::cell::RefCell;

use playbook_core::charts::render_sparkline_svg;
use playbook_core::live::{baseline_key, estimate_from_clock, player_out_for_game, GameClock};
use playbook_core::sample::{has_local_portrait, team_palette};
use serde_json::{json, Map, Value};
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;
use web_sys::{Element, HtmlFormElement};

use crate::api::{api_get, api_post, by_id, id_of, dispatch_custom_event};
use crate::dom::{
    active_element, attr, close_dialog, closest, create, data, doc, emit, esc, find, find_all, fixed, focus_quietly,
    has_class, key_of, on_document, on_document_capture, page_hidden, pick, q, set_disabled, show_dialog,
    target_element, value_of, Timer,
};
use crate::saved::fantasy::{self, Context};
use crate::saved::forecast::{self, Metric};
use crate::saved::util::{encode, form_values, join, short_time, submit_button, to_number, Json};
use crate::{sample, sample_live, shell};

const RESEARCH_FAILED: &str = "Player research is unavailable; other sourced values are retained.";
const REFRESH_MS: f64 = 60_000.0;
const DEFAULT_SEASON: i64 = 2026;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Tab {
    Overview,
    News,
    GameLog,
    Stats,
    Projections,
    Compare,
    Discussion,
}

const TABS: [(Tab, &str); 7] = [
    (Tab::Overview, "Overview"),
    (Tab::News, "News"),
    (Tab::GameLog, "Game log"),
    (Tab::Stats, "Stats"),
    (Tab::Projections, "Projections"),
    (Tab::Compare, "Compare"),
    (Tab::Discussion, "Discussion"),
];

type Columns = &'static [(&'static str, &'static str)];

const STAT_GROUPS: [(&str, Columns); 4] = [
    (
        "Passing",
        &[("passCompletions", "CMP"), ("passAttempts", "ATT"), ("passYards", "YDS"), ("passTD", "TD"), ("interceptions", "INT")],
    ),
    ("Rushing", &[("rushAttempts", "ATT"), ("rushYards", "YDS"), ("rushTD", "TD")]),
    ("Receiving", &[("targets", "TGT"), ("receptions", "REC"), ("receiveYards", "YDS"), ("receiveTD", "TD")]),
    ("Misc", &[("fumblesLost", "FUM lost"), ("twoPoint", "2PT")]),
];

fn default_group(position: &str) -> usize {
    match position {
        "QB" => 0,
        "RB" => 1,
        _ => 2,
    }
}

/// Research for the season on screen. A refresh keeps the last data visible.
#[derive(Debug, Clone, PartialEq)]
enum Research {
    Loading { seq: u64 },
    Ready { data: Value },
    Refreshing { seq: u64, data: Value },
    Failed { last: Option<Value> },
}

impl Research {
    fn data(&self) -> Option<&Value> {
        match self {
            Self::Ready { data } | Self::Refreshing { data, .. } => Some(data),
            Self::Failed { last } => last.as_ref(),
            Self::Loading { .. } => None,
        }
    }

    /// Starts a request, keeping whatever is already on screen.
    fn load(self, seq: u64) -> Self {
        match self {
            Self::Ready { data } | Self::Refreshing { data, .. } | Self::Failed { last: Some(data) } => {
                Self::Refreshing { seq, data }
            }
            Self::Loading { .. } | Self::Failed { last: None } => Self::Loading { seq },
        }
    }

    /// Applies a reply. `None` when the reply belongs to an older request.
    fn settle(&self, reply_to: u64, reply: Option<Value>) -> Option<Self> {
        let last = match self {
            Self::Loading { seq } if *seq == reply_to => None,
            Self::Refreshing { seq, data } if *seq == reply_to => Some(data.clone()),
            _ => return None,
        };
        Some(match reply {
            Some(data) => Self::Ready { data },
            None => Self::Failed { last },
        })
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Compare {
    None,
    Loading { seq: u64, other: String },
    Ready { other: String, data: Value },
    Failed { other: String },
}

impl Compare {
    fn other(&self) -> &str {
        match self {
            Self::None => "",
            Self::Loading { other, .. } | Self::Ready { other, .. } | Self::Failed { other } => other,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Watch {
    Loading,
    Idle { saved: bool },
    Saving { saved: bool },
    Unavailable,
}

/// Who holds the player, which decides the footer actions.
#[derive(Debug, Clone, PartialEq)]
enum Holder {
    Free,
    Mine { label: String },
    Other { id: String, label: String },
}

impl Holder {
    fn label(&self) -> &str {
        match self {
            Self::Free => "Free agent",
            Self::Mine { label } | Self::Other { label, .. } => label,
        }
    }
}

enum Source {
    Sample,
    Saved { league: String, locked: bool },
}

struct Card {
    dialog: Element,
    source: Source,
    player: Value,
    players: Vec<Value>,
    league_name: String,
    holder: Holder,
    slot: Option<String>,
    /// Points imported by the league, used for the current season when present.
    imported: Vec<Value>,
    playbook: forecast::Forecast,
    first_season: i64,
    first_week: u8,
    season: i64,
    tab: Tab,
    group: usize,
    feed: Option<Value>,
    research: Research,
    compare: Compare,
    watch: Watch,
    seq: u64,
    refresh: Option<Timer>,
}

thread_local! {
    static CARD: RefCell<Option<Card>> = const { RefCell::new(None) };
}

/// Runs `f` on the open card. The dialog check keeps late replies off a newer card.
fn with_card<T>(dialog: &Element, f: impl FnOnce(&mut Card) -> T) -> Option<T> {
    CARD.with_borrow_mut(|card| card.as_mut().filter(|c| c.dialog == *dialog && c.dialog.is_connected()).map(f))
}

impl Card {
    fn is_sample(&self) -> bool {
        matches!(self.source, Source::Sample)
    }

    fn id(&self) -> String {
        self.player.s("id")
    }

    fn week(&self) -> u8 {
        if self.season == self.first_season {
            self.first_week
        } else {
            18
        }
    }

    fn next_seq(&mut self) -> u64 {
        self.seq += 1;
        self.seq
    }

    fn view(&self, player: &Value, pack: Option<&Value>) -> View {
        research_view(pack, self.feed.as_ref(), player, &self.players, self.season, self.week(), &sample::baselines())
    }

    fn uses_imports(&self) -> bool {
        self.season == self.first_season && !self.imported.is_empty()
    }

    fn history(&self, view: &View) -> Vec<Value> {
        if self.uses_imports() {
            self.imported.clone()
        } else {
            view.history.clone()
        }
    }

    fn history_label(&self) -> &'static str {
        if self.uses_imports() {
            "League PPR imports"
        } else {
            "Sleeper PPR reference"
        }
    }
}

// --- Research view --------------------------------------------------------

/// Everything the tabs show about one player, merged from research and the live feed.
#[derive(Debug, Clone, PartialEq)]
struct View {
    player: Value,
    game: Value,
    actual: Option<f64>,
    baseline: Option<f64>,
    estimate: Option<f64>,
    remaining: Option<f64>,
    out_for_game: bool,
    /// `None` when no baseline was frozen from the feed.
    captured_pregame: Option<bool>,
    injury: String,
    stats: Value,
    history: Vec<Value>,
    schedule: Vec<Value>,
    news: Vec<Value>,
    metrics: Value,
    provider_updated: Value,
    as_of: Value,
    stale: bool,
}

/// True when a research reply is about this player, season and week.
fn describes(pack: &Value, id: &str, season: i64, week: u8) -> bool {
    let same = |key: &str, want: f64| pack.get(key).is_none_or(|v| to_number(v) == want);
    pack.s("player.id") == id && same("season", season as f64) && same("week", f64::from(week))
}

fn first_yes<'a>(values: impl IntoIterator<Item = &'a Value>) -> Value {
    values.into_iter().find(|v| v.yes()).cloned().unwrap_or(Value::Null)
}

fn research_view(
    pack: Option<&Value>,
    feed: Option<&Value>,
    player: &Value,
    players: &[Value],
    season: i64,
    week: u8,
    baselines: &Map<String, Value>,
) -> View {
    let id = player.s("id");
    let pack = pack.filter(|p| describes(p, &id, season, week)).unwrap_or(&Value::Null);
    let feed = feed.unwrap_or(&Value::Null);
    let mut p = player.clone();
    if let (Some(into), Some(from)) = (p.as_object_mut(), pack.at("player").as_object()) {
        into.extend(from.iter().map(|(k, v)| (k.clone(), v.clone())));
        if !from.get("pos").is_some_and(Json::yes) {
            into.insert("pos".into(), player.at("pos").clone());
        }
    }
    if !p.has("sleeperId") {
        let mut same = feed.at("identities").list().iter().filter(|i| {
            i.at("id") == p.at("id") && i.at("position") == p.at("pos") && i.at("team") == p.at("team")
        });
        if let (Some(found), None) = (same.next(), same.next()) {
            p["sleeperId"] = found.at("sleeperId").clone();
        }
    }
    let cohort: Vec<Value> = players.iter().map(|other| if other.s("id") == id { p.clone() } else { other.clone() }).collect();
    let (year, wk) = (season as f64, f64::from(week));
    let row = |metric| forecast::reference_row(&p, &cohort, feed, year, wk, metric).ok();
    let (actual_row, projection_row) = (row(Metric::Actuals), row(Metric::Projections));

    let feed_covers = to_number(feed.at("season")) == year && to_number(feed.at("week")) == wk;
    let feed_game = || {
        let plays = |g: &&Value| g.at("teams").list().iter().any(|t| t.at("team") == p.at("team"));
        feed.at("games").list().iter().find(plays).filter(|_| feed_covers).cloned().unwrap_or(Value::Null)
    };
    let current = pack.at("current");
    let game = if current.has("game") { current.at("game").clone() } else { feed_game() };
    let frozen = (feed.yes() && game.yes() && p.has("sleeperId"))
        .then(|| baselines.get(&baseline_key(feed, &game, &p.s("sleeperId"))))
        .flatten();

    let actual = current.n("actual").or_else(|| actual_row?.n("points"));
    let baseline = frozen
        .and_then(|b| b.n("value"))
        .or_else(|| current.n("baseline"))
        .or_else(|| projection_row?.n("points"));
    let out_for_game = feed.yes() && game.yes() && player_out_for_game(&p, feed, &game, wk);
    let estimate = estimate_from_clock(actual, baseline, &GameClock::from_json(&game), out_for_game);
    let updated = |row: Option<&Value>| row.map(|r| r.at("updatedAt").clone()).unwrap_or(Value::Null);
    View {
        actual,
        baseline,
        estimate: estimate.value,
        remaining: estimate.fraction_remaining,
        out_for_game,
        captured_pregame: frozen.and_then(|b| b.at("capturedPregame").as_bool()),
        injury: first_yes([pack.at("player.injury"), current.at("injury")]).text().trim().to_string(),
        stats: current.at("stats").clone(),
        history: pack.at("history").list().to_vec(),
        schedule: pack.at("schedule").list().to_vec(),
        news: pack.at("news").list().to_vec(),
        metrics: pack.at("metrics").clone(),
        provider_updated: first_yes([current.at("asOf"), &updated(actual_row), &updated(projection_row)]),
        as_of: first_yes([pack.at("asOf"), feed.at("retrievedAt")]),
        stale: pack.has("stale") || feed.has("stale"),
        game,
        player: p,
    }
}

/// League-imported points by week, unless the season uses shared provider imports.
fn imported_history(season: &Value, id: &str) -> Vec<Value> {
    if season.at("imports").list().iter().any(|i| !i.has("league")) {
        return Vec::new();
    }
    let mut rows: Vec<(i64, Value)> = season
        .at("playerScores")
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(week, scores)| {
            let points = scores.get(id)?.num()?;
            let stats = season.at("playerStats").get(week).and_then(|s| s.get(id)).cloned().unwrap_or(Value::Null);
            let week: i64 = week.parse().ok()?;
            Some((week, json!({"week": week, "points": points, "stats": stats})))
        })
        .collect();
    rows.sort_by_key(|(week, _)| *week);
    rows.into_iter().map(|(_, row)| row).collect()
}

/// `is-…` class for an injury designation.
fn injury_tone(text: &str, out_for_game: bool) -> &'static str {
    let s = text.to_lowercase();
    if out_for_game || s.starts_with('o') {
        "is-out"
    } else if ["ir", "injured reserve", "pup", "suspended"].iter().any(|word| s.contains(word)) {
        "is-ir"
    } else if s.starts_with('q') || s.starts_with('d') {
        "is-q"
    } else if s.is_empty() {
        ""
    } else {
        "is-reported"
    }
}

// --- HTML -----------------------------------------------------------------

fn number(n: Option<f64>) -> String {
    n.filter(|n| n.is_finite()).map_or_else(|| "—".into(), |n| fixed(n, 1))
}

fn percent(n: Option<f64>) -> String {
    n.map_or_else(|| "—".into(), |n| format!("{}%", fixed(n, 1)))
}

fn date(v: &Value) -> String {
    crate::saved::util::millis(v).map_or_else(|| "Time unavailable".into(), |_| short_time(v))
}

fn or_dash(v: &Value) -> String {
    if v.is_null() { "—".into() } else { esc(&v.text()) }
}

fn empty(title: &str, body: &str) -> String {
    format!(r#"<div class="player-card-empty"><h4>{title}</h4><p>{body}</p></div>"#)
}

fn table(head: &[String], rows: &str) -> String {
    let cells: String = head.iter().map(|t| format!("<th>{}</th>", esc(t))).collect();
    let rows = if rows.is_empty() {
        format!(r#"<tr><td colspan="{}">No recorded rows for this season.</td></tr>"#, head.len())
    } else {
        rows.into()
    };
    format!(r#"<div class="table-scroll"><table class="saved-data-table"><thead><tr>{cells}</tr></thead><tbody>{rows}</tbody></table></div>"#)
}

fn scored(history: &[Value]) -> Vec<f64> {
    history.iter().filter_map(|r| r.n("points")).collect()
}

fn hero(card: &Card, view: &View) -> String {
    let p = &view.player;
    let id = card.id();
    let remote = p.has("sleeperId").then(|| format!("https://sleepercdn.com/content/nfl/players/{}.jpg", p.e("sleeperId")));
    let portrait = match (has_local_portrait(&id), remote) {
        (true, remote) => {
            let fallback = remote.map_or_else(|| "this.remove()".into(), |url| format!("this.onerror=null;this.src='{url}'"));
            format!(r#"<img class="player-card-portrait" src="portraits/{}.jpg" alt="" onerror="{fallback}">"#, esc(&id))
        }
        (false, Some(url)) => format!(r#"<img class="player-card-portrait" src="{url}" alt="" onerror="this.remove()">"#),
        (false, None) => String::new(),
    };
    let or = |key: &str, missing: &str| if p.has(key) { p.e(key) } else { missing.into() };
    let standing = match (&card.slot, &card.holder) {
        (Some(slot), _) => format!("In your {} slot", esc(slot)),
        (None, Holder::Free) => "Free agent".into(),
        (None, holder) => format!("Rostered by {}", esc(holder.label())),
    };
    format!(
        r#"<img class="player-club-mark" src="https://a.espncdn.com/i/teamlogos/nfl/500/{}.png" alt=""><div class="player-card-hero-copy"><span>{}{} / {}{}</span><h3>{}</h3><p>{standing}{}</p><p>{} regular season / Sleeper PPR</p></div>{portrait}"#,
        or("team", "nfl").to_lowercase(),
        or("pos", "Position unavailable"),
        if p.at("number").is_null() { String::new() } else { format!(" #{}", p.e("number")) },
        or("team", "Team unavailable"),
        if p.has("bye") { format!(" / Bye {}", p.e("bye")) } else { String::new() },
        p.e("name"),
        pick(card.is_sample(), " / Sample league", ""),
        card.season,
    )
}

fn metrics(card: &Card, view: &View) -> String {
    let points = scored(&card.history(view));
    let sum = (!points.is_empty()).then(|| points.iter().sum::<f64>());
    let total = view.metrics.n("seasonPoints").or(sum);
    let average = view.metrics.n("averagePoints").or_else(|| Some(total.filter(|_| sum.is_some())? / points.len() as f64));
    let rank = view.metrics.n("positionRank").map_or_else(|| "—".into(), |r| format!("{} {r}", view.player.e("pos")));
    [
        ("Position rank", rank),
        ("Average PPR", number(average) + &render_sparkline_svg(&points)),
        ("Season PPR", number(total)),
        ("Rostered", percent(view.metrics.n("rosteredPercent"))),
        ("Bye week", or_dash(view.player.at("bye"))),
    ]
    .iter()
    .map(|(label, value)| format!("<div><strong>{value}</strong><small>{label}</small></div>"))
    .collect()
}

fn injury(view: &View) -> String {
    let tone = injury_tone(&view.injury, view.out_for_game);
    let dot = pick(!matches!(tone, "" | "is-reported"), r#"<i class="op-dot" aria-hidden="true"></i>"#, "");
    let text = match (view.out_for_game, view.injury.as_str()) {
        (true, _) => "Out for game".into(),
        (false, "") => "Status not reported".into(),
        (false, status) => esc(status),
    };
    format!(r#"<span class="player-injury-status {tone}">{dot}{text}</span>"#)
}

fn matchup(card: &Card, view: &View) -> String {
    let (game, week) = (&view.game, card.week());
    let (name, detail) = if game.yes() {
        let name = esc(&first_yes([game.at("name"), game.at("opponent"), &json!("NFL game")]).text());
        (name, if game.has("detail") { game.e("detail") } else { esc(&date(game.at("kickoff"))) })
    } else {
        ("Matching NFL game unavailable".into(), String::new())
    };
    let live = pick(game.s("state") == "in", "live", "Sleeper stats");
    let (model, model_note) = if card.is_sample() {
        Default::default()
    } else {
        (
            format!("<div><strong>{}</strong><small>Playbook model</small></div>", number(card.playbook.points)),
            format!(r#"<p class="player-card-status">{}</p>"#, esc(&card.playbook.text)),
        )
    };
    let out = pick(
        view.out_for_game,
        "<p>Out for this game: 0% player time remaining. Live projection equals current points.</p>",
        "",
    );
    format!(
        r#"<section class="player-current-matchup"><div class="player-match-top"><div><h4>Week {week} matchup</h4><p>{name}</p><p>{detail}</p></div>{}</div><div class="player-current-numbers"><div><strong>{}</strong><small>Week {week} PPR · {live}</small></div><div><strong>{}</strong><small>Live projection</small></div><div><strong>{}</strong><small>Baseline projection</small></div>{model}</div>{model_note}{out}</section>"#,
        injury(view),
        number(view.actual),
        number(view.estimate),
        number(view.baseline),
    )
}

fn news(rows: &[Value]) -> String {
    if rows.is_empty() {
        return empty("No player headlines returned", "The current source batch has no matched report for this player.");
    }
    let articles: String = rows
        .iter()
        .map(|a| {
            let url = a.s("url");
            let summary = if a.has("summary") { format!("<p>{}</p>", a.e("summary")) } else { String::new() };
            format!(
                r#"<article class="player-news-item"><a href="{}" target="_blank" rel="noopener noreferrer">{}</a>{summary}<time>{}</time></article>"#,
                if url.starts_with("https://") { esc(&url) } else { "#".into() },
                a.e("headline"),
                esc(&date(a.at("published"))),
            )
        })
        .collect();
    format!(r#"<div class="player-news-list">{articles}</div>"#)
}

fn sources(card: &Card, view: &View) -> String {
    let pack = card.research.data().unwrap_or(&Value::Null);
    let provider = |s: &Value| {
        let name = if s.is_string() { s.clone() } else { first_yes([s.at("provider"), s.at("name"), s.at("source"), &json!("Provider")]) };
        let at = if s.has("asOf") { format!(" / {}", esc(&date(s.at("asOf")))) } else { String::new() };
        format!("<p>{}{at}</p>", esc(&name.text()))
    };
    let missing: Vec<String> = pack
        .at("missing")
        .list()
        .iter()
        .map(|m| if m.is_string() { m.text() } else { first_yes([m.at("field"), m.at("reason"), &json!("Unspecified")]).text() })
        .collect();
    format!(
        r#"<details class="player-source-details"><summary>Sources and data coverage</summary><p>{}. Provider values are separate from Playbook model forecasts and finalized league scoring. Missing values are dashes, not zero.</p><p>Retrieved {}{}. {}</p>{}{}</details>"#,
        card.history_label(),
        esc(&date(&view.as_of)),
        pick(view.stale, " / Stale data", ""),
        pick(matches!(card.research, Research::Failed { .. }), RESEARCH_FAILED, ""),
        pack.at("sources").list().iter().map(provider).collect::<String>(),
        if missing.is_empty() { String::new() } else { format!("<p>Unavailable: {}</p>", esc(&missing.join(", "))) },
    )
}

fn chart(card: &Card, view: &View) -> String {
    let rows: Vec<Value> = card.history(view).into_iter().filter(|r| r.n("points").is_some()).collect();
    if rows.is_empty() {
        return empty(
            "No game history returned",
            "Past games will appear when the provider has season records for this player.",
        );
    }
    let mean = scored(&rows).iter().sum::<f64>() / rows.len() as f64;
    let values: Vec<Value> = rows
        .iter()
        .map(|r| json!({"label": format!("Week {}", r.s("week")), "model": r.at("points"), "baseline": mean}))
        .collect();
    let labels = json!({"model": "Actual PPR", "baseline": "Recorded-week mean", "context": card.history_label()});
    format!(
        r#"<div class="bklit-slot" data-bklit-chart="bars" data-values="{}" data-labels="{}"></div>"#,
        esc(&Value::Array(values).to_string()),
        esc(&labels.to_string()),
    )
}

fn status(research: &Research) -> String {
    match research {
        Research::Loading { .. } => {
            r#"<p class="player-card-status" role="status"><span class="pb-shimmer-text">Loading player research…</span></p>"#.into()
        }
        Research::Failed { .. } => format!(
            r#"<p class="player-card-status is-error" role="status">{RESEARCH_FAILED} <button type="button" class="button small" data-player-refresh>Retry</button></p>"#
        ),
        Research::Ready { .. } | Research::Refreshing { .. } => String::new(),
    }
}

fn schedule(card: &Card, view: &View) -> String {
    if view.schedule.is_empty() {
        return String::new();
    }
    let week = f64::from(card.week());
    let games: String = view
        .schedule
        .iter()
        .filter(|g| g.n("week").is_some_and(|w| w >= week))
        .take(6)
        .map(|g| {
            let points = match g.n("projection") {
                Some(n) => format!("{} projected PPR", fixed(n, 1)),
                None if g.n("week") == Some(week) => format!("{} baseline PPR", number(view.baseline)),
                None => "Projection unavailable".into(),
            };
            let actual = g.n("actual").map(|n| format!(" / {} actual", fixed(n, 1))).unwrap_or_default();
            format!(
                "<article><strong>Week {} {} {}</strong><small>{}</small><small>{points}{actual}</small></article>",
                g.e("week"),
                pick(g.s("homeAway") == "away", "@", "vs"),
                if g.has("opponent") { g.e("opponent") } else { "—".into() },
                esc(&date(g.at("kickoff"))),
            )
        })
        .collect();
    format!(r#"<div class="player-schedule-strip" aria-label="Player schedule">{games}</div>"#)
}

fn overview(card: &Card, view: &View) -> String {
    let p = &view.player;
    let height = match p.n("height") {
        Some(inches) => format!("{} ft {} in", (inches / 12.0).floor(), inches % 12.0),
        None => or_dash(p.at("height")),
    };
    let facts: String = [
        ("Age", or_dash(p.at("age"))),
        ("Height", height),
        ("Weight", if p.has("weight") { format!("{} lb", p.e("weight")) } else { "—".into() }),
        ("College", or_dash(p.at("college"))),
        ("Experience", p.n("experience").map_or_else(|| "—".into(), |n| format!("{n} years"))),
        ("Started", percent(view.metrics.n("startedPercent"))),
    ]
    .iter()
    .map(|(label, value)| format!("<div><dt>{label}</dt><dd>{value}</dd></div>"))
    .collect();
    format!(
        r#"<div class="player-research-grid"><div>{}<dl class="player-profile-facts">{facts}</dl></div><section class="player-history-chart"><h4>Weekly performance</h4>{}</section></div>{}<section><h4>Latest player news</h4>{}</section>"#,
        matchup(card, view),
        chart(card, view),
        schedule(card, view),
        news(&view.news[..view.news.len().min(2)]),
    )
}

/// Rows for the stats tab: the history with this week's game replaced by live numbers.
fn stat_rows(history: Vec<Value>, view: &View, week: u8) -> Vec<Value> {
    if !view.stats.yes() {
        return history;
    }
    let week = f64::from(week);
    let opponent = view.game.at("teams").list().iter().find(|t| t.at("team") != view.player.at("team")).map(|t| t.at("team"));
    let opponent = first_yes([opponent.unwrap_or(&Value::Null), view.game.at("opponent")]);
    let mut rows: Vec<Value> = history.into_iter().filter(|r| r.n("week") != Some(week)).collect();
    rows.push(json!({"week": week as i64, "points": view.actual, "stats": view.stats, "opponent": opponent}));
    rows.sort_by(|a, b| to_number(a.at("week")).total_cmp(&to_number(b.at("week"))));
    rows
}

fn stats(card: &Card, view: &View) -> String {
    let current_game = card.tab == Tab::Stats;
    let mut rows = card.history(view);
    if current_game {
        rows = stat_rows(rows, view, card.week());
    }
    let columns = STAT_GROUPS[card.group].1;
    let mut head: Vec<String> = ["Week", "Opponent", "PPR"].map(String::from).to_vec();
    head.extend(columns.iter().map(|(_, label)| label.to_string()));
    let body: String = rows
        .iter()
        .map(|r| {
            let stat = |key: &str| r.at("stats").get(key).filter(|v| v.num().is_some()).map_or_else(|| "—".into(), |v| esc(&v.text()));
            let cells: String = columns.iter().map(|(key, _)| format!("<td>{}</td>", stat(key))).collect();
            format!(
                "<tr{}><td>{}</td><td>{}</td><td>{}</td>{cells}</tr>",
                pick(r.n("week") == Some(f64::from(card.week())), r#" class="player-live-row""#, ""),
                r.e("week"),
                if r.has("opponent") { r.e("opponent") } else { "—".into() },
                number(r.n("points")),
            )
        })
        .collect();
    let seasons: String = (0..3)
        .map(|back| card.first_season - back)
        .map(|y| format!(r#"<option value="{y}" {}>{y}</option>"#, pick(y == card.season, "selected", "")))
        .collect();
    let groups: String = STAT_GROUPS
        .iter()
        .enumerate()
        .map(|(i, (name, _))| {
            format!(r#"<button type="button" class="button" data-player-group="{name}" aria-pressed="{}">{name}</button>"#, i == card.group)
        })
        .collect();
    format!(
        r#"<div class="player-section-toolbar"><h4>{} regular season / {}</h4><label>Season<select data-player-season aria-label="Player season">{seasons}</select></label></div><div class="player-stat-groups">{groups}</div>{}<p class="player-card-status">{}{}</p>"#,
        card.season,
        view.player.e("team"),
        table(&head, &body),
        card.history_label(),
        pick(current_game, " / Current game included where available", ""),
    )
}

fn projections(card: &Card, view: &View) -> String {
    let remaining = view.remaining.map_or_else(|| "—".into(), |f| format!("{}%", (f * 100.0).round()));
    let timing = match view.captured_pregame {
        Some(true) => "Captured before kickoff",
        Some(false) => "First captured midgame",
        None => "Capture timing unavailable",
    };
    let rows: String = card
        .research
        .data()
        .map(|pack| pack.at("projections").list())
        .unwrap_or_default()
        .iter()
        .map(|r| {
            let actual = view.history.iter().find(|h| h.at("week") == r.at("week")).and_then(|h| h.n("points"));
            format!(
                "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
                r.e("week"),
                if r.has("opponent") { r.e("opponent") } else { "?".into() },
                number(r.n("points")),
                number(actual),
            )
        })
        .collect();
    let by_week = if rows.is_empty() {
        String::new()
    } else {
        table(&["Week", "Opponent", "Provider projection", "Actual PPR"].map(String::from), &rows)
    };
    format!(
        r#"{}<div class="player-profile-facts"><div><dt>Regulation remaining</dt><dd>{remaining}</dd></div><div><dt>Provider update</dt><dd>{}</dd></div><div><dt>Baseline timing</dt><dd>{timing}</dd></div></div><p class="player-card-status">Current points + frozen baseline × regulation time remaining. Out-for-game players and final games use actual points only. Missing inputs stay unavailable.</p>{by_week}"#,
        matchup(card, view),
        esc(&date(&view.provider_updated)),
    )
}

fn comparison(card: &Card, view: &View) -> String {
    let chosen = card.compare.other();
    let id = card.id();
    let options: String = card
        .players
        .iter()
        .filter(|p| p.s("id") != id)
        .map(|p| {
            format!(
                r#"<option value="{}" {}>{} / {} / {}</option>"#,
                p.e("id"),
                pick(p.s("id") == chosen, "selected", ""),
                p.e("name"),
                p.e("pos"),
                p.e("team"),
            )
        })
        .collect();
    let other = card.players.iter().find(|p| p.s("id") == chosen);
    let body = match (&card.compare, other) {
        (Compare::Loading { .. }, _) => {
            r#"<p role="status"><span class="pb-shimmer-text">Loading comparison…</span></p>"#.into()
        }
        (Compare::Failed { .. }, other) => format!(
            r#"<p class="player-card-status is-error" role="status">Research for {} is unavailable right now. Choose them again to retry.</p>"#,
            other.map_or_else(|| "that player".into(), |p| p.e("name")),
        ),
        (Compare::Ready { data, .. }, Some(other)) => {
            let theirs = card.view(other, Some(data));
            let week = format!("Week {} PPR", card.week());
            let rows: String = [
                (week.as_str(), view.actual, theirs.actual),
                ("Live projection", view.estimate, theirs.estimate),
                ("Baseline projection", view.baseline, theirs.baseline),
                ("Season PPR", view.metrics.n("seasonPoints"), theirs.metrics.n("seasonPoints")),
                ("Average PPR", view.metrics.n("averagePoints"), theirs.metrics.n("averagePoints")),
            ]
            .iter()
            .map(|(label, a, b)| format!("<tr><td>{label}</td><td>{}</td><td>{}</td></tr>", number(*a), number(*b)))
            .collect();
            table(&["Metric".into(), view.player.s("name"), theirs.player.s("name")], &rows)
        }
        _ => empty("Choose a comparison", "Compare sourced current points and season performance."),
    };
    format!(
        r#"<label class="player-compare-select">Compare with<select id="player-compare"><option value="">Choose a player</option>{options}</select></label><div id="player-comparison">{body}</div>"#
    )
}

fn discussion(card: &Card) -> String {
    match card.source {
        Source::Sample => empty(
            "League discussion",
            "Sign in to a saved league to discuss this player. Your sample watchlist remains available.",
        ),
        Source::Saved { .. } => r#"<div id="player-comments" role="status"><span class="pb-shimmer-text">Loading league discussion…</span></div><form id="player-comment-form"><label>Your league comment<textarea name="body" maxlength="1000" required></textarea></label><button class="button" type="submit">Post to league</button></form>"#.into(),
    }
}

fn panel(card: &Card, view: &View) -> String {
    let status = status(&card.research);
    let sources = || sources(card, view);
    match card.tab {
        Tab::Overview => format!("{status}{}{}", overview(card, view), sources()),
        Tab::News => format!("{status}<h4>Player news</h4>{}{}", news(&view.news), sources()),
        Tab::GameLog | Tab::Stats => format!("{status}{}{}", stats(card, view), sources()),
        Tab::Projections => format!("{status}{}{}", projections(card, view), sources()),
        Tab::Compare => format!("{}{}", comparison(card, view), sources()),
        Tab::Discussion => discussion(card),
    }
}

fn footer(card: &Card) -> String {
    let id = card.player.e("id");
    match (&card.source, &card.holder) {
        (Source::Sample, _) => r#"<button type="button" class="button" data-nav="team">View sample roster</button>"#.into(),
        (Source::Saved { .. }, Holder::Free) => {
            format!(r#"<button type="button" class="button primary" data-native-claim="{id}">Add / claim</button>"#)
        }
        (Source::Saved { locked, .. }, Holder::Mine { .. }) => format!(
            r#"<button type="button" class="button" data-native-move="{id}" {}>Move player</button><button type="button" class="button danger" data-native-drop="{id}">Drop player</button>"#,
            pick(*locked, "disabled", "")
        ),
        (Source::Saved { .. }, Holder::Other { id: owner, .. }) => {
            format!(r#"<button type="button" class="button" data-native-trade="{}">Propose trade</button>"#, esc(owner))
        }
    }
}

fn frame(card: &Card) -> String {
    let (primary, secondary, ink) = team_palette(&card.player.s("team"));
    let tabs: String = TABS
        .iter()
        .enumerate()
        .map(|(i, (_, label))| {
            format!(
                r#"<button type="button" role="tab" id="player-tab-{i}" aria-controls="player-tab-panel" aria-selected="{}" tabindex="{}" data-player-tab="{label}">{label}</button>"#,
                i == 0,
                if i == 0 { 0 } else { -1 },
            )
        })
        .collect();
    let lock = match card.source {
        Source::Sample => "Practice lineup changes stay in this browser.",
        Source::Saved { locked: true, .. } => "Selected week lineup is locked.",
        Source::Saved { locked: false, .. } => "Selected week lineup is open.",
    };
    format!(
        r#"<header><h2>{}</h2><button type="button" class="icon-button" data-card-close aria-label="Close player card">×</button></header><p class="saved-dialog-error" role="alert"></p><div class="player-card" style="--team-primary:{primary};--team-secondary:{secondary};--team-ink:{ink}"><section class="player-card-hero" id="player-research-hero"></section><div class="player-card-metrics" id="player-research-metrics"></div><details class="player-availability"><summary>League availability</summary><p>{}: {}. {lock}</p></details><div class="player-card-tabs" role="tablist" aria-label="Player information">{tabs}</div><section id="player-tab-panel" role="tabpanel" tabindex="0"></section><footer class="player-card-actions">{}<button type="button" class="button" id="player-watch" disabled>Loading watchlist</button></footer></div>"#,
        card.player.e("name"),
        esc(&card.league_name),
        esc(card.holder.label()),
        footer(card),
    )
}

// --- Drawing --------------------------------------------------------------

fn render(dialog: &Element) {
    let drawn = with_card(dialog, |card| {
        let view = card.view(&card.player, card.research.data());
        let index = TABS.iter().position(|(tab, _)| *tab == card.tab).unwrap_or(0);
        (hero(card, &view), metrics(card, &view), panel(card, &view), index, card.tab)
    });
    let Some((hero, metrics, panel, index, tab)) = drawn else { return };
    for (selector, html) in [("#player-research-hero", hero), ("#player-research-metrics", metrics)] {
        if let Some(el) = find(dialog, selector) {
            el.set_inner_html(&html);
        }
    }
    if let Some(el) = find(dialog, "#player-tab-panel") {
        attr(&el, "aria-labelledby", &format!("player-tab-{index}"));
        el.set_inner_html(&panel);
    }
    if tab == Tab::Discussion {
        load_comments(dialog.clone());
    }
    // The chart bundle mounts new chart slots on this event.
    emit("gridiron:platform-mounted");
}

fn sync_watch(dialog: &Element) {
    let Some((watch, button)) = with_card(dialog, |card| card.watch).zip(find(dialog, "#player-watch")) else { return };
    let saved_text = |saved| if saved { "Watching" } else { "Watch player" };
    let (text, saved) = match watch {
        Watch::Loading => return,
        Watch::Idle { saved } => (saved_text(saved), Some(saved)),
        Watch::Saving { saved } => ("Saving…", Some(saved)),
        Watch::Unavailable => ("Watchlist unavailable", None),
    };
    button.set_text_content(Some(text));
    set_disabled(&button, !matches!(watch, Watch::Idle { .. }));
    if let Some(saved) = saved {
        attr(&button, "aria-pressed", &saved.to_string());
    }
}

fn show_error(dialog: &Element, message: &str) {
    if let Some(el) = find(dialog, ".saved-dialog-error") {
        el.set_text_content(Some(message));
    }
}

// --- Loading --------------------------------------------------------------

fn research_path(id: &str, season: i64, week: u8) -> String {
    format!("/players/{}/research?season={season}&week={week}", encode(id))
}

fn load(dialog: Element) {
    let request = with_card(&dialog, |card| {
        let seq = card.next_seq();
        card.refresh = None;
        card.research = std::mem::replace(&mut card.research, Research::Failed { last: None }).load(seq);
        (seq, card.id(), card.season, card.week(), card.is_sample())
    });
    let Some((seq, id, season, week, sample)) = request else { return };
    spawn_local(async move {
        let path = research_path(&id, season, week);
        let feed = if sample { "/football/public" } else { "/football" };
        let (pack, feed) = join(async move { api_get(&path).await }, async move { api_get(feed).await }).await;
        let pack = pack.ok().filter(|p| describes(p, &id, season, week));
        let settled = with_card(&dialog, |card| {
            let Some(next) = card.research.settle(seq, pack) else { return false };
            card.research = next;
            if let Ok(feed) = feed {
                if feed.has("games") {
                    sample::freeze(&feed);
                    card.feed = Some(feed);
                }
            }
            let view = card.view(&card.player, card.research.data());
            if view.game.s("state") == "in" {
                let dialog = dialog.clone();
                card.refresh = Timer::once(REFRESH_MS, move || refresh_live(dialog.clone()));
            }
            true
        });
        if settled == Some(true) {
            render(&dialog);
        }
    });
}

/// A live game reloads each minute, but never while the visitor compares or writes.
fn refresh_live(dialog: Element) {
    let busy = with_card(&dialog, |card| matches!(card.tab, Tab::Compare | Tab::Discussion));
    if busy == Some(false) && !page_hidden() {
        // The timer that called this is replaced by `load`, so let it finish first.
        crate::dom::after(0, move || load(dialog));
    }
}

fn load_watch(dialog: Element) {
    let Some((id, sample)) = with_card(&dialog, |card| (card.id(), card.is_sample())) else { return };
    let done = move |dialog: &Element, watch: Watch| {
        with_card(dialog, |card| card.watch = watch);
        sync_watch(dialog);
    };
    if sample {
        return done(&dialog, Watch::Idle { saved: shell::watched().contains(&id) });
    }
    spawn_local(async move {
        let watch = match api_get("/watchlist").await {
            Ok(list) => Watch::Idle { saved: list.list().iter().any(|p| p.text() == id) },
            Err(_) => Watch::Unavailable,
        };
        done(&dialog, watch);
    });
}

fn toggle_watch(dialog: Element) {
    let started = with_card(&dialog, |card| {
        let Watch::Idle { saved } = card.watch else { return None };
        card.watch = if card.is_sample() { Watch::Idle { saved: !saved } } else { Watch::Saving { saved } };
        Some((card.id(), saved, card.is_sample()))
    });
    let Some(Some((id, saved, sample))) = started else { return };
    sync_watch(&dialog);
    if sample {
        return shell::set_watched(&id, !saved);
    }
    spawn_local(async move {
        let result = api_post("/watchlist", &json!({"player": id, "saved": !saved})).await;
        with_card(&dialog, |card| card.watch = Watch::Idle { saved: if result.is_ok() { !saved } else { saved } });
        if let Err(e) = result {
            show_error(&dialog, &e.message);
        }
        sync_watch(&dialog);
    });
}

fn compare_with(dialog: Element, other: String) {
    let request = with_card(&dialog, |card| {
        if other.is_empty() {
            card.compare = Compare::None;
            return None;
        }
        let seq = card.next_seq();
        card.compare = Compare::Loading { seq, other: other.clone() };
        Some((seq, card.season, card.week()))
    });
    render(&dialog);
    if let Some(select) = find(&dialog, "#player-compare") {
        focus_quietly(&select);
    }
    let Some(Some((seq, season, week))) = request else { return };
    spawn_local(async move {
        let pack = api_get(&research_path(&other, season, week)).await.ok().filter(|p| describes(p, &other, season, week));
        let current = with_card(&dialog, |card| {
            let current = matches!(card.compare, Compare::Loading { seq: wanted, .. } if wanted == seq);
            if current {
                card.compare = match pack {
                    Some(data) => Compare::Ready { other, data },
                    None => Compare::Failed { other },
                };
            }
            current && card.tab == Tab::Compare
        });
        if current == Some(true) {
            render(&dialog);
        }
    });
}

fn comments_path(dialog: &Element) -> Option<(String, String)> {
    with_card(dialog, |card| match &card.source {
        Source::Saved { league, .. } => Some((format!("/leagues/{}/player-comments", encode(league)), card.id())),
        Source::Sample => None,
    })?
}

fn load_comments(dialog: Element) {
    let Some(((path, id), list)) = comments_path(&dialog).zip(find(&dialog, "#player-comments")) else { return };
    spawn_local(async move {
        match api_get(&format!("{path}?player={}", encode(&id))).await {
            Ok(rows) if rows.list().is_empty() => {
                list.set_text_content(Some("No comments yet. Visible only to members of this league."));
            }
            Ok(rows) => {
                let html: String = rows
                    .list()
                    .iter()
                    .map(|r| format!("<p><strong>{}</strong> / {}<br>{}</p>", r.e("author"), esc(&date(r.at("created"))), r.e("body")))
                    .collect();
                list.set_inner_html(&html);
            }
            Err(e) => list.set_text_content(Some(&e.message)),
        }
    });
}

fn post_comment(dialog: Element, form: HtmlFormElement) {
    let Some((path, id)) = comments_path(&dialog) else { return };
    let body = form_values(&form).s("body");
    let button = submit_button(&form);
    if let Some(button) = &button {
        set_disabled(button, true);
    }
    spawn_local(async move {
        match api_post(&path, &json!({"player": id, "body": body})).await {
            Ok(_) => {
                form.reset();
                load_comments(dialog);
            }
            Err(e) => show_error(&dialog, &e.message),
        }
        if let Some(button) = &button {
            set_disabled(button, false);
        }
    });
}

// --- Opening and events ---------------------------------------------------

fn sample_card(id: &str, dialog: Element) -> Card {
    let players: Vec<Value> = sample_live::with_players(|all| {
        all.iter().map(|p| json!({"id": p.id, "name": p.name, "pos": p.pos, "team": p.team})).collect()
    });
    let holder = match shell::owner_of(id) {
        None => Holder::Free,
        Some(m) if m.is_user => Holder::Mine { label: m.label },
        Some(m) => Holder::Other { id: String::new(), label: m.label },
    };
    let slot = sample::lineup_slot(id);
    let playbook = forecast::model(&Value::Null, id, "");
    new_card(dialog, Source::Sample, id, players, shell::league().name, holder, slot, vec![], playbook, DEFAULT_SEASON, shell::week())
}

fn saved_card(ctx: &Context, id: &str, dialog: Element) -> Card {
    let holder = match ctx.owner(id) {
        None => Holder::Free,
        Some(m) if m.s("id") == ctx.user_id() => Holder::Mine { label: m.s("label") },
        Some(m) => Holder::Other { id: m.s("id"), label: m.s("label") },
    };
    let slot = ctx.lineup().iter().find(|r| r.s("player") == id).map(|r| r.s("slot"));
    let position = ctx.player(id).s("pos");
    new_card(
        dialog,
        Source::Saved { league: ctx.league_id(), locked: ctx.locked },
        id,
        ctx.players.clone(),
        ctx.league.s("name"),
        holder,
        slot,
        imported_history(&ctx.season, id),
        forecast::model(&ctx.model, id, &position),
        ctx.season.n("year").map_or(DEFAULT_SEASON, |y| y as i64),
        ctx.week,
    )
}

#[allow(clippy::too_many_arguments)]
fn new_card(
    dialog: Element,
    source: Source,
    id: &str,
    players: Vec<Value>,
    league_name: String,
    holder: Holder,
    slot: Option<String>,
    imported: Vec<Value>,
    playbook: forecast::Forecast,
    season: i64,
    week: u8,
) -> Card {
    let player = players.iter().find(|p| p.s("id") == id).cloned();
    let player = player.unwrap_or_else(|| json!({"id": id, "name": id, "pos": "", "team": ""}));
    Card {
        group: default_group(&player.s("pos")),
        dialog,
        source,
        player,
        players,
        league_name,
        holder,
        slot,
        imported,
        playbook,
        first_season: season,
        first_week: week,
        season,
        tab: Tab::Overview,
        feed: None,
        research: Research::Loading { seq: 0 },
        compare: Compare::None,
        watch: Watch::Loading,
        seq: 0,
        refresh: None,
    }
}

pub fn open_player_card(id: &str) {
    if let Some(old) = by_id("saved-dialog") {
        close_dialog(&old);
        old.remove();
    }
    let dialog = create("dialog", "saved-dialog player-card-dialog");
    dialog.set_id("saved-dialog");
    let card = if shell::is_sample() {
        sample_card(id, dialog.clone())
    } else {
        let Some(ctx) = fantasy::context() else { return };
        saved_card(&ctx, id, dialog.clone())
    };
    attr(&dialog, "aria-label", &card.player.s("name"));
    dialog.set_inner_html(&frame(&card));
    CARD.set(Some(card));
    if let Some(body) = doc().body() {
        let _ = body.append_child(&dialog);
    }
    show_dialog(&dialog);
    render(&dialog);
    emit("gridiron:overlay");
    load_watch(dialog.clone());
    load(dialog);
}

fn choose_tab(dialog: &Element, button: &Element) {
    let label = data(button, "player-tab");
    let Some((tab, _)) = TABS.iter().find(|(_, name)| *name == label) else { return };
    with_card(dialog, |card| card.tab = *tab);
    for other in find_all(dialog, "[data-player-tab]") {
        let on = other == *button;
        attr(&other, "aria-selected", &on.to_string());
        attr(&other, "tabindex", if on { "0" } else { "-1" });
    }
    render(dialog);
}

fn on_click(dialog: &Element, target: &Element) {
    let Some(button) = closest(target, "button") else { return };
    if button.has_attribute("data-card-close") || button.has_attribute("data-nav") {
        close_dialog(dialog);
    } else if button.has_attribute("data-player-tab") {
        choose_tab(dialog, &button);
    } else if button.has_attribute("data-player-group") {
        let name = data(&button, "player-group");
        with_card(dialog, |card| card.group = STAT_GROUPS.iter().position(|(g, _)| *g == name).unwrap_or(card.group));
        render(dialog);
        if let Some(again) = find(dialog, &format!(r#"[data-player-group="{name}"]"#)) {
            focus_quietly(&again);
        }
    } else if button.has_attribute("data-player-refresh") {
        load(dialog.clone());
        render(dialog);
    } else if id_of(&button) == "player-watch" {
        toggle_watch(dialog.clone());
    }
}

fn on_change(dialog: &Element, target: &Element) {
    if id_of(target) == "player-compare" {
        return compare_with(dialog.clone(), value_of(target));
    }
    if !target.has_attribute("data-player-season") {
        return;
    }
    let Ok(season) = value_of(target).parse::<i64>() else { return };
    with_card(dialog, |card| {
        card.season = season;
        card.compare = Compare::None;
        card.research = Research::Loading { seq: card.seq };
    });
    load(dialog.clone());
    render(dialog);
    if let Some(select) = find(dialog, "[data-player-season]") {
        focus_quietly(&select);
    }
}

fn on_tab_key(dialog: &Element, key: &str) -> bool {
    let tabs = find_all(dialog, "[role=tab]");
    let at = active_element().and_then(|a| tabs.iter().position(|t| *t == a)).unwrap_or(0);
    let next = match key {
        "ArrowRight" => (at + 1) % tabs.len(),
        "ArrowLeft" => (at + tabs.len() - 1) % tabs.len(),
        "Home" => 0,
        "End" => tabs.len() - 1,
        _ => return false,
    };
    focus_quietly(&tabs[next]);
    choose_tab(dialog, &tabs[next]);
    true
}

pub fn start() {
    let card_of = |target: &Element| closest(target, ".player-card-dialog");
    on_document("click", move |e| {
        if let Some((target, dialog)) = target_element(&e).and_then(|t| card_of(&t).map(|d| (t, d))) {
            on_click(&dialog, &target);
        }
    });
    on_document("change", move |e| {
        if let Some((target, dialog)) = target_element(&e).and_then(|t| card_of(&t).map(|d| (t, d))) {
            on_change(&dialog, &target);
        }
    });
    on_document("submit", move |e| {
        let Some(form) = target_element(&e).filter(|t| id_of(t) == "player-comment-form") else { return };
        e.prevent_default();
        if let (Some(dialog), Ok(form)) = (card_of(&form), form.dyn_into()) {
            post_comment(dialog, form);
        }
    });
    on_document("keydown", move |e| {
        let Some(target) = target_element(&e).filter(|t| closest(t, ".player-card-tabs").is_some()) else { return };
        if card_of(&target).is_some_and(|dialog| on_tab_key(&dialog, &key_of(&e))) {
            e.prevent_default();
        }
    });
    // `close` does not bubble, so it is caught on the way down.
    on_document_capture("close", |e| {
        let Some(dialog) = target_element(&e).filter(|t| has_class(t, "player-card-dialog")) else { return };
        crate::dom::after(0, move || {
            dialog.remove();
            let ours = CARD.with_borrow(|card| card.as_ref().is_some_and(|c| c.dialog == dialog));
            if ours {
                CARD.set(None);
            }
            if q(".player-card-dialog[open]").is_none() {
                dispatch_custom_event("playbook:player-card-closed", &json!({}));
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed() -> Value {
        json!({
            "provider": "ESPN schedule/news; Sleeper PPR stats/projections (unofficial endpoints)",
            "season": 2026, "week": 8, "retrievedAt": "2026-10-25T18:00:00Z",
            "identities": [{"id": "allen", "position": "QB", "team": "BUF", "sleeperId": "4984"}],
            "games": [{"id": "g1", "state": "in", "period": 3, "clock": "00:00", "kickoff": "2026-10-25T17:00:00Z",
                "teams": [{"team": "BUF"}, {"team": "MIA"}]}],
            "actuals": [{"id": "4984", "season": 2026, "week": 8, "position": "QB", "team": "BUF", "points": 12.0, "updatedAt": "u"}],
            "projections": [{"id": "4984", "season": 2026, "week": 8, "position": "QB", "team": "BUF", "points": 20.0}]
        })
    }

    fn view(pack: Option<&Value>, feed: Option<&Value>, baselines: &Map<String, Value>) -> View {
        let player = json!({"id": "allen", "name": "Josh Allen", "pos": "QB", "team": "BUF"});
        research_view(pack, feed, &player, std::slice::from_ref(&player), 2026, 8, baselines)
    }

    #[test]
    fn the_live_feed_fills_in_when_research_is_missing() {
        let v = view(None, Some(&feed()), &Map::new());
        assert_eq!((v.actual, v.baseline), (Some(12.0), Some(20.0)));
        assert_eq!((v.remaining, v.estimate), (Some(0.25), Some(17.0)));
        assert_eq!(v.captured_pregame, None);
    }

    #[test]
    fn a_frozen_baseline_wins_over_the_changing_projection() {
        let mut frozen = Map::new();
        frozen.insert("2026:8:g1:4984".into(), json!({"value": 24.0, "capturedPregame": true}));
        let v = view(None, Some(&feed()), &frozen);
        assert_eq!((v.baseline, v.estimate, v.captured_pregame), (Some(24.0), Some(18.0), Some(true)));
    }

    #[test]
    fn research_for_another_player_season_or_week_is_ignored() {
        for wrong in [
            json!({"player": {"id": "bijan"}, "current": {"actual": 99.0}}),
            json!({"player": {"id": "allen"}, "season": 2025, "current": {"actual": 99.0}}),
            json!({"player": {"id": "allen"}, "week": 9, "current": {"actual": 99.0}}),
        ] {
            assert_eq!(view(Some(&wrong), None, &Map::new()).actual, None);
        }
        let right = json!({"player": {"id": "allen", "pos": null, "number": 17}, "season": 2026, "week": 8, "current": {"actual": 9.0}});
        let v = view(Some(&right), None, &Map::new());
        assert_eq!((v.actual, v.player.s("pos"), v.player.n("number")), (Some(9.0), "QB".into(), Some(17.0)));
    }

    #[test]
    fn a_refresh_keeps_the_data_and_late_replies_are_dropped() {
        let ready = Research::Loading { seq: 1 }.settle(1, Some(json!(1))).unwrap();
        let refreshing = ready.load(2);
        assert_eq!(refreshing.data(), Some(&json!(1)));
        assert_eq!(refreshing.settle(1, Some(json!(9))), None);
        let failed = refreshing.settle(2, None).unwrap();
        assert_eq!((failed.data(), status(&failed).contains("Retry")), (Some(&json!(1)), true));
    }

    #[test]
    fn league_history_skips_shared_imports_and_sorts_by_week() {
        let season = json!({"playerScores": {"10": {"a": 3.0}, "2": {"a": 1.0, "b": 4.0}}, "playerStats": {"2": {"a": {"rushYards": 5}}},
            "imports": [{"week": 2, "league": "l1"}]});
        let rows = imported_history(&season, "a");
        assert_eq!(rows.iter().map(|r| r.s("week")).collect::<Vec<_>>(), ["2", "10"]);
        assert_eq!(rows[0].n("stats.rushYards"), Some(5.0));
        let shared = json!({"playerScores": {"2": {"a": 1.0}}, "imports": [{"week": 2}]});
        assert!(imported_history(&shared, "a").is_empty());
    }

    #[test]
    fn stats_replace_this_week_with_the_current_game() {
        let mut v = view(None, Some(&feed()), &Map::new());
        v.stats = json!({"passYards": 210});
        let rows = stat_rows(vec![json!({"week": 8, "points": 1.0}), json!({"week": 7, "points": 5.0})], &v, 8);
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[1].n("points"), rows[1].s("opponent")), (Some(12.0), "MIA".into()));
    }

    #[test]
    fn injury_tones_match_the_reported_status() {
        for (text, out, tone) in [
            ("Out", false, "is-out"),
            ("", true, "is-out"),
            ("IR", false, "is-ir"),
            ("Questionable", false, "is-q"),
            ("Doubtful", false, "is-q"),
            ("Probable", false, "is-reported"),
            ("", false, ""),
        ] {
            assert_eq!(injury_tone(text, out), tone, "{text}");
        }
    }
}
