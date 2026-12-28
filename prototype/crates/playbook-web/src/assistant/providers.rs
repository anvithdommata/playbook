//! AI providers: the lifecycle shared by the drawer switcher and the account panel, and
//! the wording both use. The two panels save through one queue, so the last choice wins.

use std::cell::{Cell, RefCell};
use std::future::Future;
use std::thread::LocalKey;

use serde_json::{json, Value};
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::{future_to_promise, spawn_local, JsFuture};
use web_sys::Element;

use crate::api::{id_of, api_get, dispatch_custom_event, fetch_auth_me, ApiError};
use crate::saved::util::{active_element, emit, esc, find, focus_quietly, Json};

// --- Lifecycle ------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Loading,
    Ready,
    Saving,
    Refreshing,
    SignedOut,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Event {
    Load,
    Save,
    Refresh,
    /// A request finished; a failed save also returns here, with its error shown.
    Settled,
    SignedOut,
    Fail,
    /// The other panel changed the provider.
    Sync,
    Reset,
}

impl Phase {
    /// `None` when the event is not allowed now.
    fn next(self, event: Event) -> Option<Self> {
        use Phase::*;
        match (event, self) {
            (Event::Reset, _) => Some(Idle),
            (Event::Sync, _) => Some(Ready),
            (Event::Load, Idle | Loading | Ready | SignedOut | Failed) => Some(Loading),
            (Event::Save, Ready) => Some(Saving),
            (Event::Refresh, Ready | Failed) => Some(Refreshing),
            (Event::Settled, Loading | Saving | Refreshing) => Some(Ready),
            (Event::SignedOut, Loading | Saving | Refreshing) => Some(SignedOut),
            (Event::Fail, Loading) => Some(Failed),
            (Event::Load, Saving | Refreshing)
            | (Event::Save, Idle | Loading | Saving | Refreshing | SignedOut | Failed)
            | (Event::Refresh, Idle | Loading | Saving | Refreshing | SignedOut)
            | (Event::Settled | Event::SignedOut, Idle | Ready | SignedOut | Failed)
            | (Event::Fail, Idle | Ready | Saving | Refreshing | SignedOut | Failed) => None,
        }
    }

    pub fn busy(self) -> bool {
        matches!(self, Self::Saving | Self::Refreshing)
    }
}

#[derive(Clone, Default, PartialEq)]
pub enum Note {
    #[default]
    None,
    Done(String),
    Error(String),
}

impl Note {
    pub fn error(&self) -> &str {
        match self {
            Self::Error(text) => text,
            Self::None | Self::Done(_) => "",
        }
    }
}

pub struct Panel {
    source: &'static str,
    draw: fn(),
    pub phase: Phase,
    /// The server's provider list and the active choice.
    pub data: Value,
    pub note: Note,
    /// Only the newest load may write its answer.
    load: u32,
    /// Sequence number of the newest saved choice shown here.
    applied: u32,
    /// This panel's own save that is queued or running.
    active: Option<u32>,
    /// A change from the other panel that arrived during our save.
    pending: Option<(u32, Value)>,
    /// Control that gets focus back once it is enabled again.
    focus: String,
}

pub type Handle = &'static LocalKey<RefCell<Panel>>;

thread_local! {
    static SEQUENCE: Cell<u32> = const { Cell::new(0) };
    /// Goes up when the signed-in user changes; answers for the old user are dropped.
    static AUTH: Cell<u32> = const { Cell::new(0) };
    static QUEUE: RefCell<js_sys::Promise> = RefCell::new(js_sys::Promise::resolve(&JsValue::UNDEFINED));
}

pub fn auth_epoch() -> u32 {
    AUTH.get()
}

pub fn auth_changed() {
    AUTH.set(AUTH.get() + 1);
}

/// Runs after every queued save has finished.
pub async fn queue_empty() {
    let queue = QUEUE.with_borrow(Clone::clone);
    let _ = JsFuture::from(queue).await;
}

