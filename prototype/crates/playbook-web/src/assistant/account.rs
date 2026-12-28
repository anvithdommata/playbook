//! "Your AI model" on the Account page: local CLIs and paired computers.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

use serde_json::{json, Value};
use wasm_bindgen_futures::spawn_local;
use web_sys::Element;

use crate::api::{api_post, by_id, now_ms, window};
use crate::saved::util::{
    closest, data, date_time, date_time_with, each, esc, find, focus, hash, millis, value_of, when, Json, Timer,
};

use super::providers::*;

const PANEL: &str = "assistant-model-panel";
const PAIRING_MS: f64 = 300_000.0;

#[derive(Clone, Default)]
struct Draft {
    model: String,
    effort: String,
}

/// A code waiting to be typed into the helper on another computer.
struct Pairing {
    code: String,
    expires: Value,
    /// Computers paired before the code was made; a new one means it was used.
    known: HashSet<String>,
    _expiry: Option<Timer>,
}

thread_local! {
    pub static ACCOUNT: RefCell<Panel> = RefCell::new(Panel::new("account", draw));
    /// Model and effort picked for each CLI but not yet saved.
    static DRAFTS: RefCell<HashMap<String, Draft>> = RefCell::new(HashMap::new());
    static PAIRING: RefCell<Option<Pairing>> = const { RefCell::new(None) };
}

pub fn showing() -> bool {
    by_id(PANEL).is_some()
}

pub fn reset() { DRAFTS.take(); forget_pairing(); }

pub fn forget_pairing() {
    PAIRING.take();
}

pub fn reload(signed_in: Option<bool>) {
    spawn_local(async move { let _ = load(&ACCOUNT, signed_in).await; });
}

