//! Account, league and admin pages, and the step that loads any saved-league page.

use std::cell::{Cell, RefCell};

use serde_json::{json, Value};
use wasm_bindgen_futures::spawn_local;
use web_sys::{Element, HtmlFormElement};

use crate::api::{api_get, api_post, by_id, fetch_auth_me, query_selector, switch_dev_preview_role, ApiError, AuthMeResponse};
use crate::shell::{navigate, Route};
use crate::state::{load_selected_league, save_selected_league, SharedState, WorkspaceMode};

use super::engine::{self, show_message, Section};
use super::{account, admin, fantasy, lab_draft, workspace};
use super::util::*;

/// Pages the sample workspace draws itself while it is on.
const SAMPLE_PAGES: [&str; 9] =
    ["overview", "matchup", "standings", "team", "transactions", "leagues", "draft", "commish", "lab"];

#[derive(Clone)]
enum Session {
    SignedOut { email_delivery: bool },
    SignedIn(Value),
    /// Local development only: the role is switched without signing in.
    DevPreview(Value),
}

impl Session {
    fn from_reply(reply: AuthMeResponse) -> Self {
        let user = reply.user.map(|u| json!(u));
        match (reply.dev_preview_auth, user) {
            (true, user) => Self::DevPreview(user.unwrap_or_default()),
            (false, Some(user)) => Self::SignedIn(user),
            (false, None) => Self::SignedOut { email_delivery: reply.email_delivery },
        }
    }

