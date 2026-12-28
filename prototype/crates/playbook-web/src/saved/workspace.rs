//! The Leagues page workspace: weekly lineup, trades, league chat and activity.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use serde_json::{json, Value};
use wasm_bindgen_futures::spawn_local;
use web_sys::{Element, HtmlFormElement, HtmlInputElement};
use wasm_bindgen::JsCast;

use crate::api::{api_get, api_post, by_id, id_of, dispatch_custom_event, now_ms, query_selector, ApiError};
use crate::shell::open_confirm_dialog;

use super::engine::{self, show_message, Section};
use super::names::Names;
use super::util::*;

const MESSAGE_POLL_MS: f64 = 15000.0;

struct Workspace {
    league: Value,
    user: Value,
    players: Vec<Value>,
    data: Value,
    week: u8,
}

thread_local! {
    static CURRENT: RefCell<Option<Rc<Workspace>>> = const { RefCell::new(None) };
    static WEEK: Cell<u8> = const { Cell::new(1) };
    static LOAD: Cell<u32> = const { Cell::new(0) };
    static MESSAGE_LOAD: Cell<u32> = const { Cell::new(0) };
    static MESSAGE_TIMER: RefCell<Option<Timer>> = const { RefCell::new(None) };
}

fn active() -> Option<Rc<Workspace>> {
    let root = by_id("league-workspace")?;
    CURRENT.with_borrow(Clone::clone).filter(|w| w.league.s("id") == data(&root, "league") && w.user.s("id") == data(&root, "user"))
}

/// Stops the message timer. Called whenever the page changes.
pub fn stop() {
    LOAD.set(LOAD.get()+1);
    MESSAGE_LOAD.set(MESSAGE_LOAD.get()+1);
    CURRENT.take();
    MESSAGE_TIMER.take();
}

fn player_name(players: &[Value], id: &str) -> String {
    players.iter().find(|p| p.s("id") == id).map(|p| p.s("name")).unwrap_or_else(|| id.to_string())
}

fn names(players: &[Value], ids: &Value) -> String {
    ids.list().iter().map(|id| player_name(players, &id.text())).collect::<Vec<_>>().join(", ")
}

