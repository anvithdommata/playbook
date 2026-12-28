//! HTML for the sample league pages. Every number shown is one the screenshot or
//! the live reference supplied; anything else reads "Not supplied".

use playbook_core::sample::{eligible_for_slot, LabSort, SampleTrade, SampleWorkspaceState, SeasonTeamStanding};
use serde_json::json;

use crate::dom::{esc, fixed, initials, palette, pick, plural, portrait_img};

use crate::sample_live::{with_players, Coverage, GameState, LiveSeason, Player, Score};
use crate::saved::forecast::{lineup_alerts, lineup_check_html, Injury, Starter};
use crate::shell::Route;

const NS: &str = r#"<strong class="is-missing">Not supplied</strong>"#;

/// Background, ink and full name for the sample league's own teams.
fn club_badge(code: &str) -> Option<(&'static str, &'static str, &'static str)> {
    Some(match code {
        "YOU" => ("#18181b", "#f4f4f0", "Your Team"),
        "F4F" => ("#3f3f46", "#ffffff", "Fourth & Forever"),
        "RZR" => ("#3f3f46", "#ffffff", "Red Zone Regulars"),
        "SSC" => ("#3f3f46", "#ffffff", "Sunday Scaries"),
        "TGL" => ("#3f3f46", "#ffffff", "The Goal Line"),
        "BWB" => ("#3f3f46", "#ffffff", "Bye Week Bandits"),
        "PKP" => ("#3f3f46", "#ffffff", "Pocket Presence"),
        "TWC" => ("#3f3f46", "#ffffff", "The Waiver Club"),
        "TMD" => ("#3f3f46", "#ffffff", "Two Minute Drill"),
        "NPI" => ("#3f3f46", "#ffffff", "No Punt Intended"),
        "EZO" => ("#3f3f46", "#ffffff", "End Zone Office"),
        "GRU" => ("#3f3f46", "#ffffff", "Gridiron Union"),
        "CAR" => ("#0085ca", "#ffffff", "Carolina Panthers"),
        "GB" => ("#203731", "#ffb612", "Green Bay Packers"),
        _ => return None,
    })
}

fn team_vars(code: &str) -> String {
    let (bg, ink) = club_badge(code).map_or_else(
        || {
            let (bg, _, ink) = palette(code);
            (bg, ink)
        },
        |(bg, ink, _)| (bg, ink),
    );
    format!("--team:{bg};--team-ink:{ink}")
}

fn club_accent(code: &str) -> &'static str {
    club_badge(code).map_or_else(|| palette(code).0, |(bg, _, _)| bg)
}

fn logo(code: &str, name: &str) -> String {
    let mono: String = code.chars().take(3).collect::<String>().to_uppercase();
    format!(
        r#"<span class="nfl-mark team-badge-lg" style="{}" role="img" aria-label="{}">{}</span>"#,
        team_vars(code),
        esc(name),
        esc(&mono)
    )
}

fn pos_label(pos: &str) -> &str {
    if matches!(pos, "DEF" | "DST") {
        "D/ST"
    } else {
        pos
    }
}

fn first_upper(s: &str) -> String {
    s.chars().take(1).collect::<String>().to_uppercase()
}

fn find<'a>(players: &'a [Player], id: &str) -> Option<&'a Player> {
    players.iter().find(|p| p.id == id)
}

fn bench(s: &SampleWorkspaceState) -> Vec<&String> {
    s.roster.iter().filter(|id| !s.lineup.contains(id)).collect()
}

struct Starting<'a> {
    slot: &'a str,
    player: Option<&'a Player>,
    score: Score,
}

fn starters<'a>(s: &'a SampleWorkspaceState, players: &'a [Player], season: &LiveSeason) -> Vec<Starting<'a>> {
    s.slots
        .iter()
        .enumerate()
        .map(|(i, slot)| {
            let id = s.lineup.get(i).map(String::as_str).unwrap_or_default();
            Starting {
                slot,
                player: find(players, id),
                score: season.scores.get(id).cloned().unwrap_or_default(),
            }
        })
        .collect()
}