fn enqueue(job: impl Future<Output = ()> + 'static) {
    QUEUE.with_borrow_mut(|queue| {
        let before = queue.clone();
        *queue = future_to_promise(async move {
            let _ = JsFuture::from(before).await;
            job.await;
            Ok(JsValue::UNDEFINED)
        });
    });
}

async fn fetch(signed_in: Option<bool>) -> Result<Option<Value>, ApiError> {
    let signed_in = match signed_in {
        Some(known) => known,
        None => fetch_auth_me().await?.user.is_some(),
    };
    if !signed_in {
        return Ok(None);
    }
    api_get("/assistant/providers").await.map(Some)
}

impl Panel {
    pub fn new(source: &'static str, draw: fn()) -> Self {
        Self {
            source,
            draw,
            phase: Phase::Idle,
            data: Value::Null,
            note: Note::None,
            load: 0,
            applied: 0,
            active: None,
            pending: None,
            focus: String::new(),
        }
    }

    pub fn saving(&self) -> bool {
        self.active.is_some()
    }
}

/// Moves the panel on and redraws it. False when the event is not allowed.
fn step(p: Handle, event: Event) -> bool {
    let next = p.with_borrow(|panel| panel.phase.next(event));
    let Some(next) = next else { return false };
    p.with_borrow_mut(|panel| panel.phase = next);
    (p.with_borrow(|panel| panel.draw))();
    true
}

fn sign_out(p: Handle) {
    p.with_borrow_mut(|panel| {
        panel.data = Value::Null;
        panel.note = Note::None;
        panel.pending = None;
    });
    step(p, Event::SignedOut);
}

/// Loads the provider list. True when it is ready to show.
pub async fn load(p: Handle, signed_in: Option<bool>) -> bool {
    if p.with_borrow(Panel::saving) || p.with_borrow(|panel| panel.phase.next(Event::Load)).is_none() {
        return false;
    }
    let ticket = p.with_borrow_mut(|panel| {
        panel.load += 1;
        panel.note = Note::None;
        (panel.load, SEQUENCE.get(), auth_epoch())
    });
    step(p, Event::Load);
    let result = fetch(signed_in).await;
    let now = p.with_borrow(|panel| (panel.load, SEQUENCE.get(), auth_epoch()));
    if now != ticket || p.with_borrow(Panel::saving) {
        return false;
    }
    match result {
        Ok(Some(data)) => {
            p.with_borrow_mut(|panel| panel.data = data);
            step(p, Event::Settled)
        }
        Ok(None) => {
            sign_out(p);
            false
        }
        Err(e) if e.code == "AUTH_REQUIRED" => {
            sign_out(p);
            false
        }
        Err(e) => {
            p.with_borrow_mut(|panel| panel.note = Note::Error(e.message));
            step(p, Event::Fail);
            false
        }
    }
}

/// Queues a change. `request` answers with the new provider list, or with anything else
/// when the list did not change.
pub fn change(
    p: Handle,
    event: Event,
    done: String,
    request: impl Future<Output = Result<Value, ApiError>> + 'static,
    after: impl FnOnce() + 'static,
) {
    if p.with_borrow(Panel::saving) || p.with_borrow(|panel| panel.phase.next(event)).is_none() {
        return;
    }
    let seq = SEQUENCE.get() + 1;
    SEQUENCE.set(seq);
    let user = auth_epoch();
    p.with_borrow_mut(|panel| {
        panel.load += 1;
        panel.note = Note::None;
        panel.active = Some(seq);
    });
    step(p, event);
    enqueue(async move {
        if auth_epoch() != user {
            return;
        }
        let result = request.await;
        if auth_epoch() == user {
            settle(p, seq, user, done, result).await;
            after();
        }
    });
}

