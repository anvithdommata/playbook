//! League management panel: shared draft, season, scoring, waivers, notes, reports.

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

use serde_json::{json, Value};
use wasm_bindgen_futures::spawn_local;
use web_sys::{Element, HtmlFormElement};

use crate::api::{api_get, api_post, by_id, dispatch_custom_event, query_selector, window, ApiError};
use crate::shell::{open_confirm_dialog, open_prompt_dialog};

use super::draft_socket::Watcher;
use super::util::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Section {
    All,
    Draft,
}

struct Panel {
    league: Value,
    user: Value,
    players: Vec<Value>,
    members: Vec<Value>,
    notes: Vec<Value>,
    names: HashMap<String, String>,
}

/// A pick chosen but not yet sent. Only valid while the same team is on the same pick.
#[derive(Clone)]
struct Selection {
    pick_count: usize,
    owner: String,
    player: String,
}

thread_local! {
    static PANELS: RefCell<HashMap<String, Rc<Panel>>> = RefCell::new(HashMap::new());
    static SELECTIONS: RefCell<HashMap<String, Selection>> = RefCell::new(HashMap::new());
    static QUEUE_TEXT: RefCell<HashMap<String, String>> = RefCell::new(HashMap::new());
    static WATCHER: RefCell<Option<Rc<Watcher>>> = const { RefCell::new(None) };
    static LOAD: Cell<u32> = const { Cell::new(0) };
}

fn key(league: &str, user: &str) -> String {
    format!("{league}:{user}")
}

fn active() -> Option<Rc<Panel>> {
    let root = by_id("native-engine")?;
    PANELS.with_borrow(|panels| panels.get(&key(&data(&root, "league"), &data(&root, "user"))).cloned())
}

impl Panel {
    fn key(&self) -> String {
        key(&self.league.s("id"), &self.user.s("id"))
    }

    fn label(&self, id: &str) -> String {
        let member = self.members.iter().find(|m| m.s("id") == id);
        member.map(|m| m.s("label")).filter(|l| !l.is_empty()).unwrap_or_else(|| "Unknown team".into())
    }

    fn player(&self, id: &str) -> String {
        self.names.get(id).filter(|n| !n.is_empty()).cloned().unwrap_or_else(|| id.to_string())
    }

    fn manager(&self) -> bool {
        self.league.has("manager")
    }
}

/// Stops live draft updates. Called whenever the page changes.
pub fn stop_draft() {
    LOAD.set(LOAD.get()+1);
    PANELS.with_borrow_mut(|p|p.clear());
    if let Some(watcher) = WATCHER.take() {
        watcher.stop();
    }
}

pub fn show_message(message: &str) {
    set_text("platform-message", message);
}

fn time(v: &Value) -> String {
    if v.yes() { date_time(v) } else { "Not scheduled".into() }
}