    fn user(&self) -> &Value {
        match self {
            Self::SignedIn(user) | Self::DevPreview(user) => user,
            Self::SignedOut { .. } => &Value::Null,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RoleSwitch {
    Idle,
    Switching,
}

thread_local! {
    static SESSION: RefCell<Session> = const { RefCell::new(Session::SignedOut { email_delivery: false }) };
    static SELECTED: RefCell<String> = const { RefCell::new(String::new()) };
    /// Goes up with every render; an older render stops when it sees a newer one.
    static EPOCH: Cell<u32> = const { Cell::new(0) };
    static ROLE_SWITCH: Cell<RoleSwitch> = const { Cell::new(RoleSwitch::Idle) };
    /// The role button that gets focus back after the page is redrawn.
    static FOCUS_ROLE: RefCell<String> = const { RefCell::new(String::new()) };
    /// Section to scroll to once the next page is ready.
    static SECTION: RefCell<String> = const { RefCell::new(String::new()) };
}

pub fn start() {
    SELECTED.set(load_selected_league().unwrap_or_default());
}

pub fn button(text: &str, action: &str, extra: &str) -> String {
    format!(r#"<button class="button" data-platform="{action}" {extra}>{text}</button>"#)
}

/// `title` and `text` are HTML; escape user text before passing it.
fn heading(title: &str, text: &str) -> String {
    let role = SESSION.with_borrow(|s| s.user().e("role"));
    let role = if role.is_empty() { "VISITOR".into() } else { role };
    format!(r#"<div class="platform-heading"><span>PLAYBOOK / {role}</span><h1>{title}</h1><p>{text}</p></div>"#)
}

fn select_league(id: &str) {
    SELECTED.set(id.to_string());
    save_selected_league(Some(id));
}

fn selected() -> String {
    SELECTED.with_borrow(Clone::clone)
}

fn is_sample(state: &SharedState) -> bool {
    state.borrow().workspace.is_sample()
}

// --- Account --------------------------------------------------------------

fn dev_account(user: &Value) -> String {
    let is_admin = user.s("role") == "ADMIN";
    let email = user.s("email");
    let role = |role: &str, label: &str, on: bool| {
        format!(r#"<button type="button" class="op-role-btn" data-platform-dev-role="{role}" aria-pressed="{on}">{label}</button>"#)
    };
    format!(
        r#"{}<section class="platform-card op-dev-account" data-dev-account><div class="op-dev-account-head"><div><span class="op-role-badge">{}</span><h2>{}</h2><p>Active preview role: <strong>{}</strong></p></div></div><div class="op-dev-switch-block"><span class="op-dev-switch-label">Preview role</span><div class="op-role-switch" role="group" aria-label="Preview role">{}{}</div><p class="op-role-feedback" data-platform-dev-status role="status" aria-live="polite" hidden></p></div><p class="source-note">Local dev preview bypasses email sign-in, password, and authenticator flows for now. Switch views here or from the header account menu to test Admin and User access without reloading.</p><div class="op-dev-account-actions">{}{}</div></section>"#,
        heading("Account", "Local development preview session — switch between Admin and User views without signing in."),
        if is_admin { "ADMIN" } else { "USER" },
        esc(if email.is_empty() { "user@local.playbook" } else { &email }),
        if is_admin { "Admin view" } else { "User view" },
        role("ADMIN", "Admin view", is_admin),
        role("USER", "User view", !is_admin),
        when(is_admin, button("Open ADMIN console", "admin", "")),
        button("Your leagues", "leagues", "")
    )
}

fn account_page(session: &Session) -> String {
    let body = match session {
        Session::DevPreview(user) => return dev_account(user),
        Session::SignedIn(user) => format!(
            r#"<section class="platform-card"><h2>{}</h2><p>Platform role: <strong>{}</strong> · Verified account</p><p>League managers remain USER accounts. ADMIN access is enforced by the server.</p>{}{}{}{}</section>"#,
            user.e("email"),
            user.e("role"),
            button("Sign out", "logout", ""),
            button("Sign out on all devices", "logout-all", ""),
            when(user.s("role") == "ADMIN", button("Open ADMIN console", "admin", "")),
            button("Your leagues", "leagues", "")
        ),
        Session::SignedOut { .. } => {
            let email = field("Email", "email", "email", r#"autocomplete="email""#);
            format!(
                r#"<div class="platform-columns"><form data-platform-form="login" class="platform-card"><h2>Sign in</h2>{email}{}<label>Authenticator code (if enabled)<input name="code" inputmode="numeric" pattern="[0-9]{{6}}" autocomplete="one-time-code"></label><button class="button primary">Sign in</button></form><form data-platform-form="register" class="platform-card"><h2>Create an account</h2>{email}{}<p>After registering, request an email verification code below. When email delivery is unavailable, only local test accounts can be verified with the operator command. No ADMIN role is granted by registration.</p><button class="button primary">Create account</button></form></div>"#,
                field("Password", "password", "password", r#"autocomplete="current-password" minlength="8" maxlength="128""#),
                field("Password · at least 8 characters", "password", "password", r#"autocomplete="new-password" minlength="8" maxlength="128""#)
            )
        }
    };
    heading("Account", "Email accounts, with league permissions separate from platform administration.")
        + &body
        + &banner("Email delivery and authenticator setup aren’t configured on this server yet, so new accounts are verified by the operator. See Account security below.")
}

// --- Leagues --------------------------------------------------------------

async fn leagues_page(page: &str, session: &Session, rows: &[Value], week: Option<u8>) -> Result<String, ApiError> {
    let user = session.user();
    if !user.yes() {
        return Ok(if page == "leagues" {
            account_page(session)
        } else {
            heading(if page == "commish" { "Commish Tools" } else { "Transactions" }, "Account leagues")
                + &banner("Sign in to select an account league. The top dropdown controls sample rosters only.")
                + &button("Sign in", "account", "")
        });
    }
    let (title, text) = match page {
        "commish" => ("Commish Tools", "Manage invitations, waiver deadlines, shared drafts, seasons, and commissioner corrections."),
        "transactions" => ("Transactions", "Roster movement: adds, drops, trades and waiver acquisitions. FAAB claims are one acquisition method; roster and trade tools are below."),
        _ => ("Leagues", "Create or join a saved league, then open roster, trade, chat, draft, and season tools below."),
    };
    let chosen = selected();
    let league = rows.iter().find(|l| l.s("id") == chosen);
    let card = match league {
        Some(league) => {
            let claims = api_get(&format!("/leagues/{chosen}/claims")).await?;
            league_card(league, rows, claims.list(), page == "commish")
        }
        None => "<p>No leagues yet. Create one above.</p>".into(),
    };
    let base = format!(
        r##"{}<a class="pb-setup-cta" href="#setup"><span><strong>Guided setup</strong><small>Create or join a league one step at a time</small></span><span aria-hidden="true">&rarr;</span></a><div class="platform-columns"><form data-platform-form="create-league" class="platform-card"><h2>Create a league</h2>{}{}<button class="button primary">Create league</button></form><form data-platform-form="join-league" class="platform-card"><h2>Join a league</h2>{}<button class="button">Join league</button></form></div><section class="platform-card"><h2>Account league</h2><p>Account leagues are separate from the sample rosters in the top navigation.</p>{card}</section>"##,
        heading(title, text),
        field("League name", "name", "text", r#"maxlength="80" minlength="3""#),
        field("FAAB budget", "faab", "number", r#"value="100" min="0" max="10000""#),
        field("Invite code", "code", "text", "")
    );
    Ok(match league {
        Some(league) => base + &workspace::page(league, user, fantasy::sample_players(), week).await?.unwrap_or_default(),
        None => base,
    })
}

fn league_card(l: &Value, rows: &[Value], claims: &[Value], commish: bool) -> String {
    let players = fantasy::sample_players();
    let faab = l.e("faab");
    let options = each(rows, |r| {
        format!(
            r#"<option value="{}" {}>{}{}</option>"#,
            r.e("id"),
            when(r.at("id") == l.at("id"), "selected"),
            r.e("name"),
            when(r.has("simulation"), " · SANDBOX")
        )
    });
    let claims = each(claims, |c| {
        let id = c.e("id");
        let edit = when(
            c.s("status") == "PENDING",
            format!(
                r#" <button class="button" data-workspace-action="claim-cancel" data-id="{id}">Cancel claim</button> <form data-workspace="claim-edit"><input type="hidden" name="id" value="{id}"><label>New bid<input name="bid" type="number" min="0" max="{faab}" value="{}" required></label><label>Claim priority<input name="priority" type="number" min="0" max="1000" value="{}" required></label><label>Contingent drop ID (optional)<input name="drop_player" value="{}" maxlength="60"></label><button class="button">Update claim</button></form>"#,
                c.e("bid"),
                num_text(c.n("priority").unwrap_or(0.0)),
                c.e("drop_player")
            ),
        );
        let name = players.iter().find(|p| p.at("id") == c.at("player")).map_or_else(|| c.e("player"), |p| p.e("name"));
        format!("<tr><td>{name}</td><td>{}</td><td>{}{edit}</td></tr>", c.e("bid"), c.e("status"))
    });
    let manager = l.has("manager");
    format!(
        r#"<label>League<select id="platform-league">{options}</select></label><p>{} · PPR · FAAB remaining: <strong>{faab}</strong>{}</p><form data-platform-form="claim"><h3>Submit a FAAB claim</h3><label>Sample player<select name="player">{}</select></label>{}<button class="button primary">Submit sealed bid</button></form><p>Other participants’ pending bids are private. Awards respect a 16-player roster limit. Use the season tools below for scheduled deadlines and contingent drops. Current policy is season-long FAAB with no weekly budget reset.</p>{}<h3>Your waiver claims</h3><table><thead><tr><th>Player</th><th>Your bid</th><th>Status</th></tr></thead><tbody>{claims}</tbody></table>"#,
        if manager { "League manager" } else { "Participant" },
        when(manager, format!(" · Invite code: <code>{}</code>", l.e("code"))),
        each(&players, |p| format!(r#"<option value="{}">{}</option>"#, p.e("id"), p.e("name"))),
        field("Your bid", "bid", "number", &format!(r#"min="0" max="{faab}" value="0""#)),
        if manager {
            button("Process pending claims now", "resolve", "")
        } else {
            when(commish, "<p>Only this league’s manager can process claims. Platform ADMIN status does not grant league ownership.</p>")
        }
    )
}

// --- Rendering ------------------------------------------------------------

/// Which saved-league page a hash opens.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Fantasy,
    SavedDraft,
    SavedSettings,
    Lab,
    Leagues,
    PracticeDraft,
    Admin,
    Account,
}

fn kind(page: &str, saved: bool) -> Kind {
    match page {
        "overview" | "team" | "players" | "matchup" | "standings" | "transactions" if saved => Kind::Fantasy,
        "draft" if saved => Kind::SavedDraft,
        "commish" if saved => Kind::SavedSettings,
        "lab" => Kind::Lab,
        "leagues" | "transactions" | "commish" => Kind::Leagues,
        "draft" => Kind::PracticeDraft,
        "admin" => Kind::Admin,
        _ => Kind::Account,
    }
}

pub fn render(state: &SharedState) {
    let state = state.clone();
    spawn_local(async move { load_page(&state, None).await });
}

async fn load_page(state: &SharedState, session: Option<AuthMeResponse>) {
    engine::stop_draft();
    workspace::stop();
    super::football::reset();
    super::fantasy_actions::reset();
    let page = hash();
    let root = by_id("platform-page");
    let epoch = EPOCH.get() + 1;
    EPOCH.set(epoch);
    let current = move || EPOCH.get() == epoch;
    if is_sample(state) && SAMPLE_PAGES.contains(&page.as_str()) {
        return;
    }
    let busy = |on: bool| {
        if let Some(root) = &root {
            let _ = root.set_attribute("aria-busy", if on { "true" } else { "false" });
        }
    };
    busy(true);
    let result = build_page(state, &page, session, &root, current).await;
    if !current() {
        return;
    }
    match (&root, result) {
        (Some(root), Ok(Some(html))) if root.is_connected() => show_page(state, &page, root, &html),
        (_, Ok(_)) => {}
        (Some(root), Err(e)) => {
            root.set_inner_html(&format!(
                "{}{}{}",
                heading(if page == "lab" { "Projections" } else { "Workspace unavailable" }, "This page could not load its data."),
                banner(&e.message),
                button("Try again", "retry", "")
            ));
            emit("gridiron:content");
            set_text("source-footer", "Saved account workspace | data unavailable");
        }
        (None, Err(_)) => {}
    }
    busy(false);
}

/// Loads the session and leagues, then the page. `None` when a newer render took over.
async fn build_page(
    state: &SharedState,
    page: &str,
    session: Option<AuthMeResponse>,
    root: &Option<Element>,
    current: impl Fn() -> bool + Copy + 'static,
) -> Result<Option<String>, ApiError> {
    let reply = match session {
        Some(session) => session,
        None => fetch_auth_me().await?,
    };
    if !current() {
        return Ok(None);
    }
    let session = Session::from_reply(reply);
    let rows = if session.user().yes() { api_get("/leagues").await? } else { json!([]) };
    if !current() {
        return Ok(None);
    }
    SESSION.set(session.clone());
    let rows = rows.list();
    let chosen = selected();
    if !rows.iter().any(|l| l.s("id") == chosen) {
        SELECTED.set(rows.first().map(|l| l.s("id")).unwrap_or_default());
    }
    save_selected_league(Some(&selected()));
    show_chosen_league(state, &session, rows);
    let Some(root) = root.as_ref().filter(|r| r.is_connected()) else { return Ok(None) };

    let league = rows.iter().find(|l| l.s("id") == selected()).cloned().unwrap_or_default();
    let user = session.user().clone();
    let (saved, week) = {
        let s = state.borrow();
        (!s.workspace.is_sample(), s.workspace.active_week())
    };
    let html = match kind(page, saved) {
        Kind::Fantasy if !user.yes() => format!(
            r#"{}<section class="platform-card"><h2>Open your saved league</h2><p>Your roster and league actions are connected to your account. Use Sample demo in the workspace menu for fictional data.</p>{}</section>"#,
            heading("Your fantasy workspace", "Sign in to manage your saved roster, find players and view other teams."),
            button("Sign in / create account", "account", "")
        ),
        Kind::Fantasy if !league.yes() => {
            heading("Choose your league", "Create or join a league to save lineups, claim players and trade.")
                + &button("Open leagues", "leagues", "")
        }
        Kind::Fantasy => match fantasy::load(page, league, user, week, current).await? {
            Some(html) => html,
            None => return Ok(None),
        },
        kind @ (Kind::SavedDraft | Kind::SavedSettings) => {
            let title = if kind == Kind::SavedDraft { "Draft room" } else { "League settings" };
            if !user.yes() {
                heading(title, "Sign in to open your saved league tools.") + &button("Sign in", "account", "")
            } else if !league.yes() {
                heading("No saved league", "Create or join a league first.") + &button("Open leagues", "leagues", "")
            } else {
                let path = format!("/leagues/{}/workspace?week={week}", league.s("id"));
                let (d, catalog) = join(async move { api_get(&path).await }, api_get("/catalog")).await;
                let (d, catalog) = (d?, catalog?);
                if !current() {
                    return Ok(None);
                }
                let players = workspace::with_catalog(fantasy::sample_players(), &catalog);
                let section = if kind == Kind::SavedDraft { Section::Draft } else { Section::All };
                let panel = engine::panel(&league, &user, players, d.at("members").list(), section, d.at("config")).await?;
                heading(title, &format!("{} | Saved league", league.e("name"))) + &panel.unwrap_or_default()
            }
        }
        Kind::Lab if !user.yes() => {
            heading("Projections", "Playbook model and Sleeper projections.")
                + &banner("Sign in to view the saved projection board from the NFL Predictions project.")
                + &button("Sign in / create account", "account", "")
        }
        Kind::Lab => {
            let (intro, body) = lab_draft::projections().await?;
            heading("Projections", &intro) + &body
        }
        Kind::Leagues => leagues_page(page, &session, rows, saved.then_some(week)).await?,
        Kind::PracticeDraft => {
            heading("Draft", "Local six-team snake mock draft · three rounds · 18-player sample pool.")
                + &lab_draft::mock_draft(&fantasy::sample_players())
        }
        Kind::Admin if user.s("role") != "ADMIN" => {
            heading("Admin", "Restricted to the platform owner.")
                + &banner("ADMIN access required. League managers do not have platform ADMIN access.")
        }
        Kind::Admin => {
            heading("Admin", "Model development and sandbox league testing, separate from participant accounts.")
                + &admin::page().await?
        }
        Kind::Account => {
            let security = match &session {
                _ if page != "account" => String::new(),
                Session::DevPreview(_) => String::new(),
                Session::SignedIn(_) => account::signed_in().await?,
                Session::SignedOut { email_delivery } => account::signed_out(*email_delivery),
            };
            account_page(&session) + &security
        }
    };
    Ok(root.is_connected().then_some(html))
}

/// Keeps the header's league picker, league name and admin link current.
fn show_chosen_league(state: &SharedState, session: &Session, rows: &[Value]) {
    let chosen = selected();
    if let Some(picker) = by_id("saved-league-select") {
        let options = each(rows, |l| {
            format!(r#"<option value="{}" {}>{}</option>"#, l.e("id"), when(l.s("id") == chosen, "selected"), l.e("name"))
        });
        let empty = if session.user().yes() { "Create or join a league" } else { "Sign in to select a league" };
        picker.set_inner_html(&if rows.is_empty() { format!(r#"<option value="">{empty}</option>"#) } else { options });
    }
    let name = rows.iter().find(|l| l.s("id") == chosen).map(|l| l.s("name")).filter(|n| !n.is_empty());
    let name = name.unwrap_or_else(|| "Saved leagues".into());
    if let WorkspaceMode::Saved { selected_league, saved_league_name, .. } = &mut state.borrow_mut().workspace {
        *selected_league = (!chosen.is_empty()).then_some(chosen);
        saved_league_name.clone_from(&name);
        set_text("league-current", &name);
    }
    emit("gridiron:content");
    if let Some(link) = by_id("admin-link") {
        set_hidden(&link, session.user().s("role") != "ADMIN");
    }
}

fn show_page(state: &SharedState, page: &str, root: &Element, html: &str) {
    root.set_inner_html(&format!(r#"<p id="platform-message" role="status"></p>{html}"#));
    let footer = match kind(page, !is_sample(state)) {
        Kind::Fantasy | Kind::Leagues | Kind::SavedSettings => {
            Some("Saved league | final NFL statistics after each week | no live game feed")
        }
        Kind::Account if page == "account" => Some("Account and security settings"),
        Kind::Admin => Some("Platform administration"),
        Kind::Lab => Some("Saved projection snapshots | not a live feed"),
        Kind::SavedDraft | Kind::PracticeDraft => Some("Saved league draft | server-authoritative picks"),
        Kind::Account => None,
    };
    if let Some(footer) = footer {
        set_text("source-footer", footer);
    }
    emit("gridiron:platform-mounted");
    let section = SECTION.take();
    if !section.is_empty() {
        spawn_local(async move {
            sleep(16).await;
            if let Some(el) = by_id(&section) {
                scroll_to(&el, "start", "auto");
                focus_quietly(&el);
            }
        });
    }
}

// --- Input ----------------------------------------------------------------

/// Remembers which section a navigation link asked for.
pub fn on_nav_target(target: &Element) {
    if let Some(link) = closest(target, "[data-nav-target]") {
        SECTION.set(data(&link, "nav-target"));
    }
}

pub fn on_change(state: &SharedState, target: &Element) {
    match target.id().as_str() {
        "projection-source" => lab_draft::choose_source(&value_of(target)),
        "platform-league" | "saved-league-select" => SELECTED.set(value_of(target)),
        _ => return,
    }
    render(state);
}

pub fn on_leagues_updated(state: &SharedState, detail: &Value) {
    if detail.has("id") {
        select_league(&detail.s("id"));
    }
    render(state);
}

pub fn on_league_chosen(state: &SharedState, league: &str) {
    select_league(league);
    let on_leagues = state.borrow().route == Route::Leagues && by_id("platform-page").is_some();
    if !on_leagues {
        return navigate(Route::Leagues);
    }
    if hash() != "leagues" {
        set_hash("leagues");
    }
    render(state);
}

pub fn on_auth_change(state: &SharedState, detail: &Value) {
    let role = FOCUS_ROLE.take();
    let session = detail.at("session");
    let session = session.is_object().then(|| AuthMeResponse {
        user: serde_json::from_value(session.at("user").clone()).ok(),
        email_delivery: session.has("emailDelivery"),
        dev_preview_auth: session.has("devPreviewAuth"),
    });
    let state = state.clone();
    spawn_local(async move {
        load_page(&state, session).await;
        if !role.is_empty() {
            if let Some(button) = query_selector(&format!(r#"[data-platform-dev-role="{role}"]"#)) {
                focus(&button);
            }
        }
    });
}

pub fn on_submit(state: &SharedState, form: &HtmlFormElement) -> bool {
    let action = data(form, "platform-form");
    if action.is_empty() {
        return false;
    }
    let (state, form, busy) = (state.clone(), form.clone(), Busy::form(form));
    spawn_local(async move {
        let _busy = busy;
        if let Err(message) = send_form(&state, &action, &form).await {
            show_message(&message);
        }
    });
    true
}

async fn send_form(state: &SharedState, action: &str, form: &HtmlFormElement) -> Result<(), String> {
    let body = form_values(form);
    let post = |path: String, body: Value| async move { api_post(&path, &body).await.map_err(|e| e.message) };
    let done = match action {
        "login" => {
            post("/auth/login".into(), body).await?;
            String::new()
        }
        "register" => {
            let reply = post("/auth/register".into(), body).await?;
            form.reset();
            show_message(&reply.s("message"));
            return Ok(());
        }
        "create-league" | "join-league" => {
            let path = if action == "create-league" { "/leagues" } else { "/leagues/join" };
            SELECTED.set(post(path.into(), body).await?.s("id"));
            String::new()
        }
        "claim" => {
            post(format!("/leagues/{}/claims", selected()), body).await?;
            "Claim submitted. Your bid is private until processing.".into()
        }
        "catalog-import" => {
            post("/admin/catalog".into(), parse_json(&body.s("batch"))?).await?;
            "Catalog imported with source metadata. No forecasts were changed.".into()
        }
        "model-config" => {
            post("/admin/model-config".into(), body).await?;
            "Draft saved. Model not trained or published.".into()
        }
        "simulate" => post("/admin/simulate".into(), body).await?.s("status"),
        _ => return Ok(()),
    };
    load_page(state, None).await;
    if !done.is_empty() {
        show_message(&done);
    }
    Ok(())
}

pub fn on_click(state: &SharedState, target: &Element) {
    if let Some(button) = closest(target, "[data-platform-dev-role]") {
        return switch_role(button);
    }
    let Some(button) = closest(target, "[data-platform]") else { return };
    let state = state.clone();
    spawn_local(async move {
        if let Err(e) = run_action(&state, &button).await {
            show_message(&e.message);
        }
    });
}

async fn run_action(state: &SharedState, button: &Element) -> Result<(), ApiError> {
    let done = match data(button, "platform").as_str() {
        "retry" => String::new(),
        "account" => return Ok(navigate(Route::Account)),
        "leagues" => return Ok(navigate(Route::Leagues)),
        "admin" => return Ok(navigate(Route::Admin)),
        action @ ("logout" | "logout-all") => {
            api_post(&format!("/auth/{action}"), &json!({})).await?;
            String::new()
        }
        "resolve" => {
            let reply = api_post(&format!("/leagues/{}/resolve", selected()), &json!({})).await?;
            format!("{} claims awarded; budgets updated atomically.", reply.s("won"))
        }
        "pick" => {
            if !lab_draft::mock_pick(&fantasy::sample_players(), &data(button, "player")) {
                return Ok(());
            }
            String::new()
        }
        "reset-draft" => {
            lab_draft::reset_mock();
            String::new()
        }
        "save-sheet" => {
            lab_draft::save_sheet().await?;
            show_message("Cheat sheet saved to your account.");
            return Ok(());
        }
        "export-board" => {
            lab_draft::export_csv();
            return Ok(());
        }
        _ => return Ok(()),
    };
    load_page(state, None).await;
    if !done.is_empty() {
        show_message(&done);
    }
    Ok(())
}

fn switch_role(button: Element) {
    let role = data(&button, "platform-dev-role");
    let is_current = SESSION.with_borrow(|s| s.user().s("role") == role);
    if ROLE_SWITCH.get() == RoleSwitch::Switching || is_current {
        return;
    }
    let card = closest(&button, "[data-dev-account]");
    let buttons = card.as_ref().map(|c| find_all(c, "[data-platform-dev-role]")).unwrap_or_default();
    let status = card.as_ref().and_then(|c| find(c, "[data-platform-dev-status]"));
    let say = move |text: &str, failed: bool| {
        if let Some(el) = &status {
            set_hidden(el, false);
            let _ = el.class_list().toggle_with_force("is-error", failed);
            let _ = el.set_attribute("role", if failed { "alert" } else { "status" });
            el.set_text_content(Some(text));
        }
    };
    for b in &buttons {
        set_disabled(b, true);
    }
    say("Switching view…", false);
    ROLE_SWITCH.set(RoleSwitch::Switching);
    FOCUS_ROLE.set(role.clone());
    spawn_local(async move {
        // Success announces the new session, which redraws this page.
        let result = switch_dev_preview_role(&role, "account-page").await;
        ROLE_SWITCH.set(RoleSwitch::Idle);
        if let Err(e) = result {
            FOCUS_ROLE.take();
            for b in &buttons {
                set_disabled(b, false);
            }
            say(if e.message.is_empty() { "Could not switch preview role." } else { &e.message }, true);
            if button.is_connected() {
                focus(&button);
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_open_the_same_way_as_before() {
        assert!(kind("transactions", true) == Kind::Fantasy);
        assert!(kind("transactions", false) == Kind::Leagues);
        assert!(kind("draft", true) == Kind::SavedDraft);
        assert!(kind("draft", false) == Kind::PracticeDraft);
        assert!(kind("leagues", true) == Kind::Leagues);
        assert!(kind("setup", true) == Kind::Account);
    }
}