async fn settle(p: Handle, seq: u32, user: u32, done: String, result: Result<Value, ApiError>) {
    let error = match result {
        Ok(reply) => {
            let is_list = reply.at("active").is_object() && reply.at("cliProviders").is_array();
            let newest = p.with_borrow(|panel| seq >= panel.applied);
            p.with_borrow_mut(|panel| {
                panel.active = None;
                if newest {
                    panel.note = Note::Done(done);
                }
            });
            if is_list && newest {
                apply(p, seq, reply.clone());
            }
            step(p, Event::Settled);
            if is_list && newest {
                announce(p, seq, reply);
            }
            return;
        }
        Err(e) => e,
    };
    let mut signed_out = error.code == "AUTH_REQUIRED";
    let mut fresh = None;
    if is_unavailable(&error) {
        match api_get("/assistant/providers").await {
            Ok(list) => fresh = Some(list),
            Err(e) => signed_out = e.code == "AUTH_REQUIRED",
        }
        if auth_epoch() != user {
            return;
        }
    }
    let newest = p.with_borrow_mut(|panel| {
        panel.active = None;
        seq >= panel.applied
    });
    if signed_out {
        return sign_out(p);
    }
    let fresh = fresh.filter(|_| newest);
    let waiting = p.with_borrow_mut(|panel| panel.pending.take());
    match (&fresh, waiting) {
        (Some(list), _) => apply(p, seq, list.clone()),
        (None, Some((other, list))) if p.with_borrow(|panel| other >= panel.applied) => apply(p, other, list),
        (None, _) => {}
    }
    p.with_borrow_mut(|panel| panel.note = Note::Error(error.message));
    step(p, Event::Settled);
    if let Some(list) = fresh {
        announce(p, seq, list);
    }
}

fn apply(p: Handle, seq: u32, data: Value) {
    p.with_borrow_mut(|panel| {
        panel.applied = seq;
        panel.pending = None;
        panel.data = data;
    });
}

fn announce(p: Handle, seq: u32, providers: Value) {
    let source = p.with_borrow(|panel| panel.source);
    let detail = json!({"providers": providers, "source": source, "seq": seq});
    dispatch_custom_event("playbook:assistant-provider-change", &detail);
}

/// Takes over a change another panel saved.
pub fn sync(p: Handle, detail: &Value) {
    let providers = detail.at("providers");
    if !providers.yes() || p.with_borrow(|panel| detail.s("source") == panel.source) {
        return;
    }
    let seq = detail.n("seq").map_or_else(|| SEQUENCE.get(), |n| n as u32);
    let ours = p.with_borrow(|panel| (panel.applied, panel.active));
    if seq < ours.0 {
        return;
    }
    if ours.1.is_some_and(|active| seq < active) {
        // Our own later save decides; keep this only in case that save fails.
        p.with_borrow_mut(|panel| {
            if panel.pending.as_ref().is_none_or(|(held, _)| seq >= *held) {
                panel.pending = Some((seq, providers.clone()));
            }
        });
        return;
    }
    p.with_borrow_mut(|panel| {
        panel.load += 1;
        panel.note = Note::None;
    });
    apply(p, seq, providers.clone());
    step(p, Event::Sync);
}

/// Clears everything for a new user, then loads again if the panel is still showing.
pub fn reset(p: Handle, signed_in: Option<bool>, showing: fn() -> bool, reload: fn(Option<bool>)) {
    p.with_borrow_mut(|panel| {
        panel.load += 1;
        panel.active = None;
        panel.pending = None;
        panel.data = Value::Null;
        panel.note = Note::None;
    });
    step(p, Event::Reset);
    if !showing() {
        return;
    }
    let user = auth_epoch();
    spawn_local(async move {
        queue_empty().await;
        if auth_epoch() == user && showing() {
            reload(signed_in);
        }
    });
}

pub fn show_error(p: Handle, message: String) {
    p.with_borrow_mut(|panel| panel.note = Note::Error(message));
    (p.with_borrow(|panel| panel.draw))();
}

