//! The app shell: routes, header, workspace switcher, the sample Players page,
//! comparison bar, modal window and toast.

use std::cell::RefCell;

use playbook_core::js::{locale_compare, to_number};
use playbook_core::sample::{
    sample_player, sample_player_owner, sample_week_host_projection, sample_week_projection, SampleLeague,
    SampleLeagueMember, SamplePlayer, SAMPLE_PLAYERS,
};
use serde_json::{json, Value};
use wasm_bindgen::prelude::Closure;
use wasm_bindgen::JsCast;
use web_sys::{Element, Event, HtmlInputElement, HtmlSelectElement, KeyboardEvent};

use crate::assistant::{close_assistant_drawer,open_assistant_drawer};
use crate::dom::{
    active_element, after, animate, attr, by_id, class, closest, connected, contains, create, css_escape, data, id_of,
    dialog_open, doc, emit, esc, find, find_all, fixed, focus, focus_quietly, frame, hash, initials, key_of, media,
    motion_off, on_document, on_document_capture, on_window, page_all, palette, pick, portrait_img, q, rect, root,
    same, set_hidden, set_text, style, target_element, text_of, unattr, unstyle, value_of, win, within,
    Timer, EASE,
};
use crate::hooks::after_render;
use crate::player_card::open_player_card;
use crate::sample;
use crate::saved::util::{download, event_detail, set_hash};
use crate::state::{
    storage_set_json, AppState, OverlayState, SharedState, SortKey, WorkspaceMode, SAMPLE_WEEK, STORAGE_DATA_MODE,
    STORAGE_WATCH,
};

pub use crate::dialogs::{open_confirm_dialog, open_prompt_dialog};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Route {
    Home,
    Overview,
    Team,
    Matchup,
    Players,
    Lab,
    Standings,
    Transactions,
    Draft,
    Leagues,
    Commish,
    Account,
    Admin,
}

impl Route {
    pub const ALL: [Self; 13] = [
        Self::Home,
        Self::Overview,
        Self::Team,
        Self::Players,
        Self::Lab,
        Self::Account,
        Self::Leagues,
        Self::Draft,
        Self::Admin,
        Self::Matchup,
        Self::Transactions,
        Self::Standings,
        Self::Commish,
    ];

    pub fn from_id(id: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|route| route.id() == id)
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::Home => "home",
            Self::Overview => "overview",
            Self::Team => "team",
            Self::Matchup => "matchup",
            Self::Players => "players",
            Self::Lab => "lab",
            Self::Standings => "standings",
            Self::Transactions => "transactions",
            Self::Draft => "draft",
            Self::Leagues => "leagues",
            Self::Commish => "commish",
            Self::Account => "account",
            Self::Admin => "admin",
        }
    }

    pub(crate) const fn title(self) -> &'static str {
        match self {
            Self::Home => "Home",
            Self::Overview => "Overview",
            Self::Team => "My Team",
            Self::Matchup => "Matchup",
            Self::Players => "Players",
            Self::Lab => "Projections",
            Self::Standings => "Standings",
            Self::Transactions => "Transactions",
            Self::Draft => "Draft",
            Self::Leagues => "Leagues",
            Self::Commish => "Commish Tools",
            Self::Account => "Account",
            Self::Admin => "Admin",
        }
    }

    /// The one navigation item that is marked current for this page.
    const fn owner(self) -> &'static str {
        match self {
            Self::Standings | Self::Transactions | Self::Draft | Self::Leagues | Self::Commish | Self::Admin => "league",
            other => other.id(),
        }
    }

    /// Pages the sample workspace can draw into `#platform-page`.
    pub const fn in_sample(self) -> bool {
        !matches!(self, Self::Home | Self::Players | Self::Account | Self::Admin)
    }

    /// Pages drawn by the shell itself rather than the workspace.
    fn drawn_here(self, sample: bool) -> bool {
        self == Self::Home || self == Self::Players && sample
    }
}

/// The shell's own modal window. `return_focus` is the control that opened it.
enum Modal {
    Closed,
    Open { return_focus: Option<Element> },
}

thread_local! {
    static APP: SharedState = AppState::new_shared(
        Route::from_id(&hash()).unwrap_or(Route::Home),
        win().location().search().is_ok_and(|s| s.trim_start_matches('?').split('&').any(|p| p == "demo=live")),
    );
    static MODAL: RefCell<Modal> = const { RefCell::new(Modal::Closed) };
    static TOAST: RefCell<Option<Timer>> = const { RefCell::new(None) };
    static COMPARE_WATCH: RefCell<Option<ResizeWatch>> = const { RefCell::new(None) };
}

pub fn app() -> SharedState {
    APP.with(Clone::clone)
}

fn with<T>(f: impl FnOnce(&mut AppState) -> T) -> T {
    APP.with(|app| f(&mut app.borrow_mut()))
}

pub fn is_sample() -> bool {
    with(|s| s.workspace.is_sample())
}

pub fn route() -> Route {
    with(|s| s.route)
}

/// Key of the sample matchup last chosen.
pub fn sample_league() -> String {
    with(|s| s.sample_league.clone())
}

pub fn week() -> u8 {
    with(|s| s.workspace.active_week())
}

pub fn league() -> SampleLeague {
    sample::league(&sample_league())
}

// --- Small shared pieces --------------------------------------------------

