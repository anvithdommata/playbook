//! The saved projection board and the practice draft.

use std::cell::{Cell, RefCell};
use std::cmp::Ordering;

use serde_json::{json, Value};

use crate::api::{api_get, api_post, ApiError};
use crate::state::{storage_get, storage_remove, storage_set};

use super::platform::button;
use super::util::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Source {
    Playbook,
    Sleeper,
}

impl Source {
    fn key(self) -> &'static str {
        match self {
            Self::Playbook => "playbook",
            Self::Sleeper => "sleeper",
        }
    }
}

thread_local! {
    static SOURCE: Cell<Source> = const { Cell::new(Source::Playbook) };
    static BOARD: RefCell<Value> = const { RefCell::new(Value::Null) };
}

pub fn choose_source(value: &str) {
    SOURCE.set(if value == "sleeper" { Source::Sleeper } else { Source::Playbook });
}

/// Players the source covers, highest first.
fn covered(board: &Value, source: Source) -> Vec<Value> {
    let key = source.key();
    let mut players: Vec<Value> = board.at("players").list().iter().filter(|p| !p.at(key).is_null()).cloned().collect();
    players.sort_by(|a, b| b.n(key).partial_cmp(&a.n(key)).unwrap_or(Ordering::Equal));
    players
}

/// The board's one-line description and its content.
pub async fn projections() -> Result<(String, String), ApiError> {
    let board = api_get("/projections").await?;
    let source = SOURCE.get();
    let players = covered(&board, source);
    let points = |v: &Value| v.num().map_or_else(|| "Unavailable".into(), |n| fixed(n, 2));
    let rows = each(&players, |p| {
        format!(
            "<tr><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td><td>{}</td></tr>",
            p.e("name"),
            p.e("position"),
            p.e("team"),
            points(p.at(source.key())),
            points(p.at("playbook")),
            points(p.at("sleeper"))
        )
    });
    let option = |value: Source, label: &str| {
        format!(r#"<option value="{}" {}>{label}</option>"#, value.key(), when(value == source, "selected"))
    };
    let intro = format!(
        "Saved {} Week {} board · issued {}",
        board.e("season"),
        board.e("week"),
        esc(&date_time(board.at("issuedAt")))
    );
    let html = format!(
        r#"{}<section class="platform-card"><div class="platform-source"><label>Projection source<select id="projection-source">{}{}</select></label>{}{}</div><p>{} covered players · {}. Missing projections are omitted, never replaced with invented values. The overview and lineup planner still use illustrative Week 8–10 sample leagues.</p><div class="table-scroll"><table><thead><tr><th>Player</th><th>Pos</th><th>Team</th><th>Selected source</th><th>Playbook</th><th>Sleeper approximation</th></tr></thead><tbody>{rows}</tbody></table></div></section>"#,
        banner(&board.s("note")),
        option(Source::Playbook, "Playbook model"),
        option(Source::Sleeper, "Sleeper · saved scoring approximation"),
        button("Export this board as CSV", "export-board", ""),
        button("Save board as cheat sheet", "save-sheet", ""),
        players.len(),
        esc(&board.s("status").replace('_', " "))
    );
    BOARD.set(board);
    Ok((intro, html))
}

pub async fn save_sheet() -> Result<(), ApiError> {
    let (board, source) = (BOARD.with_borrow(Clone::clone), SOURCE.get());
    let ids: Vec<String> = covered(&board, source).iter().map(|p| p.s("id")).collect();
    let name = format!("{}-{}-week{}", source.key(), board.s("season"), board.s("week"));
    api_post("/sheets", &json!({"name": name, "players": ids})).await.map(drop)
}

fn csv(board: &Value, source: Source) -> String {
    let quote = |v: &Value| format!("\"{}\"", v.text().replace('"', "\"\""));
    let rows: Vec<String> = covered(board, source)
        .iter()
        .map(|p| {
            let key = json!(source.key());
            let cells =
                [p.at("id"), p.at("name"), p.at("position"), board.at("season"), board.at("week"), &key, p.at(source.key())];
            cells.map(quote).join(",")
        })
        .collect();
    format!("player_id,name,position,season,week,source,points\n{}", rows.join("\n"))
}

pub fn export_csv() {
    let (board, source) = (BOARD.with_borrow(Clone::clone), SOURCE.get());
    let name = format!("playbook-{}-{}-week{}.csv", source.key(), board.s("season"), board.s("week"));
    download(&name, "text/csv", &csv(&board, source));
}

// --- Practice draft -------------------------------------------------------

const MOCK_KEY: &str = "pb-mock-draft";
const TEAMS: usize = 6;
const PICKS: usize = 18;

fn picks() -> Vec<Value> {
    storage_get(MOCK_KEY).and_then(|text| serde_json::from_str(&text).ok()).unwrap_or_default()
}

/// The team picking next; the order reverses every round.
fn team(pick: usize) -> usize {
    let seat = pick % TEAMS;
    if (pick / TEAMS).is_multiple_of(2) { seat } else { TEAMS - 1 - seat }
}

pub fn mock_draft(players: &[Value]) -> String {
    let picks = picks();
    let available: Vec<&Value> = players.iter().filter(|p| !picks.iter().any(|d| d.at("id") == p.at("id"))).collect();
    let pool = each(&available, |p| {
        let portrait = portrait_url(&p.s("id")).map(|src| format!(r#"<img src="{}" alt="">"#, esc(&src)));
        format!(
            r#"<button class="mock-player" data-platform="pick" data-player="{}">{}<span>{}<small>{} · illustrative {} PPR</small></span><b>＋</b></button>"#,
            p.e("id"),
            portrait.unwrap_or_default(),
            p.e("name"),
            p.e("pos"),
            p.e("projection")
        )
    });
    let board: String = picks
        .iter()
        .enumerate()
        .map(|(i, p)| {
            format!(
                r#"<div class="mock-pick"><span>{}</span><strong>{}</strong><small>Team {}</small></div>"#,
                i + 1,
                p.e("name"),
                num_text(p.n("slot").unwrap_or(0.0) + 1.0)
            )
        })
        .collect();
    format!(
        r#"{}<div class="platform-columns"><section class="platform-card"><span>ROUND {} / PICK {} / TEAM {}</span><h2>{}</h2><div class="mock-players">{pool}</div>{}</section><section class="platform-card"><h2>Draft board</h2>{}</section></div>"#,
        banner("Practice-only board. You make every team’s pick. For a shared draft with member picks, clocks, and queues, open Manage leagues / League season tools. Draft-pick trades are not available."),
        (picks.len() / TEAMS + 1).min(3),
        picks.len() + 1,
        team(picks.len()) + 1,
        if picks.len() == PICKS { "Draft complete" } else { "On the board" },
        button("Reset mock draft", "reset-draft", ""),
        if board.is_empty() { "<p>Choose a player to make the first pick.</p>".into() } else { board }
    )
}

/// Records a pick. False when the draft is full or the player is gone.
pub fn mock_pick(players: &[Value], id: &str) -> bool {
    let mut picks = picks();
    let Some(player) = players.iter().find(|p| p.s("id") == id) else { return false };
    if picks.len() >= PICKS || picks.iter().any(|p| p.s("id") == id) {
        return false;
    }
    let mut pick = player.clone();
    pick["slot"] = json!(team(picks.len()));
    picks.push(pick);
    storage_set(MOCK_KEY, &Value::Array(picks).to_string());
    true
}

pub fn reset_mock() {
    storage_remove(MOCK_KEY);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_practice_draft_snakes() {
        assert_eq!((0..13).map(team).collect::<Vec<_>>(), [0, 1, 2, 3, 4, 5, 5, 4, 3, 2, 1, 0, 0]);
    }

    #[test]
    fn csv_quotes_every_cell_and_skips_uncovered_players() {
        let board = json!({"season": 2025, "week": 8, "players": [
            {"id": "a", "name": "A \"Ace\" B", "position": "QB", "playbook": 10.5, "sleeper": null},
            {"id": "b", "name": "B", "position": "RB", "playbook": 12, "sleeper": 9}
        ]});
        assert_eq!(
            csv(&board, Source::Playbook),
            "player_id,name,position,season,week,source,points\n\"b\",\"B\",\"RB\",\"2025\",\"8\",\"playbook\",\"12\"\n\"a\",\"A \"\"Ace\"\" B\",\"QB\",\"2025\",\"8\",\"playbook\",\"10.5\""
        );
        assert_eq!(csv(&board, Source::Sleeper).lines().count(), 2);
    }
}
