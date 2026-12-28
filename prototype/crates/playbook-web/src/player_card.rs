//! 7-tab Player Card modal (`open_player_card`), research fetcher,
//! 5-tile metrics strip with pure-Rust inline sparkline, comparison fetcher,
//! watchlist toggle, and league discussion comments.

use std::cell::RefCell;
use std::rc::Rc;

use playbook_core::charts::{escape_html, render_sparkline_svg, ChartLabels, ChartPoint};
use playbook_core::live::{estimate_from_clock, GameClock};
use playbook_core::sample::{
    catalog_player, has_local_portrait, sample_catalog, sample_player, team_palette, SAMPLE_PLAYERS,
};
use serde_json::{json, Value};
use wasm_bindgen::closure::Closure;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;
use web_sys::{
    Element, Event, FocusOptions, HtmlButtonElement, HtmlDialogElement, HtmlElement,
    HtmlSelectElement, HtmlTextAreaElement, KeyboardEvent, MouseEvent,
};

use crate::api::{api_get, api_post, by_id, dispatch_custom_event, document, window};
use crate::charts_dom::hydrate_charts;
use crate::shell::{navigate, Route};
use crate::state::{
    OverlayState, PlayerCardCompareState, PlayerCardResearchState, PlayerCardState, PlayerCardTab,
    PlayerCardWatchState, SharedState, StatGroup, WorkspaceMode,
};

thread_local! {
    static CARD_REFRESH_TIMER: RefCell<Option<i32>> = const { RefCell::new(None) };
}

const TABS: [(PlayerCardTab, &str); 7] = [
    (PlayerCardTab::Overview, "Overview"),
    (PlayerCardTab::News, "News"),
    (PlayerCardTab::GameLog, "Game log"),
    (PlayerCardTab::Stats, "Stats"),
    (PlayerCardTab::Projections, "Projections"),
    (PlayerCardTab::Compare, "Compare"),
    (PlayerCardTab::Discussion, "Discussion"),
];

const RESEARCH_FAILED: &str =
    "Player research is unavailable; other sourced values are retained.";

fn default_stat_group(pos: &str) -> StatGroup {
    match pos {
        "QB" => StatGroup::Passing,
        "RB" => StatGroup::Rushing,
        "WR" | "TE" => StatGroup::Receiving,
        _ => StatGroup::All,
    }
}

fn stat_columns(group: StatGroup) -> &'static [(&'static str, &'static str)] {
    match group {
        StatGroup::Passing => &[
            ("passCompletions", "CMP"),
            ("passAttempts", "ATT"),
            ("passYards", "YDS"),
            ("passTD", "TD"),
            ("interceptions", "INT"),
        ],
        StatGroup::Rushing => &[
            ("rushAttempts", "ATT"),
            ("rushYards", "YDS"),
            ("rushTD", "TD"),
        ],
        StatGroup::Receiving => &[
            ("targets", "TGT"),
            ("receptions", "REC"),
            ("receiveYards", "YDS"),
            ("receiveTD", "TD"),
        ],
        StatGroup::Fantasy => &[
            ("fumblesLost", "FUM"),
            ("twoPoint", "2PT"),
        ],
        StatGroup::All => &[
            ("passYards", "PASS"),
            ("rushYards", "RUSH"),
            ("receptions", "REC"),
            ("receiveYards", "RECV"),
            ("receiveTD", "TD"),
        ],
    }
}

fn fmt_num(v: Option<f64>, decimals: usize) -> String {
    match v.filter(|n| n.is_finite()) {
        Some(n) => format!("{n:.decimals$}"),
        None => "—".to_string(),
    }
}

fn fmt_pct(v: Option<f64>) -> String {
    match v.filter(|n| n.is_finite()) {
        Some(n) => format!("{n:.1}%"),
        None => "—".to_string(),
    }
}

fn encode_uri(s: &str) -> String {
    js_sys::encode_uri_component(s).into()
}

fn resolve_player_meta(id: &str) -> (String, String, String) {
    if let Some(p) = catalog_player(id) {
        return (p.name.clone(), p.pos.clone(), p.team.clone());
    }
    if let Some(p) = sample_player(id) {
        return (p.name.to_string(), p.pos.to_string(), p.team.to_string());
    }
    (id.to_string(), String::new(), String::new())
}

fn clear_refresh_timer() {
    if let Some(win) = window() {
        CARD_REFRESH_TIMER.with(|cell| {
            if let Some(id) = cell.borrow_mut().take() {
                win.clear_timeout_with_handle(id);
            }
        });
    }
}