// --- Drawing --------------------------------------------------------------

const FOCUSABLE: [&str; 9] = [
    "data-am-cli-model",
    "data-am-cli-effort",
    "data-am-cli-use",
    "data-am-refresh",
    "data-am-reload",
    "data-asw-provider",
    "data-asw-model",
    "data-asw-refresh",
    "data-nav",
];

/// A selector for the focused control inside `root`, so it can be found after a redraw.
fn focused_control(root: &Element) -> String {
    let Some(el) = active_element().filter(|el| !el.is_same_node(Some(root)) && root.contains(Some(el))) else {
        return String::new();
    };
    if !id_of(&el).is_empty() {
        return format!("#{}", id_of(&el));
    }
    let named = FOCUSABLE.iter().find_map(|name| Some((name, el.get_attribute(name)?)));
    match named {
        Some((name, value)) if value.is_empty() => format!("[{name}]"),
        Some((name, value)) => format!("[{name}=\"{}\"]", value.replace('\\', "\\\\").replace('"', "\\\"")),
        None => String::new(),
    }
}

fn restore_focus(root: &Element, selector: &str) -> bool {
    let Some(el) = find(root, selector) else { return false };
    if el.has_attribute("disabled") || el.closest("[hidden]").ok().flatten().is_some() {
        return false;
    }
    focus_quietly(&el);
    active_element().is_some_and(|now| now.is_same_node(Some(&el)))
}

/// Replaces the panel's HTML when it changed, keeping keyboard focus on the same control.
pub fn paint(p: Handle, root: &Element, html: &str) {
    if root.get_attribute("data-html").as_deref() == Some(html) {
        return;
    }
    let busy = p.with_borrow(|panel| panel.phase.busy() || panel.phase == Phase::Loading);
    let here = focused_control(root);
    let lost = active_element().is_none_or(|el| matches!(el.tag_name().as_str(), "BODY" | "HTML"));
    if !here.is_empty() {
        p.with_borrow_mut(|panel| panel.focus.clone_from(&here));
    }
    root.set_inner_html(html);
    let _ = root.set_attribute("data-html", html);
    emit("gridiron:content");
    let wanted = p.with_borrow(|panel| panel.focus.clone());
    let restored = !wanted.is_empty() && (!here.is_empty() || lost) && restore_focus(root, &wanted);
    if restored || !busy {
        p.with_borrow_mut(|panel| panel.focus.clear());
    }
}

// --- Wording --------------------------------------------------------------

pub const CONNECT_LOCAL: &str = "Sign in to Claude Code, Codex or Antigravity on this computer, then re-check.";
pub const CONNECT_HOSTED: &str = "Using your own Claude, Codex or Antigravity plan isn’t available on the hosted site yet. The rest of Playbook works normally.";

fn is_unavailable(e: &ApiError) -> bool {
    e.code == "PROVIDER_UNAVAILABLE"
        || (e.status == 409 && e.code != "NO_AI_CONNECTED" && !e.code.starts_with("CONFLICT"))
}

pub fn effort_label(effort: &str) -> &str {
    match effort {
        "low" => "Low",
        "medium" => "Medium",
        "high" => "High",
        other => other,
    }
}

/// Label and dot class for a CLI's state.
pub fn cli_status(cli: &Value) -> (&'static str, &'static str) {
    if cli.has("disconnected") {
        ("Disconnected", "is-mut")
    } else if !cli.has("installed") {
        ("Not installed", "is-off")
    } else if cli.has("usable") {
        ("Ready", "is-ready")
    } else if cli.s("auth") == "unauthenticated" {
        ("Sign in required", "is-warn")
    } else {
        ("Unknown", "is-mut")
    }
}