fn button(label: &str, action: &str, extra: &str) -> String {
    format!(r#"<button type="button" class="button" data-engine-action="{action}" {extra}>{label}</button>"#)
}

fn player_options(players: &[Value], selected: &str) -> String {
    each(players, |p| {
        format!(
            r#"<option value="{}"{}>{}</option>"#,
            p.e("id"),
            when(!selected.is_empty() && p.s("id") == selected, " selected"),
            p.e("name")
        )
    })
}

// --- Draft ----------------------------------------------------------------

/// The server names the team on the clock; older replies need the snake order worked out.
fn team_on_clock(state: &Value) -> String {
    if !state.at("onClock").is_null() {
        return state.s("onClock");
    }
    let teams = state.at("draft.teams").list();
    if teams.is_empty() {
        return String::new();
    }
    let picks = state.at("draft.picks").list().len();
    let (round, seat) = (picks / teams.len(), picks % teams.len());
    teams[if round % 2 == 1 { teams.len() - 1 - seat } else { seat }].text()
}

fn draft_key(state: &Value) -> String {
    let picks = state.at("draft.picks").list().len();
    format!("{}|{}|{}|{}|{picks}", state.s("phase"), state.s("onClock"), state.s("draft.status"), state.s("draft.revision"))
}

fn draft_html(panel: &Panel, state: &Value) -> String {
    let d = state.at("draft");
    if !d.yes() {
        return "<p>No shared draft started. Start one in a new league after participants join.</p>".into();
    }
    let status = d.s("status");
    let phase = if state.has("phase") { state.s("phase") } else { status.clone() };
    let owner = team_on_clock(state);
    let picks = d.at("picks").list();
    let teams = d.at("teams").list().len();
    let per_round = teams.max(1);
    let revision = d.e("revision");
    let owner_name = esc(&panel.label(&owner));

    let list: String = picks
        .iter()
        .enumerate()
        .map(|(i, p)| {
            format!(
                r#"<li class="engine-draft-pick"><span class="pick-n">#{}</span><div class="engine-draft-pick-copy"><strong>{}</strong><small>{} · R{} P{}{}</small></div></li>"#,
                i + 1,
                esc(&panel.player(&p.s("player"))),
                esc(&panel.label(&p.s("owner"))),
                i / per_round + 1,
                i % per_round + 1,
                when(p.has("automatic"), " · Timeout auto-pick")
            )
        })
        .collect();
    let pick_form = if phase == "ACTIVE" && owner == panel.user.s("id") {
        pick_form(panel, picks, &owner, &revision)
    } else {
        String::new()
    };
    let controls = when(
        panel.manager() && ["ACTIVE", "STALLED", "PAUSED"].contains(&status.as_str()),
        {
            let control = |label: &str, response: &str| {
                button(label, "draft-control", &format!(r#"data-response="{response}" data-revision="{revision}""#))
            };
            let paused = status == "PAUSED";
            format!(
                r#"<div class="engine-draft-actions">{}{}</div>"#,
                if paused { control("Resume", "resume") } else { control("Pause", "pause") },
                when(paused && !picks.is_empty(), control("Undo last pick", "undo"))
            )
        },
    );
    let label = match phase.as_str() {
        "ACTIVE" => "Active",
        "STALLED" => "Stalled",
        "PAUSED" => "Paused",
        "COMPLETE" => "Complete",
        "AWAITING_AUTOPICK" => "Clock expired",
        other => other,
    };
    let clock = match phase.as_str() {
        "COMPLETE" => "Draft complete. Picks are saved to each roster.".into(),
        "STALLED" => "Draft stalled: no available players remain for automatic pick. The league manager can pause and undo or expand the catalog.".into(),
        "AWAITING_AUTOPICK" => format!("Time ran out for {owner_name}. An automatic pick is being made from their queue."),
        _ => format!("On the clock: {owner_name}"),
    };
    format!(
        r#"<div class="engine-draft-layout"><section class="engine-draft-controls" aria-label="Draft status and controls"><div class="engine-draft-meta"><span class="op-badge">{}</span><span>{}/{} picks</span><span>Deadline {}</span></div><p class="engine-draft-clock">{clock}</p>{pick_form}{controls}</section><section class="engine-draft-board" aria-label="Draft board"><div class="engine-draft-board-head"><h3>Draft board</h3><span class="count-badge">{} {}</span></div>{}</section></div>"#,
        esc(label),
        picks.len(),
        num_text(d.n("rounds").unwrap_or(0.0) * teams as f64),
        esc(&time(d.at("deadline"))),
        picks.len(),
        if picks.len() == 1 { "PICK" } else { "PICKS" },
        if picks.is_empty() {
            r#"<p class="source-note">No picks made yet.</p>"#.into()
        } else {
            format!(r#"<ol class="engine-draft-picks">{list}</ol>"#)
        }
    )
}

fn pick_form(panel: &Panel, picks: &[Value], owner: &str, revision: &str) -> String {
    let taken: std::collections::HashSet<String> = picks.iter().map(|p| p.s("player")).collect();
    let available: Vec<Value> = panel.players.iter().filter(|p| !taken.contains(&p.s("id"))).cloned().collect();
    let selected = SELECTIONS.with_borrow_mut(|all| {
        let kept = all.get(&panel.key()).filter(|s| {
            s.pick_count == picks.len() && s.owner == owner && !taken.contains(&s.player) && panel.names.contains_key(&s.player)
        });
        let player = kept.map(|s| s.player.clone());
        if player.is_none() {
            all.remove(&panel.key());
        }
        player.unwrap_or_default()
    });
    format!(
        r#"<form data-engine-form="draft-pick" data-pick-count="{}" data-owner="{}"><input type="hidden" name="revision" value="{revision}"><label>Your pick<select name="player">{}</select></label><button class="button primary">Draft player</button></form>"#,
        picks.len(),
        esc(owner),
        player_options(&available, &selected)
    )
}

fn remember_pick(panel: &Panel, form: &Element, player: String) {
    let selection = Selection { pick_count: data(form, "pick-count").parse().unwrap_or(0), owner: data(form, "owner"), player };
    SELECTIONS.with_borrow_mut(|all| all.insert(panel.key(), selection));
}

fn show_draft(panel: &Panel, state: &Value) {
    let Some(root) = by_id("native-draft-state") else { return };
    if state.has("draft") {
        if let Some(form) = query_selector(r#"#native-engine form[data-engine-form="draft-start"]"#) {
            form.remove();
        }
    }
    if let Some(form) = find(&root, r#"form[data-engine-form="draft-pick"]"#) {
        let chosen = find(&form, r#"select[name="player"]"#).map(|s| value_of(&s)).unwrap_or_default();
        if !chosen.is_empty() {
            remember_pick(panel, &form, chosen);
        }
    }
    let key = draft_key(state);
    if data(&root, "draft-key") != key {
        root.set_inner_html(&draft_html(panel, state));
        let _ = root.set_attribute("data-draft-key", &key);
        emit("gridiron:content");
    }
}

// --- Panel ----------------------------------------------------------------

/// Builds the panel and starts live draft updates. `None` when a newer load replaced it.
pub async fn panel(
    league: &Value,
    user: &Value,
    players: Vec<Value>,
    members: &[Value],
    section: Section,
    format: &Value,
) -> Result<Option<String>, ApiError> {
    stop_draft();
    let load = LOAD.get();
    let id = league.s("id");
    let get = |path: String| spawn(async move { api_get(&path).await });
    let draft = get(format!("/leagues/{id}/draft-state"));
    let season = get(format!("/leagues/{id}/season"));
    let deadline = get(format!("/leagues/{id}/waiver-deadline"));
    let notifications = get("/notifications".into());
    let notes = get("/board-notes".into());
    let reports = league.has("manager").then(|| get(format!("/leagues/{id}/reports")));
    let (draft, season, deadline) = (draft.await?, season.await?, deadline.await?);
    let (notifications, notes) = (notifications.await?, notes.await?);
    let reports = match reports {
        Some(reports) => reports.await?,
        None => json!([]),
    };
    if LOAD.get() != load {
        return Ok(None);
    }
    let mut notes = notes.list().to_vec();
    let first_note = players.first().and_then(|p| notes.iter().find(|n| n.at("player") == p.at("id"))).cloned();
    notes.sort_by(|a, b| a.n("tier").partial_cmp(&b.n("tier")).unwrap_or(std::cmp::Ordering::Equal));
    let panel = Rc::new(Panel {
        league: league.clone(),
        user: user.clone(),
        names: players.iter().map(|p| (p.s("id"), p.s("name"))).collect(),
        players,
        members: members.to_vec(),
        notes,
    });
    PANELS.with_borrow_mut(|all| all.insert(panel.key(), panel.clone()));

    let manager = panel.manager();
    let queue = QUEUE_TEXT.with_borrow(|all| all.get(&panel.key()).cloned()).unwrap_or_else(|| {
        draft.at("queue").list().iter().map(Json::text).collect::<Vec<_>>().join(", ")
    });
    let is_draft = section == Section::Draft;
    let config = [format, league.at("config"), league.at("format.config")].into_iter().find(|c| c.yes());
    let html = format!(
        r#"<section id="native-engine" class="platform-card engine-focus-{}" data-league="{}" data-user="{}"><h2>{}</h2>{}{}
 <details data-engine-section="draft" {}><summary>Shared snake draft</summary><p>Each member controls their team. Timeout picks use your queue, then player-ID order; they are not recommendations. Drafting freezes membership. New leagues only.</p><div id="native-draft-state" data-draft-key="{}">{}</div>
 {}
 <form data-engine-form="draft-queue"><label>Private queue (ordered player IDs, comma separated)<textarea name="players" maxlength="4000">{}</textarea></label><button class="button">Save queue</button></form></details>
 <details data-engine-section="season" ><summary>Schedule, scoring and standings</summary><p>Fixed PPR redraft. Stats must be explicitly imported by the league manager. Missing stat lines stay unavailable; projections never become actual scores.</p>
 {}</details>
 {}
 {}{}
 {}
 {}
 </section>"#,
        if is_draft { "draft" } else { "all" },
        league.e("id"),
        user.e("id"),
        if is_draft { "Shared league draft" } else { "League management" },
        button("Refresh league tools", "refresh", ""),
        when(manager && !is_draft, roster_format(&panel, config.unwrap_or(&Value::Null))),
        when(is_draft, "open"),
        esc(&draft_key(&draft)),
        draft_html(&panel, &draft),
        when(
            manager && !draft.has("draft"),
            r#"<form data-engine-form="draft-start"><label>Rounds<input name="rounds" type="number" min="1" max="16" value="1" required></label><label>Seconds per pick<input name="clock" type="number" min="10" max="600" value="90" required></label><button class="button">Start shared draft</button></form>"#
        ),
        esc(&queue),
        season_html(&panel, &season),
        waivers(&panel, &deadline),
        when(manager, correction(&panel)),
        notes_html(&panel, first_note.as_ref().unwrap_or(&Value::Null)),
        notifications_html(&notifications),
        when(manager, reports_html(&reports)),
    );
    watch(panel, id, draft);
    Ok(Some(html))
}

fn watch(panel: Rc<Panel>, league: String, initial: Value) {
    let (seen, drawn) = (panel.clone(), panel);
    let is_current = |panel: &Rc<Panel>| active().is_some_and(|a| Rc::ptr_eq(&a, panel));
    let watcher = Watcher::start(
        league,
        initial,
        move || is_current(&seen) && by_id("native-draft-state").is_some(),
        move |state| {
            if is_current(&drawn) {
                show_draft(&drawn, state);
            }
        },
        show_message,
    );
    WATCHER.set(Some(watcher));
}

fn roster_format(panel: &Panel, config: &Value) -> String {
    let reserve = to_number(config.at("irSlots"));
    let reserve = if reserve.fract() == 0.0 { reserve.clamp(0.0, 4.0) } else { 0.0 };
    let toggle = |name: &str, label: &str| {
        let on = config.has(name);
        format!(
            r#"<label>{label}<select name="{name}"><option value="false"{}>Disabled</option><option value="true"{}>Enabled</option></select></label>"#,
            when(!on, " selected"),
            when(on, " selected")
        )
    };
    format!(
        r#"<details data-engine-section="roster-format"><summary>Roster format: kicker, defense and reserve</summary><p>Configure only before ownership, claims, drafting, schedules or lineup activity. Existing leagues cannot be migrated through this control. IR counts toward the 16-player limit and requires audited weekly manager authorization.</p><form data-engine-form="roster-format">{}{}<label>Reserve slots<input name="irSlots" type="number" min="0" max="4" value="{}" required></label><button class="button">Save pristine-league format</button></form><form data-engine-form="reserve-authorize"><h3>Authorize weekly reserve eligibility</h3><label>Week<input name="week" type="number" min="1" max="18" required></label><label>Player<select name="player">{}</select></label><label>Audited reason<textarea name="reason" minlength="10" maxlength="500" required></textarea></label><p>Requires configured IR and a future weekly lock. This records manager permission; it does not verify an official injury.</p><button class="button">Authorize reserve placement</button></form></details>"#,
        toggle("kicker", "Kicker starter"),
        toggle("defense", "Team defense starter"),
        num_text(reserve),
        player_options(&panel.players, "")
    )
}

const STAT_EXAMPLE: &str = r#"{"week":1,"provider":"Your authorized source","version":"v1","asOf":"ISO timestamp","rows":{"allen":{"passYards":0,"passTD":0,"interceptions":0,"rushYards":0,"rushTD":0,"receptions":0,"receiveYards":0,"receiveTD":0,"fumblesLost":0,"twoPoint":0}}}"#;

fn season_phase(s: &Value) -> String {
    if s.has("phase") {
        return s.s("phase");
    }
    let phase = match (s.has("archived"), s.n("playoffs")) {
        (true, _) => "ARCHIVED",
        (false, Some(4.0)) => "PLAYOFFS_SEMIS",
        (false, Some(2.0)) => "PLAYOFFS_FINAL",
        (false, _) => "REGULAR",
    };
    phase.into()
}

fn season_html(panel: &Panel, s: &Value) -> String {
    let manager = panel.manager();
    if !s.yes() {
        return if manager {
            format!(
                r#"<form data-engine-form="season-create"><label>Season year<input name="year" type="number" min="2020" max="2100" value="{}" required></label><label>Regular-season weeks<input name="weeks" type="number" min="1" max="16" value="14" required></label><p>Generating the schedule freezes membership. Odd team counts receive rotating byes.</p><button class="button">Generate persistent schedule</button></form>"#,
                js_sys::Date::new_0().get_full_year()
            )
        } else {
            "<p>The manager has not generated a schedule.</p>".into()
        };
    }
    let phase = season_phase(s);
    let archived = phase == "ARCHIVED";
    let regular = phase == "REGULAR";
    let two = |v: &Value| fixed(v.num().unwrap_or(0.0), 2);
    let standings = each(s.at("standings").list(), |t| {
        format!(
            "<tr><td>{}</td><td>{}–{}–{}</td><td>{}</td><td>{}</td></tr>",
            esc(&panel.label(&t.s("owner"))),
            t.e("wins"),
            t.e("losses"),
            t.e("ties"),
            two(t.at("pointsFor")),
            two(t.at("pointsAgainst"))
        )
    });
    let score = |v: &Value| if v.is_null() { "Unavailable".into() } else { esc(&v.text()) };
    let schedule = each(s.at("schedule").list(), |g| {
        format!(
            "<tr><td>{}</td><td>{} / {}</td><td>{} / {}</td><td>{}</td></tr>",
            g.e("week"),
            esc(&panel.label(&g.s("home"))),
            esc(&panel.label(&g.s("away"))),
            score(g.at("homeScore")),
            score(g.at("awayScore")),
            g.e("stage")
        )
    });
    let history = each(s.at("history").list(), |i| {
        let is_active = s.at("imports").list().iter().any(|a| a.at("id") == i.at("id"));
        format!(
            "<p>Week {} · {} · {} · as of {} {}</p>",
            i.e("week"),
            i.e("provider"),
            i.e("version"),
            i.e("as_of"),
            if is_active {
                " · Active".into()
            } else {
                when(manager && regular, button("Restore this version", "stat-activate", &format!(r#"data-id="{}""#, i.e("id"))))
            }
        )
    });
    let best = s.at("recordBook.highestTeamScore");
    let year = s.e("year");
    let next_year = num_text(s.n("year").unwrap_or(0.0) + 1.0);
    let rollover = when(
        manager && archived,
        format!(
            r#"<form data-engine-form="season-rollover"><label>Next season year<input name="year" type="number" min="{next_year}" max="2100" value="{next_year}" required></label><p>Creates a new redraft league for the same members and preserves this archive. Choose the new league in the league selector afterward.</p><button class="button">Create next-season league</button></form>"#
        ),
    );
    let playoffs = match phase.as_str() {
        "REGULAR" => r#"<form data-engine-form="playoffs"><label>Playoff teams<select name="teams"><option>2</option><option>4</option></select></label><button class="button">Seed playoffs from final standings</button></form>"#.into(),
        "PLAYOFFS_SEMIS" => button("Create final from completed semifinals", "playoff-advance", ""),
        _ => String::new(),
    };
    let open_tools = when(
        manager && !archived,
        format!(
            r#"<form data-engine-form="stat-import"><h3>Import completed player stats</h3><p>Paste a JSON object with week, provider, version, asOf and rows. Every player needs all ten supported stats, including explicit zeroes. Provider attribution is recorded as supplied, not independently verified.</p><label>Stat batch JSON<textarea name="batch" rows="9" required placeholder='{STAT_EXAMPLE}'></textarea></label><button class="button">Import stats and recalculate</button></form>{playoffs}{}"#,
            button("Archive completed season", "season-archive", "")
        ),
    );
    format!(
        r#"<p>{year} season · {} regular-season weeks · {}</p>{}{} <p>Tiebreak: record, points for, fewer points against, stable team ID. Playoff ties go to the higher regular-season seed.</p><div class="table-scroll"><table><thead><tr><th>Team</th><th>W–L–T</th><th>PF</th><th>PA</th></tr></thead><tbody>{standings}</tbody></table></div><div class="table-scroll"><table><thead><tr><th>Week</th><th>Matchup</th><th>Scores</th><th>Stage</th></tr></thead><tbody>{schedule}</tbody></table></div>{}<h3>Source history</h3>{}
 {rollover}{open_tools}"#,
        s.e("weeks"),
        if archived { "Archived" } else { "Open" },
        when(s.has("champion"), format!("<p>Champion: {}</p>", esc(&panel.label(&s.s("champion"))))),
        when(
            best.yes(),
            format!("<p>Record score: {} · {} · Week {}</p>", best.e("points"), esc(&panel.label(&best.s("owner"))), best.e("week"))
        ),
        button("Export season and source history", "season-export", ""),
        if history.is_empty() { "<p>No actual stat imports. Scores remain unavailable.</p>".into() } else { history }
    )
}

fn waivers(panel: &Panel, deadline: &Value) -> String {
    let set = when(
        panel.manager() && !deadline.has("deadline"),
        r#"<form data-engine-form="waiver-deadline"><label>Deadline in your local timezone<input name="deadline" type="datetime-local" required></label><button class="button">Set immutable processing deadline</button></form>"#,
    );
    format!(
        r#"<details data-engine-section="waivers" ><summary>Waiver deadlines and contingent claims</summary><p>Next deadline: {}. Bids remain sealed until processing. Same-team priority resolves before alternatives; inter-team ties use bid, submission time, then claim ID.</p>{set}<form data-engine-form="claims"><label>Add player<select name="player">{}</select></label><label>FAAB bid<input name="bid" type="number" min="0" max="10000" value="0" required></label><label>Priority (lower runs first)<input name="priority" type="number" min="0" max="1000" value="0" required></label><label>Contingent drop (player ID, optional)<input name="drop_player" maxlength="60"></label><p>Alternative claims can share one drop: after one succeeds, later claims requiring that same drop fail without spending budget.</p><button class="button">Submit contingent claim</button></form></details>"#,
        esc(&time(deadline.at("deadline"))),
        player_options(&panel.players, "")
    )
}

fn correction(panel: &Panel) -> String {
    let members = each(&panel.members, |m| format!(r#"<option value="{}">{}</option>"#, m.e("id"), m.e("label")));
    format!(
        r#"<details data-engine-section="correction" ><summary>Commissioner roster correction</summary><form data-engine-form="roster-adjust"><label>Player<select name="player">{}</select></label><label>Assign to<select name="owner"><option value="">Free agent</option>{members}</select></label><label>Reason (recorded in the audit trail)<textarea name="reason" minlength="10" maxlength="500" required></textarea></label><p>Open lineups must be benched first. Frozen historical lineups remain unchanged.</p><button class="button">Apply audited correction</button></form></details>"#,
        player_options(&panel.players, "")
    )
}

fn tier_of(note: &Value) -> String {
    if note.at("tier").is_null() { "1".into() } else { note.s("tier") }
}

fn notes_html(panel: &Panel, first: &Value) -> String {
    let list = each(&panel.notes, |n| {
        format!("<p>Tier {} · {}<br>{}</p>", n.e("tier"), esc(&panel.player(&n.s("player"))), n.e("note"))
    });
    format!(
        r#"<details data-engine-section="notes" ><summary>Ranking tiers and notes</summary><form data-engine-form="board-note"><label>Player<select name="player">{}</select></label><label>Tier<input name="tier" type="number" min="1" max="20" value="{}" required></label><label>Private note<textarea name="note" maxlength="2000">{}</textarea></label><button class="button">Save tier and note</button></form>{list}{}</details>"#,
        player_options(&panel.players, ""),
        esc(&tier_of(first)),
        first.e("note"),
        button("Print workspace", "print", "")
    )
}

fn notifications_html(n: &Value) -> String {
    let enabled = n.has("enabled");
    let items = n.at("items").list();
    let list = each(items, |i| {
        format!("<p>{} · {} · {}</p>", if i.has("seen") { "Read" } else { "New" }, i.e("kind"), esc(&time(i.at("created"))))
    });
    format!(
        r#"<details><summary>Notifications ({} unread)</summary><p>In-app only. Email, SMS and mobile push are not connected.</p>{}{}{}</details>"#,
        items.iter().filter(|i| !i.has("seen")).count(),
        button(
            if enabled { "Disable new notifications" } else { "Enable new notifications" },
            "notification-toggle",
            &format!(r#"data-enabled="{}""#, !enabled)
        ),
        button("Mark all read", "notifications-read", ""),
        if list.is_empty() { "<p>No notifications.</p>".into() } else { list }
    )
}

fn reports_html(reports: &Value) -> String {
    let list = each(reports.list(), |r| {
        format!(
            "<p>{} · {}<br>{}{}</p>",
            r.e("reason"),
            r.e("status"),
            r.e("body"),
            when(r.s("status") == "OPEN", button("Resolve report", "report-resolve", &format!(r#"data-id="{}""#, r.e("id"))))
        )
    });
    format!(
        r#"<details data-engine-section="reports" ><summary>Message reports</summary>{}</details>"#,
        if list.is_empty() { "<p>No reports.</p>".into() } else { list }
    )
}

// --- Input ----------------------------------------------------------------

pub fn on_change(target: &Element) -> bool {
    if target.get_attribute("name").as_deref() != Some("player") {
        return false;
    }
    if let Some(form) = closest(target, r#"form[data-engine-form="board-note"]"#) {
        if let Some(panel) = active() {
            let player = value_of(target);
            let saved = panel.notes.iter().find(|n| n.s("player") == player).cloned().unwrap_or_default();
            for (name, value) in [("tier", tier_of(&saved)), ("note", saved.s("note"))] {
                if let Some(el) = find(&form, &format!(r#"[name="{name}"]"#)) {
                    set_value(&el, &value);
                }
            }
        }
        return true;
    }
    if let Some(form) = closest(target, r#"form[data-engine-form="draft-pick"]"#) {
        if let Some(panel) = active() {
            remember_pick(&panel, &form, value_of(target));
        }
        return true;
    }
    false
}

pub fn on_input(target: &Element) -> bool {
    let is_queue = target.get_attribute("name").as_deref() == Some("players")
        && closest(target, r#"form[data-engine-form="draft-queue"]"#).is_some();
    if let Some(panel) = active().filter(|_| is_queue) {
        QUEUE_TEXT.with_borrow_mut(|all| all.insert(panel.key(), value_of(target)));
    }
    is_queue
}

/// A local date-and-time field as an ISO timestamp.
pub fn local_to_iso(v: &Value) -> Result<Value, String> {
    let date = js_sys::Date::new(&v.text().into());
    if date.get_time().is_nan() {
        return Err("Invalid time value".into());
    }
    Ok(json!(date.to_iso_string().as_string()))
}

fn form_body(action: &str, mut form: Value) -> Result<Value, String> {
        match action {
        "roster-format" => {
            return Ok(json!({
                "kicker": form.s("kicker") == "true",
                "defense": form.s("defense") == "true",
                "irSlots": number(to_number(form.at("irSlots"))),
            }))
        }
        "stat-import" => return parse_json(&form.s("batch")),
        "reserve-authorize" => form["week"] = number(to_number(form.at("week"))),
        "draft-pick" => form["revision"] = number(to_number(form.at("revision"))),
        "waiver-deadline" => form["deadline"] = local_to_iso(form.at("deadline"))?,
        "draft-queue" => {
            let text = form.s("players");
            form["players"] = text.split(',').map(str::trim).filter(|p| !p.is_empty()).collect();
        }
        _ => {}
    }
    Ok(form)
}

pub fn on_submit(form: &HtmlFormElement) -> bool {
    let action = data(form, "engine-form");
    let Some(panel) = active().filter(|_| !action.is_empty()) else { return false };
    let body = match form_body(&action, form_values(form)) {
        Ok(body) => body,
        Err(message) => {
            show_message(&message);
            return true;
        }
    };
    let path = if action == "board-note" {
        "/board-notes".to_string()
    } else {
        format!("/leagues/{}/{action}", panel.league.s("id"))
    };
    let busy = Busy::form(form);
    spawn_local(async move {
        let _busy = busy;
        let reply = api_post(&path,&body).await;
        if !active().is_some_and(|now|Rc::ptr_eq(&now,&panel)){return;}
        match reply {
            Ok(_) => {
                match action.as_str() {
                    "draft-pick" => drop(SELECTIONS.with_borrow_mut(|all| all.remove(&panel.key()))),
                    "draft-queue" => drop(QUEUE_TEXT.with_borrow_mut(|all| all.remove(&panel.key()))),
                    _ => {}
                }
                emit("gridiron:render");
            }
            Err(e) => show_message(&e.message),
        }
    });
    true
}

pub fn on_click(target: &Element) -> bool {
    let Some(button) = closest(target, "[data-engine-action]") else { return false };
    let Some(panel) = active() else { return false };
    let action = data(&button, "engine-action");
    match action.as_str() {
        "refresh" => emit("gridiron:render"),
        "notification-open" => dispatch_custom_event("gridiron:select-account-league", &json!(data(&button, "league"))),
        "print" => {
            if let Some(w) = window() {
                let _ = w.print();
            }
        }
        _ => spawn_local(async move {
            if let Err(e) = run_action(&panel, &button, &action).await {
                show_message(&e.message);
            }
        }),
    }
    true
}

async fn run_action(panel: &Panel, button: &Element, action: &str) -> Result<(), ApiError> {
    let league = panel.league.s("id");
    if action == "season-export" {
        let _busy = Busy::new(button);
        let season = api_get(&format!("/leagues/{league}/season-export")).await?;
        let text = serde_json::to_string_pretty(&season).unwrap_or_default();
        download(&format!("playbook-season-{}.json", season.s("year")), "application/json", &text);
        return Ok(());
    }
    let mut body = json!({});
    for (attribute, field) in [("id", "id"), ("response", "action")] {
        if let Some(value) = button.get_attribute(&format!("data-{attribute}")) {
            body[field] = json!(value);
        }
    }
    if let Ok(revision) = data(button, "revision").parse::<f64>() {
        body["revision"] = number(revision);
    }
    let mut path = format!("/leagues/{league}/{action}");
    let confirmed = match action {
        "notification-toggle" => {
            path = "/notifications".into();
            body["enabled"] = json!(data(button, "enabled") == "true");
            true
        }
        "notifications-read" => {
            path = "/notifications".into();
            body["seen"] = json!(true);
            true
        }
        "message-report" => {
            let reason = open_prompt_dialog(
                "Report message",
                "Your report is sent to the league manager for review.",
                "Describe why this message should be reviewed",
            )
            .await;
            body["message"] = number(to_number(&json!(data(button, "id"))));
            body["reason"] = json!(reason);
            reason.is_some()
        }
        "block-member" => {
            body["member"] = json!(data(button, "member"));
            body["blocked"] = json!(data(button, "blocked") == "true");
            true
        }
        "season-archive" => open_confirm_dialog("Archive completed season?", "Archiving freezes this season as a read-only archive and unlocks creating a next-season league.", "Archive season", true).await,
        "stat-activate" => open_confirm_dialog("Restore stat import version?", "This reactivates the selected stat import version and recalculates matchup scores and standings.", "Restore version", false).await,
        "playoff-advance" => open_confirm_dialog("Create championship final?", "This creates the championship matchup from the completed semifinal results.", "Create final", false).await,
        _ => true,
    };
    if !confirmed || !button.is_connected() {
        return Ok(());
    }
    let _busy = Busy::new(button);
    let load = LOAD.get();
    api_post(&path, &body).await?;
    if LOAD.get()!=load{return Ok(())}
    emit("gridiron:render");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snake_order_turns_at_each_round() {
        let on_clock = |picks: usize| {
            team_on_clock(&json!({"draft": {"teams": ["a", "b", "c"], "picks": vec![json!({}); picks]}}))
        };
        assert_eq!((0..6).map(on_clock).collect::<String>(), "abccba");
        assert_eq!(team_on_clock(&json!({"onClock": "z", "draft": {}})), "z");
    }

    #[test]
    fn form_values_get_the_types_the_server_expects() {
        let body = form_body("roster-format", json!({"kicker": "true", "defense": "false", "irSlots": "2"})).unwrap();
        assert_eq!(body, json!({"kicker": true, "defense": false, "irSlots": 2}));
        assert_eq!(form_body("draft-queue", json!({"players": " a, ,b"})).unwrap(), json!({"players": ["a", "b"]}));
    }
}