fn check_rows(starters: &[Starting<'_>]) -> Vec<Starter> {
    starters
        .iter()
        .map(|x| Starter {
            slot: x.slot.to_string(),
            player: x.player.map(|p| json!({ "name": p.name })),
            injury: x.score.injury.as_ref().map(|i| Injury { status: i.status.clone(), source: i.source.clone() }),
            out_for_game: x.score.out_for_game,
        })
        .collect()
}

/// The sample states no week, so bye weeks cannot be checked.
const NO_WEEK: u8 = 0;

fn lineup_check(s: &SampleWorkspaceState, players: &[Player], season: &LiveSeason) -> String {
    let rows = check_rows(&starters(s, players, season));
    lineup_check_html(
        &lineup_alerts(&rows, NO_WEEK),
        &rows,
        "Injury badges on your starters come from your screenshot. Playbook model is Not supplied.",
    )
}

fn projection_title(v: &Score) -> String {
    if v.out_for_game {
        return "OUT for game (live source): remaining player time is 0%; live projection equals current points.".into();
    }
    format!(
        "Live estimate: actual points + frozen baseline ({}) x regulation remaining ({}). {}",
        v.baseline.as_ref().map_or_else(|| "unavailable".into(), |b| fixed(b.value, 2)),
        v.fraction_remaining.map_or_else(|| "unavailable".into(), |f| format!("{}%", fixed(f * 100.0, 1))),
        if v.baseline.as_ref().is_some_and(|b| b.before_kickoff) {
            "Baseline captured before kickoff."
        } else {
            "Baseline first captured during game; no pregame capture available."
        }
    )
}

fn points_cell(v: &Score, fictional: bool) -> String {
    let out = if v.out_for_game {
        r#"<b class="nfl-out-status" aria-label="Out for game; zero percent time remaining">Out</b>"#
    } else {
        ""
    };
    let actual = v.actual.map_or_else(
        || NS.to_string(),
        |a| format!("<strong>{}</strong>", fixed(a, if v.from_live_feed { 2 } else { 1 })),
    );
    let sub = if v.projection.is_some() || v.out_for_game {
        format!(
            r#"<small title="{}">{} {out}<span>live proj</span></small>"#,
            esc(&projection_title(v)),
            v.projection.map(|p| fixed(p, 2)).unwrap_or_default()
        )
    } else if let Some(host) = v.host_projection {
        format!(
            r#"<small class="nfl-host-proj" title="Host projection from your screenshot — not Playbook"><b>{}</b> <span>{}</span></small>"#,
            fixed(host, 2),
            if fictional { "From your screenshot (practice trade)" } else { "Host proj. (screenshot)" }
        )
    } else if fictional {
        r#"<small class="nfl-host-proj"><span>Fictional · Not supplied</span></small>"#.into()
    } else {
        String::new()
    };
    format!(r#"<div class="nfl-points">{actual}{sub}</div>"#)
}

fn portrait(p: &Player) -> String {
    if matches!(p.pos.as_str(), "DEF" | "DST") {
        let team = if p.team.is_empty() { "DEF" } else { &p.team };
        return format!(
            r#"<span class="nfl-portrait nfl-portrait-def" style="{}" aria-hidden="true">{}</span>"#,
            team_vars(&p.team),
            esc(team)
        );
    }
    format!(r#"<span class="nfl-portrait">{}{}</span>"#, esc(&initials(&p.name)), portrait_img(&p.id))
}

fn game_state(v: &Score) -> String {
    match &v.game {
        None => String::new(),
        Some((GameState::Live, text)) => format!(
            r#"<span class="nfl-state is-live"><i class="nfl-live-pip" aria-hidden="true"></i>{}</span>"#,
            esc(text)
        ),
        Some((GameState::Scheduled, text)) => format!(r#"<span class="nfl-state is-scheduled">{}</span>"#, esc(text)),
        Some((GameState::Final, text)) => format!(r#"<span class="nfl-state is-final">{}</span>"#, esc(text)),
    }
}

fn is_scheduled(v: &Score) -> bool {
    matches!(v.game, Some((GameState::Scheduled, _)))
}

fn person(p: &Player, v: &Score, fictional: bool) -> String {
    let injury = v.injury.as_ref().map_or_else(String::new, |i| {
        format!(
            r#"<span class="tag q" title="{}">{}</span>"#,
            esc(&format!("{} · {}", i.label.as_ref().unwrap_or(&i.status), i.source)),
            esc(&first_upper(&i.status))
        )
    });
    let stat_line = v.stat_line.as_ref().map_or_else(String::new, |line| {
        format!(
            r#"<span class="nfl-statline{}">{}</span>"#,
            if is_scheduled(v) { " is-scheduled" } else { "" },
            esc(line)
        )
    });
    let mut right = game_state(v);
    if right.is_empty() && fictional {
        right = r#"<span class="nfl-opponent">Fictional opponent</span>"#.into();
    }
    format!(
        r#"<button type="button" class="nfl-person" data-detail="{}">{}<span class="nfl-person-copy"><span class="nfl-name-line"><strong>{}</strong>{injury}</span><small class="nfl-meta-line"><span class="team-chip" style="{}">{}</span><span>{}</span>{right}</small>{stat_line}</span></button>"#,
        esc(&p.id),
        portrait(p),
        esc(&p.name),
        team_vars(&p.team),
        esc(&p.team),
        esc(pos_label(&p.pos))
    )
}

const SOURCE: &str = r#"<div class="nfl-projection-info"><p>Points, stat lines &amp; game states: <b>From your screenshot</b> <span aria-hidden="true">/</span> Second number: <b>Host proj. (screenshot)</b> (not Playbook) <span aria-hidden="true">/</span> Playbook model: <b>Not supplied</b> <span aria-hidden="true">/</span> Week not stated</p><details class="nfl-projection-details"><summary>About this 12-team PPR fixture</summary><p>Your 9 starters (QB, 2 RB, 2 WR, TE, FLEX, D/ST, K) come directly from your screenshot. Real zero (0.0 for Will Reichard) is preserved as 0.0; unplayed Chiefs D/ST stays Not supplied / Not played. Bench is Not supplied (no bench players were invented).</p><p>The other 11 league teams and your current matchup opponent are fictional teams built from the catalog with zero duplicate players, and their points are Not supplied. Lineup edits stay in this browser.</p></details></div>"#;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Side {
    Home,
    Away,
}

impl Side {
    fn class(self) -> &'static str {
        match self {
            Self::Home => "home",
            Self::Away => "away",
        }
    }
}

fn side_coverage(season: &LiveSeason, side: Side) -> &Coverage {
    match side {
        Side::Home => &season.home,
        Side::Away => &season.away,
    }
}

fn display_total(season: &LiveSeason, side: Side) -> String {
    let digits = if season.scores.values().any(|p| p.from_live_feed) { 2 } else { 1 };
    side_coverage(season, side).best().map_or_else(|| "Not supplied".into(), |v| fixed(v, digits))
}

/// "1 scheduled · 2 not supplied" for the starters without points.
fn missing_parts(season: &LiveSeason) -> String {
    let missing = season.home.missing();
    let scheduled = if missing > 0 {
        season.view.lineup.iter().filter(|id| season.scores.get(*id).is_some_and(is_scheduled)).count()
    } else {
        0
    };
    let unsupplied = missing.saturating_sub(scheduled);
    let parts = [(scheduled, "scheduled"), (unsupplied, "not supplied")];
    parts.iter().filter(|(n, _)| *n > 0).map(|(n, what)| format!("{n} {what}")).collect::<Vec<_>>().join(" · ")
}

fn played(season: &LiveSeason) -> String {
    let c = &season.home;
    let parts = missing_parts(season);
    let rest = if parts.is_empty() { parts } else { format!(" · {parts}") };
    format!("{} of {} played{rest}", c.covered, c.required)
}

fn coverage_text(season: &LiveSeason, side: Side) -> String {
    match side {
        Side::Home => played(season),
        Side::Away if season.away.covered > 0 => {
            format!("{} of {} · Partial (practice trade)", season.away.covered, season.away.required)
        }
        Side::Away => format!("0 of {} · Not supplied", season.away.required),
    }
}

fn host_total(c: &Coverage) -> String {
    c.best().map_or_else(|| "Not supplied".into(), |v| fixed(v, 2))
}

// --- Stat cards -----------------------------------------------------------

fn card(label: &str, value: f64, decimals: usize, note: &str) -> String {
    format!(
        r#"<article class="op-stat"><span class="op-stat-label">{}</span><strong data-countup="{}" data-decimals="{decimals}">{}</strong><div class="op-stat-foot"><small>{}</small></div></article>"#,
        esc(label),
        playbook_core::js::number_to_string(value),
        fixed(value, decimals),
        esc(note)
    )
}

fn stat_cards(season: &LiveSeason) -> String {
    let mut cards = String::new();
    let mut missing = Vec::new();
    match season.home.best() {
        Some(points) => {
            cards += &card("Points · From your screenshot", points, 1, &format!("{} · Week not stated", played(season)));
        }
        None => missing.push("Points (no starter points supplied yet)"),
    }
    if let Some(host) = season.home_host.best() {
        let c = &season.home_host;
        cards += &card("Host proj. (screenshot)", host, 2, &format!("Not Playbook · {}/{} starters", c.covered, c.required));
    }
    match season.away.subtotal {
        Some(points) => {
            let c = &season.away;
            let note = format!("{} of {} · From your screenshot", c.covered, c.required);
            cards += &card("Opponent · Practice trade", points, 1, &note);
        }
        None => missing.push("Opponent points (fictional team, not supplied)"),
    }
    missing.extend([
        "Playbook model (not supplied)",
        "Record & rank (week not stated; no completed games)",
        "Win probability (no win model connected)",
    ]);
    let none = cards.is_empty();
    format!(
        r#"<section class="op-stats{}" aria-label="Team summary">{cards}<p class="op-stats-note source-note" role="note">{}: {}.</p></section>"#,
        if none { " is-empty" } else { "" },
        if none { "Not available yet" } else { "Also not available" },
        esc(&missing.join(", "))
    )
}

// --- Pages ----------------------------------------------------------------

fn scoreboard(s: &SampleWorkspaceState, season: &LiveSeason) -> String {
    let team = |name: &str, code: &str, side: Side| {
        let shown = side_coverage(season, side).total.map_or_else(|| display_total(season, side), |v| fixed(v, 1));
        let has = shown.bytes().any(|b| b.is_ascii_digit());
        let (sub, label) = match side {
            Side::Home => (
                "You · From your screenshot",
                if has { "From your screenshot" } else { "Points not supplied yet" },
            ),
            Side::Away => (
                if s.opponent_fictional { "Fictional opponent" } else { "Opponent" },
                if has { "From your screenshot (practice trade)" } else { "Fictional team · Not supplied" },
            ),
        };
        format!(
            r#"<div class="nfl-match-team {}" data-nfl-team="{}" style="{}"><div class="nfl-who">{}<div><h2>{}</h2><small>{sub}</small></div></div><strong {} class="nfl-score{}">{}</strong><span class="nfl-underline" aria-hidden="true"></span><small class="op-sb-label">{label}</small></div>"#,
            side.class(),
            esc(code),
            team_vars(code),
            logo(code, name),
            esc(name),
            if side == Side::Home { "data-sample-total" } else { "" },
            if has { "" } else { " is-missing" },
            esc(&shown),
        )
    };
    let row = |label: &str, a: &str, b: &str| {
        format!(r#"<div class="op-sb-row"><dd>{}</dd><dt>{}</dt><dd>{}</dd></div>"#, esc(a), esc(label), esc(b))
    };
    format!(
        r#"<section class="nfl-match-header op-scoreboard" aria-label="Scoreboard" style="--ta:{};--tb2:{}"><div class="pb-banner-drift" aria-hidden="true"></div><div class="pb-banner-beam" aria-hidden="true"></div>{}<span class="nfl-vs">vs</span>{}<dl class="op-sb-rows">{}{}{}<div class="op-sb-row op-sb-wide"><dt>Context</dt><dd>12-team PPR · Week not stated · Opponent is fictional · Win probability not supplied</dd></div></dl></section>"#,
        club_accent(&s.team),
        club_accent(&s.opponent_code),
        team(&s.team_name, &s.team, Side::Home),
        team(&season.view.opponent, &s.opponent_code, Side::Away),
        row("Starters (screenshot)", &coverage_text(season, Side::Home), &coverage_text(season, Side::Away)),
        row("Host proj. (screenshot)", &host_total(&season.home_host), &host_total(&season.away_host)),
        row("Playbook model", "Not supplied", "Not supplied"),
    )
}

fn week_strip(s: &SampleWorkspaceState, players: &[Player], season: &LiveSeason) -> String {
    let starters = starters(s, players, season);
    let filled = starters.iter().filter(|x| x.player.is_some()).count();
    let issues = lineup_alerts(&check_rows(&starters), NO_WEEK).len();
    let hurt: Vec<&Starting<'_>> = starters.iter().filter(|x| x.score.injury.is_some()).collect();
    let cell =
        |n: &str, k: &str, body: &str, sub: &str| format!(r#"<div><span class="k">{n} · {k}</span><b>{body}</b><small>{sub}</small></div>"#);
    let lineup = if issues > 0 {
        format!(
            r#"<i class="dot warn" aria-hidden="true"></i>{issues} lineup {}"#,
            if issues == 1 { "issue" } else { "issues" }
        )
    } else {
        format!(r#"<i class="dot" aria-hidden="true"></i>All {filled} slots filled"#)
    };
    let bench = bench(s).len();
    let lineup_sub = if bench > 0 {
        format!("{filled} starters · {bench} practice bench")
    } else {
        format!("{filled} starters · Bench Not supplied")
    };
    let (injury, injury_sub) = match hurt.first().and_then(|x| x.score.injury.as_ref()) {
        Some(first) => {
            let names: Vec<&str> = hurt.iter().filter_map(|x| Some(x.player?.name.as_str())).take(2).collect();
            (
                format!(
                    r#"<span class="tag q">{}</span>{} starter{} listed"#,
                    esc(&first_upper(&first.status)),
                    hurt.len(),
                    plural(hurt.len())
                ),
                format!("{} · From your screenshot", esc(&names.join(", "))),
            )
        }
        None => ("No designations".to_string(), "From your screenshot".to_string()),
    };
    let count = |state: GameState| starters.iter().filter(|x| x.score.game.as_ref().is_some_and(|(s, _)| *s == state)).count();
    let schedule: Vec<String> = [(count(GameState::Live), "live"), (count(GameState::Scheduled), "scheduled")]
        .iter()
        .filter(|(n, _)| *n > 0)
        .map(|(n, what)| format!("{n} {what}"))
        .collect();
    let schedule = if schedule.is_empty() { "From your screenshot".into() } else { schedule.join(" · ") };
    format!(
        r#"<section class="week-strip" aria-label="Lineup summary">{}{}{}{}</section>"#,
        cell("01", "Lineup", &lineup, &lineup_sub),
        cell("02", "Injury", &injury, &injury_sub),
        cell("03", "Week", "Week not stated", &schedule),
        cell(
            "04",
            "Scoring",
            &format!("{} of {} played", season.home.covered, season.home.required),
            &format!("{} pts · From your screenshot", display_total(season, Side::Home))
        )
    )
}

fn roster_page(s: &SampleWorkspaceState, players: &[Player], season: &LiveSeason) -> String {
    let starting: Vec<&Player> = s.lineup.iter().filter_map(|id| find(players, id)).collect();
    let bench: Vec<&Player> = bench(s).iter().filter_map(|id| find(players, id)).collect();
    let score = |p: &Player| season.scores.get(&p.id).cloned().unwrap_or_default();
    let starter_row = |i: usize, p: &Player| {
        let slot = &s.slots[i];
        let options: String = s
            .roster
            .iter()
            .filter_map(|id| find(players, id))
            .filter(|c| eligible_for_slot(&c.pos, slot))
            .map(|c| {
                let selected = if c.id == p.id { format!(r#"selected label="{}""#, esc(slot)) } else { String::new() };
                format!(r#"<option value="{}" {selected}>{} · {}</option>"#, esc(&c.id), esc(slot), esc(&c.name))
            })
            .collect();
        let v = score(p);
        format!(
            r#"<div class="nfl-roster-row" data-position="{0}" data-player-position="{1}"><label class="nfl-slot-control"><span class="sr-only">Choose {0} player</span><span class="nfl-slot-caption pos-tag" aria-hidden="true">{0}</span><select name="slot{i}" aria-label="Choose {0} player">{options}</select></label>{2}{3}<button type="button" class="nfl-row-action" data-sample="swap" data-slot="{i}" aria-label="Swap {4}">↔</button></div>"#,
            esc(slot),
            esc(pos_label(&p.pos)),
            person(p, &v, false),
            points_cell(&v, false),
            esc(&p.name)
        )
    };
    let bench_row = |p: &&Player| {
        let v = score(p);
        format!(
            r#"<div class="nfl-roster-row" data-position="BN" data-player-position="{}"><span class="nfl-slot pos-tag">BN</span>{}{}<button type="button" class="nfl-row-action" data-sample="drop-review" data-player="{}">Drop</button></div>"#,
            esc(pos_label(&p.pos)),
            person(p, &v, false),
            points_cell(&v, false),
            esc(&p.id)
        )
    };
    let (bench_open, bench_count, bench_body) = if bench.is_empty() {
        (
            " open",
            "Not supplied".to_string(),
            r#"<p class="pb-empty">Bench not supplied in your screenshot. No bench players were invented.</p>"#.to_string(),
        )
    } else {
        (
            "",
            format!("{} practice bench", bench.len()),
            format!(r#"<div class="nfl-bench-rows">{}</div>"#, bench.iter().map(bench_row).collect::<String>()),
        )
    };
    format!(
        r#"{}{}{}{}<section class="pb-panel nfl-starters" aria-labelledby="starters-title"><div class="nfl-section-title"><h3 id="starters-title">Starters</h3><span>From your screenshot · Host proj. (screenshot) · 12-team PPR</span></div><form class="nfl-lineup-form" data-sample-form="lineup" data-starter-count="{}">{}<div class="nfl-lineup-summary" aria-label="Screenshot scoring summary"><div><span class="nfl-sum-k">From your screenshot · Week not stated</span><strong>{} pts</strong><small>{}</small></div><div><span class="nfl-sum-k">Host proj. (screenshot)</span><strong>{}</strong><small>Playbook model: Not supplied</small></div></div><div class="nfl-lineup-save"><span>Pick a player in a slot to reorder. ↔ swaps eligible slots locally.</span><button class="button primary">Save lineup</button></div></form></section><details class="nfl-bench pb-panel"{bench_open}><summary><h3>Bench</h3><span>{}</span></summary>{bench_body}</details>{SOURCE}"#,
        stat_cards(season),
        scoreboard(s, season),
        week_strip(s, players, season),
        lineup_check(s, players, season),
        starting.len(),
        starting.iter().enumerate().map(|(i, p)| starter_row(i, p)).collect::<String>(),
        esc(&display_total(season, Side::Home)),
        esc(&coverage_text(season, Side::Home)),
        esc(&host_total(&season.home_host)),
        esc(&bench_count)
    )
}

fn matchup_page(s: &SampleWorkspaceState, players: &[Player], season: &LiveSeason) -> String {
    let right = &season.view.opponent_lineup;
    let cell = |id: Option<&str>, side: Side, slot: &str| {
        let away_fictional = side == Side::Away && s.opponent_fictional;
        let Some(p) = id.and_then(|id| find(players, id)) else {
            return format!(
                r#"<div class="nfl-duel-player {} empty"><div class="nfl-duel-empty-copy">{NS}<small>{}</small></div></div>"#,
                side.class(),
                if away_fictional { format!("Fictional opponent · {} not in catalog", esc(slot)) } else { "Empty slot".into() }
            );
        };
        let v = season.scores.get(&p.id).cloned().unwrap_or_default();
        format!(
            r#"<div class="nfl-duel-player {}">{}{}</div>"#,
            side.class(),
            person(p, &v, away_fictional),
            points_cell(&v, away_fictional)
        )
    };
    let row = |left: Option<&str>, away: Option<&str>, slot: &str| {
        format!(
            r#"<div class="nfl-duel-row">{}<span class="nfl-duel-slot pos-tag" data-position="{1}">{1}</span>{2}</div>"#,
            cell(left, Side::Home, slot),
            esc(slot),
            cell(away, Side::Away, slot)
        )
    };
    let duel: String = s
        .slots
        .iter()
        .enumerate()
        .map(|(i, slot)| row(s.lineup.get(i).map(String::as_str), right.get(i).and_then(|id| id.as_deref()), slot))
        .collect();
    let bench_left = bench(s);
    let bench_right: Vec<&str> =
        s.other.iter().map(String::as_str).filter(|id| !right.iter().any(|r| r.as_deref() == Some(id))).collect();
    let empty = bench_left.is_empty() && bench_right.is_empty();
    let (meta, body) = if empty {
        (
            "Not supplied".to_string(),
            r#"<p class="pb-empty">Bench not supplied in your screenshot (fictional opponent bench is also not supplied).</p>"#.to_string(),
        )
    } else {
        let rows: String = (0..bench_left.len().max(bench_right.len()))
            .map(|i| row(bench_left.get(i).map(|id| id.as_str()), bench_right.get(i).copied(), "BN"))
            .collect();
        (
            format!("{} / {} players", bench_left.len(), bench_right.len()),
            format!(r#"<div class="nfl-duel">{rows}</div>"#),
        )
    };
    format!(
        r#"{}<section class="pb-panel"><div class="nfl-section-title"><h3>Starting lineup</h3><span>From your screenshot vs Fictional opponent · Week not stated · PPR</span></div><div class="nfl-duel">{duel}</div></section><details class="nfl-bench pb-panel"{}><summary><h3>Bench comparison</h3><span>{meta}</span></summary>{body}</details>{SOURCE}"#,
        scoreboard(s, season),
        if empty { " open" } else { "" }
    )
}

fn record(t: &SeasonTeamStanding) -> String {
    if t.played == 0 {
        return pick(t.fictional, "Fictional · Not supplied", "Not supplied");
    }
    let ties = if t.ties > 0 { format!("–{}", t.ties) } else { String::new() };
    format!("{}–{}{ties}", t.wins, t.losses)
}

fn overview_page(s: &SampleWorkspaceState, players: &[Player], season: &LiveSeason) -> String {
    let table: String = season
        .view
        .standings
        .iter()
        .enumerate()
        .map(|(i, t)| {
            let pf = if t.played > 0 { format!(" · {} PF", fixed(t.pf, 1)) } else { String::new() };
            format!("<li><strong>{}. {}</strong> <span>{}{pf}</span></li>", i + 1, esc(&t.name), esc(&record(t)))
        })
        .collect();
    let moves = &s.moves[..s.moves.len().min(4)];
    let (claims, messages, picks) = (s.claims.len(), s.messages.len(), s.picks.len());
    let mut activity: String =
        moves.iter().map(|m| format!(r##"<li><a href="#transactions">{}</a></li>"##, esc(m))).collect();
    let mut ticker: Vec<String> = moves.iter().map(|m| format!("<strong>Move</strong> {}", esc(m))).collect();
    if claims > 0 {
        let text = format!("{claims} pending sample claim{}", plural(claims));
        activity += &format!(r##"<li><a href="#transactions">{text}</a></li>"##);
        ticker.push(format!("<strong>Claims</strong> {text}"));
    }
    if messages > 0 {
        let s = plural(messages);
        activity += &format!(r##"<li><a href="#leagues">{messages} message{s} in the league notebook</a></li>"##);
        ticker.push(format!("<strong>Notebook</strong> {messages} league message{s}"));
    }
    if picks > 0 {
        let s = plural(picks);
        activity += &format!(r##"<li><a href="#draft">Practice draft: {picks} pick{s} made</a></li>"##);
        ticker.push(format!("<strong>Draft</strong> {picks} practice pick{s}"));
    }
    let league = if s.name.is_empty() { "12-Team PPR League" } else { &s.name };
    ticker.push(format!("<strong>Week not stated</strong> {} · {} starters set", esc(league), s.lineup.len()));
    ticker.push(format!(
        "<strong>From your screenshot</strong> {} pts · 11 fictional league teams",
        display_total(season, Side::Home)
    ));
    let group: String = ticker.iter().map(|item| format!(r#"<span class="pb-marquee-item">{item}</span>"#)).collect();
    let activity = if activity.is_empty() {
        r#"<p class="source-note pb-empty">No moves, claims, messages or practice picks yet.</p>"#.to_string()
    } else {
        format!(r#"<ul class="overview-activity">{activity}</ul>"#)
    };
    format!(
        r##"{}{}<div class="pb-marquee-host" aria-label="League activity ticker"><div class="pb-marquee-track" style="--pb-marquee-dur:{}s"><div class="pb-marquee-group">{group}</div><div class="pb-marquee-group" aria-hidden="true">{group}</div></div></div>{}{}<div class="overview-grid"><section class="pb-panel"><div class="nfl-section-title"><h3>League table</h3><span>{} teams (11 fictional) · Week not stated</span></div><ol class="overview-standings">{table}</ol></section><section class="pb-panel"><div class="nfl-section-title"><h3>Recent activity</h3><span>This browser only</span></div>{activity}</section></div><nav class="nfl-shortcuts" aria-label="Next steps"><a href="#team">Set lineup</a><a href="#players">Find players</a><a href="#standings">League table</a><a href="#matchup">Full matchup →</a></nav>{SOURCE}"##,
        stat_cards(season),
        scoreboard(s, season),
        (ticker.len() * 6).max(24),
        week_strip(s, players, season),
        lineup_check(s, players, season),
        season.view.teams.len(),
    )
}

fn standings_page(season: &LiveSeason) -> String {
    let rows: String = season
        .view
        .standings
        .iter()
        .map(|t| {
            let played = t.played > 0;
            let cell = |text: String| {
                if played {
                    format!(r#"<td class="number">{text}</td>"#)
                } else {
                    r#"<td class="number is-missing">Not supplied</td>"#.to_string()
                }
            };
            format!(
                r#"<tr><td><strong>{}</strong></td><td><span class="count-badge">{}</span></td>{}{}{}{}</tr>"#,
                esc(&t.name),
                if t.fictional { "Fictional team" } else { "From your screenshot" },
                cell(t.played.to_string()),
                cell(format!("{}–{}–{}", t.wins, t.losses, t.ties)),
                cell(fixed(t.pf, 1)),
                cell(fixed(t.pa, 1)),
            )
        })
        .collect();
    format!(
        r#"<p class="pb-notice"><b>12-team PPR · Week not stated.</b> Your Team (9 starters from your screenshot) plus 11 fictional league teams built from the catalog with zero duplicate players. Fictional team points and completed game records are Not supplied; no standings are invented.</p><section class="pb-panel data-panel"><div class="table-scroll"><table><thead><tr><th>Team</th><th>Source</th><th class="number">Played</th><th class="number">W–L–T</th><th class="number">PF</th><th class="number">PA</th></tr></thead><tbody>{rows}</tbody></table></div></section>"#
    )
}

// --- Shared pieces for the management pages -------------------------------

struct Names<'a>(&'a [Player]);

impl Names<'_> {
    fn name(&self, id: &str) -> String {
        esc(find(self.0, id).map_or(id, |p| &p.name))
    }

    fn pos(&self, id: &str) -> &str {
        find(self.0, id).map_or("", |p| &p.pos)
    }

    fn options<'b>(&self, ids: impl IntoIterator<Item = &'b str>) -> String {
        ids.into_iter()
            .map(|id| {
                let pos = self.pos(id);
                let pos = if pos.is_empty() { String::new() } else { format!(" ({})", esc(pos)) };
                format!(r#"<option value="{}">{}{pos}</option>"#, esc(id), self.name(id))
            })
            .collect()
    }
}

fn button(label: &str, action: &str, extra: &str, class: &str) -> String {
    let class = if class.is_empty() { String::new() } else { format!(" {class}") };
    format!(r#"<button class="button{class}" data-sample="{action}" {extra}>{label}</button>"#)
}

fn form(action: &str, body: &str, class: &str) -> String {
    format!(r#"<form data-sample-form="{action}" class="{class}">{body}</form>"#)
}

fn tag(pos: &str) -> String {
    if pos.is_empty() {
        return String::new();
    }
    let label = esc(pos_label(pos));
    format!(r#"<span class="pos-tag" data-position="{label}">{label}</span>"#)
}

fn panel(title: &str, meta: &str, inner: &str, class: &str) -> String {
    let class = if class.is_empty() { String::new() } else { format!(" {class}") };
    format!(
        r#"<section class="pb-panel{class}"><div class="nfl-section-title"><h3>{title}</h3><span>{meta}</span></div>{inner}</section>"#
    )
}

fn list(items: &[String], empty: &str) -> String {
    if items.is_empty() {
        format!(r#"<p class="pb-empty">{empty}</p>"#)
    } else {
        format!(r#"<ul class="pb-list">{}</ul>"#, items.concat())
    }
}

fn transactions_page(s: &SampleWorkspaceState, players: &[Player]) -> String {
    let names = Names(players);
    let taken = s.owned_elsewhere();
    let free = players.iter().filter(|p| !s.roster.contains(&p.id) && !taken.contains(&p.id)).map(|p| p.id.as_str());
    let claim = form(
        "claim",
        &format!(
            r#"<label>Player<select name="player">{}</select></label><label>Bid<input name="bid" type="number" min="0" max="{}" value="0" required></label><button class="button primary">Submit local claim</button>"#,
            names.options(free),
            s.budget
        ),
        "pb-form",
    );
    let claims: Vec<String> = s
        .claims
        .iter()
        .enumerate()
        .map(|(i, c)| {
            format!(
                r#"<li><span><strong>{}</strong> <small>${}</small></span>{}</li>"#,
                names.name(&c.player),
                c.bid,
                button("Cancel", "cancel", &format!(r#"data-index="{i}""#), "small")
            )
        })
        .collect();
    let opponent = if s.opponent_name.is_empty() { "Opponent" } else { &s.opponent_name };
    let review = match &s.review {
        Some(SampleTrade { give, take }) => format!(
            r#"<p class="pb-notice">Practice only: Give {} for {}. Confirm simulates acceptance by {}.</p><div class="pb-panel-foot">{}{}</div>"#,
            names.name(give),
            names.name(take),
            esc(opponent),
            button("Confirm sample trade", "trade-confirm", "", "primary"),
            button("Cancel review", "trade-cancel", "", "")
        ),
        None => r#"<p class="source-note">Practice only. Trading a starter requires a same-slot player unless you bench them first.</p>"#.into(),
    };
    let trade = form(
        "trade-review",
        &format!(
            r#"<label>Give<select name="give">{}</select></label><label>Receive<select name="take">{}</select></label><button class="button">Review trade</button>"#,
            names.options(s.roster.iter().map(String::as_str)),
            names.options(s.other.iter().map(String::as_str))
        ),
        "pb-form",
    );
    let moves: Vec<String> = s.moves.iter().map(|m| format!("<li><span>{}</span></li>", esc(m))).collect();
    format!(
        r#"<p class="pb-notice"><b>Practice only · browser-local moves.</b> Claims add unrostered free agents to your local practice bench (up to 16 total players), and trades simulate acceptance with the fictional opponent. Use Reset sample workspace on My Team to restore your original 9 screenshot starters anytime.</p><div class="pb-columns">{}{}{}{}</div>"#,
        panel(
            "Free agents",
            &format!("${} sample FAAB · Practice only", s.budget),
            &format!(
                r#"{claim}<p class="source-note">Only players not rostered on any of the {} sample teams are listed. Local uncontested awards only; cancel and resubmit to edit a bid. Maximum 16 roster players.</p>"#,
                s.teams
            ),
            ""
        ),
        panel(
            "Claims",
            &format!("{} pending", s.claims.len()),
            &format!(
                r#"{}<div class="pb-panel-foot">{}</div>"#,
                list(&claims, "No pending claims."),
                button("Process sample claims", "resolve", if claims.is_empty() { "disabled" } else { "" }, "")
            ),
            ""
        ),
        panel("Trade review", &format!("{} · Practice only", esc(opponent)), &format!("{trade}{review}"), ""),
        panel("Local activity", "This browser only", &list(&moves, "No local moves yet."), "")
    )
}

fn leagues_page(s: &SampleWorkspaceState, players: &[Player], season: &LiveSeason) -> String {
    let names = Names(players);
    let title = if s.opponent_name.is_empty() { &s.name } else { &s.opponent_name };
    let meta = if s.opponent_fictional { "Fictional opponent · points Not supplied" } else { "Opponent roster (sample)" };
    let roster: Vec<String> = s
        .other
        .iter()
        .map(|id| format!("<li><span><strong>{}</strong></span>{}</li>", names.name(id), tag(names.pos(id))))
        .collect();
    let teams: Vec<String> = season
        .view
        .teams
        .iter()
        .enumerate()
        .map(|(i, t)| {
            format!(
                r#"<li><span><strong>{}. {}</strong></span><span class="count-badge">{}</span></li>"#,
                i + 1,
                esc(&t.name),
                if t.fictional { "Fictional" } else { "From your screenshot" }
            )
        })
        .collect();
    let messages: Vec<String> = s
        .messages
        .iter()
        .map(|m| format!(r#"<li class="pb-message"><span><strong>You (sample)</strong> {}</span></li>"#, esc(m)))
        .collect();
    let chat = form(
        "chat",
        r#"<label>Message<textarea name="body" maxlength="500" required></textarea></label><button class="button primary">Post locally</button>"#,
        "pb-form",
    );
    format!(
        r##"<nav class="pb-quicklinks" aria-label="League pages"><a href="#team">My team</a><a href="#matchup">Matchup</a><a href="#standings">League table</a><a href="#draft">Draft room</a><a href="#commish">Settings</a></nav><div class="pb-columns">{}{}{}</div>"##,
        panel(&esc(title), meta, &list(&roster, "No opponent roster."), ""),
        panel("12-team PPR league", "11 fictional teams · points Not supplied", &list(&teams, "No teams."), ""),
        panel(
            "League notebook",
            "This browser only",
            &format!(
                r#"{}{chat}<p class="source-note">Messages stay in this browser. No real recipients or moderation service.</p>"#,
                list(&messages, "No messages yet.")
            ),
            ""
        )
    )
}

fn settings_page(s: &SampleWorkspaceState) -> String {
    let settings = form(
        "settings",
        &format!(
            r#"<label>League name<input name="name" maxlength="80" value="{}" required></label><button class="button primary">Save local settings</button>"#,
            esc(&s.name)
        ),
        "pb-form",
    );
    panel(
        "Sample commissioner settings",
        "Local only",
        &format!(
            r##"{settings}<p class="source-note">12-team PPR / {} (kicker + defense enabled). Week not stated in screenshot; bench Not supplied. Sample roster planning stays unlocked. Real invitations, scoring imports, privilege changes and historical lock edits require the saved league and its server permissions.</p><div class="pb-panel-foot">{}<a class="button" href="#draft">Manage practice draft →</a></div>"##,
            s.slots.join(", "),
            button("Process local claims", "resolve", "", "")
        ),
        "",
    )
}

fn draft_page(s: &SampleWorkspaceState, players: &[Player]) -> String {
    let names = Names(players);
    let query = s.draft_query.to_lowercase();
    let matches: Vec<&Player> = players
        .iter()
        .filter(|p| !s.picks.contains(&p.id) && format!("{} {} {}", p.name, p.pos, p.team).to_lowercase().contains(&query))
        .collect();
    let shown = &matches[..matches.len().min(60)];
    let (made, teams) = (s.picks.len(), s.teams);
    let team = if (made / teams) % 2 == 1 { teams - made % teams } else { 1 + made % teams };
    let for_player = |id: &str| format!(r#"data-player="{}""#, esc(id));
    let available: Vec<String> = shown
        .iter()
        .map(|p| {
            format!(
                r#"<li><span><strong>{}</strong> {}</span><span class="pb-row-actions">{}{}</span></li>"#,
                esc(&p.name),
                tag(&p.pos),
                button("Queue", "queue", &for_player(&p.id), "small"),
                button("Draft", "pick", &for_player(&p.id), "small primary")
            )
        })
        .collect();
    let queue: Vec<String> = s
        .queue
        .iter()
        .map(|id| {
            format!(
                r#"<li><span><strong>{}</strong> {}</span><span class="pb-row-actions">{}{}</span></li>"#,
                names.name(id),
                tag(names.pos(id)),
                button("Pick", "pick", &for_player(id), "small primary"),
                button("Remove", "unqueue", &for_player(id), "small")
            )
        })
        .collect();
    let picks = if made == 0 {
        r#"<p class="pb-empty">No picks yet.</p>"#.to_string()
    } else {
        let items: String = s
            .picks
            .iter()
            .enumerate()
            .map(|(i, id)| {
                format!(
                    r#"<li><span><span class="pick-n">{}</span><strong>{}</strong> {}</span></li>"#,
                    i + 1,
                    names.name(id),
                    tag(names.pos(id))
                )
            })
            .collect();
        format!(r#"<ol class="pb-list draft-picks">{items}</ol>"#)
    };
    let import = format!(
        r#"<p class="source-note">Draft import is disabled for the 9-starter screenshot fixture so your screenshot starters stay intact. Practice picks stay on this board.</p><div class="pb-panel-foot">{}</div>"#,
        button("Review Team 1 roster import", "draft-review", "disabled", "")
    );
    format!(
        r#"<div class="draft-status"><p class="pb-notice"><b>Pick {} · Team {team} on the clock.</b> {teams} teams, snake order, {}. You pick for every team; drafted players get no invented stats.</p><div class="draft-controls">{}{}</div></div>{}<div class="draft-board">{}<div class="draft-side">{}{}{}</div></div>"#,
        made + 1,
        if s.paused { "paused" } else { "open" },
        button(if s.paused { "Resume" } else { "Pause" }, "pause", "", ""),
        button("Undo last pick", "undo-pick", "", ""),
        form(
            "draft-search",
            &format!(
                r#"<label>Search full catalog<input name="query" type="search" value="{}"></label><button class="button">Search catalog</button>"#,
                esc(&s.draft_query)
            ),
            "pb-form pb-form-inline"
        ),
        panel(
            "Available",
            &format!("{} matches · showing {}", matches.len(), shown.len()),
            &list(&available, "No players match."),
            "draft-available"
        ),
        panel("Queue", &format!("{} queued", s.queue.len()), &list(&queue, "Queue players from the list to plan picks."), ""),
        panel("Draft board", &format!("{made} picks"), &picks, ""),
        panel("Use as practice roster", "Team 1", &import, "")
    )
}

fn lab_page(s: &SampleWorkspaceState, players: &[Player]) -> String {
    let mut rows: Vec<(&Player, f64)> = players.iter().filter_map(|p| Some((p, p.projection?))).collect();
    if s.sort == LabSort::Name {
        rows.sort_by(|a, b| playbook_core::js::locale_compare(&a.0.name, &b.0.name));
    } else {
        rows.sort_by(|a, b| b.1.total_cmp(&a.1));
    }
    let body: String = rows
        .iter()
        .map(|(p, points)| {
            format!(
                r#"<tr><td><strong>{}</strong></td><td>{}</td><td class="number">{}</td></tr>"#,
                esc(&p.name),
                tag(&p.pos),
                playbook_core::js::number_to_string(*points)
            )
        })
        .collect();
    format!(
        r##"<p class="pb-notice"><b>Fictional demo values only.</b> These are not Playbook forecasts, current NFL stats or provider projections. Click a column heading to sort.</p><section class="pb-panel data-panel"><div class="table-scroll"><table><thead><tr><th>{}</th><th>Position</th><th class="number">{}</th></tr></thead><tbody>{body}</tbody></table></div></section><p><a class="pb-link" href="#players">Compare and inspect sample players →</a></p>"##,
        button("Player", "sort-name", "", ""),
        button("Sample PPR (fictional)", "sort-points", "", "")
    )
}

/// The full sample page, or `None` for a route the sample does not cover.
pub fn sample_page(route: Route, s: &SampleWorkspaceState, season: &LiveSeason) -> Option<String> {
    let (title, body) = with_players(|players| {
        Some(match route {
            Route::Overview => ("League <em>overview</em>", overview_page(s, players, season)),
            Route::Matchup => ("The <em>matchup</em>", matchup_page(s, players, season)),
            Route::Standings => ("Standings", standings_page(season)),
            Route::Team => ("My <em>team</em>", roster_page(s, players, season)),
            Route::Transactions => ("Transactions", transactions_page(s, players)),
            Route::Leagues => ("League <em>hub</em>", leagues_page(s, players, season)),
            Route::Draft => ("Practice <em>draft</em>", draft_page(s, players)),
            Route::Commish => ("League <em>settings</em>", settings_page(s)),
            Route::Lab => ("Projection <em>lab</em>", lab_page(s, players)),
            Route::Home | Route::Players | Route::Account | Route::Admin => return None,
        })
    })?;
    let links = match route {
        Route::Team => Some(r##"<a class="button" href="#leagues">League hub</a><a class="button primary" href="#matchup">View matchup</a>"##),
        Route::Matchup => Some(r##"<a class="button primary" href="#team">Edit lineup</a>"##),
        Route::Overview => Some(r##"<a class="button primary" href="#matchup">Full matchup</a>"##),
        _ => None,
    };
    let actions = links.map_or_else(String::new, |links| {
        format!(
            r#"<div class="nfl-page-actions heading-actions">{links}<button class="button" data-sample-refresh>Refresh scores</button><details class="pb-more"><summary aria-label="Sample options">&#8943;</summary><div>{}<p>Lineup edits stay in this browser. Saved leagues are untouched. Screenshot values are labeled “From your screenshot”; missing stats stay Not supplied.</p></div></details></div>"#,
            button("Reset sample workspace", "reset", "", "")
        )
    });
    Some(format!(
        r#"<section class="sample-workspace platform-card {}" data-sample-page="{}"><header class="page-heading nfl-page-heading"><div><p class="eyebrow">12-team PPR · Week not stated · From your screenshot</p><h1>{title}</h1></div>{actions}</header><p role="status" id="sample-message"></p>{body}</section>"#,
        if links.is_some() { "nfl-workspace" } else { "" },
        route.id()
    ))
}