pub fn cli_hint(cli: &Value) -> String {
    if cli.has("usable") {
        return cli.s("authDetail");
    }
    if cli.has("hint") {
        return cli.s("hint");
    }
    if !cli.has("installed") {
        let name = ["label", "id"].iter().map(|key| cli.s(key)).find(|name| !name.is_empty());
        return format!("Install {}", name.unwrap_or_else(|| "CLI".into()));
    }
    if cli.has("loginHint") {
        return format!("Sign in: {}", cli.s("loginHint"));
    }
    "Unavailable".into()
}

/// The CLIs this server can use; none when local CLIs are off.
pub fn clis(data: &Value) -> &[Value] {
    if data.has("localCliEnabled") { data.at("cliProviders").list() } else { &[] }
}

pub fn uses_cli(data: &Value) -> bool {
    data.s("active.mode") == "cli"
}

pub fn active_cli(data: &Value) -> Option<&Value> {
    let id = data.s("active.provider");
    clis(data).iter().find(|cli| uses_cli(data) && cli.s("id") == id)
}

pub fn any_usable(data: &Value) -> bool {
    clis(data).iter().any(|cli| cli.has("usable"))
}

/// Why a CLI cannot be chosen; empty when it can.
pub fn unavailable_reason(data: &Value, id: &str) -> String {
    if !data.yes() {
        return String::new();
    }
    if !data.has("localCliEnabled") {
        return "Local CLI providers are not enabled on this server.".into();
    }
    match clis(data).iter().find(|cli| cli.s("id") == id) {
        Some(cli) if cli.has("usable") => String::new(),
        Some(cli) => cli_hint(cli),
        None => "Selected CLI is unavailable.".into(),
    }
}

/// The active model's id, or the CLI's first model when none is chosen.
pub fn active_model(data: &Value, cli: Option<&Value>) -> String {
    let chosen = data.at("active.model");
    if chosen.is_null() { cli.map(|c| c.s("models.0.id")).unwrap_or_default() } else { chosen.text() }
}

pub fn model_name(cli: Option<&Value>, id: &str) -> String {
    let known = cli.and_then(|c| c.at("models").list().iter().find(|m| m.s("id") == id));
    known
        .map(|m| m.s("label"))
        .filter(|label| !label.is_empty())
        .unwrap_or_else(|| if id.is_empty() { "Default model".into() } else { id.into() })
}

fn or_low(effort: String) -> String {
    if effort.is_empty() { "low".into() } else { effort }
}

fn cli_label(data: &Value) -> String {
    let named = active_cli(data).map(|c| c.s("label")).filter(|l| !l.is_empty());
    named.or_else(|| Some(data.s("active.provider")).filter(|p| !p.is_empty())).unwrap_or_else(|| "Local CLI".into())
}

/// One line saying which AI answers, or what to do first.
pub fn status_text(data: &Value) -> String {
    if !data.yes() {
        return "Assistant unavailable.".into();
    }
    if !uses_cli(data) {
        return if any_usable(data) {
            "Choose a provider to use the assistant."
        } else if data.has("localCliEnabled") {
            "Connect your AI to use the assistant."
        } else {
            "AI analysis isn’t available on the hosted site yet · free local answers work."
        }
        .into();
    }
    let (cli, label) = (active_cli(data), cli_label(data));
    if !cli.is_some_and(|c| c.has("usable")) {
        return format!("{label} unavailable · {}", cli.map_or_else(|| "Check CLI setup in Account.".into(), cli_hint));
    }
    let model = model_name(cli, &active_model(data, cli));
    format!("{label} · {model} · {} effort (local CLI)", or_low(data.s("active.effort")))
}

pub fn usage_line(data: &Value) -> String {
    if !uses_cli(data) {
        return if any_usable(data) {
            "Fantasy football only · Choose a provider above for full analysis"
        } else if data.has("localCliEnabled") {
            "Fantasy football only · free local answers work · connect your AI in Account for full analysis"
        } else {
            "Fantasy football only · free local answers work · AI analysis isn't available on the hosted site yet"
        }
        .into();
    }
    let cli = active_cli(data);
    let model = model_name(cli, &active_model(data, cli));
    let effort = or_low(data.s("active.effort"));
    format!("Fantasy football only · {} ({model}, {effort} effort) · local CLI", cli_label(data))
}

