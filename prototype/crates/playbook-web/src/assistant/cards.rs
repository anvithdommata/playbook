//! Pieces of an answer: decision previews, charts and "Confirm this change?" cards.
//! Confirming sends the exact request the server prepared, from the user's own session,
//! and only to the three league endpoints below.

use std::cell::RefCell;
use std::collections::HashMap;

use playbook_core::state_machines::{ActionProposalEvent, ActionProposalState};
use serde_json::{json, Value};
use wasm_bindgen_futures::spawn_local;
use web_sys::Element;

use crate::api::{api_post, dispatch_custom_event, now_ms};
use crate::saved::util::{closest, data, each, esc, grouped, millis, when, Json};

struct Card {
    action: Value,
    state: ActionProposalState,
    error: String,
}

thread_local! {
    static CARDS: RefCell<HashMap<String, Card>> = RefCell::new(HashMap::new());
}

/// Moves a card on. False when it does not exist or the move is not allowed.
fn step(id: &str, event: ActionProposalEvent) -> bool {
    CARDS.with_borrow_mut(|cards| {
        let Some(card) = cards.get_mut(id) else { return false };
        let next = card.state.transition(event);
        card.state = next.as_ref().copied().unwrap_or(card.state);
        next.is_ok()
    })
}

fn is_allowed(path: &str) -> bool {
    let Some((league, action)) = path.strip_prefix("/leagues/").and_then(|rest| rest.split_once('/')) else {
        return false;
    };
    (1..=80).contains(&league.len())
        && league.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && matches!(action, "lineup" | "claims" | "trades")
}

fn has_expired(action: &Value) -> bool {
    millis(action.at("expiresAt")).is_some_and(|at| at < now_ms())
}

