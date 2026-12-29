//! The sample workspace: a browser-only copy of the screenshot league that can be
//! edited, undone and reset, plus the live reference poller behind its scores.

use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;

use playbook_core::sample::{
    apply_sample_mutation, practice_season, sample_leagues, team_season, workspace_players, LabSort, SampleLeague,
    SampleMutation, SampleWorkspaceState, LEAGUE_SLOTS, SAMPLE_KEY,
};
use serde::Deserialize;
use serde_json::{Map, Value};
use web_sys::{Element, HtmlFormElement};

use crate::api::{api_get_within, now_ms};
use crate::dom::{
    self, active_element, attr, by_id, closest, contains, css_escape, data, dialog_open, find, focus, focus_quietly,
    on_document, page_hidden, set_text, target_element, within, Timer,
};
use crate::hooks::content_changed;
use crate::sample_layout::sample_page;
use crate::sample_live::{freeze_baselines, live_season, player_name, LiveSeason, BASELINES_KEY};
use crate::saved::util::{form_values, Json};
use crate::shell::{self};
use crate::state::{storage_get_json, storage_set_json, SAMPLE_WEEK};
use crate::ui_kit;

// --- Live reference poller ------------------------------------------------

/// The last good feed is kept through a failed refresh.
#[derive(Debug, Clone, PartialEq)]
enum Poller {
    Idle,
    Fetching { last: Option<Value> },
    Live { feed: Value },
    Failed { last: Option<Value> },
}

enum PollEvent {
    Fetch,
    Loaded(Value),
    Failed,
}

impl Poller {
    fn feed(&self) -> Option<&Value> {
        match self {
            Self::Idle => None,
            Self::Fetching { last } | Self::Failed { last } => last.as_ref(),
            Self::Live { feed } => Some(feed),
        }
    }

    fn next(self, event: PollEvent) -> Result<Self, Self> {
        match (self, event) {
            (Self::Idle, PollEvent::Fetch) => Ok(Self::Fetching { last: None }),
            (Self::Live { feed }, PollEvent::Fetch) => Ok(Self::Fetching { last: Some(feed) }),
            (Self::Failed { last }, PollEvent::Fetch) => Ok(Self::Fetching { last }),
            (Self::Fetching { .. }, PollEvent::Loaded(feed)) => Ok(Self::Live { feed }),
            (Self::Fetching { last }, PollEvent::Failed) => Ok(Self::Failed { last }),
            (state, _) => Err(state),
        }
    }
}

thread_local! {
    static WORKSPACES: RefCell<Map<String, Value>> = RefCell::new(storage_get_json(SAMPLE_KEY).unwrap_or_default());
    static BASELINES: RefCell<Map<String, Value>> = RefCell::new(storage_get_json(BASELINES_KEY).unwrap_or_default());
    static LEAGUES: BTreeMap<String, SampleLeague> = sample_leagues();
    static POLLER: RefCell<Poller> = const { RefCell::new(Poller::Idle) };
    static POLL_TIMER: RefCell<Option<Timer>> = const { RefCell::new(None) };
    static LAST_ATTEMPT: Cell<f64> = const { Cell::new(0.0) };
    /// The refresh button is rebuilt while a fetch runs; focus goes back to it after.
    static REFRESH_FOCUS: Cell<bool> = const { Cell::new(false) };
}

fn poll(event: PollEvent) -> bool {
    POLLER.with_borrow_mut(|state| match std::mem::replace(state, Poller::Idle).next(event) {
        Ok(next) => {
            *state = next;
            true
        }
        Err(unchanged) => {
            *state = unchanged;
            false
        }
    })
}

pub fn league(key: &str) -> SampleLeague {
    LEAGUES.with(|all| all.get(key).or_else(|| all.values().next()).cloned().expect("sample leagues exist"))
}

pub fn has_league(key: &str) -> bool {
    LEAGUES.with(|all| all.contains_key(key))
}

fn save_all() {
    WORKSPACES.with_borrow(|all| storage_set_json(SAMPLE_KEY, all));
}

fn put(key: &str, workspace: &SampleWorkspaceState) {
    if let Ok(value) = serde_json::to_value(workspace) {
        WORKSPACES.with_borrow_mut(|all| all.insert(key.into(), value));
    }
    save_all();
}

/// The saved sample for a league, created from the fixture when missing or out of date.
pub fn workspace(key: &str) -> SampleWorkspaceState {
    let league = league(key);
    WORKSPACES.with_borrow(|all| SampleWorkspaceState::open(all.get(key), &league, SAMPLE_WEEK))
}