/// Calls back whenever an element changes size, until dropped.
pub struct ResizeWatch {
    observer: web_sys::ResizeObserver,
    _callback: Closure<dyn FnMut()>,
}

impl ResizeWatch {
    pub fn new(el: &Element, f: impl FnMut() + 'static) -> Option<Self> {
        let callback = Closure::<dyn FnMut()>::new(f);
        let observer = web_sys::ResizeObserver::new(callback.as_ref().unchecked_ref()).ok()?;
        observer.observe(el);
        Some(Self { observer, _callback: callback })
    }
}

impl Drop for ResizeWatch {
    fn drop(&mut self) {
        self.observer.disconnect();
    }
}

fn sync_compare_offset() {
    match q("#compare-root .compare-bar") {
        None => unstyle(&root(), "--compare-bar-h"),
        Some(bar) => {
            let height = rect(&bar).height().ceil();
            if height > 0.0 {
                style(&root(), "--compare-bar-h", &format!("{height}px"));
            }
        }
    }
}

fn sync_header_offset() {
    let height = q(".dashboard-header").map_or(0.0, |h| rect(&h).height().round());
    if height > 0.0 {
        style(&root(), "--header-h", &format!("{height}px"));
    }
}

pub fn toast(message: &str) {
    sync_compare_offset();
    let Some(el) = by_id("toast") else { return };
    el.set_text_content(Some(message));
    class(&el, "show", true);
    TOAST.set(Timer::once(3300.0, move || class(&el, "show", false)));
}

pub fn show_modal(title: &str, body: &str) {
    close_modal(false);
    let Some(host) = by_id("modal-root") else { return };
    MODAL.set(Modal::Open { return_focus: active_element() });
    host.set_inner_html(&format!(
        r#"<div class="overlay modal-overlay" data-close-modal></div><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-header"><h2 id="modal-title">{title}</h2><button class="icon-button" data-close-modal aria-label="Close dialog">✕</button></div>{body}</section>"#
    ));
    if let Some(close) = find(&host, ".modal [data-close-modal]") {
        focus(&close);
    }
    emit("gridiron:render");
}

pub fn close_modal(restore: bool) {
    let was = MODAL.replace(Modal::Closed);
    if let Some(host) = by_id("modal-root") {
        match find(&host, ".modal").filter(|_| !motion_off()) {
            Some(panel) => {
                animate(
                    &panel,
                    json!([{"opacity": 1, "transform": "translate(-50%, -50%) scale(1)"}, {"opacity": 0, "transform": "translate(-50%, -48%) scale(0.975)"}]),
                    json!({"duration": 150, "easing": EASE, "fill": "forwards"}),
                );
                if let Some(scrim) = find(&host, ".overlay") {
                    animate(&scrim, json!([{"opacity": 1}, {"opacity": 0}]), json!({"duration": 150, "fill": "forwards"}));
                }
                after(155, move || {
                    if contains(&host, Some(&panel)) {
                        host.set_inner_html("");
                    }
                });
            }
            None => host.set_inner_html(""),
        }
    }
    if let Modal::Open { return_focus: Some(opener) } = was {
        if restore && connected(&opener) {
            focus(&opener);
        }
    }
}

pub fn chart_slot(kind: &str, values: &Value, label: &str) -> String {
    let labels = json!({"model": "Your model", "baseline": "Sample host", "context": "PPR projected points / illustrative context"});
    format!(
        r#"<div class="bklit-slot" data-bklit-chart="{kind}" data-values="{}" data-labels="{}" role="group" aria-label="{}"><div class="chart-loading-note pb-chart-loading"><span class="pb-chart-loading-line" aria-hidden="true"></span><span class="pb-shimmer-text">Loading chart…</span></div></div>"#,
        esc(&values.to_string()),
        esc(&labels.to_string()),
        esc(label)
    )
}

// --- Navigation -----------------------------------------------------------

const DIRECT_LINKS: [(&str, &str); 5] = [
    ("overview", "Overview"),
    ("team", "My team"),
    ("matchup", "Matchup"),
    ("players", "Players"),
    ("lab", "Projections"),
];
const LEAGUE_LINKS: [(&str, &str, &str); 5] = [
    ("standings", "Standings", "Records, points and rosters"),
    ("transactions", "Transactions", "Adds, drops, waivers, trades"),
    ("draft", "Draft room", "Shared picks and private queues"),
    ("leagues", "League hub", "Chat and membership"),
    ("commish", "League settings", "Schedule and commissioner tools"),
];