/// Opens the 7-tab Player Card modal (`<dialog id="saved-dialog" class="saved-dialog player-card-dialog">`).
pub fn open_player_card(state: &SharedState, player_id: &str) {
    let Some(doc) = document() else {
        return;
    };
    clear_refresh_timer();
    if let Some(old) = by_id("saved-dialog") {
        crate::dom::close_dialog(&old);
        old.remove();
    }

    let (base_name, base_pos, base_team) = resolve_player_meta(player_id);
    let (primary, secondary, ink) = team_palette(&base_team);
    let week = state.borrow().workspace.active_week();
    let is_sample = state.borrow().workspace.is_sample();
    let selected_league_id = match &state.borrow().workspace {
        WorkspaceMode::Saved {
            selected_league, ..
        } => selected_league.clone(),
        _ => None,
    };

    let initial_season = 2026_i32;
    let init_seq = state.borrow_mut().next_seq();
    {
        let mut st = state.borrow_mut();
        st.overlay = OverlayState::PlayerCard {
            player_id: player_id.to_string(),
            return_focus: crate::sheet::opener(),
        };
        st.player_card = PlayerCardState {
            research: PlayerCardResearchState::Loading { seq: init_seq },
            compare: PlayerCardCompareState::Idle,
            watch: PlayerCardWatchState::Toggling,
            active_tab: PlayerCardTab::Overview,
            season: initial_season,
            stat_group: default_stat_group(&base_pos),
        };
    }

    let Ok(el) = doc.create_element("dialog") else {
        return;
    };
    let Ok(dialog) = el.dyn_into::<HtmlDialogElement>() else {
        return;
    };
    dialog.set_id("saved-dialog");
    dialog.set_class_name("saved-dialog player-card-dialog");
    let _ = dialog.set_attribute("aria-label", &base_name);

    let tab_buttons: String = TABS
        .iter()
        .enumerate()
        .map(|(i, (tab, label))| {
            let selected = i == 0;
            format!(
                r#"<button type="button" role="tab" id="player-tab-{i}" aria-controls="player-tab-panel" aria-selected="{selected}" tabindex="{}" data-player-tab="{}">{label}</button>"#,
                if selected { 0 } else { -1 },
                tab.as_str()
            )
        })
        .collect();

    let footer_actions = if is_sample {
        r#"<button type="button" class="button" data-card-nav="team">View sample roster</button>"#
            .to_string()
    } else {
        format!(
            r#"<button type="button" class="button primary" data-native-claim="{}">Add / claim</button><button type="button" class="button" data-card-nav="team">Manage roster</button>"#,
            escape_html(player_id)
        )
    };

    dialog.set_inner_html(&format!(
        r#"<header><h2>{}</h2><button type="button" class="icon-button" data-card-close aria-label="Close player card">×</button></header>
<p class="saved-dialog-error" role="alert"></p>
<div class="player-card" style="--team-primary:{primary};--team-secondary:{secondary};--team-ink:{ink}">
  <section class="player-card-hero" id="player-research-hero"></section>
  <div class="player-card-metrics" id="player-research-metrics"></div>
  <details class="player-availability"><summary>League availability</summary><p>{}</p></details>
  <div class="player-card-tabs" role="tablist" aria-label="Player information">{tab_buttons}</div>
  <section id="player-tab-panel" role="tabpanel" tabindex="0"></section>
  <footer class="player-card-actions">{footer_actions}<button type="button" class="button" id="player-watch" disabled>Loading watchlist</button></footer>
</div>"#,
        escape_html(&base_name),
        if is_sample {
            "Sample 12-team PPR workspace. Practice lineup changes stay in this browser."
        } else {
            "Saved league workspace. Availability reflects your selected league."
        }
    ));

    if let Some(body) = doc.body() {
        let _ = body.append_child(&dialog);
    }

    let pid_rc = Rc::new(player_id.to_string());
    let league_id_rc = Rc::new(selected_league_id);

    // Helper: render current state into dialog DOM
    let render_fn = {
        let d_r = dialog.clone();
        let st_r = Rc::clone(state);
        let pid_r = Rc::clone(&pid_rc);
        let lid_r = Rc::clone(&league_id_rc);
        Rc::new(move || {
            if !d_r.is_connected() {
                return;
            }
            render_card_contents(&d_r, &st_r, &pid_r, week, is_sample, lid_r.as_deref());
        })
    };

    // Helper: load research payload for (player_id, season, week)
    let load_research = {
        let d_l = dialog.clone();
        let st_l = Rc::clone(state);
        let pid_l = Rc::clone(&pid_rc);
        let render_l = Rc::clone(&render_fn);
        Rc::new(move || {
            let (season, seq) = {
                let mut st = st_l.borrow_mut();
                let seq = st.next_seq();
                let season = st.player_card.season;
                st.player_card.research = PlayerCardResearchState::Loading { seq };
                (season, seq)
            };
            render_l();

            let week=if season==initial_season{week}else{18};
            let url = format!(
                "/api/players/{}/research?season={season}&week={week}",
                encode_uri(&pid_l)
            );
            let pid_l_async=pid_l.clone();
            let d_async = d_l.clone();
            let st_async = Rc::clone(&st_l);
            let render_async = Rc::clone(&render_l);
            spawn_local(async move {
                let res = api_get(&url).await;
                if !d_async.is_connected() {
                    return;
                }
                let still_current = matches!(
                    st_async.borrow().player_card.research,
                    PlayerCardResearchState::Loading { seq: cur } if cur == seq
                );
                if !still_current {
                    return;
                }
                match res {
                    Ok(data) if data.pointer("/player/id").and_then(Value::as_str)==Some(pid_l_async.as_str()) && data.get("season").is_none_or(|y|y.as_i64()==Some(season.into())) && data.get("week").is_none_or(|w|w.as_u64()==Some(week.into())) => {
                        st_async.borrow_mut().player_card.research =
                            PlayerCardResearchState::Ready { data };
                    }
                    Ok(_) => {
                        st_async.borrow_mut().player_card.research =
                            PlayerCardResearchState::Failed(RESEARCH_FAILED.to_string());
                    }
                    Err(e) => {
                        st_async.borrow_mut().player_card.research =
                            PlayerCardResearchState::Failed(e.message);
                    }
                }
                render_async();
            });
        })
    };

    // Fetch watchlist status
    {
        let d_w = dialog.clone();
        let st_w = Rc::clone(state);
        let pid_w = Rc::clone(&pid_rc);
        spawn_local(async move {
            let res = if is_sample { Ok(json!(crate::shell::watched())) } else { api_get("/api/watchlist").await };
            if !d_w.is_connected() {
                return;
            }
            let next_watch = match res {
                Ok(val) => {
                    let watched = val
                        .as_array()
                        .map(|arr| arr.iter().any(|x| x.as_str() == Some(pid_w.as_str())))
                        .unwrap_or(false);
                    if watched {
                        PlayerCardWatchState::Watched
                    } else {
                        PlayerCardWatchState::NotWatched
                    }
                }
                Err(e) => PlayerCardWatchState::Failed(e.message),
            };
            st_w.borrow_mut().player_card.watch = next_watch;
            sync_watch_button(&d_w, &st_w);
        });
    }

    let mut listeners:Vec<(Element,&str,wasm_bindgen::JsValue)>=vec![];
    // Delegated click handler inside dialog
    {
        let d_c = dialog.clone();
        let st_c = Rc::clone(state);
        let pid_c = Rc::clone(&pid_rc);
        let render_c = Rc::clone(&render_fn);
        let load_c = Rc::clone(&load_research);
        let on_click = Closure::<dyn FnMut(MouseEvent)>::new(move |e: MouseEvent| {
            let Some(target) = e.target().and_then(|t| t.dyn_into::<Element>().ok()) else {
                return;
            };

            if target == *d_c.unchecked_ref::<Element>()
                || target.closest("[data-card-close]").ok().flatten().is_some()
            {
                d_c.close();
                return;
            }

            if let Some(nav_btn) = target.closest("[data-card-nav]").ok().flatten() {
                let dest = nav_btn
                    .get_attribute("data-card-nav")
                    .unwrap_or_else(|| "team".to_string());
                d_c.close();
                if let Some(route) = Route::from_id(&dest){ navigate(route); }
                return;
            }

            if let Some(tab_btn) = target.closest("[data-player-tab]").ok().flatten() {
                let tab_str = tab_btn.get_attribute("data-player-tab").unwrap_or_default();
                let next_tab = PlayerCardTab::parse(&tab_str);
                st_c.borrow_mut().player_card.active_tab = next_tab;
                if let Ok(all_tabs) = d_c.query_selector_all("[data-player-tab]") {
                    for i in 0..all_tabs.length() {
                        if let Some(el) = all_tabs.get(i).and_then(|n| n.dyn_into::<Element>().ok())
                        {
                            let is_sel = el.get_attribute("data-player-tab").as_deref()
                                == Some(next_tab.as_str());
                            let _ = el.set_attribute(
                                "aria-selected",
                                if is_sel { "true" } else { "false" },
                            );
                            let _ = el.set_attribute("tabindex", if is_sel { "0" } else { "-1" });
                        }
                    }
                }
                render_c();
                return;
            }

            if let Some(grp_btn) = target.closest("[data-player-group]").ok().flatten() {
                let g = grp_btn
                    .get_attribute("data-player-group")
                    .unwrap_or_default();
                st_c.borrow_mut().player_card.stat_group = StatGroup::parse(&g);
                render_c();
                return;
            }

            if target
                .closest("[data-player-refresh]")
                .ok()
                .flatten()
                .is_some()
            {
                load_c();
                return;
            }

            if target.closest("#player-watch").ok().flatten().is_some() {
                let currently_watched = match st_c.borrow().player_card.watch {
                    PlayerCardWatchState::Watched => true,
                    PlayerCardWatchState::NotWatched => false,
                    _ => return,
                };
                let want_saved = !currently_watched;
                if is_sample {
                    crate::shell::set_watched(&pid_c,want_saved);
                    st_c.borrow_mut().player_card.watch=if want_saved { PlayerCardWatchState::Watched } else { PlayerCardWatchState::NotWatched };
                    sync_watch_button(&d_c,&st_c);
                    return;
                }
                st_c.borrow_mut().player_card.watch = PlayerCardWatchState::Toggling;
                sync_watch_button(&d_c, &st_c);

                let d_w = d_c.clone();
                let st_w = Rc::clone(&st_c);
                let pid_w = Rc::clone(&pid_c);
                spawn_local(async move {
                    let result=api_post(
                        "/api/watchlist",
                        &json!({ "player": *pid_w, "saved": want_saved }),
                    )
                    .await;
                    if !d_w.is_connected(){return;}
                    match result {
                        Ok(_) => {
                            st_w.borrow_mut().player_card.watch = if want_saved {
                                PlayerCardWatchState::Watched
                            } else {
                                PlayerCardWatchState::NotWatched
                            };
                        }
                        Err(err) => {
                            st_w.borrow_mut().player_card.watch = if currently_watched {
                                PlayerCardWatchState::Watched
                            } else {
                                PlayerCardWatchState::NotWatched
                            };
                            if let Some(err_el) = d_w.query_selector(".saved-dialog-error").ok().flatten() {
                                err_el.set_text_content(Some(&err.message));
                            }
                        }
                    }
                    sync_watch_button(&d_w, &st_w);
                });
            }
        });
        let _ = dialog.add_event_listener_with_callback("click", on_click.as_ref().unchecked_ref());
        listeners.push((dialog.clone().unchecked_into(),"click",on_click.into_js_value()));
    }

    // Delegated change handler (season dropdown + compare dropdown)
    {
        let d_ch = dialog.clone();
        let st_ch = Rc::clone(state);
        let render_ch = Rc::clone(&render_fn);
        let load_ch = Rc::clone(&load_research);
        let on_change = Closure::<dyn FnMut(Event)>::new(move |e: Event| {
            let Some(target) = e.target().and_then(|t| t.dyn_into::<Element>().ok()) else {
                return;
            };

            if target.has_attribute("data-player-season") {
                if let Some(sel) = target.dyn_ref::<HtmlSelectElement>() {
                    if let Ok(yr) = sel.value().parse::<i32>() {
                        {
                            let mut st = st_ch.borrow_mut();
                            st.player_card.season = yr;
                            st.player_card.compare = PlayerCardCompareState::Idle;
                        }
                        load_ch();
                    }
                }
                return;
            }

            if target.id() == "player-compare" {
                let target_id = target
                    .dyn_ref::<HtmlSelectElement>()
                    .map(|s| s.value())
                    .unwrap_or_default();
                if target_id.is_empty() {
                    st_ch.borrow_mut().player_card.compare = PlayerCardCompareState::Idle;
                    render_ch();
                    return;
                }
                let (season, seq) = {
                    let mut st = st_ch.borrow_mut();
                    let seq = st.next_seq();
                    let season = st.player_card.season;
                    st.player_card.compare = PlayerCardCompareState::Loading {
                        target_id: target_id.clone(),
                        seq,
                    };
                    (season, seq)
                };
                render_ch();

                let week=if season==initial_season{week}else{18};
let url = format!(
                    "/api/players/{}/research?season={season}&week={week}",
                    encode_uri(&target_id)
                );
                let d_cmp = d_ch.clone();
                let st_cmp = Rc::clone(&st_ch);
                let render_cmp = Rc::clone(&render_ch);
                let tid_cmp = target_id;
                spawn_local(async move {
                    let res = api_get(&url).await;
                    if !d_cmp.is_connected() {
                        return;
                    }
                    let still_current = matches!(
                        &st_cmp.borrow().player_card.compare,
                        PlayerCardCompareState::Loading { seq: cur, .. } if *cur == seq
                    );
                    if !still_current {
                        return;
                    }
                    match res {
                        Ok(data) if data.pointer("/player/id").and_then(Value::as_str)==Some(tid_cmp.as_str()) && data.get("season").is_none_or(|y|y.as_i64()==Some(season.into())) && data.get("week").is_none_or(|w|w.as_u64()==Some(week.into())) => {
                            st_cmp.borrow_mut().player_card.compare =
                                PlayerCardCompareState::Ready {
                                    target_id: tid_cmp,
                                    data,
                                };
                        }
                        _ => {
                            st_cmp.borrow_mut().player_card.compare =
                                PlayerCardCompareState::Failed(
                                    "Comparison research unavailable.".to_string(),
                                );
                        }
                    }
                    render_cmp();
                });
            }
        });
        let _ =
            dialog.add_event_listener_with_callback("change", on_change.as_ref().unchecked_ref());
        listeners.push((dialog.clone().unchecked_into(),"change",on_change.into_js_value()));
    }

    // Delegated submit handler for Discussion comments
    {
        let d_sub = dialog.clone();
        let pid_sub = Rc::clone(&pid_rc);
        let lid_sub = Rc::clone(&league_id_rc);
        let on_submit = Closure::<dyn FnMut(Event)>::new(move |e: Event| {
            let Some(form) = e.target().and_then(|t| t.dyn_into::<Element>().ok()) else {
                return;
            };
            if form.id() != "player-comment-form" {
                return;
            }
            e.prevent_default();
            let Some(league_id) = lid_sub.as_deref() else {
                return;
            };
            let textarea = form
                .query_selector("textarea[name=\"body\"]")
                .ok()
                .flatten()
                .and_then(|el| el.dyn_into::<HtmlTextAreaElement>().ok());
            let body_text = textarea
                .as_ref()
                .map(|t| t.value().trim().to_string())
                .unwrap_or_default();
            if body_text.is_empty() {
                return;
            }
            let url = format!("/api/leagues/{}/player-comments", encode_uri(league_id));
            let pid_post = pid_sub.to_string();
            let d_post = d_sub.clone();
            let lid_post = league_id.to_string();
            spawn_local(async move {
                match api_post(&url, &json!({ "player": pid_post, "body": body_text })).await {
                    Ok(_) => {
                        if let Some(ta) = textarea {
                            ta.set_value("");
                        }
                        load_league_comments(&d_post, &lid_post, &pid_post);
                    }
                    Err(err) => {
                        if let Some(err_el) =
                            d_post.query_selector(".saved-dialog-error").ok().flatten()
                        {
                            err_el.set_text_content(Some(&err.message));
                        }
                    }
                }
            });
        });
        let _ =
            dialog.add_event_listener_with_callback("submit", on_submit.as_ref().unchecked_ref());
        listeners.push((dialog.clone().unchecked_into(),"submit",on_submit.into_js_value()));
    }

    // Keyboard roving on [role="tablist"]
    if let Some(tablist) = dialog.query_selector(r#"[role="tablist"]"#).ok().flatten() {
        let d_kb = dialog.clone();
        let on_key = Closure::<dyn FnMut(KeyboardEvent)>::new(move |e: KeyboardEvent| {
            let key = e.key();
            if !matches!(key.as_str(), "ArrowRight" | "ArrowLeft" | "Home" | "End") {
                return;
            }
            let Ok(list) = d_kb.query_selector_all(r#"[role="tab"]"#) else {
                return;
            };
            let len = list.length() as usize;
            if len == 0 {
                return;
            }
            let active = document().and_then(|d| d.active_element());
            let mut cur = 0usize;
            for i in 0..len {
                if let Some(el) = list.get(i as u32).and_then(|n| n.dyn_into::<Element>().ok()) {
                    if active.as_ref() == Some(&el) {
                        cur = i;
                        break;
                    }
                }
            }
            let next = match key.as_str() {
                "ArrowRight" => (cur + 1) % len,
                "ArrowLeft" => (cur + len - 1) % len,
                "Home" => 0,
                "End" => len - 1,
                _ => cur,
            };
            e.prevent_default();
            if let Some(el) = list
                .get(next as u32)
                .and_then(|n| n.dyn_into::<HtmlElement>().ok())
            {
                let opts = FocusOptions::new();
                opts.set_prevent_scroll(true);
                let _ = el.focus_with_options(&opts);
                el.click();
            }
        });
        let _ =
            tablist.add_event_listener_with_callback("keydown", on_key.as_ref().unchecked_ref());
        listeners.push((tablist.clone().unchecked_into(),"keydown",on_key.into_js_value()));
    }

    // Close cleanup: clear timers & transition OverlayState -> None
    {
        let st_cl = Rc::clone(state);
        let d_cl = dialog.clone();
        let on_close = Closure::once(move || {
            for (element,event,callback) in listeners{
                let _=element.remove_event_listener_with_callback(event,callback.unchecked_ref());
            }
            if !d_cl.is_connected(){return;}
            clear_refresh_timer();
            d_cl.remove();
            let focus_sel = {
             let mut st=st_cl.borrow_mut();
             st.player_card=PlayerCardState::default();
             if matches!(st.overlay,OverlayState::PlayerCard{..}) {st.overlay.close()} else {None}
            };
            if let Some(sel) = focus_sel {
                if let Some(el) = document().and_then(|d| d.query_selector(&sel).ok().flatten()) {
                    if let Some(html) = el.dyn_ref::<HtmlElement>() {
                        let opts = FocusOptions::new();
                        opts.set_prevent_scroll(true);
                        let _ = html.focus_with_options(&opts);
                    }
                }
            }
            dispatch_custom_event("playbook:player-card-closed", &json!({}));
        });
        let _ = dialog.add_event_listener_with_callback("close", on_close.as_ref().unchecked_ref());
        on_close.forget();
    }

    let opener = crate::sheet::opener();
    let _ = dialog.show_modal();
    crate::sheet::opened(&dialog,opener);
    render_fn();
    load_research();
}

