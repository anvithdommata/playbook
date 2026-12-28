//! The platform owner's page: diagnostics, model drafts, sandboxes and the audit trail.

use std::collections::BTreeMap;

use serde_json::Value;

use crate::api::{api_get, ApiError};

use super::util::*;

fn time(v: &Value) -> String {
    match (v.yes(), millis(v)) {
        (false, _) => "Not recorded".into(),
        (true, Some(_)) => esc(&date_time(v)),
        (true, None) => esc(&v.text()),
    }
}

/// Escaped text, or `other` when the value is missing.
fn or(v: &Value, other: &str) -> String {
    if v.is_null() { other.into() } else { esc(&v.text()) }
}

fn yes_no(v: &Value) -> String {
    if v.yes() { "Yes" } else { "No" }.into()
}

fn card(panel: &str, title: &str, badge: &str, rows: &[(&str, String)], note: &str) -> String {
    let rows = each(rows, |(label, value)| format!("<div><dt>{label}</dt><dd>{value}</dd></div>"));
    format!(
        r#"<article class="admin-diag-card" data-admin-panel="{panel}"><div class="admin-diag-head"><h3>{title}</h3><span class="op-badge">{badge}</span></div><dl class="admin-diag-list">{rows}</dl>{note}</article>"#
    )
}

fn unavailable(panel: &str, title: &str, e: &ApiError, code: &str, note: &str) -> String {
    let code = when(
        !code.is_empty(),
        format!(
            r#"<p class="admin-diag-code"><code>{}</code>{}</p>"#,
            esc(code),
            when(e.status != 0, format!(" · HTTP {}", e.status))
        ),
    );
    format!(
        r#"<article class="admin-diag-card is-unavailable" data-admin-panel="{panel}"><div class="admin-diag-head"><h3>{title}</h3><span class="op-badge">Unavailable</span></div><p class="admin-diag-error" role="alert">{}</p>{code}{note}</article>"#,
        esc(&e.message)
    )
}

fn live_card(live: &Result<Value, ApiError>) -> String {
    match live {
        Err(e) => unavailable("live-status", "Live status", e, &e.code, ""),
        Ok(d) => card(
            "live-status",
            "Live status",
            &if d.has("status") { d.e("status") } else { "unverified".into() },
            &[
                ("Primary fresh", yes_no(d.at("primaryFresh"))),
                ("Complete", yes_no(d.at("complete"))),
                ("Heartbeat", time(d.at("heartbeatAt"))),
                ("Last collected", time(d.at("collectedAt"))),
            ],
            "",
        ),
    }
}

/// The three most common reasons players are not ready, first seen first on a tie.
fn top_blockers(players: &[Value]) -> String {
    let mut counts: BTreeMap<String, (usize, usize)> = BTreeMap::new();
    for blocker in players.iter().flat_map(|p| p.at("blockers").list()) {
        let seen = counts.len();
        counts.entry(blocker.text()).or_insert((0, seen)).0 += 1;
    }
    let mut counts: Vec<_> = counts.into_iter().collect();
    counts.sort_by_key(|(_, (count, seen))| (std::cmp::Reverse(*count), *seen));
    let top: Vec<String> = counts.iter().take(3).map(|(name, (count, _))| format!("{name} ({count})")).collect();
    if top.is_empty() { "None".into() } else { esc(&top.join(", ")) }
}

fn readiness_card(readiness: &Result<Value, ApiError>) -> String {
    match readiness {
        Err(e) => {
            let ctx = &e.body;
            let slate = when(ctx.has("season") && ctx.has("week"), format!(
                r#"<p class="source-note">Season {} ? Week {}{}</p>"#,ctx.e("season"),ctx.e("week"),
                when(ctx.has("cutoff"),format!(" ? cutoff {}",time(ctx.at("cutoff"))))));
            let code = if e.code.is_empty() { "UNAVAILABLE" } else { &e.code };
            unavailable("model-readiness", "Model readiness", e, code, &slate)
        }
        Ok(d) => {
            let players = d.at("players").list();
            card(
                "model-readiness",
                "Model readiness",
                "Snapshot",
                &[
                    ("Slate", format!("{} · Week {}", or(d.at("season"), "—"), or(d.at("week"), "—"))),
                    ("Catalog rows", or(d.at("summary.catalogRows"), &players.len().to_string())),
                    ("Model ready", players.iter().filter(|p| p.has("modelReady")).count().to_string()),
                    ("Cutoff", time(d.at("cutoff"))),
                    ("Top blockers", top_blockers(players)),
                ],
                "",
            )
        }
    }
}