/// Adds the panel once the account page has content.
pub fn mount() {
    let Some(host) = by_id("platform-page").filter(|_| hash() == "account" && !showing()) else { return };
    if host.child_element_count() == 0 || find(&host, ".pb-shimmer-text").is_some() {
        return;
    }
    let html = format!(r#"<section class="panel" id="{PANEL}" aria-live="polite"></section>"#);
    let _ = host.insert_adjacent_html("beforeend", &html);
    draw();
    reload(None);
}

fn draw() {
    let Some(root) = by_id(PANEL) else { return };
    let (phase, data, note) = ACCOUNT.with_borrow(|p| (p.phase, p.data.clone(), p.note.clone()));
    if phase == Phase::SignedOut {
        forget_pairing();
    }
    keep_drafts(&data, phase);
    paint(&ACCOUNT, &root, &html(phase, &data, &note));
}

/// The active CLI shows its saved choice; the others keep a draft while it is still offered.
fn keep_drafts(data: &Value, phase: Phase) {
    if phase != Phase::Ready || !matches!(ACCOUNT.with_borrow(|p| p.note.clone()), Note::None | Note::Done(_)) {
        return;
    }
    DRAFTS.with_borrow_mut(|drafts| {
        for cli in data.at("cliProviders").list() {
            let efforts = efforts(cli);
            let id = cli.s("id");
            let is_active = uses_cli(data) && data.s("active.provider") == id;
            let draft = drafts.entry(id).or_default();
            let seen = !draft.effort.is_empty();
            let offered = cli.at("models").list().iter().any(|m| m.s("id") == draft.model);
            if !seen || !offered {
                draft.model = cli.s("models.0.id");
            }
            if !efforts.contains(&draft.effort) {
                draft.effort.clone_from(&efforts[0]);
            }
            if is_active && !seen {
                *draft = saved_choice(data, cli);
            }
        }
    });
}

fn saved_choice(data: &Value, cli: &Value) -> Draft {
    let effort = data.s("active.effort");
    Draft {
        model: active_model(data, Some(cli)),
        effort: if effort.is_empty() { efforts(cli)[0].clone() } else { effort },
    }
}

fn html(phase: Phase, data: &Value, note: &Note) -> String {
    let head = |badge: &str| {
        format!(r#"<div class="am-head"><div><span class="eyebrow">Assistant</span><h2>Your AI model</h2></div>{badge}</div>"#)
    };
    match phase {
        Phase::Idle | Phase::Loading => {
            head("") + r#"<div class="am-loading" role="status"><span class="pb-shimmer-text">Loading AI providers…</span></div>"#
        }
        Phase::SignedOut => {
            head("") + r#"<p class="source-note">Sign in to connect Claude Code, Codex or Antigravity and manage your assistant settings.</p>"#
        }
        Phase::Ready | Phase::Saving | Phase::Refreshing if data.yes() => {
            head(&active_badge(data)) + &feedback(phase, note) + &computers(data, phase.busy()) + &cli_section(phase, data)
        }
        Phase::Failed | Phase::Ready | Phase::Saving | Phase::Refreshing => {
            let text = if note.error().is_empty() {
                r#"<p class="source-note">Model settings are unavailable right now.</p>"#.into()
            } else {
                format!(r#"<p class="am-note is-error" role="alert">{}</p>"#, esc(note.error()))
            };
            head("") + &text + r#"<button type="button" class="button small" data-am-reload>Retry</button>"#
        }
    }
}

fn active_badge(data: &Value) -> String {
    let (dot, text) = if uses_cli(data) {
        let cli = active_cli(data);
        let effort = data.s("active.effort");
        let label = cli.map(|c| c.s("label")).unwrap_or_else(|| data.s("active.provider"));
        (
            cli.map_or("is-mut", |c| cli_status(c).1),
            format!(
                "Active: {} · {}{}",
                if label.is_empty() { "Local CLI" } else { &label },
                model_name(cli, &active_model(data, cli)),
                when(!effort.is_empty(), format!(" · {} effort", effort_label(&effort)))
            ),
        )
    } else {
        ("is-mut", if any_usable(data) { "Choose a provider" } else { "No AI connected" }.into())
    };
    format!(r#"<span class="am-active-pill"><span class="am-dot {dot}" aria-hidden="true"></span><span>{}</span></span>"#, esc(&text))
}

fn feedback(phase: Phase, note: &Note) -> String {
    let working = |text: &str| format!(r#"<p class="am-note" role="status"><span class="pb-shimmer-text">{text}</span></p>"#);
    match (phase, note) {
        (Phase::Refreshing, _) => working("Re-checking local CLIs…"),
        (Phase::Saving, _) => working("Saving model preference…"),
        (_, Note::Error(text)) => format!(r#"<p class="am-note is-error" role="alert">{}</p>"#, esc(text)),
        (_, Note::Done(text)) if !text.is_empty() => {
            format!(r#"<p class="am-note is-ok" role="status">{}</p>"#, esc(text))
        }
        (_, Note::Done(_) | Note::None) => String::new(),
    }
}

fn computers(data: &Value, busy: bool) -> String {
    if !data.at("devices").is_array() {
        return String::new();
    }
    let devices = data.at("devices").list();
    let busy = when(busy, "disabled");
    let code = PAIRING.with_borrow(|pairing| {
        let waiting = pairing.as_ref().filter(|p| {
            millis(&p.expires).is_some_and(|at| at > now_ms()) && devices.iter().all(|d| p.known.contains(&d.s("id")))
        });
        waiting.map(|p| {
            let origin = window().and_then(|w| w.location().origin().ok()).unwrap_or_default();
            let time = date_time_with(&p.expires, &json!({"hour": "numeric", "minute": "2-digit", "second": "2-digit"}));
            format!(
                r#"<div class="am-cli-card" role="status" style="overflow-wrap:anywhere">
   <p>In the Playbook prototype folder, run</p>
   <code>node helper/playbook-helper.mjs {}</code>
   <p>Enter <strong>{}</strong> when prompted. This code expires at {}. Keep it private.</p>
  </div>"#,
                esc(&origin),
                esc(&p.code),
                esc(&time)
            )
        })
    });
    let rows = each(devices, |d| {
        let short: String = d.s("id").chars().take(6).collect();
        format!(
            r#"<div class="am-device-row">
   <div><strong>Computer {0}</strong><p class="am-cli-detail">{1} &middot; Paired {2}</p></div>
   <button type="button" class="button small" data-am-remove="{3}" aria-label="Remove computer {0}" {busy}>Remove</button>
  </div>"#,
            esc(&short),
            if d.has("connected") { "Connected" } else { "Disconnected" },
            esc(&date_time(d.at("created"))),
            d.e("id")
        )
    });
    format!(
        r#"<section class="am-section" aria-label="Your computers">
  <div class="am-section-head"><div><h3>Your computers</h3><p class="am-lede">Keep the helper running on your own computer. Re-check CLIs after connecting.</p></div>
   <button type="button" class="button small" id="am-pair" {busy}>Connect a computer</button></div>
  <div class="am-cli-list">
  {}
  {rows}
  </div>
 </section>"#,
        code.unwrap_or_default()
    )
}

fn cli_section(phase: Phase, data: &Value) -> String {
    let refresh = format!(
        r#"<button type="button" class="button small" data-am-refresh {}>{}</button>"#,
        when(phase.busy(), "disabled"),
        if phase == Phase::Refreshing { "Checking…" } else { "Re-check CLIs" }
    );
    let connect = |mode: &str, text: &str, button: &str| {
        format!(
            r#"<section class="am-section am-connect-card" aria-label="Connect your AI" data-am-connect="{mode}">
    <div class="am-section-head">
     <div><h3>Connect your AI</h3><p class="am-lede">{text}</p></div>
     {button}
    </div>
   </section>"#
        )
    };
    let unconnected = !uses_cli(data) && !data.at("devices").is_array();
    if !data.has("localCliEnabled") {
        return when(unconnected, connect("hosted", CONNECT_HOSTED, ""));
    }
    let (first, second) = if unconnected && !any_usable(data) {
        (connect("local", CONNECT_LOCAL, &refresh), String::new())
    } else {
        (String::new(), refresh)
    };
    let cards = each(clis(data), |cli| cli_card(phase, data, cli));
    format!(
        r#"{first}<section class="am-section" aria-label="Local CLI providers">
   <div class="am-section-head">
    <div><h3>Local CLI providers</h3><p class="am-lede">Use the Claude, Codex or Antigravity plan signed in on this computer.</p></div>
    {second}
   </div>
   <div class="am-cli-list">{}</div>
  </section>"#,
        if cards.is_empty() {
            r#"<p class="source-note">No local CLI providers reported by this server.</p>"#.into()
        } else {
            cards
        }
    )
}

fn cli_card(phase: Phase, data: &Value, cli: &Value) -> String {
    let (label, dot) = cli_status(cli);
    let (id, hint, usable) = (cli.s("id"), esc(&cli_hint(cli)), cli.has("usable"));
    let is_active = uses_cli(data) && data.s("active.provider") == id;
    let efforts = efforts(cli);
    let saved = saved_choice(data, cli);
    let draft = DRAFTS.with_borrow(|drafts| drafts.get(&id).cloned()).unwrap_or_else(|| {
        if is_active { saved.clone() } else { Draft { model: cli.s("models.0.id"), effort: efforts[0].clone() } }
    });
    let in_use = is_active && data.s("active.model") == draft.model && saved.effort == draft.effort;
    let locked = when(phase.busy() || !usable, "disabled");
    let detail = if !usable {
        format!(r#"<p class="am-cli-hint" role="note"><span class="am-dot {dot}" aria-hidden="true"></span><code>{hint}</code></p>"#)
    } else {
        when(!hint.is_empty(), format!(r#"<p class="am-cli-detail">{hint}</p>"#))
    };
    let id = esc(&id);
    format!(
        r#"<article class="am-cli-card{}{}" data-am-cli-card="{id}">
    <div class="am-cli-top">
     <div class="am-cli-title">
      <strong>{}</strong>
      {}
     </div>
     <span class="am-status-badge"><span class="am-dot {dot}" aria-hidden="true"></span><span>{label}</span></span>
    </div>
    {detail}
    <div class="am-cli-controls">
     <label><span>Model</span><select data-am-cli-model="{id}" {locked}>{}</select></label>
     <label><span>Effort</span><select data-am-cli-effort="{id}" {locked}>{}</select></label>
     <button type="button" class="button small am-cli-use{}" data-am-cli-use="{id}" aria-pressed="{in_use}" {}>{}</button>
    </div>
   </article>"#,
        when(is_active, " is-active"),
        when(!usable, " is-unusable"),
        cli.e("label"),
        when(cli.has("version"), format!(r#"<span class="am-cli-ver">v{}</span>"#, cli.e("version"))),
        model_options(cli, &draft.model),
        effort_options(&efforts, &draft.effort),
        when(is_active, " primary"),
        when(phase.busy() || !usable || in_use, "disabled"),
        if in_use {
            "Active"
        } else if is_active {
            "Update"
        } else {
            "Use"
        }
    )
}

// --- Input ----------------------------------------------------------------

pub fn on_change(target: &Element) {
    if closest(target, &format!("#{PANEL}")).is_none() {
        return;
    }
    let edit = |id: String, change: &dyn Fn(&mut Draft)| {
        DRAFTS.with_borrow_mut(|drafts| change(drafts.entry(id).or_default()));
        draw();
    };
    if let Some(id) = target.get_attribute("data-am-cli-model") {
        edit(id, &|draft| draft.model = value_of(target));
    } else if let Some(id) = target.get_attribute("data-am-cli-effort") {
        edit(id, &|draft| draft.effort = value_of(target));
    }
}

pub fn on_click(target: &Element) {
    if closest(target, &format!("#{PANEL}")).is_none() {
        return;
    }
    if closest(target, "#am-pair").is_some() {
        change(&ACCOUNT, Event::Save, String::new(), pair(), || {});
    } else if let Some(button) = closest(target, "[data-am-remove]") {
        let body = json!({"id": data(&button, "am-remove")});
        let request = async move { api_post("/assistant/helper/remove", &body).await };
        change(&ACCOUNT, Event::Save, "Computer removed.".into(), request, || {
            if let Some(pair) = by_id("am-pair") {
                focus(&pair);
            }
        });
    } else if let Some(button) = closest(target, "[data-am-cli-use]") {
        choose(&button);
    } else if closest(target, "[data-am-refresh]").is_some() {
        let request = async { api_post("/assistant/providers/refresh", &json!({})).await };
        change(&ACCOUNT, Event::Refresh, "CLI provider status refreshed.".into(), request, || {});
    } else if closest(target, "[data-am-reload]").is_some() {
        reload(None);
    }
}

async fn pair() -> Result<Value, crate::api::ApiError> {
    let user = auth_epoch();
    let reply = api_post("/assistant/helper/code", &json!({})).await?;
    if auth_epoch() == user && showing() {
        let known = ACCOUNT.with_borrow(|p| p.data.at("devices").list().iter().map(|d| d.s("id")).collect());
        let expiry = Timer::once(PAIRING_MS, || {
            forget_pairing();
            draw();
        });
        PAIRING.set(Some(Pairing { code: reply.s("code"), expires: reply.at("expires").clone(), known, _expiry: expiry }));
    }
    Ok(Value::Null)
}

fn choose(button: &Element) {
    let id = data(button, "am-cli-use");
    let providers = ACCOUNT.with_borrow(|p| p.data.clone());
    let reason = unavailable_reason(&providers, &id);
    if !reason.is_empty() {
        return show_error(&ACCOUNT, reason);
    }
    let Some(cli) = clis(&providers).iter().find(|c| c.s("id") == id) else { return };
    let Some(card) = closest(button, "[data-am-cli-card]") else { return };
    let picked = |selector: &str| find(&card, selector).map(|el| value_of(&el)).unwrap_or_default();
    let body = json!({
        "mode": "cli",
        "provider": id,
        "model": picked("[data-am-cli-model]"),
        "effort": picked("[data-am-cli-effort]"),
    });
    let done = format!("Switched assistant to {}.", cli.s("label"));
    change(&ACCOUNT, Event::Save, done, async move { api_post("/assistant/providers/select", &body).await }, || {});
}