fn options(ids: &Value, players: &[Value]) -> String {
    each(ids.list(), |id| {
        format!(r#"<option value="{}">{}</option>"#, esc(&id.text()), esc(&player_name(players, &id.text())))
    })
}

/// The sample players plus every catalog player not already among them.
pub fn with_catalog(mut players: Vec<Value>, catalog: &Value) -> Vec<Value> {
    let known: std::collections::HashSet<String> = players.iter().map(|p| p.s("id")).collect();
    for p in catalog.at("players").list().iter().filter(|p| !known.contains(&p.s("id"))) {
        let mut player = p.clone();
        player["pos"] = p.at("position").clone();
        players.push(player);
    }
    players
}

/// Builds the workspace and the league management panel below it.
/// `None` when a newer load replaced it.
pub async fn page(league: &Value, user: &Value, players: Vec<Value>, week: Option<u8>) -> Result<Option<String>, ApiError> {
    if let Some(week) = week.filter(|w| (1..=18).contains(w)) {
        WEEK.set(week);
    }
    let week = WEEK.get();
    stop();
    let load = LOAD.get();
    let id = league.s("id");
    let get = |path: String| spawn(async move { api_get(&path).await });
    let catalog = get("/catalog".into());
    let workspace = get(format!("/leagues/{id}/workspace?week={week}"));
    let watchlist = get("/watchlist".into());
    let players = with_catalog(players, &catalog.await?);
    let (d, watchlist) = (workspace.await?, watchlist.await?);
    if LOAD.get() != load {
        return Ok(None);
    }
    let html = workspace_html(league, user, &players, &d, &watchlist, week);
    let (members, config) = (d.at("members").list().to_vec(), d.at("config").clone());
    CURRENT.set(Some(Rc::new(Workspace {
        league: league.clone(),
        user: user.clone(),
        players: players.clone(),
        data: d,
        week,
    })));
    MESSAGE_TIMER.set(Timer::every(MESSAGE_POLL_MS, || {
        if by_id("league-workspace").is_none() {
            stop();
        } else if !page_hidden() {
            refresh_messages();
        }
    }));
    let panel = engine::panel(league, user, players, &members, Section::All, &config).await?;
    Ok(panel.map(|panel| html + &panel))
}

fn workspace_html(league: &Value, user: &Value, players: &[Value], d: &Value, watchlist: &Value, week: u8) -> String {
    let me = user.s("id");
    let members = d.at("members").list();
    let label = members.iter().find(|m| m.s("id") == me).map(|m| m.e("label")).unwrap_or_default();
    let locked = !d.has("lock") || millis(d.at("lock")).is_none_or(|at| at <= now_ms());
    let off = when(locked, "disabled");
    let weeks: String =
        (1..=18).map(|w| format!("<option {}>{w}</option>", when(w == week, "selected"))).collect();
    let lock_text = if d.has("lock") {
        format!("Locks {}{}", esc(&date_time(d.at("lock"))), when(locked, " · Locked"))
    } else {
        "Lineup saves unavailable until the manager sets a lock.".into()
    };
    let lock_form = when(
        league.has("manager") && !d.has("lock"),
        r#"<form data-workspace="week-lock"><label>Lock time (your local timezone)<input type="datetime-local" name="locksAt" required></label><button class="button">Set immutable week lock</button></form>"#,
    );
    let jumps = [
        ("native-roster", "Roster &amp; lineup"),
        ("native-trades", "Trades"),
        ("native-messages", "League chat"),
        ("native-activity", "League activity"),
        ("native-engine", "Draft &amp; season"),
    ];
    let jumps = each(&jumps, |(to, label)| format!(r#"<button type="button" data-workspace-jump="{to}">{label}</button>"#));
    format!(
        r#"<section class="platform-card" id="league-workspace" data-league="{}" data-user="{}"><nav class="workspace-jump" aria-label="Saved league sections">{jumps}</nav><h2>Saved league workspace</h2><div class="native-assistant-actions"><button type="button" class="button" data-ask="Review my saved fantasy lineup">Ask about this lineup</button><button type="button" class="button" data-ask="Explain my fantasy league scoring and roster">Explain roster context</button></div><p>{}-player loaded catalog · 16-player rosters · PPR redraft · manual weekly locks. This league has no live stats feed.</p><div id="native-week-lock" tabindex="-1" class="native-week-lock"><label>Week<select id="native-week">{weeks}</select></label><p>{lock_text}</p>
 {lock_form}</div>
 <h3 id="native-roster">{label} roster</h3><form data-workspace="lineup">{}<button class="button primary" {off}>Save lineup</button></form><p>Rostered: {}/16. Acquire players using sealed FAAB claims above. Bench a player in all open weeks before dropping or trading them.</p>{}
 <details><summary>Account watchlist</summary><p>Saved across sessions; uses the loaded supported player catalog.</p>{}</details>{}
 <h3 id="native-messages" tabindex="-1">League messages</h3><p>Members only · plain text · latest 50 messages. Authors and the league manager can remove messages.</p><button class="button" data-workspace-action="refresh-messages">Refresh messages</button><div id="league-messages" aria-label="League messages"></div><form data-workspace="messages"><label>Message<textarea name="text" maxlength="2000" required></textarea></label><button class="button primary">Send message</button></form>
 {}</section>"#,
        league.e("id"),
        user.e("id"),
        players.len(),
        slot_fields(d, players, &off),
        d.at("roster").list().len(),
        roster_html(d, players),
        watch_html(players, watchlist),
        trades_html(d, players, &me),
        activity_html(d),
    )
}

fn slot_fields(d: &Value, players: &[Value], off: &str) -> String {
    let Some(slots) = d.at("slots").as_object() else { return String::new() };
    let field = |(slot, eligible): (&String, &Value)| {
        let eligible = eligible.list();
        let choices = each(d.at("roster").list(), |id| {
            let id = id.text();
            if !eligible.contains(&d.at("catalog")[id.as_str()]) {
                return String::new();
            }
            let chosen = d.at("lineup").list().iter().any(|p| p.s("player") == id && p.s("slot") == *slot);
            format!(
                r#"<option value="{}" {}>{}</option>"#,
                esc(&id),
                when(chosen, "selected"),
                esc(&player_name(players, &id))
            )
        });
        let slot = esc(slot);
        format!(r#"<label>{slot}<select name="{slot}" {off}><option value="">Empty</option>{choices}</select></label>"#)
    };
    slots.iter().map(field).collect()
}

fn roster_html(d: &Value, players: &[Value]) -> String {
    let list = each(d.at("roster").list(), |id| {
        let id = id.text();
        format!(
            r#"<p><span data-player-name="{0}">{1}</span> · {2} <button class="button" data-workspace-action="drop" data-player="{0}">Drop</button></p>"#,
            esc(&id),
            esc(&player_name(players, &id)),
            esc(&d.at("catalog")[id.as_str()].text())
        )
    });
    if list.is_empty() { "<p>No players acquired yet.</p>".into() } else { list }
}

fn watch_html(players: &[Value], watchlist: &Value) -> String {
    let watched: std::collections::HashSet<String> = watchlist.list().iter().map(Json::text).collect();
    each(players, |p| {
        format!(
            r#"<label><input type="checkbox" data-native-watch="{}" {}> {}</label>"#,
            p.e("id"),
            when(watched.contains(&p.s("id")), "checked"),
            p.e("name")
        )
    })
}

fn trades_html(d: &Value, players: &[Value], me: &str) -> String {
    let others: Vec<&Value> = d.at("members").list().iter().filter(|m| m.s("id") != me).collect();
    let form = match others.first() {
        Some(first) => format!(
            r#"<form data-workspace="trades"><label>Trade with<select name="recipient" id="trade-recipient">{}</select></label><label>Give (select one or more)<select multiple name="give" required>{}</select></label><label>Receive<select multiple name="take" id="trade-take" required>{}</select></label><p>Offers expire after 48 hours. Acceptance immediately transfers eligible players; no commissioner review window.</p><button class="button">Send offer</button></form>"#,
            each(&others, |m| format!(r#"<option value="{}">{}</option>"#, m.e("id"), m.e("label"))),
            options(d.at("roster"), players),
            options(first.at("roster"), players)
        ),
        None => "<p>Invite another participant to trade.</p>".into(),
    };
    let trades = each(d.at("trades").list(), |t| {
        let answer = |label: &str, response: &str| {
            format!(
                r#"<button class="button" data-workspace-action="trade-action" data-id="{}" data-response="{response}">{label}</button>"#,
                t.e("id")
            )
        };
        let actions = match (t.s("status") == "PENDING", t.s("sender") == me) {
            (true, true) => answer("Cancel offer", "cancel"),
            (true, false) => answer("Accept offer", "accept") + &answer("Reject offer", "reject"),
            (false, _) => String::new(),
        };
        format!(
            "<div><p>{} for {} · {}</p>{actions}</div>",
            esc(&names(players, t.at("give_players"))),
            esc(&names(players, t.at("take_players"))),
            t.e("status")
        )
    });
    format!(
        r#"<h3 id="native-trades">Trade offers</h3>{form}
 {}"#,
        if trades.is_empty() { "<p>No trade offers.</p>".into() } else { trades }
    )
}

fn activity_html(d: &Value) -> String {
    let members = d.at("members").list();
    let hidden = each(d.at("blocked").list(), |id| {
        let label = members.iter().find(|m| m.at("id") == id).map(|m| m.s("label")).unwrap_or_else(|| "Member".into());
        format!(
            r#"<p>{} <button class="button" data-engine-action="block-member" data-member="{}" data-blocked="false">Show messages again</button></p>"#,
            esc(&label),
            esc(&id.text())
        )
    });
    let activity =
        each(d.at("activity").list(), |a| format!("<p>{} · {}</p>", a.e("action"), esc(&date_time(a.at("created")))));
    format!(
        r#"<details><summary>Hidden members</summary>{}</details><h3 id="native-activity">League activity &amp; roster movement</h3><p>Roster drops, completed trades, waiver processing and commissioner corrections appear here alongside league events. Pending claims and trade offers remain in their own sections; submitting an offer does not move a player.</p>{}"#,
        if hidden.is_empty() { "<p>No hidden members.</p>".into() } else { hidden },
        if activity.is_empty() { "<p>No activity yet.</p>".into() } else { activity }
    )
}

// --- Messages -------------------------------------------------------------

pub fn refresh_messages() {
    spawn_local(async {
        if let Err(e) = load_messages().await {
            show_message(&e.message);
        }
    });
}

async fn load_messages() -> Result<(), ApiError> {
    let Some(ws) = active() else { return Ok(()) };
    let load = MESSAGE_LOAD.get() + 1;
    MESSAGE_LOAD.set(load);
    let rows = api_get(&format!("/leagues/{}/messages", ws.league.s("id"))).await?;
    let still_here = MESSAGE_LOAD.get() == load && active().is_some_and(|now| Rc::ptr_eq(&now, &ws));
    if let Some(root) = by_id("league-messages").filter(|_| still_here) {
        let html = each(rows.list(), |m| message_html(&ws, m));
        root.set_inner_html(if html.is_empty() { "<p>No messages yet.</p>" } else { &html });
    }
    Ok(())
}

fn message_html(ws: &Workspace, m: &Value) -> String {
    let author = ws.data.at("members").list().iter().find(|t| t.at("id") == m.at("author"));
    let author = author.map(|t| t.s("label")).unwrap_or_else(|| "Former member".into());
    let deleted = m.has("deleted");
    let id = m.e("id");
    let report = when(
        !deleted && m.s("author") != ws.user.s("id"),
        format!(
            r#"<button class="button" data-engine-action="message-report" data-id="{id}">Report message</button><button class="button" data-engine-action="block-member" data-member="{}" data-blocked="true">Hide this member</button>"#,
            m.e("author")
        ),
    );
    let remove = when(
        !deleted && (m.has("mine") || ws.league.has("manager")),
        format!(r#"<button class="button" data-workspace-action="message-delete" data-id="{id}">Remove message</button>"#),
    );
    format!(
        r#"<article><p><strong>{}</strong> · {}</p><p style="white-space:pre-wrap;overflow-wrap:anywhere">{}</p>{report}{remove}</article>"#,
        esc(&author),
        esc(&date_time(m.at("created"))),
        m.e("body")
    )
}

// --- Input ----------------------------------------------------------------

pub fn on_change(target: &Element) {
    let watched = data(target, "native-watch");
    if let Some(input) = target.dyn_ref::<HtmlInputElement>().filter(|_| !watched.is_empty()).cloned() {
        spawn_local(async move {
            let _busy = Busy::new(&input);
            let body = json!({"player": watched, "saved": input.checked()});
            if let Err(e) = api_post("/watchlist", &body).await {
                input.set_checked(!input.checked());
                show_message(&e.message);
            }
        });
        return;
    }
    match id_of(target).as_str() {
        "native-week" => {
            if let Ok(week) = value_of(target).parse::<u8>() {
                WEEK.set(week);
                dispatch_custom_event("playbook:native-week", &json!(week));
            }
        }
        "trade-recipient" => {
            if let (Some(ws), Some(take)) = (active(), by_id("trade-take")) {
                let chosen = value_of(target);
                let members = ws.data.at("members").list();
                let member = members.iter().find(|m| m.s("id") == chosen);
                take.set_inner_html(&member.map(|m| options(m.at("roster"), &ws.players)).unwrap_or_default());
            }
        }
        _ => {}
    }
}

fn form_body(ws: &Workspace, action: &str, form: &HtmlFormElement) -> Result<Value, String> {
    let mut body = form_values(form);
    match action {
        "week-lock" => {
            body["week"] = json!(ws.week);
            body["locksAt"] = engine::local_to_iso(body.at("locksAt"))?;
        }
        "lineup" => {
            let slots = ws.data.at("slots");
            let filled = body.as_object().into_iter().flatten().filter(|(slot, id)| slots.has(slot) && id.yes());
            let lineup: Value = filled.map(|(slot, id)| json!({"slot": slot, "player": id})).collect();
            let mut expected = ws.data.at("lineup").list().to_vec();
            Names::default().sort_by(&mut expected, "player");
            body["expected"] = json!(expected);
            body["week"] = json!(ws.week);
            body["lineup"] = lineup;
        }
        "trades" => {
            body["give"] = form_list(form, "give");
            body["take"] = form_list(form, "take");
        }
        _ => {}
    }
    Ok(body)
}

pub fn on_submit(form: &HtmlFormElement) -> bool {
    let action = data(form, "workspace");
    let Some(ws) = active().filter(|_| !action.is_empty()) else { return false };
    let body = match form_body(&ws, &action, form) {
        Ok(body) => body,
        Err(message) => {
            show_message(&message);
            return true;
        }
    };
    let (form, busy) = (form.clone(), Busy::form(form));
    spawn_local(async move {
        let _busy = busy;
        let sent = async {
            api_post(&format!("/leagues/{}/{action}", ws.league.s("id")), &body).await?;
            if !active().is_some_and(|now|Rc::ptr_eq(&now,&ws)){return Ok(())}
            if action == "messages" {
                form.reset();
                return load_messages().await;
            }
            emit("gridiron:render");
            Ok(())
        };
        if let Err(e) = sent.await {
            show_message(&e.message);
        }
    });
    true
}

pub fn on_click(target: &Element) {
    if let Some(jump) = closest(target, "[data-workspace-jump]") {
        if let Some(section) = by_id(&data(&jump, "workspace-jump")) {
            scroll_to(&section, "start", "auto");
        }
    }
    let Some(button) = closest(target, "[data-workspace-action]") else { return };
    let Some(ws) = active() else { return };
    spawn_local(async move {
        if let Err(e) = run_action(&ws, &button).await {
            show_message(&e.message);
        }
    });
}

async fn run_action(ws: &Workspace, button: &Element) -> Result<(), ApiError> {
    let action = data(button, "workspace-action");
    if action == "refresh-messages" {
        let _busy = Busy::new(button);
        return load_messages().await;
    }
    let confirmed = match action.as_str() {
        "drop" => {
            let id = data(button, "player");
            let shown = query_selector(&format!(r#"[data-player-name="{id}"]"#)).and_then(|el| el.text_content());
            let title = format!("Drop {}?", shown.filter(|n| !n.is_empty()).unwrap_or(id));
            open_confirm_dialog(&title, "This removes the player from your roster. Bench them in all open weeks before dropping.", "Drop player", true).await
        }
        "message-delete" => open_confirm_dialog("Remove this message?", "This removes the message text for everyone in the league.", "Remove message", true).await,
        "trade-action" if data(button, "response") == "accept" => open_confirm_dialog("Accept trade offer?", "Acceptance immediately transfers the offered players between rosters. There is no commissioner review window.", "Accept trade", false).await,
        _ => true,
    };
    if !confirmed || !button.is_connected() {
        return Ok(());
    }
    let _busy = Busy::new(button);
    let mut body = json!({});
    for (attribute, field) in [("player", "player"), ("id", "id"), ("response", "action")] {
        if let Some(value) = button.get_attribute(&format!("data-{attribute}")) {
            body[field] = json!(value);
        }
    }
    api_post(&format!("/leagues/{}/{action}", ws.league.s("id")), &body).await?;
    if !active().is_some_and(|now| std::ptr::eq(Rc::as_ptr(&now), ws)) {
        return Ok(());
    }
    if action == "message-delete" {
        return load_messages().await;
    }
    emit("gridiron:render");
    Ok(())
}
