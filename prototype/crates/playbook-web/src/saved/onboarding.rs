//! Guided league setup (`#setup`). Nothing is saved until the last step.

use std::cell::RefCell;
use std::rc::Rc;

use playbook_core::state_machines::{OnboardingAccount, OnboardingAccountEvent, OnboardingFlow, OnboardingFlowEvent};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;
use web_sys::{Element, Event, HtmlDialogElement, HtmlElement, HtmlFormElement, KeyboardEvent};

use crate::api::{api_post, by_id, dispatch_custom_event, document, fetch_auth_me, query_selector, ApiError};
use crate::state::save_selected_league;

use super::util::*;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Intent {
    Create,
    Join,
    Sample,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Step {
    Intent,
    Name,
    Faab,
    Code,
    Review,
    Account,
}

impl Step {
    fn key(self) -> &'static str {
        match self {
            Self::Intent => "intent",
            Self::Name => "name",
            Self::Faab => "faab",
            Self::Code => "code",
            Self::Review => "review",
            Self::Account => "account",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum AuthForm {
    SignIn,
    /// The server asked for an authenticator code.
    SignInWithCode,
    Register,
}

/// The league this guide made or joined.
#[derive(Default)]
struct Created {
    id: String,
    name: String,
    code: String,
}

struct Setup {
    intent: Option<Intent>,
    /// Position on the chosen path; moves only while editing.
    step: usize,
    name: String,
    faab: Option<u32>,
    code: String,
    email: String,
    error: String,
    return_to: String,
    form: AuthForm,
    flow: OnboardingFlow,
    account: OnboardingAccount,
    created: Created,
}

impl Default for Setup {
    fn default() -> Self {
        Self {
            intent: None,
            step: 0,
            name: String::new(),
            faab: None,
            code: String::new(),
            email: String::new(),
            error: String::new(),
            return_to: "home".into(),
            form: AuthForm::SignIn,
            flow: OnboardingFlow::Editing,
            account: OnboardingAccount::Unknown,
            created: Created::default(),
        }
    }
}

impl Setup {
    fn steps(&self) -> &'static [Step] {
        match self.intent {
            Some(Intent::Join) => &[Step::Intent, Step::Code, Step::Account],
            Some(Intent::Create | Intent::Sample) | None => {
                &[Step::Intent, Step::Name, Step::Faab, Step::Review, Step::Account]
            }
        }
    }

    fn current(&self) -> Step {
        self.steps()[self.step]
    }

    fn valid(&self) -> bool {
        match self.current() {
            Step::Intent => self.intent.is_some(),
            Step::Name => (3..=80).contains(&self.name.trim().encode_utf16().count()),
            Step::Faab => self.faab.is_some(),
            Step::Code => {
                let code = self.code.trim();
                code.len() == 12 && code.bytes().all(|b| b.is_ascii_hexdigit())
            }
            Step::Review => true,
            Step::Account => false,
        }
    }

    fn flow(&mut self, event: OnboardingFlowEvent) -> bool {
        let next = self.flow.transition(event);
        self.flow = next.as_ref().copied().unwrap_or(self.flow);
        next.is_ok()
    }

    fn account(&mut self, event: OnboardingAccountEvent) -> bool {
        let next = self.account.transition(event);
        self.account = next.as_ref().copied().unwrap_or(self.account);
        next.is_ok()
    }

    fn busy(&self) -> bool {
        self.flow == OnboardingFlow::Submitting || self.account == OnboardingAccount::Authenticating
    }

    fn done(&self) -> bool {
        self.flow == OnboardingFlow::Done
    }

    fn joining(&self) -> bool {
        self.intent == Some(Intent::Join)
    }

    fn progress(&self) -> u32 {
        if self.done() {
            return 100;
        }
        let position = self.step as f64 + if self.valid() { 0.5 } else { 0.0 };
        (10.0 + 90.0 * position / self.steps().len() as f64).round() as u32
    }

    fn next_label(&self) -> &'static str {
        match (self.done(), self.current(), self.intent) {
            (true, ..) => "Open your league",
            (false, Step::Account, intent) if self.account == OnboardingAccount::SignedIn => {
                if intent == Some(Intent::Join) { "Join league" } else { "Create league" }
            }
            (false, Step::Intent, Some(Intent::Sample)) => "Open the sample",
            (false, ..) => "Continue",
        }
    }
}

type Shared = Rc<RefCell<Setup>>;

thread_local! {
    static SETUP: RefCell<Option<Shared>> = const { RefCell::new(None) };
}

fn setup() -> Shared {
    SETUP.with_borrow_mut(|s| s.get_or_insert_with(Shared::default).clone())
}

/// False once the guide was closed or restarted, so late replies are dropped.
fn is_current(s: &Shared) -> bool {
    SETUP.with_borrow(|now| now.as_ref().is_some_and(|now| Rc::ptr_eq(now, s)))
}

fn dialog() -> Option<HtmlDialogElement> {
    by_id("pb-onboard")?.dyn_into().ok()
}

fn is_open() -> bool {
    dialog().is_some_and(|d| d.open())
}

// --- Screens --------------------------------------------------------------

const ICON_BACK: &str = r#"<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>"#;
const ICON_CLOSE: &str = r#"<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>"#;
const DIAGRAM: &str = r#"<svg class="ob-diagram ob-diagram-done" viewBox="0 0 120 64" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="20" cy="46" r="6"/><circle cx="46" cy="46" r="6"/><circle cx="72" cy="46" r="6"/><path d="M95 40l10 10M105 40 95 50"/><path class="ob-route" d="M46 38C46 22 62 14 82 16s26 4 30 0" stroke-dasharray="3 5"/><path d="M108 12l4 4-5 3"/></g></svg>"#;

fn input(label: &str, name: &str, kind: &str, extra: &str) -> String {
    format!(r#"<label class="ob-field"><span>{label}</span><input name="{name}" type="{kind}" {extra}></label>"#)
}

fn choice(group: &str, value: &str, title: &str, sub: &str, checked: bool) -> String {
    format!(
        r#"<button type="button" class="ob-choice" role="radio" aria-checked="{checked}" data-ob="{group}" data-v="{value}"><span class="ob-choice-mark" aria-hidden="true"></span><span><strong>{title}</strong><small>{sub}</small></span></button>"#
    )
}

fn screen(s: &Setup) -> String {
    if s.done() {
        return done_screen(s);
    }
    match s.current() {
        Step::Intent => {
            let option = |intent, value, title, sub| choice("intent", value, title, sub, s.intent == Some(intent));
            format!(
                r#"<h2 class="ob-q" tabindex="-1">What would you like to do?</h2><p class="ob-lede">Pick one. You can do the others later.</p><div class="ob-choices" role="radiogroup" aria-label="Choose a starting point">{}{}{}</div>"#,
                option(Intent::Create, "create", "Start a new league", "You’ll be the league manager"),
                option(Intent::Join, "join", "Join a league", "Use an invite code from your manager"),
                option(Intent::Sample, "sample", "Look around first", "Open the 12-team PPR sample workspace")
            )
        }
        Step::Name => format!(
            r#"<h2 class="ob-q" tabindex="-1">What’s your league called?</h2><p class="ob-lede">Good call. Every league needs a name your friends will recognise.</p>{}<p class="ob-hint" id="ob-name-hint">3–80 characters.</p>"#,
            input(
                "League name",
                "ob-name",
                "text",
                &format!(
                    r#"value="{}" maxlength="80" minlength="3" autocomplete="off" placeholder="e.g. Autumn Gridiron" aria-describedby="ob-name-hint""#,
                    esc(&s.name)
                )
            )
        ),
        Step::Faab => {
            let budgets = [
                (100, "$100", "The common default"),
                (200, "$200", "More room to bid"),
                (1000, "$1,000", "Finer-grained bids"),
                (0, "No FAAB", "$0 budget"),
            ];
            format!(
                r#"<h2 class="ob-q" tabindex="-1">How much FAAB should each team get?</h2><p class="ob-lede">Free-agent budget for blind waiver bids.</p><div class="ob-choices ob-grid" role="radiogroup" aria-label="FAAB budget">{}</div>"#,
                each(&budgets, |(v, title, sub)| choice("faab", &v.to_string(), title, sub, s.faab == Some(*v)))
            )
        }
        Step::Code => format!(
            r#"<h2 class="ob-q" tabindex="-1">Enter your invite code</h2><p class="ob-lede">Your league manager can find it on their Leagues page.</p>{}<p class="ob-hint" id="ob-code-hint">Twelve letters and numbers, like 3fa94c0b12de.</p>"#,
            input(
                "Invite code",
                "ob-code",
                "text",
                &format!(
                    r#"value="{}" maxlength="12" autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="latin" placeholder="12 characters" class="ob-mono" aria-describedby="ob-code-hint""#,
                    esc(&s.code)
                )
            )
        ),
        Step::Review => format!(
            r#"<h2 class="ob-q" tabindex="-1">Looks good. Here’s your league.</h2><p class="ob-lede">Nothing is saved yet. Your league is created on the last step.</p><dl class="ob-review"><div><dt>Name</dt><dd>{}</dd></div><div><dt>FAAB budget</dt><dd>{}</dd></div><div><dt>Scoring</dt><dd>PPR <small>set by the league engine</small></dd></div><div><dt>Teams</dt><dd>Up to 12 <small>set by the league engine</small></dd></div></dl>"#,
            esc(s.name.trim()),
            match s.faab.unwrap_or(0) {
                0 => "No FAAB ($0)".into(),
                n => format!("${}", grouped(f64::from(n))),
            }
        ),
        Step::Account => account_screen(s),
    }
}

fn done_screen(s: &Setup) -> String {
    let burst: String = "XOXOXOXO".chars().enumerate().map(|(i, c)| format!(r#"<i style="--i:{i}">{c}</i>"#)).collect();
    let (title, lede) = if s.joining() {
        ("You’re in.", "You joined the league on your account. Lineups, trades and messages are on the Leagues page.".into())
    } else {
        (
            "Your league is ready.",
            format!(
                "<strong>{}</strong> was created on your account. Share this invite code with your league mates:",
                esc(&s.created.name)
            ),
        )
    };
    format!(
        r#"<div class="ob-done" role="status">{DIAGRAM}<div class="ob-burst" aria-hidden="true">{burst}</div><h2 class="ob-q" tabindex="-1">{title}</h2><p class="ob-lede">{lede}</p>{}</div>"#,
        when(
            !s.created.code.is_empty(),
            format!(
                r#"<div class="ob-code"><code>{}</code><button type="button" class="pb-btn" data-ob-copy>Copy code</button></div>"#,
                esc(&s.created.code)
            )
        )
    )
}

fn account_screen(s: &Setup) -> String {
    let what = if s.joining() { "join this league" } else { "create your league" };
    match s.account {
        OnboardingAccount::Unknown | OnboardingAccount::Checking => {
            r#"<h2 class="ob-q" tabindex="-1">Checking your account…</h2><p class="pb-shimmer-wrap"><span class="pb-shimmer-text">Verifying session…</span></p>"#.into()
        }
        OnboardingAccount::SignedIn => format!(
            r#"<h2 class="ob-q" tabindex="-1">Last step: {}.</h2><p class="ob-lede">Signed in as <strong>{}</strong>. We’ll {what} on this account.</p>"#,
            if s.joining() { "join the league" } else { "create the league" },
            if s.email.is_empty() { "your account".into() } else { esc(&s.email) }
        ),
        OnboardingAccount::SignedOut | OnboardingAccount::Authenticating => {
            let register = s.form == AuthForm::Register;
            let tab = |value: &str, label: &str, on: bool| {
                format!(r#"<button type="button" data-ob-mode="{value}" aria-pressed="{on}">{label}</button>"#)
            };
            format!(
                r#"<h2 class="ob-q" tabindex="-1">Last step: sign in to {what}.</h2><p class="ob-lede">Leagues are saved to an account. Nothing has been saved yet.</p><div class="pb-seg ob-authseg" role="group" aria-label="Account">{}{}</div><form class="ob-auth" data-ob-auth novalidate>{}{}{}<button class="pb-btn pb-btn-primary ob-auth-submit">{}</button>{}</form>"#,
                tab("signin", "Sign in", !register),
                tab("register", "Create account", register),
                input("Email", "email", "email", r#"autocomplete="email" required"#),
                input(
                    if register { "Password · at least 8 characters" } else { "Password" },
                    "password",
                    "password",
                    &format!(
                        r#"autocomplete="{}" minlength="8" maxlength="128" required"#,
                        if register { "new-password" } else { "current-password" }
                    )
                ),
                when(
                    s.form == AuthForm::SignInWithCode,
                    input("Authenticator code", "code", "text", r#"inputmode="numeric" autocomplete="one-time-code" maxlength="8""#)
                ),
                if register { "Create account" } else { "Sign in" },
                when(register, r#"<p class="ob-hint">New accounts must verify their email before signing in. After that, come back to this guide or use the Leagues page.</p>"#)
            )
        }
    }
}

fn show_progress(d: &Element, percent: u32) {
    if let Some(bar) = find(d, ".ob-progress") {
        let _ = bar.set_attribute("aria-valuenow", &percent.to_string());
    }
    if let Some(fill) = find(d, ".ob-progress i").and_then(|el| el.dyn_into::<HtmlElement>().ok()) {
        let _ = fill.style().set_property("width", &format!("{percent}%"));
    }
}

fn render(focus_question: bool) {
    let Some(d) = dialog() else { return };
    let shared = setup();
    let s = shared.borrow();
    let (step, done, busy) = (s.current(), s.done(), s.busy());
    show_progress(&d, s.progress());
    if let Some(bar) = find(&d, ".ob-progress") {
        let text = if done { "Complete".into() } else { format!("Step {} of {}", s.step + 1, s.steps().len()) };
        let _ = bar.set_attribute("aria-valuetext", &text);
    }
    if let Some(back) = find(&d, "[data-ob-back]") {
        set_hidden(&back, s.step == 0 || done);
        set_disabled(&back, busy);
    }
    if let Some(close) = find(&d, "[data-ob-close]") {
        set_disabled(&close, s.flow == OnboardingFlow::Submitting);
    }
    if let Some(stage) = find(&d, ".ob-stage") {
        let shown = if done { "done" } else { step.key() };
        let enter = when(data(&stage, "shown") != shown, " ob-enter");
        let _ = stage.set_attribute("data-shown", shown);
        stage.set_inner_html(&format!(r#"<div class="ob-screen{enter}" data-step="{}">{}</div>"#, step.key(), screen(&s)));
    }
    if let Some(next) = find(&d, "[data-ob-next]") {
        next.set_text_content(Some(if busy { "Working…" } else { s.next_label() }));
        let on_account = step == Step::Account;
        let ready = done || if on_account { s.account == OnboardingAccount::SignedIn } else { s.valid() };
        set_disabled(&next, busy || !ready);
        let form_showing = matches!(s.account, OnboardingAccount::SignedOut | OnboardingAccount::Authenticating);
        set_hidden(&next, on_account && form_showing && !done);
    }
    if let Some(error) = find(&d, ".ob-error") {
        error.set_text_content(Some(&s.error));
        set_hidden(&error, s.error.is_empty());
    }
    if focus_question {
        let selector =
            if matches!(step, Step::Name | Step::Code) && !done { ".ob-stage input" } else { ".ob-q" };
        spawn_local(async move {
            sleep(16).await;
            if let Some(el) = dialog().and_then(|d| find(&d, selector)) {
                focus(&el);
            }
        });
    }
}

// --- Steps ----------------------------------------------------------------

fn check_account() {
    let s = setup();
    if !s.borrow_mut().account(OnboardingAccountEvent::Check) {
        return;
    }
    spawn_local(async move {
        let email = signed_in_email().await;
        if !is_current(&s) {
            return;
        }
        set_account(&s, email);
        render(false);
    });
}

async fn signed_in_email() -> Option<String> {
    fetch_auth_me().await.ok()?.user.map(|u| u.email)
}

/// Finishes a check or a sign-in. Returns whether there is a signed-in user.
fn set_account(s: &Shared, email: Option<String>) -> bool {
    let mut s = s.borrow_mut();
    let signed_in = email.is_some();
    s.email = email.unwrap_or_default();
    let event = match (signed_in, s.account) {
        (true, _) => OnboardingAccountEvent::ResolvedSignedIn,
        (false, OnboardingAccount::Authenticating) => OnboardingAccountEvent::AuthFailed,
        (false, _) => OnboardingAccountEvent::ResolvedSignedOut,
    };
    s.account(event);
    signed_in
}

fn next() {
    let shared = setup();
    if shared.borrow().busy() {
        return;
    }
    shared.borrow_mut().error.clear();
    let (done, step, intent) = {
        let s = shared.borrow();
        (s.done(), s.current(), s.intent)
    };
    if done {
        let id = shared.borrow().created.id.clone();
        close(Some("leagues"));
        if !id.is_empty() {
            dispatch_custom_event("gridiron:select-account-league", &json!(id));
        }
        return;
    }
    if step == Step::Intent && intent == Some(Intent::Sample) {
        if let Some(source) = by_id("workspace-source").filter(|el| value_of(el) != "sample") {
            set_value(&source, "sample");
            let bubbles = web_sys::EventInit::new();
            bubbles.set_bubbles(true);
            if let Ok(event) = Event::new_with_event_init_dict("change", &bubbles) {
                let _ = source.dispatch_event(&event);
            }
        }
        return close(Some("team"));
    }
    if step == Step::Account {
        let signed_in = shared.borrow().account == OnboardingAccount::SignedIn;
        if signed_in && shared.borrow_mut().flow(OnboardingFlowEvent::Submit) {
            render(false);
            spawn_local(submit(shared));
        }
        return;
    }
    if !shared.borrow().valid() {
        return;
    }
    shared.borrow_mut().step += 1;
    if shared.borrow().current() == Step::Account {
        check_account();
    }
    render(true);
}

async fn save_league(s: &Shared) -> Result<Created, ApiError> {
    let (path, body, name) = {
        let s = s.borrow();
        if s.joining() {
            ("/leagues/join", json!({"code": s.code.trim().to_lowercase()}), String::new())
        } else {
            let name = s.name.trim().to_string();
            ("/leagues", json!({"name": name, "faab": s.faab}), name)
        }
    };
    let reply = api_post(path, &body).await?;
    Ok(Created { id: reply.s("id"), code: if name.is_empty() { String::new() } else { reply.s("code") }, name })
}

async fn submit(s: Shared) {
    match save_league(&s).await {
        Ok(created) => {
            let id = created.id.clone();
            {
                let mut s = s.borrow_mut();
                s.created = created;
                s.flow(OnboardingFlowEvent::Complete);
            }
            if !id.is_empty() {
                save_selected_league(Some(&id));
                dispatch_custom_event("playbook:leagues-updated", &json!({ "id": id }));
            }
        }
        Err(e) => {
            let mut s = s.borrow_mut();
            s.flow(OnboardingFlowEvent::Fail);
            s.error = e.message;
            if e.code == "AUTH_REQUIRED" {
                s.error = "Your session ended. Sign in again to continue.".into();
                s.email.clear();
                s.account(OnboardingAccountEvent::SignOut);
            }
        }
    }
    if is_current(&s) {
        render(true);
    }
}

fn authenticate(form: &HtmlFormElement) {
    let body = form_values(form);
    let s = setup();
    if !body.has("email") || !body.has("password") {
        s.borrow_mut().error = "Enter your email and password.".into();
        return render(false);
    }
    if !s.borrow_mut().account(OnboardingAccountEvent::BeginAuth) {
        return;
    }
    s.borrow_mut().error.clear();
    let back = dialog().and_then(|d| find(&d, "[data-ob-back]"));
    for button in submit_button(form).iter().chain(&back) {
        set_disabled(button, true);
    }
    spawn_local(async move {
        let registering = s.borrow().form == AuthForm::Register;
        let result = if registering { register(&s, &body).await } else { sign_in(&s, &body).await };
        if let Err(e) = result {
            let mut s = s.borrow_mut();
            s.account(OnboardingAccountEvent::AuthFailed);
            let message = e.message.to_lowercase();
            if s.form == AuthForm::SignIn && ["code", "factor", "mfa"].iter().any(|word| message.contains(word)) {
                s.form = AuthForm::SignInWithCode;
            }
            s.error = e.message;
        } else if registering {
            return;
        }
        if is_current(&s) {
            render(false);
        }
    });
}

async fn register(s: &Shared, body: &Value) -> Result<(), ApiError> {
    let reply = api_post("/auth/register", &json!({"email": body.at("email"), "password": body.at("password")})).await?;
    set_account(s, None);
    if !is_current(s) {
        return Ok(());
    }
    s.borrow_mut().form = AuthForm::SignIn;
    render(false);
    if let Some(stage) = dialog().and_then(|d| find(&d, ".ob-stage")) {
        let message = if reply.has("message") { reply.e("message") } else { "Registration received.".into() };
        let note = format!(r#"<p class="ob-note" role="status">{message} Your league has not been created yet.</p>"#);
        let _ = stage.insert_adjacent_html("beforeend", &note);
    }
    Ok(())
}

async fn sign_in(s: &Shared, body: &Value) -> Result<(), ApiError> {
    let mut login = json!({"email": body.at("email"), "password": body.at("password")});
    if body.has("code") {
        login["code"] = body.at("code").clone();
    }
    let reply = api_post("/auth/login", &login).await?;
    let email = if reply.has("user") { Some(reply.s("user.email")) } else { signed_in_email().await };
    if !set_account(s, email) {
        s.borrow_mut().error = "Signed in, but your account could not be loaded. Try again.".into();
    }
    Ok(())
}

// --- Opening and closing --------------------------------------------------

fn create_dialog() -> Option<HtmlDialogElement> {
    let doc = document()?;
    let d: HtmlDialogElement = doc.create_element("dialog").ok()?.dyn_into().ok()?;
    d.set_id("pb-onboard");
    d.set_class_name("pb-onboard");
    let _ = d.set_attribute("aria-label", "Set up Playbook");
    d.set_inner_html(&format!(
        r#"<div class="ob-bg tex-grid" aria-hidden="true"></div><div class="ob-shell"><div class="ob-top"><button type="button" class="ob-icon" data-ob-back aria-label="Back">{ICON_BACK}</button><div class="ob-progress" role="progressbar" aria-label="Setup progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="10"><i></i></div><button type="button" class="ob-icon" data-ob-close aria-label="Close setup">{ICON_CLOSE}</button></div><div class="ob-stage" aria-live="polite"></div><p class="ob-error" role="alert" hidden></p></div><footer class="ob-foot"><button type="button" class="pb-btn pb-btn-primary pb-btn-edge" data-ob-next disabled>Continue</button></footer>"#
    ));
    doc.body()?.append_child(&d).ok()?;
    // `cancel` does not bubble, so it needs its own listener. The dialog is made once and kept.
    let on_cancel = Closure::<dyn Fn(Event)>::new(|e: Event| {
        e.prevent_default();
        close_if_idle();
    });
    let _ = d.add_event_listener_with_callback("cancel", on_cancel.as_ref().unchecked_ref());
    on_cancel.forget();
    Some(d)
}

fn set_page_class(on: bool) {
    if let Some(root) = document().and_then(|d| d.document_element()) {
        let _ = root.class_list().toggle_with_force("pb-onboarding", on);
    }
}

fn open() {
    let Some(d) = dialog().or_else(create_dialog) else { return };
    if !d.open() {
        let _ = d.show_modal();
        set_page_class(true);
    }
    if let Some(doc) = document() {
        doc.set_title("Set up · Playbook");
    }
    render(true);
}

/// Closing while the league is being saved would hide the result, so it waits.
fn close_if_idle() {
    if setup().borrow().flow != OnboardingFlow::Submitting {
        close(None);
    }
}

fn hide() {
    if let Some(d) = dialog().filter(|d| d.open()) {
        d.close();
    }
    set_page_class(false);
    SETUP.take();
}

fn close(to: Option<&str>) {
    let to = to.map_or_else(|| setup().borrow().return_to.clone(), str::to_string);
    hide();
    if hash() == "setup" {
        set_hash(&to);
    }
}

/// Opens or closes the guide to match the address.
pub fn follow_hash() {
    if hash() == "setup" {
        if !is_open() {
            let page = document().and_then(|d| d.document_element()).map(|root| data(&root, "page"));
            let page = page.filter(|p| !p.is_empty() && p != "setup").unwrap_or_else(|| "home".into());
            setup().borrow_mut().return_to = page;
        }
        open();
    } else if is_open() {
        hide();
    }
}

// --- Input ----------------------------------------------------------------

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(js_namespace = ["navigator", "clipboard"], js_name = writeText, catch)]
    async fn copy_text(text: &str) -> Result<JsValue, JsValue>;
}

pub fn on_click(target: &Element) {
    let Some(d) = closest(target, "#pb-onboard") else { return };
    let s = setup();
    if closest(target, "[data-ob-close]").is_some() {
        return close_if_idle();
    }
    if closest(target, "[data-ob-back]").is_some() {
        let can_go = s.borrow().step > 0 && s.borrow().flow == OnboardingFlow::Editing && !s.borrow().busy();
        if can_go {
            {
                let mut s = s.borrow_mut();
                s.step -= 1;
                s.error.clear();
            }
            render(true);
        }
        return;
    }
    if closest(target, "[data-ob-next]").is_some() {
        return next();
    }
    if let Some(button) = closest(target, "[data-ob-copy]") {
        let code = s.borrow().created.code.clone();
        return spawn_local(async move {
            let copied = copy_text(&code).await.is_ok();
            button.set_text_content(Some(if copied { "Copied" } else { "Select and copy the code" }));
        });
    }
    if let Some(tab) = closest(target, "[data-ob-mode]") {
        if s.borrow().busy() {
            return;
        }
        {
            let mut s = s.borrow_mut();
            s.form = if data(&tab, "ob-mode") == "register" { AuthForm::Register } else { AuthForm::SignIn };
            s.error.clear();
        }
        render(false);
        if let Some(first) = find(&d, ".ob-auth input") {
            focus(&first);
        }
        return;
    }
    if let Some(option) = closest(target, ".ob-choice") {
        if s.borrow().flow == OnboardingFlow::Editing {
            choose(&d, &s, &option);
        }
    }
}

fn choose(d: &Element, s: &Shared, option: &Element) {
    let value = data(option, "v");
    let intent = match value.as_str() {
        "create" => Some(Intent::Create),
        "join" => Some(Intent::Join),
        "sample" => Some(Intent::Sample),
        _ => None,
    };
    {
        let mut s = s.borrow_mut();
        match data(option, "ob").as_str() {
            "intent" if s.intent != intent => {
                s.intent = intent;
                s.step = 0;
            }
            "faab" => s.faab = value.parse().ok(),
            _ => {}
        }
    }
    render(false);
    if let Some(chosen) = find(d, &format!(r#".ob-choice[data-v="{value}"]"#)) {
        focus(&chosen);
    }
}

pub fn on_keydown(event: &Event, target: &Element) {
    let Some(d) = closest(target, "#pb-onboard") else { return };
    let Some(key) = event.dyn_ref::<KeyboardEvent>().map(KeyboardEvent::key) else { return };
    let forward = matches!(key.as_str(), "ArrowDown" | "ArrowRight");
    if let Some(option) = closest(target, ".ob-choice") {
        if forward || matches!(key.as_str(), "ArrowUp" | "ArrowLeft") {
            event.prevent_default();
            let all = find_all(&d, ".ob-choice");
            let here = all.iter().position(|el| el.is_same_node(Some(&option))).unwrap_or(0);
            let to = (here + if forward { 1 } else { all.len() - 1 }) % all.len();
            focus(&all[to]);
            if let Some(el) = all[to].dyn_ref::<HtmlElement>() {
                el.click();
            }
            return;
        }
    }
    if key == "Enter" && target.matches(".ob-stage input").unwrap_or(false) && closest(target, "form").is_none() {
        event.prevent_default();
        next();
    }
}

pub fn on_input(target: &Element) {
    let Some(d) = closest(target, "#pb-onboard") else { return };
    let s = setup();
    match target.get_attribute("name").as_deref() {
        Some("ob-name") => s.borrow_mut().name = value_of(target),
        Some("ob-code") => s.borrow_mut().code = value_of(target),
        _ => return,
    }
    let (valid, progress) = (s.borrow().valid(), s.borrow().progress());
    if let Some(next) = find(&d, "[data-ob-next]") {
        set_disabled(&next, !valid);
    }
    show_progress(&d, progress);
}

pub fn on_submit(form: &HtmlFormElement) -> bool {
    let is_auth = form.has_attribute("data-ob-auth") && query_selector("#pb-onboard [data-ob-auth]").is_some();
    if is_auth {
        authenticate(form);
    }
    is_auth
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_step_checks_its_own_field() {
        let mut s = Setup::default();
        assert!(!s.valid());
        s.intent = Some(Intent::Join);
        assert!(s.valid());
        assert_eq!(s.progress(), 25);
        s.step = 1;
        s.code = " 3FA94c0b12de ".into();
        assert!(s.valid());
        s.code = "3fa94c0b12dg".into();
        assert!(!s.valid());
        s.intent = Some(Intent::Create);
        s.name = "ab ".into();
        assert!(!s.valid());
        s.name = "abc".into();
        assert!(s.valid());
    }

    #[test]
    fn a_league_is_only_sent_once() {
        let mut s = Setup::default();
        assert!(s.flow(OnboardingFlowEvent::Submit));
        assert!(!s.flow(OnboardingFlowEvent::Submit));
        assert!(s.flow(OnboardingFlowEvent::Complete));
        assert!(!s.flow(OnboardingFlowEvent::Fail));
        assert!(s.done());
    }
}
