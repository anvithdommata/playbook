//! Clicks, selects and forms on the saved fantasy pages, plus their dialog.

use std::cell::Cell;
use std::collections::HashSet;
use std::rc::Rc;

use playbook_core::state_machines::{SavedMutationEvent, SavedMutationState};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;
use web_sys::{Element, FormData, HtmlDialogElement, HtmlFormElement};

use crate::api::{api_post, by_id, dispatch_custom_event, document, query_selector};
use crate::player_card::open_player_card;
use crate::state::SharedState;

use super::fantasy::{change_view, context, identity, plan_move, redraw, redraw_players, set_watch, view, Context};
use super::names::Names;
use super::util::*;

// --- One change at a time -------------------------------------------------

thread_local! {
    static PAGE: Cell<u64> = const {Cell::new(0)};
    static MUTATION: Cell<SavedMutationState> = const { Cell::new(SavedMutationState::Idle) };
}

pub fn reset() {
    PAGE.set(PAGE.get()+1);
    MUTATION.set(SavedMutationState::Idle);
    close();
}

fn step(event: SavedMutationEvent) -> bool {
    let Ok(next) = MUTATION.get().transition(event) else { return false };
    MUTATION.set(next);
    if let Some(page) = by_id("saved-fantasy-page") {
        let _ = page.toggle_attribute_with_force("data-pending", next == SavedMutationState::Pending);
    }
    true
}

fn is_pending() -> bool {
    MUTATION.get() == SavedMutationState::Pending
}

/// Sends one change, then reloads the page. The button stays disabled meanwhile.
fn save(button: Element, path: String, body: Value, undo: Option<Vec<Value>>) {
    if !step(SavedMutationEvent::Start) {
        return;
    }
    set_disabled(&button, true);
    let page = PAGE.get();
    spawn_local(async move {
        let result = api_post(&path, &body).await;
        if PAGE.get()!=page {return;}
        step(SavedMutationEvent::Done);
        match result {
            Ok(_) => {
                change_view(|v| v.undo = undo);
                close();
                emit("gridiron:render");
            }
            Err(e) => show_error(&e.message),
        }
        if button.is_connected() {
            set_disabled(&button, false);
        }
    });
}

/// Shows an error in the open dialog, or at the top of the page.
fn show_error(message: &str) {
    if let Some(el) = query_selector(".saved-dialog-error") {
        el.set_text_content(Some(message));
    } else if let Some(el) = by_id("platform-message") {
        el.set_text_content(Some(message));
        scroll_to(&el, "nearest", "auto");
    }
}

// --- Dialog ---------------------------------------------------------------

pub fn close() {
    if let Some(dialog) = by_id("saved-dialog").and_then(|d| d.dyn_into::<HtmlDialogElement>().ok()) {
        if dialog.open() {
            dialog.close();
        }
    }
}

pub fn open_dialog(title: &str, html: &str) {
    if let Some(old) = by_id("saved-dialog") {
        old.remove();
    }
    let Some(doc) = document() else { return };
    let Some(dialog) = doc.create_element("dialog").ok().and_then(|d| d.dyn_into::<HtmlDialogElement>().ok()) else {
        return;
    };
    dialog.set_id("saved-dialog");
    dialog.set_class_name("saved-dialog");
    dialog.set_inner_html(&format!(
        r#"<header><h2>{}</h2><button class="icon-button" data-native-close aria-label="Close">✕</button></header><p class="saved-dialog-error" role="alert"></p>{html}"#,
        esc(title)
    ));
    if let Some(body) = doc.body() {
        let _ = body.append_child(&dialog);
    }

    let return_focus = doc.active_element();
    let closing = dialog.clone();
    let on_close = Closure::once_into_js(move || {
        closing.remove();
        if let Some(el) = return_focus.filter(|el| el.is_connected()) {
            focus(&el);
        }
    });
    let _ = dialog.add_event_listener_with_callback("close", on_close.unchecked_ref());
    let _ = dialog.add_event_listener_with_callback("cancel", hold_while_pending().unchecked_ref());
    let _ = dialog.show_modal();
    emit("gridiron:overlay");
}