fn navigation(page: Route) -> String {
    let owner = page.owner();
    let direct: String = DIRECT_LINKS
        .iter()
        .map(|(id, title)| {
            let current = pick(owner == *id, r#" class="is-current" aria-current="page""#, "");
            format!(r##"<a href="#{id}" data-nav="{id}"{current}>{title}</a>"##)
        })
        .collect();
    let league: String = LEAGUE_LINKS
        .iter()
        .map(|(id, name, description)| {
            let current = pick(page.id() == *id, r#" class="is-current""#, "");
            format!(r##"<a href="#{id}" data-nav="{id}"{current}><strong>{name}</strong><small>{description}</small></a>"##)
        })
        .collect();
    let inside = owner == "league";
    format!(
        r#"{direct}<details class="taskbar-menu{}" data-taskbar-group="league"><summary{}>League<svg class="taskbar-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg></summary><div class="taskbar-popover">{league}</div></details>"#,
        pick(inside, " is-current", ""),
        pick(inside, r#" aria-current="page""#, ""),
    )
}

fn mark_current(el: &Element, on: bool) {
    if on {
        attr(el, "aria-current", "page");
    } else {
        unattr(el, "aria-current");
    }
}

const PHONE: &str = "(max-width:900px)";

/// Exactly one item is current: the bottom tabs own that on phones, the header elsewhere.
pub fn sync_nav_owners(owner: &str) {
    let phone = media(PHONE);
    if let Some(brand) = q(".dashboard-brand") {
        mark_current(&brand, owner == "home");
    }
    if let Some(avatar) = q(".op-avatar:not(.static)") {
        mark_current(&avatar, owner == "account" && !phone);
    }
    let Some(nav) = by_id("navigation") else { return };
    if phone {
        for el in find_all(&nav, r#"[aria-current="page"]"#) {
            unattr(&el, "aria-current");
        }
    } else if owner != "home" && owner != "account" {
        let target = if owner == "league" {
            find(&nav, ".taskbar-menu>summary")
        } else {
            find(&nav, &format!(r#"a[data-nav="{owner}"]"#))
        };
        if let Some(target) = target {
            attr(&target, "aria-current", "page");
        }
    }
}

const TABS: [(&str, &str, &[&str]); 5] = [
    ("matchup", "Matchup", &["matchup"]),
    ("team", "My team", &["team"]),
    ("players", "Players", &["players"]),
    ("standings", "League", &["standings", "transactions", "draft", "leagues", "commish", "admin"]),
    ("account", "More", &["account", "overview", "lab"]),
];

fn build_tab_bar() {
    let nav = create("nav", "m-tabbar");
    attr(&nav, "aria-label", "Primary");
    let links: String =
        TABS.iter().map(|(id, label, _)| format!(r##"<a href="#{id}" data-m-tab="{id}">{label}</a>"##)).collect();
    nav.set_inner_html(&links);
    if let Some(host) = q(".app-shell") {
        let _ = host.append_child(&nav);
    }
}

fn sync_tab_bar() {
    let hash = hash();
    let page = hash.split(['/', '?']).next().filter(|p| !p.is_empty()).unwrap_or("home");
    let phone = media(PHONE);
    class(&root(), "m-has-tabbar", page != "home");
    for link in page_all(".m-tabbar a") {
        let id = data(&link, "m-tab");
        let on = TABS.iter().any(|(tab, _, pages)| *tab == id && pages.contains(&page));
        class(&link, "is-current", on);
        mark_current(&link, on && phone);
    }
    let owner = match page {
        "setup" => "home",
        other => Route::from_id(other).map(Route::owner).unwrap_or(other),
    };
    sync_nav_owners(owner);
}

/// Score slots with nothing supplied read as a quiet label instead of a giant number.
fn mark_missing() {
    const SLOTS: &str =
        ".nfl-header-score strong,.nfl-match-team strong,.ghost-preview-grid strong,.op-stat strong";
    for el in page_all(SLOTS) {
        let text = text_of(&el).trim().to_lowercase();
        class(&el, "is-missing", matches!(text.as_str(), "not supplied" | "unavailable" | "—" | "-" | "n/a"));
    }
}

/// The league name can be cut off on narrow screens, so the full name is also its tooltip.
fn sync_league_title() {
    let Some(current) = by_id("league-current") else { return };
    let Some(summary) = closest(&current, "summary") else { return };
    let name = text_of(&current).trim().to_string();
    if summary.get_attribute("title").unwrap_or_default() != name {
        attr(&summary, "title", &name);
        attr(&summary, "aria-label", &format!("Choose league (current: {name})"));
    }
}

fn sync_week_select() {
    let Some(select) = by_id("week-select").and_then(|e| e.dyn_into::<HtmlSelectElement>().ok()) else { return };
    let label = closest(&select, ".menu-week");
    let note = label.as_ref().and_then(|l| find(l, ".menu-week-note"));
    let shown = data(&select, "mode");
    match with(|s| s.workspace.clone()) {
        WorkspaceMode::Saved { week, .. } => {
            if shown != "saved" {
                let options: String = (1..=18).map(|n| format!(r#"<option value="{n}">Week {n}</option>"#)).collect();
                select.set_inner_html(&options);
                attr(&select, "data-mode", "saved");
            }
            select.set_disabled(false);
            unattr(&select, "aria-describedby");
            select.set_value(&week.to_string());
            if let Some(note) = note {
                note.remove();
            }
        }
        WorkspaceMode::SampleFixed { .. } => {
            if shown != "sample-fixed" {
                select.set_inner_html(r#"<option value="8" selected>Week not stated · Screenshot fixture</option>"#);
                attr(&select, "data-mode", "sample-fixed");
            }
            select.set_disabled(true);
            select.set_value(&SAMPLE_WEEK.to_string());
            let Some(label) = label else { return };
            let note = note.unwrap_or_else(|| {
                let note = create("small", "menu-week-note");
                note.set_id("week-select-note");
                let _ = label.append_child(&note);
                note
            });
            note.set_text_content(Some("Fixed to your screenshot fixture; switch to Saved leagues for Weeks 1–18."));
            attr(&select, "aria-describedby", "week-select-note");
        }
    }
}

// --- Rendering ------------------------------------------------------------

/// Draws the page for the current route, then lets the workspace fill it in.
pub fn render() {
    let (page, sample, saved_name) = with(|s| {
        let name = match &s.workspace {
            WorkspaceMode::Saved { saved_league_name, .. } => Some(saved_league_name.clone()),
            WorkspaceMode::SampleFixed { .. } => None,
        };
        (s.route, s.workspace.is_sample(), name)
    });
    let html = root();
    let chosen = sample_league();
    class(&html,"pb-players-sheet",sample && page==Route::Players);
    class(&html, "landing-active", page == Route::Home);
    doc().set_title(&format!("{} · Playbook", page.title()));
    if let Some(nav) = by_id("navigation") {
        nav.set_inner_html(&navigation(page));
    }
    sync_nav_owners(page.owner());
    set_text("page-label", page.title());
    set_text("league-label", &league().name);
    sync_week_select();
    sync_header_offset();
    set_text("league-current", &saved_name.unwrap_or_else(|| league().name));
    attr(&html, "data-workspace", if sample { "sample" } else { "saved" });
    attr(&html, "data-page", page.id());
    if let Some(source) = by_id("workspace-source") {
        crate::dom::set_value(&source, if sample { "sample" } else { "saved" });
    }
    for check in page_all("[data-league-check]") {
        set_hidden(&check, !sample || data(&check, "league-check") != chosen);
    }
    for button in page_all("[data-league]") {
        class(&button, "active", sample && data(&button, "league") == chosen);
    }
    let body = if page == Route::Home {
        home_page()
    } else if page.drawn_here(sample) {
        players_page()
    } else {
        r#"<section id="platform-page" aria-live="polite" aria-busy="true"><p class="pb-shimmer-wrap"><span class="pb-shimmer-text">Loading Playbook…</span></p></section>"#.into()
    };
    if let Some(content) = by_id("content") {
        content.set_inner_html(&format!(r#"<div class="content-reveal">{body}</div>"#));
    }
    set_text("source-footer", "Randomized sample season · Week 7 complete · Not actual NFL results");
    render_compare_bar();
    emit("gridiron:render");
}

fn home_page() -> String {
    let league = league();
    let phone = if crate::prefs::framed() { "" } else { include_str!("../templates/home-phone.html") };
    include_str!("../templates/home.html")
        .replace("{{LEAGUE}}", &esc(&league.name))
        .replace("{{OPPONENT}}", &esc(&league.opponent))
        .replace("{{PHONE}}", phone)
}

pub fn navigate(to: Route) {
    with(|s| {
        s.route = to;
        s.player_filters.leave_page();
    });
    set_hash(to.id());
    render();
    win().scroll_to_with_x_and_y(0.0, 0.0);
}

/// Switches between saved leagues and the sample, and remembers the choice.
pub fn use_sample(sample: bool) {
    with(|s| s.use_sample(sample));
    storage_set_json(STORAGE_DATA_MODE, &if sample { "sample" } else { "saved" });
}

fn choose_sample_league(key: &str) {
    with(|s| {
        s.sample_league = key.to_string();
        s.compare.clear();
    });
    use_sample(true);
    close_drawer();
    render();
    toast(&format!("Switched to {}", league().name));
}

fn close_drawer() {
    if with(|s| s.overlay) == OverlayState::DrawerAssistant {
        close_assistant_drawer(&app());
    }
}

fn set_week(week: u8) {
    with(|s| {
        if let WorkspaceMode::Saved { week: current, .. } = &mut s.workspace {
            *current = week.clamp(1, 18);
        }
    });
}

// --- Sample Players page --------------------------------------------------

pub fn projection(p: &SamplePlayer) -> f64 {
    sample_week_projection(p.id, i32::from(SAMPLE_WEEK), None).unwrap_or(f64::NAN)
}

fn host(p: &SamplePlayer) -> f64 {
    sample_week_host_projection(p.id, i32::from(SAMPLE_WEEK)).unwrap_or(f64::NAN)
}

pub(crate) fn owner_of(id: &str) -> Option<SampleLeagueMember> {
    sample_player_owner(id, &league(), sample::saved_workspace(&sample_league()).as_ref())
}

/// The Players table after every filter, in the chosen order.
pub fn filtered() -> Vec<&'static SamplePlayer> {
    let (f, watch) = with(|s| (s.player_filters.clone(), s.watch.clone()));
    let query = f.query.to_lowercase();
    let mut rows: Vec<&SamplePlayer> = SAMPLE_PLAYERS
        .iter()
        .filter(|p| {
            let points = projection(p);
            (f.nfl_team == "ALL" || p.team == f.nfl_team)
                && (f.health == "all" || p.questionable == (f.health == "questionable"))
                && (f.min_points.is_empty() || points >= to_number(&f.min_points))
                && (f.max_points.is_empty() || points <= to_number(&f.max_points))
                && match f.position.as_str() {
                    "ALL" => true,
                    "FLEX" => matches!(p.pos, "RB" | "WR" | "TE"),
                    pos => p.pos == pos,
                }
                && format!("{} {}", p.name, p.team).to_lowercase().contains(&query)
                && match f.availability.as_str() {
                    "available" => owner_of(p.id).is_none(),
                    "roster" => owner_of(p.id).is_some_and(|o| o.is_user),
                    "watch" => watch.iter().any(|id| id == p.id),
                    _ => true,
                }
        })
        .collect();
    rows.sort_by(|a, b| {
        let order = match f.sort {
            SortKey::Projection => projection(a).total_cmp(&projection(b)),
            SortKey::Delta => (projection(a) - host(a)).total_cmp(&(projection(b) - host(b))),
            SortKey::Name => locale_compare(a.name, b.name),
        };
        if f.sort_desc { order.reverse() } else { order }
    });
    rows
}

fn player_cell(p: &SamplePlayer) -> String {
    let (primary, _, ink) = palette(p.team);
    format!(
        r#"<div class="player-cell" style="--player-team:{primary}"><span class="player-avatar" style="--team-edge:{primary}">{}{}</span><div><button class="player-name" data-detail="{id}">{}</button><div class="player-meta"><span class="pos-tag mobile-pos" data-position="{pos}">{pos}</span><span class="team-badge" style="--team:{primary};--team-ink:{ink}">{}</span><span class="desk-pos"> · {pos}</span>{}</div></div></div>"#,
        esc(&initials(p.name)),
        portrait_img(p.id),
        esc(p.name),
        esc(p.team),
        pick(p.questionable, r#" <span class="tag q" title="Questionable · sample designation, not a live injury report">Q</span><span class="op-badge-src">sample</span>"#, ""),
        id = p.id,
        pos = p.pos,
    )
}

fn player_row(p: &SamplePlayer) -> String {
    let (watched, compared) = with(|s| (s.watch.iter().any(|w| w == p.id), s.compare.iter().any(|c| c == p.id)));
    let delta = projection(p) - host(p);
    let (owner_class, owner) = match owner_of(p.id) {
        Some(o) if o.is_user => ("rostered", "My roster"),
        Some(_) => ("", "Rostered"),
        None => ("available", "Available"),
    };
    format!(
        r#"<tr><td>{}</td><td><span class="position {pos}">{pos}</span></td><td><span>{}</span><small class="player-meta">{} ET · sample</small></td><td class="number model-points">{}</td><td class="number muted">{}</td><td class="number"><span class="delta {}">{}{}</span></td><td><span class="availability {owner_class}">{owner}</span></td><td><div class="row-actions"><button class="watch-button {}" data-watch="{id}" aria-label="{} {name}" aria-pressed="{watched}">{}</button><input type="checkbox" data-compare="{id}" aria-label="Compare {name}" {}></div></td></tr>"#,
        player_cell(p),
        p.opp,
        p.time,
        fixed(projection(p), 1),
        fixed(host(p), 1),
        if delta > 0.0 { "up" } else if delta < 0.0 { "down" } else { "" },
        pick(delta > 0.0, "+", ""),
        fixed(delta, 1),
        pick(watched, "on", ""),
        pick(watched, "Unwatch", "Watch"),
        pick(watched, "★", "☆"),
        pick(compared, "checked", ""),
        pos = p.pos,
        id = p.id,
        name = esc(p.name),
    )
}

fn options(current: &str, all: &[(&str, &str)]) -> String {
    all.iter()
        .map(|(value, label)| {
            format!(r#"<option value="{value}" {}>{label}</option>"#, pick(*value != "all" && *value == current, "selected", ""))
        })
        .collect()
}

fn players_page() -> String {
    let f = with(|s| s.player_filters.clone());
    let mut teams: Vec<&str> = SAMPLE_PLAYERS.iter().map(|p| p.team).collect();
    teams.sort_unstable();
    teams.dedup();
    let teams: String =
        teams.iter().map(|t| format!("<option {}>{t}</option>", pick(*t == f.nfl_team, "selected", ""))).collect();
    let tabs: String = ["ALL", "QB", "RB", "WR", "TE", "FLEX"]
        .iter()
        .map(|pos| {
            let on = f.position == *pos;
            format!(
                r#"<button class="tab {}" data-position="{pos}" aria-pressed="{on}">{}</button>"#,
                pick(on, "active", ""),
                if *pos == "ALL" { "All" } else { pos }
            )
        })
        .collect();
    let rows = filtered();
    let sorted = |key: SortKey| match (f.sort == key, f.sort_desc) {
        (false, _) => ("none", "↕"),
        (true, true) => ("descending", "↓"),
        (true, false) => ("ascending", "↑"),
    };
    let (name, points, delta) = (sorted(SortKey::Name), sorted(SortKey::Projection), sorted(SortKey::Delta));
    let body: String = if rows.is_empty() {
        r#"<tr><td colspan="8" class="empty">No players match these filters. Try another position or search.</td></tr>"#.into()
    } else {
        rows.iter().map(|p| player_row(p)).collect()
    };
    let count = rows.len();
    let (quick,meta,toggle)=crate::filters::toolbar(&f,count);
    format!(
        r#"<div class="page-heading"><div><div class="eyebrow" style="margin-bottom:9px">PLAYBOOK / NFL</div><h1>Players</h1><p>Compare PPR forecasts, inspect the differences, and build your shortlist.</p></div><div class="heading-actions"><span class="demo-tag">SAMPLE PLAYER POOL</span></div></div><section class="panel table-panel op-filterable"><div class="panel-header"><div class="table-title"><h2>Player research</h2><span class="count-badge">{count} PLAYERS</span></div></div><div class="interactive-toolbar op-filter-body" id="op-filter-body-0"><label>NFL team<select id="nfl-team"><option value="ALL">All teams</option>{teams}</select></label><label>Status<select id="player-health">{}</select></label><label>Min projected PPR<input id="min-points" type="number" min="0" max="200" step="0.1" value="{}"></label><label>Max projected PPR<input id="max-points" type="number" min="0" max="200" step="0.1" value="{}"></label><button id="reset-player-filters">Reset player filters</button></div><div class="table-toolbar pb-searchbar"><div class="tabs" role="group" aria-label="Filter by position">{tabs}</div>{quick}<div class="filter-controls"><label class="sr-only" for="availability">Player availability</label><select class="filter-select" id="availability">{}</select><label class="search-box"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/></svg><span class="sr-only">Search players</span><input id="player-search" aria-keyshortcuts="/" placeholder="Search players…" value="{}" type="search" autocomplete="off">{meta}</label></div>{toggle}</div><div class="table-scroll"><table><thead><tr><th aria-sort="{}"><button data-sort="name">Player {}</button></th><th>Pos</th><th>Matchup</th><th class="number" aria-sort="{}"><button data-sort="projection">Playbook model {}</button></th><th class="number">Sleeper sample</th><th class="number" aria-sort="{}"><button data-sort="delta">Difference {}</button></th><th>Availability</th><th><span class="sr-only">Watch and compare</span></th></tr></thead><tbody>{body}</tbody></table></div><div class="table-bottom"><span>Illustrative forecasts and availability. Not live NFL data.</span><span>{count} of {count} players · Week {SAMPLE_WEEK}</span></div></section>"#,
        options(&f.health, &[("all", "All statuses"), ("healthy", "No sample designation"), ("questionable", "Questionable · sample")]),
        esc(&f.min_points),
        esc(&f.max_points),
        options(&f.availability, &[("all", "All availability"), ("available", "Available"), ("roster", "My roster"), ("watch", "Watchlist")]),
        esc(&f.query),
        name.0,
        name.1,
        points.0,
        points.1,
        delta.0,
        delta.1,
    )
}

fn render_compare_bar() {
    let chosen = with(|s| s.compare.len());
    class(&root(), "has-compare-bar", chosen > 0);
    let Some(host) = by_id("compare-root") else { return };
    host.set_inner_html(&if chosen == 0 {
        String::new()
    } else {
        format!(
            r#"<div class="compare-bar"><span>{chosen}/2 selected{}</span><button class="button primary small" id="compare-now" {}>Compare players ↗</button><button class="icon-button" id="clear-compare" aria-label="Clear comparison">✕</button></div>"#,
            pick(chosen == 1, " · Choose another player", ""),
            pick(chosen != 2, "disabled", ""),
        )
    });
    COMPARE_WATCH.set(find(&host, ".compare-bar").and_then(|bar| ResizeWatch::new(&bar, sync_compare_offset)));
    sync_compare_offset();
    frame(|_| sync_compare_offset());
    emit("gridiron:overlay");
}

fn open_comparison() {
    let chosen: Vec<&SamplePlayer> = with(|s| s.compare.clone()).iter().filter_map(|id| sample_player(id)).collect();
    let [a, b] = chosen[..] else { return };
    let last = |name: &str| name.split(' ').next_back().unwrap_or_default().to_string();
    let values: Vec<Value> = [a, b]
        .iter()
        .map(|p| json!({"label": last(p.name), "model": projection(p), "baseline": host(p)}))
        .collect();
    let columns: String = [a, b]
        .iter()
        .map(|p| {
            format!(
                r#"<div><span class="position {pos}">{pos}</span><h3 style="margin-top:12px">{}</h3><strong>{}</strong><small>model projected points</small><p class="muted" style="font-size:10px;margin-top:15px">Sleeper sample: {}</p></div>"#,
                esc(p.name),
                fixed(projection(p), 1),
                fixed(host(p), 1),
                pos = p.pos,
            )
        })
        .collect();
    let gap = projection(a) - projection(b);
    let (an, bn) = (esc(a.name), esc(b.name));
    show_modal(
        "Side by side. Context included.",
        &format!(
            r#"<p>Week {SAMPLE_WEEK} · PPR · Sample model · v0.1. These players may fill different positions; a higher projection alone does not establish lineup eligibility.</p>{}<div class="comparison">{columns}</div><p class="detail-note">{an} projects {} points {} {bn}. No uncertainty range is available.</p><button class="button" data-ask="Compare {an} and {bn}">✧ Explain this comparison</button>"#,
            chart_slot("bars", &Value::Array(values), "Selected player forecasts compared with Sleeper sample values."),
            fixed(gap.abs(), 1),
            pick(gap >= 0.0, "above", "below"),
        ),
    );
}

/// Adds or removes a watched player and saves the list. Returns whether it is now watched.
pub fn set_watched(id: &str, on: bool) {
    let watch = with(|s| {
        s.watch.retain(|w| w != id);
        if on {
            s.watch.push(id.to_string());
        }
        s.watch.clone()
    });
    storage_set_json(STORAGE_WATCH, &watch);
}

pub fn watched() -> Vec<String> {
    with(|s| s.watch.clone())
}

fn toggle_watch(id: &str) {
    let Some(name) = crate::sample_live::player(id).map(|p| p.name) else { return };
    let on = !watched().iter().any(|w| w == id);
    set_watched(id, on);
    render();
    let target = q(&format!(r#"[data-watch="{}"]"#, css_escape(id)))
        .or_else(|| q("[data-watch]"))
        .or_else(|| q("#player-search"));
    if let Some(target) = target {
        focus(&target);
    }
    toast(&format!("{name} {} watchlist", if on { "added to" } else { "removed from" }));
}

fn export_players() {
    let rows: Vec<String> = filtered()
        .iter()
        .map(|p| {
            let name = p.name.replace('"', "\"\"");
            format!(r#"{},"{name}",{},{},{}"#, p.id, p.pos, fixed(projection(p), 1), fixed(host(p), 1))
        })
        .collect();
    download(
        &format!("playbook-week-{}-ppr.csv", week()),
        "text/csv",
        &format!("player_id,player,position,model_projection,sample_host_projection\n{}", rows.join("\n")),
    );
}

// --- Events ---------------------------------------------------------------

/// Redraws, then puts focus back on the control that asked for it.
fn render_and_focus(selector: &str) {
    render();
    if !dialog_open() {
        if let Some(el) = q(selector) {
            focus_quietly(&el);
        }
    }
}

fn on_click(event: &Event) {
    let Some(target) = target_element(event) else { return };
    let Some(el) = closest(&target, "button,a,[data-close-drawer],[data-close-modal]") else { return };
    let get = |name: &str| Some(data(&el, name)).filter(|v| !v.is_empty());
    if let Some(page) = get("nav") {
        event.prevent_default();
        if within(&el, ".drawer") {
            close_drawer();
        }
        if let Some(route) = Route::from_id(&page) {
            navigate(route);
        }
    } else if let Some(key) = get("league").filter(|key| sample::has_league(key)) {
        choose_sample_league(&key);
    } else if let Some(position) = get("position") {
        with(|s| s.player_filters.position.clone_from(&position));
        render_and_focus(&format!(r#"button[data-position="{}"]"#, css_escape(&position)));
    } else if let Some(sort) = get("sort") {
        let key = match sort.as_str() {
            "name" => SortKey::Name,
            "delta" => SortKey::Delta,
            _ => SortKey::Projection,
        };
        with(|s| {
            let f = &mut s.player_filters;
            f.sort_desc = if f.sort == key { !f.sort_desc } else { key != SortKey::Name };
            f.sort = key;
        });
        render_and_focus(&format!(r#"[data-sort="{}"]"#, css_escape(&sort)));
    } else if let Some(id) = get("watch") {
        toggle_watch(&id);
    } else if let Some(id) = get("detail") {
        open_player_card(&id);
    } else if let Some(question) = get("ask").or_else(|| get("prompt")) {
        open_assistant_drawer(&app(), Some(&question));
    } else if el.has_attribute("data-close-drawer") {
        close_drawer();
    } else if el.has_attribute("data-close-modal") {
        close_modal(true);
    } else {
        match id_of(&el).as_str() {
            "assistant-trigger" => open_assistant_drawer(&app(), None),
            "reset-player-filters" => {
                with(|s| s.player_filters.reset());
                render();
            }
            "compare-now" => open_comparison(),
            "clear-compare" => {
                with(|s| s.compare.clear());
                render();
            }
            "export-players" => export_players(),
            _ => {}
        }
    }
}

fn on_input(event: &Event) {
    let Some(input) = event.target().and_then(|t| t.dyn_into::<HtmlInputElement>().ok()) else { return };
    let id = id_of(&input);
    let value = input.value();
    if !with(|s| {
        match id.as_str() {
            "min-points" => s.player_filters.min_points = value,
            "max-points" => s.player_filters.max_points = value,
            "player-search" => s.player_filters.query = value,
            _ => return false,
        }
        true
    }) {
        return;
    }
    let caret = input.selection_start().ok().flatten();
    render();
    let Some(next) = by_id(&id).and_then(|e| e.dyn_into::<HtmlInputElement>().ok()) else { return };
    focus(&next);
    if let Some(caret) = caret {
        let _ = next.set_selection_range(caret, caret);
    }
}

fn on_change(event: &Event) {
    let Some(el) = target_element(event) else { return };
    let value = value_of(&el);
    match id_of(&el).as_str() {
        "workspace-source" => {
            use_sample(value == "sample");
            render();
        }
        "week-select" => {
            set_week(value.parse().unwrap_or(SAMPLE_WEEK));
            close_drawer();
            render();
        }
        "nfl-team" => filter_changed(|f| f.nfl_team = value),
        "player-health" => filter_changed(|f| f.health = value),
        "min-points" => filter_changed(|f| f.min_points = value),
        "max-points" => filter_changed(|f| f.max_points = value),
        "availability" => filter_changed(|f| f.availability = value),
        _ => {}
    }
    let id = data(&el, "compare");
    let Some(input) = el.dyn_ref::<HtmlInputElement>().filter(|_| !id.is_empty()) else { return };
    if input.checked() && with(|s| s.compare.len()) >= 2 {
        input.set_checked(false);
        toast("Choose up to two players to compare.");
        return;
    }
    with(|s| {
        s.compare.retain(|c| *c != id);
        if input.checked() {
            s.compare.push(id);
        }
    });
    render_compare_bar();
}

fn filter_changed(f: impl FnOnce(&mut crate::state::PlayerFilters)) {
    with(|s| f(&mut s.player_filters));
    render();
}

fn on_keydown(event: &Event) {
    let Some(key) = event.dyn_ref::<KeyboardEvent>() else { return };
    let modal = q(".modal");
    match key.key().as_str() {
        "Escape" => {
            if modal.is_some() {
                close_modal(true);
            } else {
                close_drawer();
            }
            if let Some(menu) = q(".league-dropdown[open]") {
                unattr(&menu, "open");
                if let Some(summary) = find(&menu, "summary") {
                    focus(&summary);
                }
            }
        }
        "Tab" => {
            let Some(panel) = modal.or_else(|| q(".drawer")) else { return };
            let stops: Vec<Element> = find_all(&panel, r#"a,button,input,select,[tabindex="0"]"#)
                .into_iter()
                .filter(|el| !el.has_attribute("disabled"))
                .collect();
            let (Some(first), Some(last)) = (stops.first(), stops.last()) else { return };
            let active = active_element();
            if key.shift_key() && same(active.as_ref(), Some(first)) {
                event.prevent_default();
                focus(last);
            } else if !key.shift_key() && same(active.as_ref(), Some(last)) {
                event.prevent_default();
                focus(first);
            }
        }
        letter if (key.meta_key() || key.ctrl_key()) && letter.eq_ignore_ascii_case("k") => {
            event.prevent_default();
            emit("playbook:search");
        }
        _ => {}
    }
}

fn close_menus(keep: Option<&Element>) {
    for menu in page_all(".taskbar-menu") {
        if !same(Some(&menu), keep) {
            unattr(&menu, "open");
        }
    }
}

fn on_menu_key(event: &Event) {
    let key = key_of(event);
    if key == "Escape" {
        if let Some(open) = q(".taskbar-menu[open]") {
            event.prevent_default();
            close_menus(None);
            if let Some(summary) = find(&open, "summary") {
                focus(&summary);
            }
        }
        return;
    }
    let Some(menu) = target_element(event).and_then(|t| closest(&t, ".taskbar-menu")) else { return };
    let items = find_all(&menu, "a");
    let n = items.len();
    let at = active_element().and_then(|a| items.iter().position(|i| i.is_same_node(Some(&a))));
    let next = match key.as_str() {
        "Home" => 0,
        "End" => n - 1,
        "ArrowDown" => at.map_or(0, |i| (i + 1) % n),
        "ArrowUp" => at.map_or(n.saturating_sub(2), |i| (i + n - 1) % n),
        _ => return,
    };
    event.prevent_default();
    attr(&menu, "open", "");
    focus(&items[next]);
}

fn start_menus() {
    on_document_capture("toggle", |event| {
        let Some(menu) = target_element(&event) else { return };
        if menu.matches(".taskbar-menu[open]").unwrap_or(false) {
            close_menus(Some(&menu));
            emit("gridiron:overlay");
        }
    });
    on_document("pointerout", |event| {
        let Some(menu) = target_element(&event).and_then(|t| closest(&t, ".taskbar-menu")) else { return };
        let to = event.dyn_ref::<web_sys::MouseEvent>().and_then(web_sys::MouseEvent::related_target);
        let to = to.and_then(|t| t.dyn_into::<Element>().ok());
        let wide = win().inner_width().ok().and_then(|w| w.as_f64()).unwrap_or(0.0) > 1200.0;
        if wide && media("(hover:hover)") && !contains(&menu, to.as_ref()) && !contains(&menu, active_element().as_ref()) {
            unattr(&menu, "open");
        }
    });
    on_document("click", |event| {
        let Some(target) = target_element(&event) else { return };
        if !within(&target, ".taskbar-menu") || within(&target, "[data-nav]") {
            close_menus(None);
        }
        if let Some(menu) = q(".league-dropdown") {
            if !contains(&menu, Some(&target)) || within(&target, "[data-league],[data-nav]") {
                unattr(&menu, "open");
            }
        }
    });
    on_document("focusin", |event| {
        if target_element(&event).is_some_and(|t| !within(&t, ".taskbar-menu")) {
            close_menus(None);
        }
    });
    on_document("keydown", |event| on_menu_key(&event));
}

pub fn start() {
    build_tab_bar();
    on_document("click", |event| on_click(&event));
    on_document("input", |event| on_input(&event));
    on_document("change", |event| on_change(&event));
    on_document("keydown", |event| on_keydown(&event));
    on_window("resize", |_| sync_compare_offset());
    on_window("hashchange", |_| {
        if let Some(menu) = q(".league-dropdown[open]") {
            unattr(&menu, "open");
        }
        sync_tab_bar();
        if let Some(next) = Route::from_id(&hash()).filter(|next| *next != route()) {
            with(|s| s.route = next);
            render();
        }
    });
    on_document("playbook:data-mode", |event| {
        use_sample(event_detail(&event) == "sample");
        render();
    });
    on_document("playbook:native-week", |event| {
        let detail = event_detail(&event);
        let week = detail.as_f64().or_else(|| detail.as_str().map(to_number)).unwrap_or(f64::from(SAMPLE_WEEK));
        set_week(week as u8);
        render();
    });
    on_document("gridiron:render", |_| sync_tab_bar());
    crate::dom::on_media(PHONE, sync_tab_bar);
    if let Some(header) = q(".dashboard-header") {
        // Kept for the life of the page, like the header itself.
        std::mem::forget(ResizeWatch::new(&header, sync_header_offset));
    }
    start_menus();
    after_render(sync_tab_bar);
    after_render(mark_missing);
    after_render(sync_league_title);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_route_round_trips_and_unknown_hashes_do_not() {
        for route in Route::ALL {
            assert_eq!(Route::from_id(route.id()), Some(route));
        }
        assert_eq!(Route::from_id("setup"), None);
        assert_eq!(Route::from_id("team/x"), None);
    }
}
