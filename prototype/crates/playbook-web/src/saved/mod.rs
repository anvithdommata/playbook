//! Saved-league pages: everything backed by an account and the server.
//!
//! `start` registers every listener once. After that a page is drawn whenever
//! `gridiron:render` is sent and `#platform-page` exists.

pub mod util;

mod account;
mod admin;
mod draft_socket;
mod engine;
pub mod fantasy;
mod fantasy_actions;
mod football;
pub mod forecast;
mod lab_draft;
mod matchup;
mod names;
mod onboarding;
mod platform;
mod workspace;

use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{Event, HtmlFormElement};

use crate::api::window;
use crate::state::{SharedState};

use util::{event_detail, on_document, on_document_capture, page_hidden, target_element, Json};

pub fn start(state: &SharedState) {
    platform::start();
    crate::assistant::start(state);

    let s = state.clone();
    on_document("gridiron:render", move |_| {
        platform::render(&s);
    });
    on_document("gridiron:platform-mounted", |_| {
        workspace::refresh_messages();
        football::on_page_mounted();
    });
    on_document("visibilitychange", |_| {
        if !page_hidden() {
            football::on_visible();
        }
    });

    let s = state.clone();
    on_document("playbook:auth-change", move |e| platform::on_auth_change(&s, &event_detail(&e)));
    let s = state.clone();
    on_document("playbook:leagues-updated", move |e| platform::on_leagues_updated(&s, &event_detail(&e)));
    let s = state.clone();
    on_document("gridiron:select-account-league", move |e| platform::on_league_chosen(&s, &event_detail(&e).text()));
    on_document("playbook:search-player", |e| fantasy_actions::search(event_detail(&e).text()));

    on_document_capture("click", |e| {
        if let Some(target) = target_element(&e) {
            platform::on_nav_target(&target);
        }
    });
    let s = state.clone();
    on_document("click", move |e| {
        let Some(target) = target_element(&e) else { return };
        fantasy_actions::on_click(&s, &target);
        engine::on_click(&target);
        workspace::on_click(&target);
        platform::on_click(&s, &target);
        football::on_click(&target);
        onboarding::on_click(&target);
    });
    let s = state.clone();
    on_document("change", move |e| {
        let Some(target) = target_element(&e) else { return };
        fantasy_actions::on_change(&target);
        engine::on_change(&target);
        workspace::on_change(&target);
        platform::on_change(&s, &target);
    });
    on_document("input", |e| {
        let Some(target) = target_element(&e) else { return };
        fantasy_actions::on_input(&target);
        engine::on_input(&target);
        onboarding::on_input(&target);
    });
    on_document("keydown", |e| {
        if let Some(target) = target_element(&e) {
            onboarding::on_keydown(&e, &target);
        }
    });
    let s = state.clone();
    on_document("submit", move |e| {
        let Some(form) = target_element(&e).and_then(|t| t.dyn_into::<HtmlFormElement>().ok()) else { return };
        let ours = fantasy_actions::on_submit(&form)
            || engine::on_submit(&form)
            || workspace::on_submit(&form)
            || account::on_submit(&form)
            || platform::on_submit(&s, &form)
            || onboarding::on_submit(&form);
        if ours {
            e.prevent_default();
        }
    });

    let on_hash = Closure::<dyn Fn(Event)>::new(|_: Event| onboarding::follow_hash());
    if let Some(w) = window() {
        let _ = w.add_event_listener_with_callback("hashchange", on_hash.as_ref().unchecked_ref());
    }
    on_hash.forget();
    onboarding::follow_hash();
}