/// One shared listener that keeps a dialog open while its change is being saved.
fn hold_while_pending() -> JsValue {
    thread_local! {
        static HOLD: JsValue = Closure::<dyn Fn(web_sys::Event)>::new(|e: web_sys::Event| {
            if is_pending() {
                e.prevent_default();
            }
        })
        .into_js_value();
    }
    HOLD.with(Clone::clone)
}

fn option(ctx: &Context, id: &str, selected: bool) -> String {
    format!(r#"<option value="{}" {}>{}</option>"#, esc(id), when(selected, "selected"), esc(&ctx.name(id)))
}

fn checkbox(ctx: &Context, name: &str, id: &str) -> String {
    format!(r#"<label><input type="checkbox" name="{name}" value="{}">{}</label>"#, esc(id), esc(&ctx.name(id)))
}

fn ids(list: &Value) -> Vec<String> {
    list.list().iter().map(Json::text).collect()
}

/// Rostered players the slot accepts. Reserve slots also need the manager's permission.
fn allowed_in(ctx: &Context, slot: &str, id: &str) -> bool {
    !slot.starts_with("IR") || ctx.reserve_eligible(id)
}

fn move_picker(ctx: &Context, id: &str) {
    let player = ctx.player(id);
    let slots = ctx.slots();
    let current = ctx.lineup().iter().find(|r| r.s("player") == id).map(|r| r.s("slot"));
    let id_html = esc(id);
    let choices: String = slots
        .0
        .iter()
        .map(|(slot, _)| slot)
        .filter(|slot| {
            slots.accepts(slot, &player.s("pos")) && current.as_ref() != Some(slot) && allowed_in(ctx, slot, id)
        })
        .map(|slot| {
            let occupant = ctx.lineup().iter().find(|r| r.s("slot") == *slot).map(|r| r.s("player"));
            let (name, note) = match occupant {
                None => ("Empty slot".into(), "Move into this starting slot".into()),
                Some(other) => {
                    let next = plan_move(ctx.lineup(), id, slot, |p| ctx.catalog_position(p), &slots).unwrap_or_default();
                    let to = next.iter().find(|r| r.s("player") == other).map_or_else(|| "Bench".into(), |r| r.e("slot"));
                    let name = esc(&ctx.name(&other));
                    let note = format!("{name} moves to {to}");
                    (name, note)
                }
            };
            format!(
                r#"<button data-native-destination="{s}" data-player="{id_html}"><span class="move-slot">{s}</span><span><strong>{name}</strong><small>{note}</small></span><span aria-hidden="true">↔</span></button>"#,
                s = esc(slot)
            )
        })
        .collect();
    let bench = when(
        current.is_some(),
        format!(
            r#"<button data-native-destination="BENCH" data-player="{id_html}"><span class="move-slot">BN</span><span><strong>Bench</strong><small>Remove from this week's starting lineup</small></span></button>"#
        ),
    );
    open_dialog(
        &format!("Move {}", player.s("name")),
        &format!(
            r#"<p class="source-note">Choose a destination. Only eligible slots appear.</p><div class="move-destinations">{choices}{bench}</div>"#
        ),
    );
}

fn fill_picker(ctx: &Context, slot: &str) {
    let slots = ctx.slots();
    let choices: String = ids(ctx.d.at("roster"))
        .iter()
        .filter(|id| slots.accepts(slot, &ctx.catalog_position(id)) && allowed_in(ctx, slot, id))
        .map(|id| {
            format!(
                r#"<button data-native-destination="{}" data-player="{}">{}<span>Move here</span></button>"#,
                esc(slot),
                esc(id),
                identity(&ctx.player(id))
            )
        })
        .collect();
    let choices = if choices.is_empty() {
        "<p>No eligible rostered players. Find a player to submit a claim.</p>".into()
    } else {
        choices
    };
    open_dialog(
        &format!("Fill {slot}"),
        &format!(
            r#"<p class="source-note">Choose an eligible player for this slot.</p><div class="move-destinations">{choices}</div>"#
        ),
    );
}

fn claim_picker(ctx: &Context, id: &str, claim: Option<&Value>) {
    let mine = ctx.me();
    let claimed = claim.unwrap_or(&Value::Null);
    let faab = mine.e("faab");
    let number = |key: &str| if claimed.at(key).is_null() { "0".into() } else { claimed.e(key) };
    let title = if claim.is_some() { "Edit waiver claim".into() } else { format!("Add {}", ctx.name(id)) };
    let drop = claimed.s("drop_player");
    let drops = each(&ids(mine.at("roster")), |p| option(ctx, p, !drop.is_empty() && drop == *p));
    open_dialog(
        &title,
        &format!(
            r#"<p class="source-note">This submits a sealed FAAB claim. Ownership changes only after processing; $0 claims are allowed.</p><form data-native-form="claim"><input type="hidden" name="id" value="{}"><input type="hidden" name="player" value="{}"><label>FAAB bid · ${faab} remaining<input name="bid" type="number" min="0" max="{faab}" value="{}" required></label><label>Drop if successful<select name="drop_player"><option value="">No drop</option>{drops}</select></label><label>Priority · lower runs first<input name="priority" type="number" min="0" max="1000" value="{}" required></label><button class="button primary">{}</button></form>"#,
            claimed.e("id"),
            esc(id),
            number("bid"),
            number("priority"),
            if claim.is_some() { "Save claim" } else { "Submit claim" }
        ),
    );
}

fn trade_picker(ctx: &Context, id: &str) {
    let user = ctx.user_id();
    let others: Vec<&Value> = ctx.members().iter().filter(|m| m.s("id") != user).collect();
    let Some(partner) = others.iter().find(|m| m.s("id") == id).or(others.first()) else {
        show_error("Invite another member before proposing a trade.");
        return;
    };
    let list = |name: &str, players: &Value, none: &str| {
        let html = each(&ids(players), |id| checkbox(ctx, name, id));
        if html.is_empty() { format!("<p>{none}</p>") } else { html }
    };
    let partners = each(&others, |m| {
        format!(
            r#"<option value="{}" {}>{}</option>"#,
            m.e("id"),
            when(m.at("id") == partner.at("id"), "selected"),
            m.e("label")
        )
    });
    open_dialog(
        "Propose trade",
        &format!(
            r#"<form data-native-form="trade"><label>Trade with<select name="recipient" id="saved-trade-recipient">{partners}</select></label><div class="trade-player-columns"><fieldset><legend>You give</legend>{}</fieldset><fieldset id="saved-trade-receive"><legend>You receive</legend>{}</fieldset></div><p class="source-note">Offers expire after 48 hours. Players in open starting lineups must be benched before trading.</p><button class="button primary">Send trade offer</button></form>"#,
            list("give", ctx.d.at("roster"), "Your roster is empty."),
            list("take", partner.at("roster"), "This team has no players.")
        ),
    );
}

fn trade_review(ctx: &Context, recipient: &str, give: &[String], take: &[String]) {
    let people = |ids: &[String]| each(ids, |id| identity(&ctx.player(id)));
    let hidden = |name: &str, ids: &[String]| {
        each(ids, |id| format!(r#"<input type="hidden" name="{name}" value="{}">"#, esc(id)))
    };
    open_dialog(
        "Review trade offer",
        &format!(
            r#"<p class="source-note">Review who receives each player before sending. This is an offer; the other team must accept.</p><div class="trade-review"><section><h3>{} receives</h3>{}</section><section><h3>{} receives</h3>{}</section></div><form data-native-form="trade-confirm"><input type="hidden" name="recipient" value="{}">{}{}<div class="saved-actions"><button class="button primary">Send trade offer</button><button type="button" class="button" data-native-close>Cancel</button></div></form>"#,
            esc(&ctx.label(&ctx.user_id())),
            people(take),
            esc(&ctx.label(recipient)),
            people(give),
            esc(recipient),
            hidden("give", give),
            hidden("take", take)
        ),
    );
}

fn quick_lineup(ctx: &Context) {
    let slots = ctx.slots();
    let roster = ids(ctx.d.at("roster"));
    let selects: String = slots
        .0
        .iter()
        .map(|(slot, eligible)| {
            let players: String = roster
                .iter()
                .filter(|id| eligible.contains(&ctx.player(id).s("pos")) && allowed_in(ctx, slot, id))
                .map(|id| {
                    let chosen = ctx.lineup().iter().any(|r| r.s("slot") == *slot && r.s("player") == *id);
                    option(ctx, id, chosen)
                })
                .collect();
            format!(
                r#"<label>{s}<select name="slot:{s}"><option value="">Empty slot</option>{players}</select></label>"#,
                s = esc(slot)
            )
        })
        .collect();
    open_dialog(
        "Quick lineup",
        &format!(
            r#"<p>Choose your starters together. Players may appear in only one slot. Changes save only when you press Save lineup.</p><form data-native-form="quick-lineup">{selects}<button class="button primary">Save lineup</button></form>"#
        ),
    );
}

// --- Input ----------------------------------------------------------------

pub fn on_input(target: &Element) -> bool {
    if target.id() != "saved-player-search" {
        return false;
    }
    change_view(|v| v.query = value_of(target));
    redraw_players();
    true
}

pub fn on_change(target: &Element) -> bool {
    let Some(ctx) = context() else { return false };
    let value = value_of(target);
    match target.id().as_str() {
        "saved-match-metric" => change_view(|v| v.match_metric = value),
        "saved-stat-view" => change_view(|v| v.stat = value),
        "saved-team-select" => change_view(|v| v.team = value),
        "saved-game" => change_view(|v| v.game = value),
        "saved-transaction-type" => change_view(|v| v.kind = value),
        "saved-week" => {
            dispatch_custom_event("playbook:native-week", &json!(value));
            return true;
        }
        "saved-player-sort" => {
            change_view(|v| v.sort = value);
            redraw_players();
            return true;
        }
        "saved-availability" => {
            change_view(|v| v.availability = value);
            redraw_players();
            return true;
        }
        "saved-trade-recipient" => {
            if let (Some(member), Some(el)) = (ctx.member(&value), by_id("saved-trade-receive")) {
                let players = each(&ids(member.at("roster")), |id| checkbox(&ctx, "take", id));
                el.set_inner_html(&format!("<legend>You receive</legend>{players}"));
            }
            return true;
        }
        _ => return false,
    }
    redraw();
    true
}

/// `None` when the button is not one of ours or lacks the attribute.
fn attribute(button: &Element, name: &str) -> Option<String> {
    button.get_attribute(&format!("data-native-{name}"))
}

pub fn on_click(state: &SharedState, target: &Element) -> bool {
    if closest(target, "[data-nav=team]").is_some() {
        change_view(|v| v.team.clear());
    }
    let Some(button) = closest(target, "button") else { return false };
    let Some(ctx) = context() else { return false };
    let ours = button.get_attribute_names().iter().any(|n| n.as_string().is_some_and(|n| n.starts_with("data-native-")));
    if !ours {
        return false;
    }
    if is_pending() {
        return true;
    }
    if let Err(message) = click(state, &ctx, &button) {
        show_error(&message);
    }
    true
}

fn click(state: &SharedState, ctx: &Rc<Context>, button: &Element) -> Result<(), String> {
    let get = |name: &str| attribute(button, name);
    if let Some(player) = get("watch") {
        toggle_watch(ctx, button.clone(), player);
    } else if let Some(position) = get("position") {
        for tab in page_all("[data-native-position]") {
            let _ = tab.set_attribute("aria-pressed", &(data(&tab, "native-position") == position).to_string());
        }
        change_view(|v| v.position = position);
        redraw_players();
    } else if let Some(tab) = get("league-tab") {
        change_view(|v| v.league_tab = tab);
        redraw();
    } else if let Some(game) = get("show-game") {
        change_view(|v| v.game = game);
        let week = data(button, "week");
        if week != ctx.week.to_string() {
            dispatch_custom_event("playbook:native-week", &json!(week));
        }
        set_hash("matchup");
    } else if get("close").is_some() {
        close();
    } else if get("refresh").is_some() {
        emit("gridiron:render");
    } else if get("clear").is_some() {
        change_view(|v| {
            v.query.clear();
            v.position = "ALL".into();
            v.availability = "available".into();
        });
        redraw();
    } else if let Some(team) = get("team") {
        change_view(|v| v.team = team);
        if ctx.page == "team" {
            redraw();
        } else {
            set_hash("team");
        }
    } else if let Some(slot) = get("fill") {
        fill_picker(ctx, &slot);
    } else if let Some(player) = get("move") {
        if ctx.locked {
            return Err("This lineup is locked.".into());
        }
        move_picker(ctx, &player);
    } else if let Some(team) = get("trade") {
        trade_picker(ctx, &team);
    } else if let Some(player) = get("claim") {
        claim_picker(ctx, &player, None);
    } else if let Some(id) = get("edit-claim") {
        let claim = ctx.claims.iter().find(|c| c.s("id") == id).ok_or("Waiver claim not found.")?;
        claim_picker(ctx, &claim.s("player"), Some(claim));
    } else if get("quick-lineup").is_some() {
        quick_lineup(ctx);
    } else if let Some(player) = get("info") {
        open_player_card(state, &player);
    } else if let Some(slot) = get("destination") {
        if ctx.locked {
            return Err("This lineup is locked.".into());
        }
        let next = plan_move(ctx.lineup(), &data(button, "player"), &slot, |p| ctx.catalog_position(p), &ctx.slots())?;
        save_lineup(ctx, button, next, Some(ctx.lineup().to_vec()));
    } else if get("undo").is_some() {
        if ctx.locked {
            return Err("This lineup is locked.".into());
        }
        let previous = view().undo.ok_or("No move to undo.")?;
        save_lineup(ctx, button, previous, None);
    } else if let Some(player) = get("drop") {
        open_dialog(
            &format!("Drop {}", ctx.name(&player)),
            &format!(
                r#"<p class="source-note">This removes the player from your roster. Bench them in every open week first.</p><form data-native-form="drop"><input type="hidden" name="player" value="{}"><button class="button danger">Confirm drop</button></form>"#,
                esc(&player)
            ),
        );
    } else if let Some(id) = get("cancel-claim") {
        save(button.clone(), format!("/leagues/{}/claim-cancel", ctx.league_id()), json!({"id": id}), view().undo);
    } else if let Some(action) = get("trade-action") {
        let accept = action == "accept";
        let action = esc(&action);
        open_dialog(
            if accept { "Accept trade?" } else { "Update trade offer" },
            &format!(
                r#"<p class="source-note">{}</p><form data-native-form="trade-action"><input type="hidden" name="id" value="{}"><input type="hidden" name="action" value="{action}"><button class="button primary">Confirm {action}</button></form>"#,
                if accept {
                    "Acceptance immediately transfers the offered players."
                } else {
                    "Apply this response to the saved trade offer."
                },
                esc(&data(button, "id"))
            ),
        );
    }
    Ok(())
}

/// The server compares this copy with its own to spot changes made elsewhere.
fn expected_lineup(ctx: &Context) -> Vec<Value> {
    let mut rows = ctx.lineup().to_vec();
    Names::new().sort_by(&mut rows, "player");
    rows
}

fn save_lineup(ctx: &Context, button: &Element, lineup: Vec<Value>, undo: Option<Vec<Value>>) {
    let body = json!({"week": ctx.week, "lineup": lineup, "expected": expected_lineup(ctx)});
    save(button.clone(), format!("/leagues/{}/lineup", ctx.league_id()), body, undo);
}

fn toggle_watch(ctx: &Context, button: Element, player: String) {
    let mut watch = ctx.watch.clone();
    let saved = !watch.contains(&player);
    if saved {
        watch.push(player.clone());
    } else {
        watch.retain(|id| *id != player);
    }
    set_disabled(&button, true);
    let page = PAGE.get();
    spawn_local(async move {
        let reply = api_post("/watchlist", &json!({"player": player, "saved": saved})).await;
        if PAGE.get()!=page {return;}
        match reply {
            Ok(_) => {
                set_watch(watch);
                redraw_players();
            }
            Err(e) => show_error(&e.message),
        }
        set_disabled(&button, false);
    });
}

pub fn on_submit(form: &HtmlFormElement) -> bool {
    let action = data(form, "native-form");
    let Some(ctx) = context().filter(|_| !action.is_empty()) else { return false };
    let Some(button) = submit_button(form) else { return true };
    if is_pending() {
        return true;
    }
    match submission(&ctx, form, &action) {
        Ok(Some((path, body))) => save(button, format!("/leagues/{}/{path}", ctx.league_id()), body, None),
        Ok(None) => {}
        Err(message) => show_error(message),
    }
    true
}

/// The request a form makes. The first trade step only opens the review.
fn submission(ctx: &Context, form: &HtmlFormElement, action: &str) -> Result<Option<(String, Value)>, &'static str> {
    let mut body = form_values(form);
    let all = |name: &str| -> Vec<String> {
        FormData::new_with_form(form)
            .map(|f| f.get_all(name).iter().filter_map(|v| v.as_string()).collect())
            .unwrap_or_default()
    };
    let path = match action {
        "trade" => {
            let (give, take) = (all("give"), all("take"));
            if give.is_empty() || take.is_empty() {
                return Err("Choose at least one player from each team.");
            }
            trade_review(ctx, &body.s("recipient"), &give, &take);
            return Ok(None);
        }
        "trade-confirm" => {
            body["give"] = json!(all("give"));
            body["take"] = json!(all("take"));
            "trades"
        }
        "quick-lineup" => {
            let lineup: Vec<(String, String)> = body
                .as_object()
                .into_iter()
                .flatten()
                .filter_map(|(key, player)| Some((key.strip_prefix("slot:")?.to_string(), player.text())))
                .filter(|(_, player)| !player.is_empty())
                .collect();
            if lineup.iter().map(|(_, player)| player).collect::<HashSet<_>>().len() != lineup.len() {
                return Err("Choose each player in only one slot.");
            }
            let rows: Vec<Value> = lineup.iter().map(|(slot, player)| json!({"slot": slot, "player": player})).collect();
            body = json!({"week": ctx.week, "lineup": rows, "expected": expected_lineup(ctx)});
            "lineup"
        }
        "claim" if body.has("id") => "claim-edit",
        "claim" => {
            if let Some(fields) = body.as_object_mut() {
                fields.remove("id");
            }
            "claims"
        }
        other => other,
    };
    Ok(Some((path.to_string(), body)))
}

/// Search from the command palette: show every match on the Players page.
pub fn search(query: String) {
    change_view(|v| {
        v.query = query;
        v.availability = "all".into();
    });
    if context().is_some_and(|c| c.page == "players") {
        redraw();
    }
}
