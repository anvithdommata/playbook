//! The account menu in the header.

use std::cell::{Cell, RefCell};

use serde_json::Value;
use wasm_bindgen_futures::spawn_local;
use web_sys::{Element, Event};

use crate::api::{api_post, dev_switch_busy, fetch_auth_me, switch_dev_preview_role, AuthMeResponse};
use crate::dom::{
    active_element, attr, by_id, closest, contains, create, css_escape, data, esc, find, find_all,
    focus, has_class, html, key_of, on, on_document, on_window, pick, q, set_disabled, set_hidden, target_element,
    win,
};
use crate::prefs::{light, sync_motion_toggles};
use crate::saved::util::{event_detail, set_hash, Json};
use crate::state::UserInfo;

const PERSON: &str = r#"<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8.5" r="3.6"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>"#;

#[derive(Clone, PartialEq)]
enum Account {
    Loading,
    Ready { session: AuthMeResponse, error: String },
    /// Changing the local preview role.
    Switching { session: AuthMeResponse },
    Failed,
}

#[derive(Clone)]
enum Input {
    Loaded(AuthMeResponse),
    LoadFailed,
    Switch,
    /// The server changed the role; re-reading the account may still fail.
    Switched(AuthMeResponse),
    SwitchFailed(String),
}

impl Account {
    /// The next state, or `None` when the input makes no sense now.
    fn next(&self, input: Input) -> Option<Self> {
        Some(match (self, input) {
            (_, Input::Loaded(session)) => Self::Ready { session, error: String::new() },
            // A known session outlives a failed refresh.
            (Self::Loading, Input::LoadFailed) => Self::Failed,
            (Self::Ready { session, .. }, Input::Switch) => Self::Switching { session: session.clone() },
            (Self::Switching { .. }, Input::Switched(session)) => Self::Switching { session },
            (Self::Switching { session }, Input::SwitchFailed(error)) => Self::Ready { session: session.clone(), error },
            (Self::Ready { .. } | Self::Switching { .. } | Self::Failed, Input::LoadFailed)
            | (Self::Loading | Self::Switching { .. } | Self::Failed, Input::Switch)
            | (Self::Loading | Self::Ready { .. } | Self::Failed, Input::Switched(_) | Input::SwitchFailed(_)) => return None,
        })
    }

    fn session(&self) -> Option<&AuthMeResponse> {
        match self {
            Self::Ready { session, .. } | Self::Switching { session } => Some(session),
            Self::Loading | Self::Failed => None,
        }
    }

    fn user(&self) -> Option<&UserInfo> {
        self.session()?.user.as_ref()
    }
}

thread_local! {
    static ACCOUNT: RefCell<Account> = const { RefCell::new(Account::Loading) };
    /// What the account part of the menu shows now.
    static DRAWN: RefCell<Option<Account>> = const { RefCell::new(None) };
    /// Goes up with every load; an older reply is ignored.
    static LOAD: Cell<u32> = const { Cell::new(0) };
}

fn send(input: Input) -> bool {
    let next = ACCOUNT.with_borrow(|a| a.next(input));
    let moved = next.is_some();
    if let Some(next) = next {
        if next.session().is_some() {
            if let Some(link) = by_id("admin-link") {
                set_hidden(&link, !next.user().is_some_and(UserInfo::is_admin));
            }
        }
        ACCOUNT.set(next);
    }
    moved
}

fn menu() -> Option<Element> {
    q(".op-profile .op-menu")
}

fn is_open() -> bool {
    menu().is_some_and(|m| !html(&m).hidden())
}

fn items(menu: &Element) -> Vec<Element> {
    find_all(menu, ".op-role-btn:not(:disabled),[role=menuitem]:not(:disabled)")
}

fn close(refocus: bool) {
    let (Some(menu), Some(button)) = (menu(), q(".op-profile > .op-avatar")) else { return };
    set_hidden(&menu, true);
    attr(&button, "aria-expanded", "false");
    if refocus {
        focus(&button);
    }
}