/// The sample only if this browser has one, for labelling who owns a player.
pub fn saved_workspace(key: &str) -> Option<SampleWorkspaceState> {
    WORKSPACES.with_borrow(|all| SampleWorkspaceState::deserialize(all.get(key)?).ok())
}

fn season(key: &str, w: &SampleWorkspaceState) -> LiveSeason {
    let league = league(key);
    let view = practice_season(&team_season(&league), w, SAMPLE_WEEK);
    POLLER.with_borrow(|poller| {
        BASELINES.with_borrow(|baselines| live_season(view, &league.screenshot_players, poller.feed(), baselines))
    })
}

/// The first projection seen for each game, shared with player cards.
pub fn baselines() -> Map<String, Value> {
    BASELINES.with_borrow(Clone::clone)
}

/// Keeps the first projections in a feed and saves them.
pub fn freeze(feed: &Value) {
    BASELINES.with_borrow_mut(|b| {
        freeze_baselines(feed, b);
        storage_set_json(BASELINES_KEY, b);
    });
}

/// The slot a player fills in the visitor's current sample lineup.
pub fn lineup_slot(id: &str) -> Option<String> {
    let key = shell::app().borrow().sample_league.clone();
    let view = season(&key, &workspace(&key)).view;
    let at = view.lineup.iter().position(|p| p == id)?;
    view.slots.get(at).cloned()
}

fn visible() -> bool {
    shell::is_sample() && shell::route().in_sample() && !page_hidden()
}

/// Draws the sample page. Returns false when the route belongs to saved leagues.
pub fn mount(root: &Element) -> bool {
    if !shell::is_sample() {
        return false;
    }
    let key = shell::sample_league();
    let w = workspace(&key);
    put(&key, &w);
    let Some(page) = sample_page(shell::route(), &w, &season(&key, &w)) else { return false };
    root.set_inner_html(&page);
    attr(root, "aria-busy", "false");
    content_changed();
    set_text("source-footer", "12-team PPR · From your screenshot · Week not stated · Browser-only lineup edits");
    update_live(false);
    true
}

fn render_live() {
    let Some(root) = by_id("platform-page") else { return };
    let active = active_element();
    let editing = active.as_ref().is_some_and(|a| contains(&root, Some(a)) && a.matches("input,select,textarea").unwrap_or(false));
    if !visible() || dialog_open() || editing {
        return;
    }
    let on_page = active.as_ref().is_none_or(|a| matches!(a.tag_name().as_str(), "BODY" | "HTML"));
    let restore = active.as_ref().is_some_and(|a| within(a, "[data-sample-refresh]")) || REFRESH_FOCUS.get() && on_page;
    REFRESH_FOCUS.set(false);
    mount(&root);
    if restore {
        if let Some(button) = find(&root, "[data-sample-refresh]") {
            focus_quietly(&button);
        }
    }
}

const MIN_GAP_MS: f64 = 60_000.0;

fn update_live(force: bool) {
    if !visible() || !force && now_ms() - LAST_ATTEMPT.get() < MIN_GAP_MS || !poll(PollEvent::Fetch) {
        return;
    }
    POLL_TIMER.set(None);
    LAST_ATTEMPT.set(now_ms());
    wasm_bindgen_futures::spawn_local(async {
        let feed = api_get_within("/api/football/public", 15_000).await.ok();
        match feed.filter(|f| f.at("games").is_array() && f.at("identities").is_array()) {
            Some(feed) => {
                freeze(&feed);
                poll(PollEvent::Loaded(feed));
            }
            None => {
                poll(PollEvent::Failed);
            }
        }
        render_live();
        if visible() {
            let live = POLLER.with_borrow(|p| p.feed().is_some_and(|f| f.at("games").list().iter().any(|g| g.s("state") == "in")));
            POLL_TIMER.set(Timer::once(if live { 60_000.0 } else { 300_000.0 }, || update_live(true)));
        }
    });
}

// --- Actions --------------------------------------------------------------

/// What a sample control asks for.
enum Action {
    Mutate(SampleMutation),
    /// Lineup moves can be undone from the toast.
    Undoable(SampleMutation),
    Reset,
    ReviewDrop { player: String },
    SearchDraft { query: String },
    Sort(LabSort),
    ImportDraft,
}

