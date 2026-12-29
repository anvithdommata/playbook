//! The provider bar inside the assistant drawer.

use serde_json::{json, Value};
use wasm_bindgen_futures::spawn_local;
use web_sys::Element;

use crate::api::{id_of, api_post, by_id};
use crate::saved::util::{each, esc, find, set_text, value_of, when, Json};

use super::providers::*;

thread_local! {
    pub static DRAWER: std::cell::RefCell<Panel> = std::cell::RefCell::new(Panel::new("drawer", draw));
}

const CONNECT: &str = "Connect your AI. ";

pub fn draw() {
    let Some(root) = by_id("assistant-switcher") else { return };
    let (phase, data, note) = DRAWER.with_borrow(|p| (p.phase, p.data.clone(), p.note.clone()));
    paint(&DRAWER, &root, &html(phase, &data, &note));
    if let Some(select) = find(&root, "#asw-provider").filter(|_| data.yes() && !phase.busy()) {
        let key = if uses_cli(&data) { format!("cli:{}", data.s("active.provider")) } else { "none".into() };
        select_value(&select, &key);
    }
    let hosted = phase == Phase::Ready && !uses_cli(&data) && !data.has("localCliEnabled");
    set_text(
        "assistant-intro-setup",
        if hosted {
            "Free local answers work here; using your own Claude, Codex or Antigravity plan isn't available on the hosted site yet."
        } else {
            "Use Claude Code, Codex, or Antigravity on your computer, or manage your AI setup in Account."
        },
    );
    let status = match phase {
        Phase::Loading => "Checking connection…".into(),
        Phase::SignedOut => "Sign in to use the assistant.".into(),
        Phase::Failed if note.error().is_empty() => "Could not reach the assistant server.".into(),
        Phase::Failed => note.error().into(),
        Phase::Idle | Phase::Ready | Phase::Saving | Phase::Refreshing => status_text(&data),
    };
    set_text("assistant-status", &status);
    if phase == Phase::SignedOut {
        set_text("assistant-limits", "Fantasy football only · sign in to ask the assistant");
    } else if data.yes() {
        set_text("assistant-limits", &usage_line(&data));
    }
}

fn html(phase: Phase, data: &Value, note: &Note) -> String {
    match phase {
        Phase::Idle | Phase::Loading => {
            r#"<div class="asw-bar is-loading" role="status"><span class="pb-shimmer-text">Checking AI providers…</span></div>"#.into()
        }
        Phase::SignedOut => {
            r##"<div class="asw-bar is-signed-out"><p class="asw-signed-out-copy">Sign in to connect your AI and use the assistant.</p><a class="button small primary" href="#account" data-nav="account">Sign in</a></div>"##.into()
        }
        Phase::Failed if !data.yes() => {
            let text = if note.error().is_empty() { "Could not load AI providers." } else { note.error() };
            format!(
                r#"<div class="asw-bar is-error"><p class="asw-feedback is-error" role="alert">{}</p><button type="button" class="button small" data-asw-refresh>Retry</button></div>"#,
                esc(text)
            )
        }
        Phase::Ready | Phase::Saving | Phase::Refreshing | Phase::Failed if data.yes() => ready(phase, data, note),
        Phase::Ready | Phase::Saving | Phase::Refreshing | Phase::Failed => String::new(),
    }
}