fn inputs_card(inputs: &Result<Value, ApiError>) -> String {
    match inputs {
        Err(e) => unavailable("prediction-inputs", "Prediction inputs", e, &e.code, ""),
        Ok(d) => card(
            "prediction-inputs",
            "Prediction inputs",
            &if d.has("scoring") { d.e("scoring") } else { "sleeper:pts_ppr".into() },
            &[
                (
                    "Slate",
                    format!(
                        "{} · Week {} · {}",
                        or(d.at("season"), "—"),
                        or(d.at("week"), "—"),
                        if d.has("seasonType") { d.e("seasonType") } else { "REG".into() }
                    ),
                ),
                ("Catalog rows", or(d.at("summary.catalogRows"), "0")),
                ("Reference ready", or(d.at("summary.referenceReady"), "0")),
                ("Model ready", or(d.at("summary.modelReady"), "0")),
                ("As of", time(d.at("asOf"))),
            ],
            &when(d.has("catalogScope"), format!(r#"<p class="source-note">{}</p>"#, d.e("catalogScope"))),
        ),
    }
}

/// Everything below the page heading.
pub async fn page() -> Result<String, ApiError> {
    let get = |path: &'static str| spawn(api_get(path));
    let overview = get("/admin/overview");
    let live = get("/admin/live-status");
    let readiness = get("/admin/model-readiness");
    let inputs = get("/admin/prediction-inputs");
    let data = overview.await?;
    let cards = live_card(&live.await) + &readiness_card(&readiness.await) + &inputs_card(&inputs.await);
    let audit = each(data.at("audit").list(), |a| {
        format!(
            "<p><code>{}</code> · {}<br><small>{}</small></p>",
            a.e("action"),
            esc(&date_time(a.at("created"))),
            a.e("detail")
        )
    });
    Ok(format!(
        r#"<div class="stats-grid"><div class="stat-card">Accounts<strong class="stat-value">{}</strong></div><div class="stat-card">Leagues<strong class="stat-value">{}</strong></div></div><section class="platform-card" aria-label="System diagnostics"><h2>Diagnostics</h2><div class="admin-diagnostics-grid">{cards}</div></section><div class="platform-columns"><form data-platform-form="model-config" class="platform-card"><h2>Stage a model change</h2>{}<label>Change notes<textarea name="notes" maxlength="2000" required></textarea></label><p>Saves a versioned draft with an audit entry. Does not train, replace, or publish the NFL model.</p><button class="button primary">Save configuration draft</button></form><form data-platform-form="simulate" class="platform-card"><h2>Create sandbox league</h2>{}<p>Creates an isolated sandbox league record. Bot participants, season simulation and load generation are separate milestones.</p><button class="button">Create sandbox</button></form></div><form data-platform-form="catalog-import" class="platform-card"><h2>Import authorized player catalog</h2><p>Append QB/RB/WR/TE players using JSON with provider, version, asOf and players (id, name, position, team). Keep canonical IDs stable. Imported catalog data is not a projection or a verified live feed.</p><label>Catalog JSON<textarea name="batch" required></textarea></label><button class="button">Import catalog</button></form><section class="platform-card"><h2>Audit trail</h2>{}</section>"#,
        data.e("users"),
        data.e("leagues"),
        field("Version", "version", "text", r#"maxlength="60""#),
        field("Teams", "teams", "number", r#"value="12" min="2" max="12""#),
        if audit.is_empty() { "<p>No changes recorded.</p>".into() } else { audit }
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn blockers_are_ranked_by_count() {
        let players = [json!({"blockers": ["z", "a"]}), json!({"blockers": ["a", "b", "c"]})];
        assert_eq!(top_blockers(&players), "a (2), z (1), b (1)");
        assert_eq!(top_blockers(&[]), "None");
    }
}