/// `field` reads the control's data attribute or the form's field.
fn action(name: &str, field: &dyn Fn(&str) -> String) -> Result<Action, String> {
    let player = || field("player");
    let whole = |key: &str| field(key).trim().parse::<usize>().unwrap_or(usize::MAX);
    Ok(match name {
        "swap" => Action::Undoable(SampleMutation::Swap { slot: whole("slot") }),
        "lineup" => Action::Undoable(SampleMutation::SetLineup {
            ids: (0..LEAGUE_SLOTS.len()).map(|i| field(&format!("slot{i}"))).collect(),
        }),
        "drop" => Action::Undoable(SampleMutation::Drop { player: player() }),
        "claim" => {
            let bid = playbook_core::js::to_number(&field("bid"));
            // A fraction or non-number can never fit the budget, so core rejects it with the right message.
            let bid = if bid.fract() == 0.0 { bid as i64 } else { -1 };
            Action::Mutate(SampleMutation::SubmitClaim { player: player(), bid })
        }
        "cancel" => Action::Mutate(SampleMutation::CancelClaim { index: whole("index") }),
        "resolve" => Action::Mutate(SampleMutation::ResolveClaims),
        "trade-review" => Action::Mutate(SampleMutation::ProposeTrade { give: field("give"), take: field("take") }),
        "trade-confirm" => Action::Mutate(SampleMutation::ConfirmTrade),
        "trade-cancel" => Action::Mutate(SampleMutation::CancelTrade),
        "chat" => Action::Mutate(SampleMutation::Chat { body: field("body") }),
        "pick" => Action::Mutate(SampleMutation::DraftPick { player: player() }),
        "undo-pick" => Action::Mutate(SampleMutation::DraftUndo),
        "pause" => Action::Mutate(SampleMutation::DraftPause),
        "queue" => Action::Mutate(SampleMutation::DraftQueue { player: player() }),
        "unqueue" => Action::Mutate(SampleMutation::DraftUnqueue { player: player() }),
        "reset" => Action::Reset,
        "drop-review" => Action::ReviewDrop { player: player() },
        "draft-search" => Action::SearchDraft { query: field("query").chars().take(100).collect() },
        "sort-name" => Action::Sort(LabSort::Name),
        "sort-points" => Action::Sort(LabSort::Points),
        "settings" => Action::Mutate(SampleMutation::Settings { name: field("name") }),
        "draft-review" | "draft-import" => Action::ImportDraft,
        other => return Err(format!("Unknown sample action: {other}")),
    })
}