fn feedback(phase: Phase, note: &Note) -> String {
    let working = |text: &str| format!(r#"<p class="asw-feedback" role="status"><span class="pb-shimmer-text">{text}</span></p>"#);
    match (phase, note) {
        (Phase::Saving, _) => working("Updating AI provider…"),
        (Phase::Refreshing, _) => working("Re-checking local CLIs…"),
        (_, Note::Error(text)) => format!(r#"<p class="asw-feedback is-error" role="alert">{}</p>"#, esc(text)),
        (_, Note::Done(text)) => format!(r#"<p class="asw-feedback is-ok" role="status">{}</p>"#, esc(text)),
        (_, Note::None) => String::new(),
    }
}

fn ready(phase: Phase, data: &Value, note: &Note) -> String {
    let clis = clis(data);
    let local = data.has("localCliEnabled");
    let busy = when(phase.busy(), "disabled");
    let hints: String = clis
        .iter()
        .filter(|cli| !cli.has("usable"))
        .map(|cli| {
            let (label, dot) = cli_status(cli);
            format!(
                r#"<span class="asw-hint-item"><span class="am-dot {dot}" aria-hidden="true"></span><strong>{}</strong> <span>{label}</span> · <code>{}</code></span>"#,
                cli.e("label"),
                esc(&cli_hint(cli))
            )
        })
        .collect();
    let hints = when(!hints.is_empty(), format!(r#"<div class="asw-hints">{hints}</div>"#));
    let refresh = |label: &str| {
        let label = if phase == Phase::Refreshing { "Checking…" } else { label };
        when(
            local,
            format!(r#"<button type="button" class="button small asw-refresh" data-asw-refresh aria-label="Re-check CLI providers" {busy}>{label}</button>"#),
        )
    };
    let head = |dot: &str, text: &str, refresh: String| {
        format!(
            r#"<div class="asw-head">
    <div class="asw-head-left">
     <span class="asw-eyebrow">AI Provider</span>
     <span class="asw-pill"><span class="am-dot {dot}" aria-hidden="true"></span><span>{}</span></span>
    </div>
    {refresh}
   </div>"#,
            esc(text)
        )
    };
    let feedback = feedback(phase, note);
    let connect = format!("{CONNECT}{}", if local { CONNECT_LOCAL } else { CONNECT_HOSTED });

    if !uses_cli(data) && !any_usable(data) {
        let copy = if data.has("devices") {
            "Open Account and connect the computer where you signed in to your CLI."
        } else {
            &connect
        };
        return format!(
            r#"<section class="asw-bar is-connect" aria-label="Connect your AI" data-asw-connect="{}">
   {}
   <p class="asw-connect-copy">{copy}</p>
   {}
   {hints}{feedback}
  </section>"#,
            if local { "local" } else { "hosted" },
            head("is-mut", "No AI connected", refresh("↻ Re-check")),
            when(
                local,
                r##"<div class="asw-connect-actions"><a class="button small" href="#account" data-nav="account">Open Account</a></div>"##
            )
        );
    }

    let selected = active_cli(data);
    let (pill, dot) = match selected {
        Some(cli) => {
            let (label, dot) = cli_status(cli);
            (format!("{label}{}", when(cli.has("version"), format!(" · v{}", cli.s("version")))), dot)
        }
        None => ("Choose a provider".into(), "is-mut"),
    };
    let provider = data.s("active.provider");
    let options = each(clis, |cli| {
        let chosen = uses_cli(data) && cli.s("id") == provider;
        let usable = cli.has("usable");
        format!(
            r#"<option value="cli:{}" {} {}>{}{}</option>"#,
            cli.e("id"),
            when(chosen, "selected"),
            when(!usable && !chosen, "disabled"),
            cli.e("label"),
            when(!usable, format!(" — {}", cli_status(cli).0))
        )
    });
    let none = when(!uses_cli(data), r#"<option value="none" selected disabled>Choose a provider</option>"#);
    let usable = selected.is_some_and(|cli| cli.has("usable"));
    let locked = when(phase.busy() || !usable, "disabled");
    let models = selected.map_or_else(
        || r#"<option value="" selected>No AI connected</option>"#.into(),
        |cli| model_options(cli, &active_model(data, Some(cli))),
    );
    let listed: Vec<String> =
        selected.map(|cli| cli.at("efforts").list().iter().map(Json::text).collect()).unwrap_or_default();
    let show_effort = !listed.is_empty();
    let effort = Some(data.s("active.effort")).filter(|e| !e.is_empty()).or_else(|| listed.first().cloned());
    let shown = if show_effort { listed } else { vec!["low".into()] };
    let banner = when(
        !uses_cli(data),
        format!(
            r#"<p class="asw-connect-copy">{connect}{}</p>"#,
            when(local, r##" <a href="#account" data-nav="account">Account</a>"##)
        ),
    );
    format!(
        r#"<section class="asw-bar" aria-label="AI provider switcher">
  {}
  {banner}
  <div class="asw-grid">
   <label class="asw-field is-wide"><span>Provider</span><select id="asw-provider" data-asw-provider {busy}>{none}{options}</select></label>
   <label class="asw-field{}"><span>Model</span><select id="asw-model" data-asw-model {locked}>{models}</select></label>
   <label class="asw-field" {}><span>Effort</span><select id="asw-effort" data-asw-effort {}>{}</select></label>
  </div>
  {hints}{feedback}
 </section>"#,
        head(dot, &pill, refresh("↻ Refresh")),
        when(!show_effort, " is-wide"),
        when(!show_effort, "hidden"),
        when(phase.busy() || !show_effort || !usable, "disabled"),
        effort_options(&shown, effort.as_deref().unwrap_or("low"))
    )
}

pub fn on_change(target: &Element) {
    let data = DRAWER.with_borrow(|p| p.data.clone());
    let value = value_of(target);
    let effort = data.s("active.effort");
    match id_of(target).as_str() {
        "asw-provider" => {
            let Some(id) = value.strip_prefix("cli:") else { return };
            let cli = clis(&data).iter().find(|c| c.s("id") == id).cloned().unwrap_or_default();
            let is_active = uses_cli(&data) && data.s("active.provider") == id;
            let model = if is_active { active_model(&data, Some(&cli)) } else { cli.s("models.0.id") };
            let efforts = efforts(&cli);
            let effort = if efforts.contains(&effort) { effort } else { efforts[0].clone() };
            choose(&data, id, &model, &effort);
        }
        "asw-model" if uses_cli(&data) => {
            choose(&data, &data.s("active.provider"), &value, if effort.is_empty() { "low" } else { &effort });
        }
        "asw-effort" if uses_cli(&data) => {
            choose(&data, &data.s("active.provider"), &data.s("active.model"), &value);
        }
        _ => {}
    }
}

fn choose(data: &Value, provider: &str, model: &str, effort: &str) {
    if DRAWER.with_borrow(Panel::saving) {
        return;
    }
    let reason = unavailable_reason(data, provider);
    if !reason.is_empty() {
        return show_error(&DRAWER, reason);
    }
    let body = json!({"mode": "cli", "provider": provider, "model": model, "effort": effort});
    let request = async move { api_post("/assistant/providers/select", &body).await };
    change(&DRAWER, Event::Save, "Provider updated.".into(), request, || {});
}

pub fn refresh() {
    let (failed_empty, saving) = DRAWER.with_borrow(|p| (p.phase == Phase::Failed && !p.data.yes(), p.saving()));
    if saving {
        return;
    }
    if failed_empty {
        return spawn_local(async { let _ = load(&DRAWER, None).await; });
    }
    let request = async { api_post("/assistant/providers/refresh", &json!({})).await };
    change(&DRAWER, Event::Refresh, "CLI providers re-checked.".into(), request, || {});
}