fn link(href: &str, label: &str) -> String {
    format!(r#"<a role="menuitem" tabindex="-1" href="{href}">{label}</a>"#)
}

fn identity(avatar: &str, title: &str, meta: &str) -> String {
    format!(r#"<div class="op-menu-head"><span class="op-avatar static">{avatar}</span><div class="op-menu-identity"><strong>{title}</strong>{meta}</div></div>"#)
}

fn first_letter(email: &str) -> String {
    esc(&email.chars().next().unwrap_or('?').to_uppercase().to_string())
}

fn preview_html(me: &UserInfo, switching: bool, error: &str) -> String {
    let admin = me.is_admin();
    let (role, view) = if admin { ("ADMIN", "Admin view") } else { ("USER", "User view") };
    let head = identity(
        &first_letter(&me.email),
        &esc(if me.email.is_empty() { "Local preview" } else { &me.email }),
        &format!(r#"<small class="op-menu-role-meta"><span class="op-role-badge">{role}</span><span>{view}</span></small>"#),
    );
    let button = |role: &str, label: &str, on: bool| {
        let disabled = if switching { "disabled" } else { "" };
        format!(r#"<button type="button" class="op-role-btn" data-dev-role="{role}" aria-pressed="{on}" {disabled}>{label}</button>"#)
    };
    let feedback = if switching {
        r#"<p class="op-role-feedback" role="status">Switching view…</p>"#.to_string()
    } else if !error.is_empty() {
        format!(r#"<p class="op-role-feedback is-error" role="alert">{}</p>"#, esc(error))
    } else {
        String::new()
    };
    format!(
        r#"{head}<div class="op-menu-role"><span class="op-menu-role-label">Preview role</span><div class="op-role-switch" role="group" aria-label="Preview role">{}{}</div>{feedback}</div><div class="op-menu-group">{}{}{}{}</div>"#,
        button("ADMIN", "Admin view", admin),
        button("USER", "User view", !admin),
        link("#account", "Account"),
        link("#leagues", "Your leagues"),
        link("#lab", "Projection sources"),
        if admin { link("#admin", "Admin console") } else { String::new() },
    )
}

fn member_html(me: &UserInfo) -> String {
    let unverified = pick(!me.verified, " · unverified", "");
    let role = if me.role.is_empty() { "USER" } else { &me.role };
    let head = identity(
        &first_letter(&me.email),
        &esc(if me.email.is_empty() { "Signed in" } else { &me.email }),
        &format!("<small>{}{unverified}</small>", esc(role)),
    );
    format!(
        r#"{head}<div class="op-menu-group">{}{}{}{}<button role="menuitem" tabindex="-1" data-op-logout>Sign out</button></div>"#,
        link("#account", "Account &amp; security"),
        link("#leagues", "Your leagues"),
        link("#lab", "Projection sources"),
        if me.is_admin() { link("#admin", "Admin console") } else { String::new() },
    )
}

fn visitor_html(title: &str, note: &str) -> String {
    format!(
        r#"{}<div class="op-menu-group">{}{}</div>"#,
        identity(PERSON, title, &format!("<small>{note}</small>")),
        link("#account", "Sign in or create account"),
        link("#lab", "Projection sources"),
    )
}

fn account_html(account: &Account) -> String {
    let (session, switching, error) = match account {
        Account::Loading => {
            return r#"<div class="op-menu-head"><span class="pb-shimmer-text">Checking account…</span></div>"#.into()
        }
        Account::Failed => {
            return visitor_html("Account status unavailable", "Could not reach the account service");
        }
        Account::Ready { session, error } => (session, false, error.as_str()),
        Account::Switching { session } => (session, true, ""),
    };
    match &session.user {
        Some(me) if session.dev_preview_auth => preview_html(me, switching, error),
        Some(me) => member_html(me),
        None => visitor_html("Not signed in", "Sample demo works without an account"),
    }
}

/// Selector for the focused control, so focus survives a redraw.
fn focused_control(slot: &Element) -> Option<String> {
    let el = active_element().filter(|el| contains(slot, Some(el)))?;
    if el.has_attribute("data-dev-role") {
        return Some(format!(r#"[data-dev-role="{}"]"#, css_escape(&data(&el, "dev-role"))));
    }
    if el.has_attribute("data-op-logout") {
        return Some("[data-op-logout]".into());
    }
    let href = el.get_attribute("href")?;
    Some(format!(r#"a[href="{}"]"#, css_escape(&href)))
}

fn draw() {
    let Some(menu) = menu().filter(|m| !html(m).hidden()) else { return };
    if let Some(button) = find(&menu, "[data-theme-toggle]") {
        let (now, other) = if light() { ("Theme: Light", "dark") } else { ("Theme: Dark", "light") };
        button.set_text_content(Some(now));
        attr(&button, "aria-label", &format!("Switch to {other} mode"));
    }
    sync_motion_toggles();
    let account = ACCOUNT.with_borrow(Clone::clone);
    if DRAWN.with_borrow(|d| d.as_ref() == Some(&account)) {
        return;
    }
    let Some(slot) = find(&menu, ".op-menu-account") else { return };
    let had_focus = contains(&slot, active_element().as_ref());
    let control = focused_control(&slot);
    slot.set_inner_html(&account_html(&account));
    DRAWN.set(Some(account));
    if had_focus {
        let target = control.and_then(|c| find(&menu, &c)).filter(|el| !el.has_attribute("disabled"));
        if let Some(el) = target.or_else(|| items(&menu).into_iter().next()) {
            focus(&el);
        }
    }
}

fn load() {
    let load = LOAD.get() + 1;
    LOAD.set(load);
    spawn_local(async move {
        let reply = fetch_auth_me().await;
        if LOAD.get() != load {
            return;
        }
        send(reply.map_or(Input::LoadFailed, Input::Loaded));
        draw();
    });
}

fn open() {
    let (Some(menu), Some(button)) = (menu(), q(".op-profile > .op-avatar")) else { return };
    set_hidden(&menu, false);
    attr(&button, "aria-expanded", "true");
    draw();
    if let Some(first) = items(&menu).first() {
        focus(first);
    }
    load();
}

fn switch_role(role: String) {
    let current = ACCOUNT.with_borrow(|a| a.user().is_some_and(|u| u.role == role));
    if current || dev_switch_busy() || !send(Input::Switch) {
        return;
    }
    draw();
    spawn_local(async move {
        match switch_dev_preview_role(&role, "profile-menu").await {
            Ok(Some(session)) => {
                LOAD.set(LOAD.get() + 1);
                send(Input::Loaded(session));
            }
            Ok(None) => {
                send(Input::SwitchFailed(String::new()));
            }
            Err(e) => {
                let text = if e.message.is_empty() { "Could not switch preview role." } else { &e.message };
                send(Input::SwitchFailed(text.into()));
            }
        }
        draw();
        // Do not steal focus from someone who has moved on.
        let free = active_element().is_none_or(|el| el.tag_name() == "BODY" || closest(&el, ".op-profile").is_some());
        let button = menu().and_then(|m| find(&m, &format!(r#"[data-dev-role="{}"]"#, css_escape(&role))));
        if let Some(button) = button.filter(|_| free && is_open()) {
            focus(&button);
        }
    });
}

fn log_out(button: &Element) {
    set_disabled(button, true);
    spawn_local(async {
        let _ = api_post("/auth/logout", &Value::Object(Default::default())).await;
        set_hash("account");
        let _ = win().location().reload();
    });
}

fn on_click(event: &Event) {
    let Some(target) = target_element(event) else { return };
    if closest(&target, ".op-avatar").is_some_and(|b| !has_class(&b, "static")) {
        return if is_open() { close(true) } else { open() };
    }
    if let Some(button) = closest(&target, "[data-dev-role]") {
        return switch_role(data(&button, "dev-role"));
    }
    let Some(item) = closest(&target, "[role=menuitem]") else { return };
    if item.has_attribute("data-op-logout") {
        log_out(&item);
    } else if item.tag_name() == "A" {
        close(false);
    }
}

fn on_key(event: &Event) {
    let Some(menu) = menu().filter(|m| !html(m).hidden()) else { return };
    let list = items(&menu);
    let at = list.iter().position(|el| crate::dom::same(Some(el), active_element().as_ref()));
    let len = list.len();
    let next = match key_of(event).as_str() {
        "Escape" => {
            event.prevent_default();
            return close(true);
        }
        "Tab" => return close(false),
        "ArrowDown" => at.map_or(0, |i| (i + 1) % len.max(1)),
        "ArrowUp" => at.map_or(len.saturating_sub(2), |i| (i + len - 1) % len.max(1)),
        "Home" => 0,
        "End" => len.saturating_sub(1),
        _ => return,
    };
    event.prevent_default();
    if let Some(el) = list.get(next) {
        focus(el);
    }
}

fn on_auth_change(event: &Event) {
    let detail = event_detail(event);
    if !detail.at("session").is_object() {
        return load();
    }
    if detail.s("source") == "profile-menu" {
        // `switch_role` finishes the switch and draws it.
        send(Input::Switched(AuthMeResponse::from_value(detail.at("session"))));
        return;
    }
    LOAD.set(LOAD.get() + 1);
    send(Input::Loaded(AuthMeResponse::from_value(detail.at("session"))));
    draw();
}

pub fn start() {
    let Some(bar) = q(".taskbar-actions") else { return };
    let wrap = create("div", "op-profile");
    wrap.set_inner_html(&format!(
        r#"<button type="button" class="op-avatar" aria-haspopup="menu" aria-expanded="false" aria-label="Account menu">{PERSON}</button><div class="op-menu" role="menu" aria-label="Account" hidden><div class="op-menu-account"></div><div class="op-menu-group op-menu-prefs"><button role="menuitem" tabindex="-1" class="op-menu-theme" data-theme-toggle></button><button role="menuitem" tabindex="-1" class="op-menu-motion" data-motion-toggle></button></div></div>"#
    ));
    let _ = bar.append_child(&wrap);
    on(&wrap, "click", |e| on_click(&e));
    on(&wrap, "keydown", |e| on_key(&e));
    on_document("playbook:auth-change", |e| on_auth_change(&e));
    on_document("keydown", |e| {
        if is_open() && key_of(&e) == "Escape" {
            e.prevent_default();
            close(true);
        }
    });
    on_document("pointerdown", |e| {
        let inside = target_element(&e).is_some_and(|t| closest(&t, ".op-profile").is_some());
        if is_open() && !inside {
            close(false);
        }
    });
    on_window("hashchange", |_| {
        if is_open() {
            close(false);
        }
    });
    load();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> AuthMeResponse {
        AuthMeResponse { user: None, email_delivery: false, dev_preview_auth: true }
    }

    #[test]
    fn a_failed_refresh_keeps_the_known_session() {
        let ready = Account::Loading.next(Input::Loaded(session())).unwrap();
        assert!(ready.next(Input::LoadFailed).is_none());
        assert!(Account::Loading.next(Input::LoadFailed) == Some(Account::Failed));
        assert!(Account::Failed.next(Input::Switch).is_none());
        let switching = ready.next(Input::Switch).unwrap();
        assert!(switching.next(Input::Switch).is_none());
        let back = switching.next(Input::SwitchFailed("no".into())).unwrap();
        assert!(back == Account::Ready { session: session(), error: "no".into() });
    }

    #[test]
    fn a_completed_switch_survives_a_failed_reread() {
        let switched = AuthMeResponse { email_delivery: true, ..session() };
        let ready = Account::Ready { session: session(), error: String::new() };
        assert!(ready.next(Input::Switched(switched.clone())).is_none());
        let switching = ready.next(Input::Switch).unwrap().next(Input::Switched(switched.clone())).unwrap();
        let settled = switching.next(Input::SwitchFailed("no".into())).unwrap();
        assert!(settled == Account::Ready { session: switched, error: "no".into() });
    }
}