/// `<option>` list; adds the current value when the list lacks it.
pub fn model_options(cli: &Value, current: &str) -> String {
    let option = |id: &str, label: &str| {
        let label = [label, id, "Default model"].into_iter().find(|t| !t.is_empty()).unwrap_or_default();
        format!(
            r#"<option value="{}" {}>{}</option>"#,
            esc(id),
            if id == current { "selected" } else { "" },
            esc(label)
        )
    };
    let models = cli.at("models").list();
    let mut html: String = models.iter().map(|m| option(&m.s("id"), &m.s("label"))).collect();
    if !models.iter().any(|m| m.s("id") == current) {
        html += &option(current, "");
    }
    html
}

pub fn effort_options(efforts: &[String], current: &str) -> String {
    let option = |e: &String| {
        let chosen = if e == current { "selected" } else { "" };
        format!(r#"<option value="{}" {chosen}>{}</option>"#, esc(e), esc(effort_label(e)))
    };
    efforts.iter().map(option).collect()
}

pub fn efforts(cli: &Value) -> Vec<String> {
    let listed: Vec<String> = cli.at("efforts").list().iter().map(Json::text).collect();
    if listed.is_empty() { ["low", "medium", "high"].map(String::from).to_vec() } else { listed }
}

/// The element as the browser type that reports a selected value.
pub fn select_value(el: &Element, value: &str) {
    if let Some(select) = el.dyn_ref::<web_sys::HtmlSelectElement>() {
        if select.value() != value {
            select.set_value(value);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn local(active: Value) -> Value {
        json!({"localCliEnabled": true, "active": active, "cliProviders": [
            {"id": "claude", "label": "Claude Code", "installed": true, "usable": true,
             "models": [{"id": "", "label": "Default"}, {"id": "opus", "label": "Opus"}], "efforts": ["low", "high"]},
            {"id": "codex", "label": "Codex CLI", "installed": false}
        ]})
    }

    #[test]
    fn only_a_ready_panel_can_save() {
        assert_eq!(Phase::Ready.next(Event::Save), Some(Phase::Saving));
        assert_eq!(Phase::Loading.next(Event::Save), None);
        assert_eq!(Phase::Saving.next(Event::Load), None);
        assert_eq!(Phase::Saving.next(Event::Settled), Some(Phase::Ready));
        assert_eq!(Phase::Failed.next(Event::Refresh), Some(Phase::Refreshing));
        assert_eq!(Phase::Saving.next(Event::Sync), Some(Phase::Ready));
    }

    #[test]
    fn status_names_the_active_model() {
        let data = local(json!({"mode": "cli", "provider": "claude", "model": "opus", "effort": "high"}));
        assert_eq!(status_text(&data), "Claude Code · Opus · high effort (local CLI)");
        assert_eq!(usage_line(&data), "Fantasy football only · Claude Code (Opus, high effort) · local CLI");
        let data = local(json!({"mode": "cli", "provider": "codex"}));
        assert_eq!(status_text(&data), "Codex CLI unavailable · Install Codex CLI");
        assert_eq!(status_text(&local(json!({"mode": "none"}))), "Choose a provider to use the assistant.");
        assert_eq!(status_text(&Value::Null), "Assistant unavailable.");
    }

    #[test]
    fn hosted_sites_offer_no_cli() {
        let data = json!({"localCliEnabled": false, "active": {"mode": "none"}});
        assert_eq!(unavailable_reason(&data, "claude"), "Local CLI providers are not enabled on this server.");
        assert_eq!(unavailable_reason(&local(json!({})), "codex"), "Install Codex CLI");
        assert_eq!(unavailable_reason(&local(json!({})), "claude"), "");
    }
}