fn focus_selector(action: &str, slot: &str) -> Option<String> {
    Some(match action {
        "swap" if !slot.is_empty() => format!(r#"[data-sample="swap"][data-slot="{}"]"#, css_escape(slot)),
        "trade-review" => r#"[data-sample="trade-confirm"]"#.into(),
        "trade-confirm" | "trade-cancel" => r#"[data-sample-form="trade-review"] button"#.into(),
        "claim" => r#"[data-sample="resolve"]"#.into(),
        "resolve" | "cancel" => r#"[data-sample-form="claim"] button"#.into(),
        "lineup" => r#"[data-sample-form="lineup"] button.primary"#.into(),
        "pause" | "undo-pick" | "sort-name" | "sort-points" => format!(r#"[data-sample="{action}"]"#),
        _ => return None,
    })
}

fn refresh(message: &str, focus_on: Option<&str>) {
    let Some(root) = by_id("platform-page") else { return };
    mount(&root);
    set_text("sample-message", message);
    let Some(selector) = focus_on else { return };
    let target = find(&root, &format!("{selector}:not(:disabled)")).or_else(|| {
        find(&root, r#"[data-sample="swap"]:not(:disabled), [data-sample-form] button:not(:disabled), #sample-message"#)
    });
    if let Some(target) = target {
        focus_quietly(&target);
    }
}

fn act(name: &str, field: &dyn Fn(&str) -> String) -> Result<(), String> {
    let key = shell::sample_league();
    let focus_on = focus_selector(name, &field("slot"));
    let before = workspace(&key);
    let mut w = before.clone();
    let requested = action(name, field)?;
    let undoable = matches!(requested, Action::Undoable(_));
    match requested {
        Action::Mutate(change) | Action::Undoable(change) => {
            if let Err(error) = apply_sample_mutation(&mut w, change, workspace_players()) {
                put(&key, &w);
                return Err(error);
            }
            w.save_week(SAMPLE_WEEK);
        }
        Action::Reset => {
            WORKSPACES.with_borrow_mut(Map::clear);
            w = workspace(&key);
        }
        Action::ReviewDrop { player } => {
            review_drop(&player);
            return Ok(());
        }
        Action::SearchDraft { query } => w.draft_query = query,
        Action::Sort(by) => w.sort = by,
        Action::ImportDraft => {
            return Err("Screenshot fixture keeps your 9-starter roster separate from practice draft imports. Draft picks stay on the practice board.".into());
        }
    }
    put(&key, &w);
    let awarded = w.moves.len().saturating_sub(before.moves.len());
    let message = match name {
        "claim" => "Practice claim submitted (local only). Process sample claims to award.".into(),
        "cancel" => "Pending sample claim canceled.".into(),
        "resolve" => format!("Processed sample claims ({awarded} awarded · practice only)."),
        "trade-review" => "Trade ready for confirmation (practice only).".into(),
        "trade-confirm" => "Practice trade completed (simulated acceptance).".into(),
        "trade-cancel" => "Trade review canceled.".into(),
        "reset" => "Sample workspace restored.".into(),
        _ => "Local sample updated.".to_string(),
    };
    refresh(&message, focus_on.as_deref());
    if undoable {
        offer_undo(name, key, before, &w, focus_on);
    }
    Ok(())
}

fn review_drop(player: &str) {
    refresh("Review drop: this removes only a benched sample player.", None);
    let button = dom::create("button", "button");
    dom::attr(&button, "data-sample", "drop");
    dom::attr(&button, "data-player", player);
    button.set_text_content(Some("Confirm sample drop"));
    if let Some(message) = by_id("sample-message") {
        let _ = message.append_child(&button);
    }
    focus(&button);
}

fn offer_undo(action: &str, key: String, before: SampleWorkspaceState, now: &SampleWorkspaceState, focus_on: Option<String>) {
    let benched: Vec<&String> = before.lineup.iter().filter(|id| !now.lineup.contains(id)).collect();
    if action != "drop" && before.lineup == now.lineup {
        return;
    }
    let message = if action == "drop" {
        let dropped = before.roster.iter().find(|id| !now.roster.contains(id));
        format!("{} dropped", dropped.map_or_else(|| "Player".into(), |id| player_name(id)))
    } else if let [one] = benched.as_slice() {
        format!("{} moved to bench", player_name(one))
    } else {
        "Lineup updated".into()
    };
    ui_kit::offer_undo(&message, move || {
        if shell::sample_league() != key || !shell::is_sample() {
            return false;
        }
        put(&key, &before);
        refresh("Move undone. Local sample restored.", focus_on.as_deref());
        true
    });
}

fn run(name: &str, field: &dyn Fn(&str) -> String) {
    if let Err(error) = act(name, field) {
        refresh(&error, focus_selector(name, &field("slot")).as_deref());
        shell::toast(&error);
    }
}

fn on_submit(form: &HtmlFormElement) -> bool {
    let name = data(form, "sample-form");
    if name.is_empty() || !shell::is_sample() {
        return false;
    }
    let values = form_values(form);
    run(&name, &|key| values.s(key));
    true
}

pub fn start() {
    on_document("click", |event| {
        let Some(target) = target_element(&event) else { return };
        if within(&target, "[data-sample-refresh]") {
            REFRESH_FOCUS.set(true);
            update_live(true);
        }
        if let Some(button) = closest(&target, "[data-sample]").filter(|_| shell::is_sample()) {
            run(&data(&button, "sample"), &|key| data(&button, key));
        }
    });
    on_document("submit", |event| {
        use wasm_bindgen::JsCast;
        if target_element(&event).and_then(|t| t.dyn_into().ok()).is_some_and(|form| on_submit(&form)) {
            event.prevent_default();
        }
    });
    on_document("visibilitychange", |_| {
        if page_hidden() {
            POLL_TIMER.set(None);
        } else {
            update_live(true);
        }
    });
    on_document("playbook:player-card-closed", |_| render_live());
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_refresh_keeps_the_last_feed() {
        let feed = serde_json::json!({"games": []});
        let live = Poller::Idle.next(PollEvent::Fetch).unwrap().next(PollEvent::Loaded(feed.clone())).unwrap();
        let failed = live.next(PollEvent::Fetch).unwrap().next(PollEvent::Failed).unwrap();
        assert_eq!(failed.feed(), Some(&feed));
        assert!(failed.next(PollEvent::Failed).is_err());
    }

}