pub fn actions(actions: &Value) -> String {
    let actions = actions.list();
    when(!actions.is_empty(), format!(r#"<div class="assistant-actions">{}</div>"#, each(actions, action_card)))
}

fn action_card(a: &Value) -> String {
    let id = a.s("id");
    CARDS.with_borrow_mut(|cards| {
        cards.entry(id.clone()).or_insert_with(|| Card {
            action: a.clone(),
            state: ActionProposalState::Pending,
            error: String::new(),
        });
    });
    if has_expired(a) {
        step(&id, ActionProposalEvent::Expire);
    }
    let (state, error) = CARDS.with_borrow(|cards| (cards[&id].state, cards[&id].error.clone()));
    let kind = a.s("kind");
    let (name, foot) = match state {
        ActionProposalState::Pending => ("pending", buttons(a, "Confirm", false)),
        ActionProposalState::Saving => ("saving", buttons(a, "Saving…", true)),
        ActionProposalState::Failed => (
            "failed",
            format!(r#"<p class="assistant-action-error" role="alert">{}</p>{}"#, esc(&error), buttons(a, "Try again", false)),
        ),
        ActionProposalState::Done => {
            let text = match kind.as_str() {
                "lineup" => "Lineup saved.",
                "waiver_claim" => "Claim submitted. It settles at the waiver deadline.",
                "trade_offer" => "Offer sent.",
                _ => "Saved.",
            };
            ("done", format!(r#"<p class="assistant-action-result" role="status">✓ {text}</p>"#))
        }
        ActionProposalState::Dismissed => {
            ("dismissed", r#"<p class="assistant-action-result">Dismissed. Nothing was changed.</p>"#.into())
        }
        ActionProposalState::Expired => (
            "expired",
            r#"<p class="assistant-action-result">This suggestion expired. Ask again for a fresh one.</p>"#.into(),
        ),
    };
    let kind = match kind.as_str() {
        "lineup" => "Lineup",
        "waiver_claim" => "Waiver claim",
        "trade_offer" => "Trade offer",
        _ => "Change",
    };
    format!(
        r#"<section class="assistant-action is-{name}" aria-label="{0}"><header><span class="assistant-action-kind">{kind}</span><strong>{0}</strong></header><ul>{1}</ul>{2}{foot}</section>"#,
        a.e("title"),
        each(a.at("lines").list(), |line| format!("<li>{}</li>", esc(&line.text()))),
        when(a.has("note"), format!("<small>{}</small>", a.e("note")))
    )
}

fn buttons(a: &Value, confirm: &str, saving: bool) -> String {
    let id = a.e("id");
    let blocked = saving || !is_allowed(&a.s("request.path"));
    format!(
        r#"<div class="assistant-action-buttons"><span>Confirm this change?</span><button type="button" class="button primary small" data-assistant-confirm="{id}" {}>{confirm}</button><button type="button" class="button small" data-assistant-dismiss="{id}" {}>Dismiss</button></div>"#,
        when(blocked, "disabled"),
        when(saving, "disabled")
    )
}

/// Handles Confirm and Dismiss. `redraw` shows the card's new state.
pub fn on_click(target: &Element, redraw: fn()) {
    if let Some(button) = closest(target, "[data-assistant-confirm]") {
        confirm(data(&button, "assistant-confirm"), redraw);
    } else if let Some(button) = closest(target, "[data-assistant-dismiss]") {
        if step(&data(&button, "assistant-dismiss"), ActionProposalEvent::Dismiss) {
            redraw();
        }
    }
}

pub fn clear() { CARDS.with_borrow_mut(|c| c.clear()); }

fn confirm(id: String, redraw: fn()) {
    let card = CARDS.with_borrow(|cards| cards.get(&id).map(|c| (c.action.clone(), c.state)));
    let Some((action, state)) = card.filter(|(a, _)| is_allowed(&a.s("request.path"))) else { return };
    if has_expired(&action) {
        step(&id, ActionProposalEvent::Expire);
        return redraw();
    }
    let retry = state == ActionProposalState::Failed;
    if !step(&id, if retry { ActionProposalEvent::Retry } else { ActionProposalEvent::Confirm }) {
        return;
    }
    redraw();
    spawn_local(async move {
        let epoch = super::providers::auth_epoch();
        let reply = api_post(&action.s("request.path"), action.at("request.body")).await;
        if epoch != super::providers::auth_epoch() { return; }
        match reply {
            Ok(_) => {
                step(&id, ActionProposalEvent::Succeed);
                dispatch_custom_event("playbook:assistant-change", &json!({"kind": action.at("kind")}));
            }
            Err(e) => {
                let text = e.message.to_lowercase();
                let stale = e.is_conflict() || text.contains("changed") || text.contains("refresh");
                let again = when(stale, " Ask me again for an updated suggestion.");
                CARDS.with_borrow_mut(|cards| {
                    if let Some(card) = cards.get_mut(&id) {
                        card.error = e.message + &again;
                    }
                });
                step(&id, ActionProposalEvent::Fail);
            }
        }
        redraw();
    });
}

pub fn decision(card: &Value) -> String {
    if !card.yes() {
        return String::new();
    }
    let source = card.at("source");
    format!(
        r#"<section class="assistant-decision" aria-label="Fantasy decision"><small>PLAYBOOK / DECISION PREVIEW</small><h3>{}</h3><p>{}</p><div class="decision-metrics">{}</div><ul>{}</ul><p class="decision-source">{} / {} Week {} / {}<br>Issued {}{}</p>{}</section>"#,
        card.e("title"),
        card.e("summary"),
        each(card.at("metrics").list(), |m| {
            format!("<div><small>{}</small><strong>{}</strong></div>", m.e("label"), m.e("value"))
        }),
        each(card.at("reasons").list(), |r| format!("<li>{}</li>", esc(&r.text()))),
        source.e("provider"),
        source.e("season"),
        source.e("week"),
        if source.has("archived") { "archived forecast" } else { "forecast" },
        if source.has("issuedAt") { source.e("issuedAt") } else { "date unavailable".into() },
        when(
            source.at("matchingLeagueWeek") == &json!(false),
            "<br>Forecast does not match the selected league week."
        ),
        when(card.has("followUp"), format!(r#"<span class="decision-followup">Next: {}</span>"#, card.e("followUp")))
    )
}

/// One chart, or a list of them.
pub fn chart(chart: &Value) -> String {
    if chart.is_array() {
        return each(chart.list(), self::chart);
    }
    let kind = match chart.s("type").as_str() {
        "radar" => "radar",
        "line" => "line",
        _ => "bars",
    };
    let (values, series) = if kind == "radar" {
        (chart.at("values"), chart.at("values.series"))
    } else {
        (chart.at("points"), chart.at("points"))
    };
    if series.list().is_empty() {
        return String::new();
    }
    let missing: Vec<String> = chart.at("missing").list().iter().map(Json::text).collect();
    let labels = if chart.has("labels") { chart.at("labels").clone() } else { json!({}) };
    format!(
        r#"<figure class="assistant-chart is-{kind}"><figcaption>{}</figcaption><div class="bklit-slot" data-bklit-chart="{kind}" data-values="{}" data-labels="{}"></div>{}</figure>"#,
        if chart.has("title") { chart.e("title") } else { "Chart".into() },
        esc(&values.to_string()),
        esc(&labels.to_string()),
        when(
            !missing.is_empty(),
            format!("<small>Not charted (value unavailable): {}</small>", esc(&missing.join(", ")))
        )
    )
}

/// Which model answered and what it cost. `active` is the choice when the question was sent.
pub fn meta(result: &Value, active: &Value) -> String {
    let first = |values: [&Value; 2]| values.into_iter().find(|v| v.yes()).map(Json::text);
    if !result.has("provider") && result.at("model").is_null() {
        let mode = Some(result.s("mode").replace('_', " ")).filter(|m| !m.is_empty());
        return format!("Playbook {} · no AI tokens used", mode.unwrap_or_else(|| "fantasy tool".into()));
    }
    let tokens = result.n("usage.inputTokens").unwrap_or(0.0) + result.n("usage.outputTokens").unwrap_or(0.0);
    let model = if result.at("model").is_null() { active.s("model") } else { result.s("model") };
    let effort = first([result.at("effort"), result.at("thinking")]).or_else(|| first([active.at("effort"), &Value::Null]));
    format!(
        "{} · {}{} · local CLI · {} tokens{}",
        first([result.at("provider"), active.at("provider")]).unwrap_or_else(|| "Local CLI".into()),
        if model.is_empty() { "Default model".into() } else { model },
        effort.map(|e| format!(" · {e} effort")).unwrap_or_default(),
        grouped(tokens),
        when(!result.at("source.week").is_null(), format!(" · saved week {} forecasts", result.s("source.week")))
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_three_league_endpoints_can_be_confirmed() {
        for path in ["/leagues/abc-1_2/lineup", "/leagues/a/claims", "/leagues/a/trades"] {
            assert!(is_allowed(path), "{path}");
        }
        for path in ["/leagues/a/resolve", "/leagues//lineup", "/leagues/a/b/lineup", "/leagues/a.b/lineup", "/auth/logout", "/leagues/a/lineup?x"] {
            assert!(!is_allowed(path), "{path}");
        }
    }

    #[test]
    fn a_chart_without_values_is_left_out() {
        assert_eq!(chart(&json!({"type": "bars", "points": []})), "");
        let html = chart(&json!([{"type": "line", "title": "<b>", "points": [{"label": "1", "model": 2}], "missing": ["A"]}]));
        assert!(html.contains("is-line") && html.contains("&lt;b&gt;") && html.contains("unavailable): A"));
    }
}