// ---------------------------------------------------------------------------
// Internal render helpers
// ---------------------------------------------------------------------------

fn sync_watch_button(dialog: &HtmlDialogElement, state: &SharedState) {
    let Some(btn) = dialog
        .query_selector("#player-watch")
        .ok()
        .flatten()
        .and_then(|el| el.dyn_into::<HtmlButtonElement>().ok())
    else {
        return;
    };
    match &state.borrow().player_card.watch {
        PlayerCardWatchState::Toggling => {
            btn.set_disabled(true);
            btn.set_text_content(Some("Saving…"));
        }
        PlayerCardWatchState::Watched => {
            btn.set_disabled(false);
            btn.set_text_content(Some("Watching"));
            let _ = btn.set_attribute("aria-pressed", "true");
        }
        PlayerCardWatchState::NotWatched => {
            btn.set_disabled(false);
            btn.set_text_content(Some("Watch player"));
            let _ = btn.set_attribute("aria-pressed", "false");
        }
        PlayerCardWatchState::Failed(_) => {
            btn.set_disabled(true);
            btn.set_text_content(Some("Watchlist unavailable"));
        }
    }
}

fn extract_history(pack: Option<&Value>) -> Vec<(i64, Option<f64>, String, Option<Value>)> {
    pack.and_then(|p| p.get("history"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|row| {
                    let wk = row.get("week").and_then(Value::as_i64).unwrap_or(0);
                    let pts = row.get("points").and_then(Value::as_f64);
                    let opp = row
                        .get("opponent")
                        .and_then(Value::as_str)
                        .unwrap_or("—")
                        .to_string();
                    let stats = row.get("stats").cloned();
                    (wk, pts, opp, stats)
                })
                .collect()
        })
        .unwrap_or_default()
}

fn render_card_contents(
    dialog: &HtmlDialogElement,
    state: &SharedState,
    player_id: &str,
    week: u8,
    is_sample: bool,
    league_id: Option<&str>,
) {
    let card_state = state.borrow().player_card.clone();
    let week=if card_state.season==2026 {week} else {18};
    let pack = match &card_state.research {
        PlayerCardResearchState::Ready { data } => Some(data),
        _ => None,
    };

    let (base_name, base_pos, base_team) = resolve_player_meta(player_id);
    let p_obj = pack.and_then(|d| d.get("player"));
    let name = p_obj
        .and_then(|p| p.get("name"))
        .and_then(Value::as_str)
        .unwrap_or(&base_name);
    let pos = p_obj
        .and_then(|p| p.get("pos"))
        .and_then(Value::as_str)
        .unwrap_or(&base_pos);
    let team = p_obj
        .and_then(|p| p.get("team"))
        .and_then(Value::as_str)
        .unwrap_or(&base_team);
    let number = p_obj.and_then(|p| p.get("number")).and_then(Value::as_i64);
    let bye = p_obj.and_then(|p| p.get("bye")).and_then(Value::as_i64);
    let sleeper_id = p_obj.and_then(|p| p.get("sleeperId")).and_then(Value::as_str);

    // Hero
    let portrait_html = if has_local_portrait(player_id) {
        let local = format!("portraits/{}.jpg", escape_html(player_id));
        let fallback = sleeper_id
            .map(|sid| {
                format!(
                    r#"this.onerror=null;this.src='https://sleepercdn.com/content/nfl/players/{}.jpg'"#,
                    escape_html(sid)
                )
            })
            .unwrap_or_else(|| "this.remove()".to_string());
        format!(r#"<img class="player-card-portrait" src="{local}" alt="" onerror="{fallback}">"#)
    } else if let Some(sid) = sleeper_id {
        format!(
            r#"<img class="player-card-portrait" src="https://sleepercdn.com/content/nfl/players/{}.jpg" alt="" onerror="this.remove()">"#,
            escape_html(sid)
        )
    } else {
        String::new()
    };

    let logo_team = if team.is_empty() {
        "nfl".to_string()
    } else {
        team.to_ascii_lowercase()
    };
    let ownership=if is_sample {crate::shell::owner_of(player_id).map(|m|format!("Rostered by {} / ",escape_html(&m.label))).unwrap_or_else(||"Free agent / ".into())} else {String::new()};
    let num_str = number.map(|n| format!(" #{n}")).unwrap_or_default();
    let bye_str = bye.map(|b| format!(" / Bye {b}")).unwrap_or_default();

    if let Some(hero) = dialog
        .query_selector("#player-research-hero")
        .ok()
        .flatten()
    {
        hero.set_inner_html(&format!(
            r#"<img class="player-club-mark" src="https://a.espncdn.com/i/teamlogos/nfl/500/{}.png" alt=""><div class="player-card-hero-copy"><span>{}{num_str} / {}{bye_str}</span><h3>{}</h3><p>{ownership}{} regular season / Sleeper PPR</p></div>{portrait_html}"#,
            escape_html(&logo_team),
            escape_html(if pos.is_empty() { "Position unavailable" } else { pos }),
            escape_html(if team.is_empty() { "Team unavailable" } else { team }),
            escape_html(name),
            card_state.season,
        ));
    }

    // 5-tile metrics strip (#player-research-metrics) with pure-Rust sparkline
    let history = extract_history(pack);
    let scored: Vec<f64> = history.iter().filter_map(|(_, pts, _, _)| *pts).collect();
    let metrics = pack.and_then(|d| d.get("metrics"));
    let pos_rank = metrics
        .and_then(|m| m.get("positionRank"))
        .and_then(Value::as_i64);
    let season_pts = metrics
        .and_then(|m| m.get("seasonPoints"))
        .and_then(Value::as_f64)
        .or_else(|| {
            if scored.is_empty() {
                None
            } else {
                Some(scored.iter().sum())
            }
        });
    let avg_pts = metrics
        .and_then(|m| m.get("averagePoints"))
        .and_then(Value::as_f64)
        .or_else(|| {
            if scored.is_empty() {
                None
            } else {
                Some(scored.iter().sum::<f64>() / scored.len() as f64)
            }
        });
    let rostered_pct = metrics
        .and_then(|m| m.get("rosteredPercent"))
        .and_then(Value::as_f64);
    let spark_svg = render_sparkline_svg(&scored);

    if let Some(m_el) = dialog
        .query_selector("#player-research-metrics")
        .ok()
        .flatten()
    {
        let rank_txt = pos_rank
            .map(|r| format!("{} {r}", escape_html(pos)))
            .unwrap_or_else(|| "—".to_string());
        let bye_txt = bye
            .map(|b| b.to_string())
            .unwrap_or_else(|| "—".to_string());
        m_el.set_inner_html(&format!(
            r#"<div><strong>{rank_txt}</strong><small>Position rank</small></div><div><strong>{}{spark_svg}</strong><small>Average PPR</small></div><div><strong>{}</strong><small>Season PPR</small></div><div><strong>{}</strong><small>Rostered</small></div><div><strong>{bye_txt}</strong><small>Bye week</small></div>"#,
            fmt_num(avg_pts, 1),
            fmt_num(season_pts, 1),
            fmt_pct(rostered_pct),
        ));
    }

    // Current matchup & estimate
    let current = pack.and_then(|d| d.get("current"));
    let game = current.and_then(|c| c.get("game"));
    let actual_pts = current.and_then(|c| c.get("actual")).and_then(Value::as_f64);
    let baseline_pts = current
        .and_then(|c| c.get("baseline"))
        .and_then(Value::as_f64);
    let out_for_game = current
        .and_then(|c| c.get("outForGame"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let live_est = estimate_from_clock(
        actual_pts,
        baseline_pts,
        &GameClock::from_json(game.unwrap_or(&Value::Null)),
        out_for_game,
    );

    let injury_text = p_obj
        .and_then(|p| p.get("injury"))
        .or_else(|| current.and_then(|c| c.get("injury")))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let injury_tone = if out_for_game || injury_text.to_ascii_lowercase().starts_with("out") {
        "is-out"
    } else if injury_text.to_ascii_lowercase().contains("ir") {
        "is-ir"
    } else if injury_text.to_ascii_lowercase().starts_with('q')
        || injury_text.to_ascii_lowercase().starts_with('d')
    {
        "is-q"
    } else if !injury_text.is_empty() {
        "is-reported"
    } else {
        ""
    };
    let injury_badge = format!(
        r#"<span class="player-injury-status {injury_tone}">{}</span>"#,
        escape_html(if out_for_game {
            "Out for game"
        } else if injury_text.is_empty() {
            "Status not reported"
        } else {
            &injury_text
        })
    );

    let game_name = game
        .and_then(|g| g.get("name").or_else(|| g.get("opponent")))
        .and_then(Value::as_str)
        .unwrap_or("Matching NFL game unavailable");
    let game_detail = game
        .and_then(|g| g.get("detail"))
        .and_then(Value::as_str)
        .unwrap_or("");

    let matchup_html = format!(
        r#"<section class="player-current-matchup"><div class="player-match-top"><div><h4>Week {week} matchup</h4><p>{}</p><p>{}</p></div>{injury_badge}</div><div class="player-current-numbers"><div><strong>{}</strong><small>Week {week} PPR</small></div><div><strong>{}</strong><small>Live projection</small></div><div><strong>{}</strong><small>Baseline projection</small></div></div></section>"#,
        escape_html(game_name),
        escape_html(game_detail),
        fmt_num(actual_pts, 1),
        fmt_num(live_est.value, 1),
        fmt_num(baseline_pts, 1),
    );

    let status_html = match &card_state.research {
        PlayerCardResearchState::Loading { .. } => {
            r#"<p class="player-card-status" role="status"><span class="pb-shimmer-text">Loading player research…</span></p>"#.to_string()
        }
        PlayerCardResearchState::Failed(_) => format!(
            r#"<p class="player-card-status is-error" role="status">{RESEARCH_FAILED} <button type="button" class="button small" data-player-refresh>Retry</button></p>"#
        ),
        _ => String::new(),
    };

    let sources_html = r#"<details class="player-source-details"><summary>Sources and data coverage</summary><p>Sleeper PPR reference. Provider values are separate from Playbook model forecasts and finalized league scoring. Missing values are dashes, not zero.</p></details>"#;

    let render_news_list = |limit: usize| -> String {
        let items: Vec<&Value> = pack
            .and_then(|d| d.get("news"))
            .and_then(Value::as_array)
            .map(|a| a.iter().take(limit).collect())
            .unwrap_or_default();
        if items.is_empty() {
            return r#"<div class="player-card-empty"><h4>No player headlines returned</h4><p>The current source batch has no matched report for this player.</p></div>"#.to_string();
        }
        let articles: String = items
            .iter()
            .map(|a| {
                let url = a
                    .get("url")
                    .and_then(Value::as_str)
                    .filter(|u| u.starts_with("https://"))
                    .unwrap_or("#");
                let hl = a
                    .get("headline")
                    .and_then(Value::as_str)
                    .unwrap_or("Headline");
                let sum = a.get("summary").and_then(Value::as_str).unwrap_or("");
                let pub_at = a.get("published").and_then(Value::as_str).unwrap_or("");
                format!(
                    r#"<article class="player-news-item"><a href="{}" target="_blank" rel="noopener noreferrer">{}</a>{}<time>{}</time></article>"#,
                    escape_html(url),
                    escape_html(hl),
                    if sum.is_empty() {
                        String::new()
                    } else {
                        format!("<p>{}</p>", escape_html(sum))
                    },
                    escape_html(pub_at),
                )
            })
            .collect();
        format!(r#"<div class="player-news-list">{articles}</div>"#)
    };

    let panel_html = match card_state.active_tab {
        PlayerCardTab::Overview => {
            let fact = |label: &str, val: Option<String>| {
                format!(
                    r#"<div><dt>{label}</dt><dd>{}</dd></div>"#,
                    escape_html(val.as_deref().unwrap_or("—"))
                )
            };
            let age = p_obj
                .and_then(|p| p.get("age"))
                .and_then(Value::as_i64)
                .map(|n| n.to_string());
            let height = p_obj.and_then(|p| p.get("height")).and_then(|v| {
                v.as_i64()
                    .map(|h| format!("{} ft {} in", h / 12, h % 12))
                    .or_else(|| v.as_str().map(ToString::to_string))
            });
            let weight = p_obj
                .and_then(|p| p.get("weight"))
                .and_then(Value::as_i64)
                .map(|w| format!("{w} lb"));
            let college = p_obj
                .and_then(|p| p.get("college"))
                .and_then(Value::as_str)
                .map(ToString::to_string);
            let exp = p_obj
                .and_then(|p| p.get("experience"))
                .and_then(Value::as_i64)
                .map(|y| format!("{y} years"));
            let started = metrics
                .and_then(|m| m.get("startedPercent"))
                .and_then(Value::as_f64)
                .map(|p| format!("{p:.1}%"));

            let chart_html = if scored.is_empty() {
                r#"<div class="player-card-empty"><h4>No game history returned</h4><p>Past games will appear when the provider has season records for this player.</p></div>"#.to_string()
            } else {
                let mean = scored.iter().sum::<f64>() / scored.len() as f64;
                let pts: Vec<ChartPoint> = history
                    .iter()
                    .filter(|(_, p, _, _)| p.is_some())
                    .map(|(wk, p, _, _)| ChartPoint {
                        label: format!("Week {wk}"),
                        model: *p,
                        baseline: Some((mean * 10.0).round() / 10.0),
                        date: None,
                    })
                    .collect();
                let lbls = ChartLabels {
                    model: "Actual PPR".to_string(),
                    baseline: Some("Recorded-week mean".to_string()),
                    context: "Sleeper PPR reference".to_string(),
                };
                format!(
                    r#"<div class="bklit-slot" data-bklit-chart="bars" data-values="{}" data-labels="{}"></div>"#,
                    escape_html(&serde_json::to_string(&pts).unwrap_or_default()),
                    escape_html(&serde_json::to_string(&lbls).unwrap_or_default()),
                )
            };

            let sched_html = pack
                .and_then(|d| d.get("schedule"))
                .and_then(Value::as_array)
                .map(|arr| {
                    let upcoming: String = arr
                        .iter()
                        .filter(|g| g.get("week").and_then(Value::as_u64).unwrap_or(0) >= week as u64)
                        .take(6)
                        .map(|g| {
                            let gw = g.get("week").and_then(Value::as_u64).unwrap_or(0);
                            let opp = g.get("opponent").and_then(Value::as_str).unwrap_or("—");
                            let ha = if g.get("homeAway").and_then(Value::as_str) == Some("away") {
                                "@"
                            } else {
                                "vs"
                            };
                            let proj = g.get("projection").and_then(Value::as_f64);
                            format!(
                                r#"<article><strong>Week {gw} {ha} {}</strong><small>{}</small></article>"#,
                                escape_html(opp),
                                proj.map(|v| format!("{v:.1} projected PPR"))
                                    .unwrap_or_else(|| "Projection unavailable".to_string())
                            )
                        })
                        .collect();
                    if upcoming.is_empty() {
                        String::new()
                    } else {
                        format!(
                            r#"<div class="player-schedule-strip" aria-label="Player schedule">{upcoming}</div>"#
                        )
                    }
                })
                .unwrap_or_default();

            format!(
                r#"{status_html}<div class="player-research-grid"><div>{matchup_html}<dl class="player-profile-facts">{}{}{}{}{}{}</dl></div><section class="player-history-chart"><h4>Weekly performance</h4>{chart_html}</section></div>{sched_html}<section><h4>Latest player news</h4>{}</section>{sources_html}"#,
                fact("Age", age),
                fact("Height", height),
                fact("Weight", weight),
                fact("College", college),
                fact("Experience", exp),
                fact("Started", started),
                render_news_list(2),
            )
        }
        PlayerCardTab::News => {
            format!(
                r#"{status_html}<h4>Player news</h4>{}{sources_html}"#,
                render_news_list(20)
            )
        }
        PlayerCardTab::GameLog | PlayerCardTab::Stats => {
            let years_opts: String = [2026_i32, 2025, 2024]
                .iter()
                .map(|&y| {
                    format!(
                        r#"<option value="{y}"{}>{y}</option>"#,
                        if y == card_state.season { " selected" } else { "" }
                    )
                })
                .collect();
            let grp_btns: String = [
                (StatGroup::All, "All"),
                (StatGroup::Passing, "Passing"),
                (StatGroup::Rushing, "Rushing"),
                (StatGroup::Receiving, "Receiving"),
                (StatGroup::Fantasy, "Misc"),
            ]
            .iter()
            .map(|&(g, lbl)| {
                let on = card_state.stat_group == g;
                format!(
                    r#"<button type="button" class="button" data-player-group="{}" aria-pressed="{on}">{lbl}</button>"#,
                    g.as_str()
                )
            })
            .collect();

            let cols = stat_columns(card_state.stat_group);
            let head_cols: String = cols
                .iter()
                .map(|(_, lbl)| format!("<th>{lbl}</th>"))
                .collect();
            let body_rows = if history.is_empty() {
                format!(
                    r#"<tr><td colspan="{}">No recorded rows for this season.</td></tr>"#,
                    3 + cols.len()
                )
            } else {
                history
                    .iter()
                    .map(|(wk, pts, opp, stats)| {
                        let cells: String = cols
                            .iter()
                            .map(|(key, _)| {
                                let v = stats
                                    .as_ref()
                                    .and_then(|s| s.get(*key))
                                    .and_then(Value::as_f64);
                                format!("<td>{}</td>", fmt_num(v, 0))
                            })
                            .collect();
                        format!(
                            r#"<tr{}><td>{wk}</td><td>{}</td><td>{}</td>{cells}</tr>"#,
                            if *wk == week as i64 {
                                r#" class="player-live-row""#
                            } else {
                                ""
                            },
                            escape_html(opp),
                            fmt_num(*pts, 1),
                        )
                    })
                    .collect()
            };

            format!(
                r#"{status_html}<div class="player-section-toolbar"><h4>{} regular season / {}</h4><label>Season<select data-player-season aria-label="Player season">{years_opts}</select></label></div><div class="player-stat-groups">{grp_btns}</div><div class="table-scroll"><table class="saved-data-table"><thead><tr><th>Week</th><th>Opponent</th><th>PPR</th>{head_cols}</tr></thead><tbody>{body_rows}</tbody></table></div>{sources_html}"#,
                card_state.season,
                escape_html(team),
            )
        }
        PlayerCardTab::Projections => {
            let rem_str = live_est
                .fraction_remaining
                .map(|f| format!("{}%", (f * 100.0).round() as i64))
                .unwrap_or_else(|| "—".to_string());
            let proj_rows = pack
                .and_then(|d| d.get("projections"))
                .and_then(Value::as_array)
                .map(|arr| {
                    if arr.is_empty() {
                        return String::new();
                    }
                    let rows: String = arr
                        .iter()
                        .map(|r| {
                            let wk = r.get("week").and_then(Value::as_i64).unwrap_or(0);
                            let opp = r.get("opponent").and_then(Value::as_str).unwrap_or("—");
                            let pr = r.get("points").and_then(Value::as_f64);
                            let act = history.iter().find(|(w, _, _, _)| *w == wk).and_then(|x| x.1);
                            format!(
                                r#"<tr><td>{wk}</td><td>{}</td><td>{}</td><td>{}</td></tr>"#,
                                escape_html(opp),
                                fmt_num(pr, 1),
                                fmt_num(act, 1),
                            )
                        })
                        .collect();
                    format!(
                        r#"<div class="table-scroll"><table class="saved-data-table"><thead><tr><th>Week</th><th>Opponent</th><th>Provider projection</th><th>Actual PPR</th></tr></thead><tbody>{rows}</tbody></table></div>"#
                    )
                })
                .unwrap_or_default();

            format!(
                r#"{status_html}{matchup_html}<div class="player-profile-facts"><div><dt>Regulation remaining</dt><dd>{rem_str}</dd></div><div><dt>Formula</dt><dd>Actual + frozen baseline × remaining</dd></div></div><p class="player-card-status">Current points + frozen baseline × regulation time remaining. Out-for-game players and final games use actual points only. Missing inputs stay unavailable.</p>{proj_rows}{sources_html}"#
            )
        }
        PlayerCardTab::Compare => {
            let selected_target = match &card_state.compare {
                PlayerCardCompareState::Loading { target_id, .. }
                | PlayerCardCompareState::Ready { target_id, .. } => target_id.as_str(),
                _ => "",
            };
            let mut opts = String::from(r#"<option value="">Choose a player</option>"#);
            for p in SAMPLE_PLAYERS {
                if p.id != player_id {
                    opts.push_str(&format!(
                        r#"<option value="{}"{}>{} / {} / {}</option>"#,
                        escape_html(p.id),
                        if p.id == selected_target { " selected" } else { "" },
                        escape_html(p.name),
                        p.pos,
                        p.team
                    ));
                }
            }
            for p in sample_catalog().iter().take(60) {
                if p.id != player_id && sample_player(&p.id).is_none() {
                    opts.push_str(&format!(
                        r#"<option value="{}"{}>{} / {} / {}</option>"#,
                        escape_html(&p.id),
                        if p.id == selected_target { " selected" } else { "" },
                        escape_html(&p.name),
                        escape_html(&p.pos),
                        escape_html(&p.team)
                    ));
                }
            }

            let cmp_body = match &card_state.compare {
                PlayerCardCompareState::Loading { .. } => {
                    r#"<p role="status"><span class="pb-shimmer-text">Loading comparison…</span></p>"#.to_string()
                }
                PlayerCardCompareState::Failed(msg) => format!(
                    r#"<p class="player-card-status is-error" role="status">{}</p>"#,
                    escape_html(msg)
                ),
                PlayerCardCompareState::Ready { target_id, data } => {
                    let other_name = data
                        .get("player")
                        .and_then(|p| p.get("name"))
                        .and_then(Value::as_str)
                        .unwrap_or(target_id);
                    let oc = data.get("current");
                    let om = data.get("metrics");
                    let o_act = oc.and_then(|c| c.get("actual")).and_then(Value::as_f64);
                    let o_base = oc.and_then(|c| c.get("baseline")).and_then(Value::as_f64);
                    let o_season = om.and_then(|m| m.get("seasonPoints")).and_then(Value::as_f64);
                    let o_avg = om.and_then(|m| m.get("averagePoints")).and_then(Value::as_f64);
                    format!(
                        r#"<div class="table-scroll"><table class="saved-data-table"><thead><tr><th>Metric</th><th>{}</th><th>{}</th></tr></thead><tbody><tr><td>Week {week} PPR</td><td>{}</td><td>{}</td></tr><tr><td>Live projection</td><td>{}</td><td>{}</td></tr><tr><td>Baseline projection</td><td>{}</td><td>{}</td></tr><tr><td>Season PPR</td><td>{}</td><td>{}</td></tr><tr><td>Average PPR</td><td>{}</td><td>{}</td></tr></tbody></table></div>"#,
                        escape_html(name),
                        escape_html(other_name),
                        fmt_num(actual_pts, 1),
                        fmt_num(o_act, 1),
                        fmt_num(live_est.value, 1),
                        fmt_num(o_act.or(o_base), 1),
                        fmt_num(baseline_pts, 1),
                        fmt_num(o_base, 1),
                        fmt_num(season_pts, 1),
                        fmt_num(o_season, 1),
                        fmt_num(avg_pts, 1),
                        fmt_num(o_avg, 1),
                    )
                }
                _ => r#"<div class="player-card-empty"><h4>Choose a comparison</h4><p>Compare sourced current points and season performance.</p></div>"#.to_string(),
            };

            format!(
                r#"<label class="player-compare-select">Compare with<select id="player-compare">{opts}</select></label><div id="player-comparison">{cmp_body}</div>{sources_html}"#
            )
        }
        PlayerCardTab::Discussion => {
            if is_sample || league_id.is_none() {
                r#"<div class="player-card-empty"><h4>League discussion</h4><p>Sign in to a saved league to discuss this player. Your sample watchlist remains available.</p></div>"#.to_string()
            } else {
                r#"<div id="player-comments" role="status"><span class="pb-shimmer-text">Loading league discussion…</span></div><form id="player-comment-form"><label>Your league comment<textarea name="body" maxlength="1000" required></textarea></label><button class="button" type="submit">Post to league</button></form>"#.to_string()
            }
        }
    };

    if let Some(panel) = dialog.query_selector("#player-tab-panel").ok().flatten() {
        let tab_idx = TABS
            .iter()
            .position(|(t, _)| *t == card_state.active_tab)
            .unwrap_or(0);
        let _ = panel.set_attribute("aria-labelledby", &format!("player-tab-{tab_idx}"));
        panel.set_inner_html(&panel_html);
        hydrate_charts(&panel);
    }

    if card_state.active_tab == PlayerCardTab::Discussion && !is_sample {
        if let Some(lid) = league_id {
            load_league_comments(dialog, lid, player_id);
        }
    }

    sync_watch_button(dialog, state);
}

fn load_league_comments(dialog: &HtmlDialogElement, league_id: &str, player_id: &str) {
    let url = format!(
        "/api/leagues/{}/player-comments?player={}",
        encode_uri(league_id),
        encode_uri(player_id)
    );
    let d_c = dialog.clone();
    spawn_local(async move {
        let res = api_get(&url).await;
        if !d_c.is_connected() {
            return;
        }
        let Some(list) = d_c.query_selector("#player-comments").ok().flatten() else {
            return;
        };
        match res {
            Ok(val) => {
                let rows = val.as_array().cloned().unwrap_or_default();
                if rows.is_empty() {
                    list.set_text_content(Some(
                        "No comments yet. Visible only to members of this league.",
                    ));
                } else {
                    let html: String = rows
                        .iter()
                        .map(|r| {
                            let author = r.get("author").and_then(Value::as_str).unwrap_or("Member");
                            let created = r.get("created").and_then(Value::as_str).unwrap_or("");
                            let body = r.get("body").and_then(Value::as_str).unwrap_or("");
                            format!(
                                r#"<p><strong>{}</strong> / {}<br>{}</p>"#,
                                escape_html(author),
                                escape_html(created),
                                escape_html(body)
                            )
                        })
                        .collect();
                    list.set_inner_html(&html);
                }
            }
            Err(err) => {
                list.set_text_content(Some(&err.message));
            }
        }
    });
}
