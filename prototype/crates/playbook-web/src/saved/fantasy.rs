//! Saved-league fantasy pages: overview, My Team, players, matchup, standings and
//! transactions. This file loads the data and builds HTML; `fantasy_actions` handles input.

use std::cell::RefCell;
use std::collections::{BTreeMap, HashMap};
use std::rc::Rc;

use playbook_core::sample::{team_palette, SAMPLE_PLAYERS};
use serde_json::{json, Map, Value};

use crate::api::{api_get, by_id, now_ms, ApiError};

use super::forecast::{self, Coverage, Forecast, Injury, Metric, Starter};
use super::matchup::{board, BoardMetric, BoardPlayer, BoardSide};
use super::names::Names;
use super::util::{date_time, each, emit, esc, fixed, join, num_text, points, portrait_url, spawn, when, Json};

pub const PAGES: [&str; 6] = ["overview", "team", "players", "matchup", "standings", "transactions"];

// --- Page data ------------------------------------------------------------

/// Everything loaded for the saved page on screen.
#[derive(Clone)]
pub struct Context {
    pub page: String,
    pub league: Value,
    pub user: Value,
    pub players: Vec<Value>,
    index: HashMap<String, usize>,
    owners: HashMap<String, String>,
    pub d: Value,
    pub season: Value,
    pub claims: Vec<Value>,
    pub watch: Vec<String>,
    pub model: Value,
    pub feed: Value,
    pub feed_error: String,
    pub week: u8,
    pub locked: bool,
}

/// What the visitor has chosen on these pages. Kept while they move between pages.
#[derive(Clone)]
pub struct View {
    pub query: String,
    pub position: String,
    pub availability: String,
    pub sort: String,
    pub stat: String,
    pub match_metric: String,
    pub team: String,
    pub game: String,
    pub league_tab: String,
    pub kind: String,
    /// The lineup to restore with "Undo last move".
    pub undo: Option<Vec<Value>>,
}

impl Default for View {
    fn default() -> Self {
        Self {
            query: String::new(),
            position: "ALL".into(),
            availability: "available".into(),
            sort: "name".into(),
            stat: "points".into(),
            match_metric: "actual".into(),
            team: String::new(),
            game: String::new(),
            league_tab: "standings".into(),
            kind: "all".into(),
            undo: None,
        }
    }
}

thread_local! {
    static CONTEXT: RefCell<Option<Rc<Context>>> = const { RefCell::new(None) };
    static VIEW: RefCell<View> = RefCell::new(View::default());
}

pub fn context() -> Option<Rc<Context>> {
    CONTEXT.with_borrow(Clone::clone)
}

pub fn view() -> View {
    VIEW.with_borrow(Clone::clone)
}

pub fn change_view(change: impl FnOnce(&mut View)) {
    VIEW.with_borrow_mut(change);
}

pub fn set_watch(watch: Vec<String>) {
    CONTEXT.with_borrow_mut(|slot| {
        if let Some(ctx) = slot {
            Rc::make_mut(ctx).watch = watch;
        }
    });
}

impl Context {
    pub fn user_id(&self) -> String {
        self.user.s("id")
    }

    pub fn league_id(&self) -> String {
        self.league.s("id")
    }

    pub fn members(&self) -> &[Value] {
        self.d.at("members").list()
    }

    pub fn member(&self, id: &str) -> Option<&Value> {
        self.members().iter().find(|m| m.s("id") == id)
    }

    pub fn me(&self) -> &Value {
        self.member(&self.user_id()).unwrap_or(&Value::Null)
    }

    pub fn label(&self, id: &str) -> String {
        self.member(id).map(|m| m.s("label")).filter(|l| !l.is_empty()).unwrap_or_else(|| "Former team".into())
    }

    pub fn player(&self, id: &str) -> Value {
        match self.index.get(id) {
            Some(&i) => self.players[i].clone(),
            None => {
                let pos = self.catalog_position(id);
                json!({"id": id, "name": id, "pos": if pos.is_empty() { "—".into() } else { pos }, "team": "—"})
            }
        }
    }

    pub fn name(&self, id: &str) -> String {
        self.index.get(id).map_or_else(|| id.to_string(), |&i| self.players[i].s("name"))
    }

    pub fn names(&self, ids: &Value) -> String {
        ids.list().iter().map(|id| self.name(&id.text())).collect::<Vec<_>>().join(", ")
    }

    pub fn owner(&self, player: &str) -> Option<&Value> {
        self.owners.get(player).and_then(|id| self.member(id))
    }

    pub fn catalog_position(&self, id: &str) -> String {
        self.d.at("catalog").get(id).map(Json::text).unwrap_or_default()
    }

    pub fn lineup(&self) -> &[Value] {
        self.d.at("lineup").list()
    }

    pub fn slots(&self) -> Slots {
        Slots::from(self.d.at("slots"))
    }

    fn starting_slots(&self) -> Vec<String> {
        let starting = self.d.at("startingSlots");
        slot_names(if starting.yes() { starting } else { self.d.at("slots") })
    }

    pub fn reserve_eligible(&self, id: &str) -> bool {
        self.d
            .at("reserveAuthorizations")
            .list()
            .iter()
            .any(|a| a.s("player") == id && super::util::to_number(a.at("week")) == f64::from(self.week))
    }

    fn year(&self) -> f64 {
        self.season.n("year").unwrap_or(f64::NAN)
    }

    fn week_table(&self, table: &str) -> &Value {
        self.season.at(table).get(self.week.to_string()).unwrap_or(&Value::Null)
    }

    pub fn actual(&self, id: &str) -> Option<f64> {
        self.week_table("playerScores").get(id).and_then(Json::num)
    }

    fn stat(&self, id: &str, stat: &str) -> String {
        match self.week_table("playerStats").get(id).and_then(|s| s.get(stat)) {
            Some(v) if !v.is_null() => esc(&v.text()),
            _ => "—".into(),
        }
    }

    fn reference(&self, id: &str) -> Forecast {
        forecast::reference(&self.player(id), &self.players, &self.feed, self.year(), f64::from(self.week), Metric::Projections)
    }

    fn model_for(&self, id: &str) -> Forecast {
        let position = self.index.get(id).map_or_else(|| self.catalog_position(id), |&i| self.players[i].s("pos"));
        forecast::model(&self.model, id, &position)
    }

    fn coverage(&self, lineup: &[&Value], lookup: Lookup) -> Coverage {
        let slots: Vec<Option<f64>> = self
            .starting_slots()
            .iter()
            .map(|slot| in_slot(lineup, slot).and_then(|id| self.look_up(&id, lookup).points))
            .collect();
        forecast::coverage(&slots)
    }

    fn look_up(&self, id: &str, lookup: Lookup) -> Forecast {
        match lookup {
            Lookup::Sleeper => self.reference(id),
            Lookup::Model => self.model_for(id),
        }
    }
}

#[derive(Clone, Copy)]
enum Lookup {
    Sleeper,
    Model,
}

fn slot_names(slots: &Value) -> Vec<String> {
    slots.as_object().map(|m| m.keys().cloned().collect()).unwrap_or_default()
}

fn in_slot(lineup: &[&Value], slot: &str) -> Option<String> {
    lineup.iter().find(|r| r.s("slot") == slot).map(|r| r.s("player")).filter(|id| !id.is_empty())
}

// --- Roster moves ---------------------------------------------------------

/// Lineup slots in display order with the positions each accepts.
pub struct Slots(pub Vec<(String, Vec<String>)>);

impl Slots {
    fn from(v: &Value) -> Self {
        let slots = v.as_object().map(|m| {
            m.iter().map(|(slot, ok)| (slot.clone(), ok.list().iter().map(Json::text).collect())).collect()
        });
        Self(slots.unwrap_or_default())
    }

    pub fn accepts(&self, slot: &str, position: &str) -> bool {
        self.0.iter().any(|(s, ok)| s == slot && ok.iter().any(|p| p == position))
    }
}

/// Moves a player, swapping the displaced player into the vacated slot when eligible.
pub fn plan_move(
    lineup: &[Value],
    player: &str,
    destination: &str,
    position: impl Fn(&str) -> String,
    slots: &Slots,
) -> Result<Vec<Value>, String> {
    let without_player = || lineup.iter().filter(|r| r.s("player") != player).cloned();
    if destination == "BENCH" {
        return Ok(without_player().collect());
    }
    if !slots.accepts(destination, &position(player)) {
        return Err("This player is not eligible for that slot.".into());
    }
    let from = lineup.iter().find(|r| r.s("player") == player).map(|r| r.s("slot"));
    if from.as_deref() == Some(destination) {
        return Ok(lineup.to_vec());
    }
    let displaced = lineup.iter().find(|r| r.s("slot") == destination).map(|r| r.s("player"));
    let mut next: Vec<Value> = without_player().filter(|r| r.s("slot") != destination).collect();
    if let (Some(displaced), Some(from)) = (displaced, from) {
        if slots.accepts(&from, &position(&displaced)) {
            next.push(json!({"player": displaced, "slot": from}));
        }
    }
    next.push(json!({"player": player, "slot": destination}));
    Ok(next)
}

// --- Player filters -------------------------------------------------------

pub fn matches(player: &Value, owner: Option<&str>, v: &View, user: &str) -> bool {
    let query = v.query.to_lowercase();
    let query = query.trim();
    let text = format!("{} {} {}", player.s("name"), player.s("team"), player.s("pos")).to_lowercase();
    (query.is_empty() || text.contains(query))
        && (v.position == "ALL" || player.s("pos") == v.position)
        && match v.availability.as_str() {
            "available" => owner.is_none(),
            "mine" => owner == Some(user),
            _ => true,
        }
}

// --- Loading --------------------------------------------------------------

/// The 18 bundled players, used only to fill in details the catalog lacks.
pub fn sample_players() -> Vec<Value> {
    SAMPLE_PLAYERS
        .iter()
        .map(|p| json!({"id": p.id, "name": p.name, "team": p.team, "pos": p.pos, "projection": p.projection, "questionable": p.questionable}))
        .collect()
}

fn combined_players(catalog: &Value, d: &Value) -> Vec<Value> {
    let samples = sample_players();
    let sample = |id: &str| samples.iter().find(|s| s.s("id") == id);
    let listed = catalog.at("players").list();
    let mut players: Vec<Value> = listed
        .iter()
        .map(|p| {
            let mut merged: Map<String, Value> =
                sample(&p.s("id")).and_then(Value::as_object).cloned().unwrap_or_default();
            merged.extend(p.as_object().cloned().unwrap_or_default());
            merged.insert("pos".into(), p.at("position").clone());
            Value::Object(merged)
        })
        .collect();
    let extra = samples.iter().filter(|s| {
        d.at("catalog").get(s.s("id")).is_some() && !listed.iter().any(|p| p.at("id") == s.at("id"))
    });
    players.extend(extra.cloned());
    players
}

/// Loads a page. `still_wanted` stops a slow response from replacing newer data.
pub async fn load(
    page: &str,
    league: Value,
    user: Value,
    week: u8,
    still_wanted: impl Fn() -> bool,
) -> Result<Option<String>, ApiError> {
    let id = league.s("id");
    let get = |path: String| spawn(async move { api_get(&path).await });
    let workspace = get(format!("/leagues/{id}/workspace?week={week}"));
    let season = get(format!("/leagues/{id}/season"));
    let catalog = get("/catalog".into());
    let claims = get(format!("/leagues/{id}/claims"));
    let watch = get("/watchlist".into());
    let football = get("/football".into());
    let d = workspace.await?;
    let mut season = season.await?;
    let catalog = catalog.await?;
    let claims = claims.await?;
    let watch = watch.await?;
    let (feed, feed_error) = match football.await {
        Ok(feed) => (feed, String::new()),
        Err(e) => (Value::Null, e.message),
    };

    let mut model = Value::Null;
    if season.yes() {
        let shared = season
            .at("imports")
            .list()
            .iter()
            .find(|i| i.n("week") == Some(f64::from(week)) && !i.has("league"))
            .map(|i| i.s("id"));
        let year = season.s("year");
        let (stats, forecast) = join(
            async move {
                match shared {
                    Some(id) => api_get(&format!("/stats/{id}")).await.unwrap_or(Value::Null),
                    None => Value::Null,
                }
            },
            async move { api_get(&format!("/forecast?season={year}&week={week}")).await.unwrap_or(Value::Null) },
        )
        .await;
        model = forecast;
        if stats.yes() {
            for table in ["playerStats", "playerScores"] {
                if let Some(weeks) = season.get_mut(table).and_then(Value::as_object_mut) {
                    weeks.insert(week.to_string(), stats.at(table).clone());
                }
            }
        }
    }
    if !still_wanted() {
        return Ok(None);
    }

    let players = combined_players(&catalog, &d);
    let index = players.iter().enumerate().rev().map(|(i, p)| (p.s("id"), i)).collect();
    let owners = d
        .at("members")
        .list()
        .iter()
        .flat_map(|m| m.at("roster").list().iter().map(|id| (id.text(), m.s("id"))))
        .collect();
    let previous = context();
    let new_league = previous.as_ref().is_none_or(|c| c.league_id() != id);
    let new_week = previous.as_ref().is_none_or(|c| c.week != week);
    change_view(|v| {
        if new_week || new_league {
            v.undo = None;
        }
        if new_league {
            v.team.clear();
            v.game.clear();
        }
    });
    let ctx = Rc::new(Context {
        page: page.into(),
        locked: d.n("lock").is_none_or(|lock| lock == 0.0 || lock <= now_ms()),
        claims: claims.list().to_vec(),
        watch: watch.list().iter().map(Json::text).collect(),
        league,
        user,
        players,
        index,
        owners,
        d,
        season,
        model,
        feed,
        feed_error,
        week,
    });
    CONTEXT.set(Some(ctx.clone()));
    Ok(Some(shell(&ctx)))
}

fn shell(ctx: &Context) -> String {
    let title = match ctx.page.as_str() {
        "team" => "My Team",
        "players" => "Players",
        "standings" => "Standings",
        "matchup" => "Matchup",
        "transactions" => "Transactions",
        _ => "League overview",
    };
    let weeks: String = (1..=18).map(|w| format!("<option {}>{w}</option>", when(ctx.week == w, "selected"))).collect();
    format!(
        r#"<section id="saved-fantasy-page" data-league="{}"><div class="page-heading"><div><h1>{title}</h1><p>{} · Saved league · Fixed PPR</p></div><div class="saved-actions"><label class="compact-field">Week<select id="saved-week">{weeks}</select></label><button class="button" data-native-refresh>Refresh</button></div></div><div id="saved-page-body">{}</div></section>"#,
        ctx.league.e("id"),
        ctx.league.e("name"),
        body(ctx, &view())
    )
}

pub fn redraw() {
    if let (Some(el), Some(ctx)) = (by_id("saved-page-body"), context()) {
        el.set_inner_html(&body(&ctx, &view()));
        emit("gridiron:content");
    }
}

pub fn redraw_players() {
    if let (Some(el), Some(ctx)) = (by_id("saved-player-results"), context()) {
        el.set_inner_html(&player_rows(&ctx, &view()));
        emit("gridiron:content");
    }
}

fn body(ctx: &Context, v: &View) -> String {
    match ctx.page.as_str() {
        "team" => team_view(ctx, v),
        "players" => players_view(ctx, v),
        "standings" => standings_view(ctx, v),
        "transactions" => transactions_view(ctx, v),
        "matchup" => matchup_view(ctx, v),
        _ => overview(ctx, v),
    }
}

// --- Shared pieces --------------------------------------------------------

pub fn identity(p: &Value) -> String {
    let avatar = match portrait_url(&p.s("id")) {
        Some(src) => format!(r#"<img class="player-avatar" src="{}" alt="" loading="lazy">"#, esc(&src)),
        None => format!(
            r#"<span class="roster-initial" aria-hidden="true">{}</span>"#,
            esc(&p.s("name").chars().take(2).collect::<String>())
        ),
    };
    let team = p.s("team");
    format!(
        r#"<span class="roster-person" style="--player-team:{}">{avatar}<span><strong>{}</strong><small>{} · {}</small></span></span>"#,
        team_palette(&team).0,
        p.e("name"),
        esc(if team.is_empty() { "Team unavailable" } else { &team }),
        p.e("pos")
    )
}

fn nav(name: &str, page: &str) -> String {
    format!(r#"<button class="button" data-nav="{page}">{name}</button>"#)
}

fn empty(title: &str, text: &str, action: &str) -> String {
    format!(r#"<div class="workspace-empty"><h2>{}</h2><p>{}</p>{action}</div>"#, esc(title), esc(text))
}

fn options(choices: &[(&str, &str)], selected: &str) -> String {
    each(choices, |(value, text)| {
        format!(r#"<option value="{value}" {}>{text}</option>"#, when(*value == selected, "selected"))
    })
}

fn faab(member: &Value) -> String {
    member.n("faab").map_or_else(|| "—".into(), num_text)
}

// --- Overview -------------------------------------------------------------

fn overview(ctx: &Context, v: &View) -> String {
    let mine = ctx.me();
    let faab = faab(if mine.n("faab").is_some() { mine } else { &ctx.league });
    let pending = ctx.d.at("trades").list().iter().filter(|t| t.s("status") == "PENDING").count();
    format!(
        r#"<div class="saved-summary"><div><small>Your roster</small><strong>{}/16</strong>{}</div><div><small>FAAB remaining</small><strong>${faab}</strong>{}</div><div><small>Pending trades</small><strong>{pending}</strong>{}</div></div>{}"#,
        ctx.d.at("roster").list().len(),
        nav("Manage lineup", "team"),
        nav("Find players", "players"),
        nav("Review moves", "transactions"),
        matchup_view(ctx, v)
    )
}

// --- My Team --------------------------------------------------------------

const STATS: [(&str, &str, &str); 7] = [
    ("points", "Actual points", "Actual pts"),
    ("passYards", "Passing yards", "Pass yards"),
    ("rushYards", "Rushing yards", "Rush yards"),
    ("receiveYards", "Receiving yards", "Rec yards"),
    ("receptions", "Receptions", "Receptions"),
    ("projection", "Projected points", "Sleeper reference PPR"),
    ("model", "Playbook model", "Playbook model"),
];

fn lineup_of<'a>(ctx: &'a Context, member: &str) -> Vec<&'a Value> {
    ctx.d.at("teamLineups").list().iter().filter(|r| r.s("owner") == member).collect()
}

fn team_view(ctx: &Context, v: &View) -> String {
    let user = ctx.user_id();
    let member = ctx.member(&v.team).unwrap_or_else(|| ctx.me());
    let member_id = member.s("id");
    let mine = member_id == user;
    let disabled = when(ctx.locked, "disabled");
    let lineup: Vec<&Value> = if mine { ctx.lineup().iter().collect() } else { lineup_of(ctx, &member_id) };
    let roster = member.at("roster").list();
    let row = |slot: &str, id: Option<String>| roster_row(ctx, v, slot, id, mine, &member_id);

    let team_picker = format!(
        r#"<label class="compact-field roster-team-picker">View team<select id="saved-team-select">{}</select></label>"#,
        each(ctx.members(), |m| {
            let id = m.s("id");
            format!(
                r#"<option value="{}" {}>{}{}</option>"#,
                esc(&id),
                when(id == member_id, "selected"),
                m.e("label"),
                when(id == user, " (you)")
            )
        })
    );
    let actions = if mine {
        format!(
            r#"<button class="button" data-native-quick-lineup {disabled}>Quick lineup</button>{}{}"#,
            nav("Find players", "players"),
            when(v.undo.is_some(), r#"<button class="button" data-native-undo>Undo last move</button>"#)
        )
    } else {
        format!(
            r#"<button class="button" data-native-team="{}">My Team</button><button class="button" data-native-trade="{}">Propose trade</button>"#,
            esc(&user),
            esc(&member_id)
        )
    };
    let has_lock = ctx.d.has("lock");
    let lock_note = when(
        mine && ctx.locked,
        format!(
            r#"<div class="info-banner">{} <button type="button" class="button" data-nav="leagues" data-nav-target="native-week-lock">{}</button></div>"#,
            if has_lock {
                "This week is locked. Saved historical lineups stay frozen."
            } else {
                "Your manager needs to set a week lock before lineup editing opens."
            },
            if !has_lock && ctx.league.has("manager") { "Set week lock" } else { "League settings" }
        ),
    );
    let stat_note = match v.stat.as_str() {
        "projection" => {
            let c = ctx.coverage(&lineup, Lookup::Sleeper);
            format!(
                r#"<p class="source-note">Sleeper pts_ppr reference, not verified league scoring or Playbook forecasts. {}. Complete total: {}. {}</p>"#,
                esc(&c.text()),
                points(c.total),
                esc(&ctx.feed_error)
            )
        }
        "model" => {
            let c = ctx.coverage(&lineup, Lookup::Model);
            format!(
                r#"<p class="source-note">{} {}. Complete total: {}.</p>"#,
                esc(&forecast::model_note(&ctx.model)),
                esc(&c.text()),
                points(c.total)
            )
        }
        _ => String::new(),
    };
    let starters = each(&ctx.starting_slots(), |slot| row(slot, in_slot(&lineup, slot)));
    let reserve = each(&slot_names(ctx.d.at("reserveSlots")), |slot| row(slot, in_slot(&lineup, slot)));
    let bench: String = roster
        .iter()
        .map(Json::text)
        .filter(|id| !lineup.iter().any(|r| r.s("player") == *id))
        .map(|id| row("BN", Some(id)))
        .collect();
    let or = |html: String, fallback: &str| if html.is_empty() { fallback.to_string() } else { html };
    let pending = ctx.claims.iter().filter(|c| c.s("status") == "PENDING").count();
    format!(
        r#"<div class="saved-section-heading"><div><h2>{}{}</h2><p>{}/16 rostered · {}</p></div><div class="saved-actions">{team_picker}{actions}</div></div>{lock_note}<div class="team-quicklinks"><button type="button" class="button" data-nav="leagues" data-nav-target="native-messages">League chat</button>{}{}</div><label class="compact-field">Roster stat view<select id="saved-stat-view">{}</select></label>{stat_note}{}<section class="panel saved-roster"><div class="saved-roster-label"><span>Starting lineup</span><span>Week {} · Fixed PPR</span></div>{starters}<div class="saved-roster-label"><span>Injured reserve</span><span>Manager-authorized &middot; excludes points &middot; counts toward 16</span></div>{}<div class="saved-roster-label"><span>Bench</span><span>Excluded from starter total</span></div>{}</section><p class="source-note">Points use final NFL statistics shared by every league, or your manager's import. Missing data stays unavailable. Click a player for roster actions and source context.</p>"#,
        member.e("label"),
        when(mine, " · Your roster"),
        roster.len(),
        match (mine, ctx.locked) {
            (false, _) => "Read-only team roster",
            (true, true) => "Lineup locked",
            (true, false) => "Lineup changes open",
        },
        nav(&format!("Claims ({pending})"), "transactions"),
        nav("Player research", "players"),
        each(&STATS, |(value, text, _)| {
            format!(r#"<option value="{value}" {}>{text}</option>"#, when(v.stat == *value, "selected"))
        }),
        when(mine, lineup_check(ctx, &lineup)),
        ctx.week,
        or(reserve, r#"<p class="source-note">No reserve slots configured.</p>"#),
        or(bench, r#"<p class="saved-table-empty">No bench players.</p>"#),
    )
}

fn roster_row(ctx: &Context, v: &View, slot: &str, id: Option<String>, mine: bool, member: &str) -> String {
    let disabled = when(ctx.locked, "disabled");
    let label = STATS.iter().find(|s| s.0 == v.stat).map_or("", |s| s.2);
    let slot_html = esc(slot);
    let plain_slot = format!(r#"<span class="saved-slot">{slot_html}</span>"#);
    let Some(id) = id else {
        return format!(
            r#"<div class="saved-roster-row">{plain_slot}<span class="muted">Empty slot</span><span class="saved-points">—<small>{label}</small></span><span class="saved-row-action">{}</span></div>"#,
            when(mine, format!(r#"<button class="button small" data-native-fill="{slot_html}" {disabled}>Fill</button>"#))
        );
    };
    let player = ctx.player(&id);
    let id_html = esc(&id);
    let (value, note) = match v.stat.as_str() {
        "points" => (points(ctx.actual(&id)), None),
        "projection" => {
            let f = ctx.reference(&id);
            (points(f.points), Some(f.text))
        }
        "model" => {
            let f = ctx.model_for(&id);
            (points(f.points), Some(f.note))
        }
        stat => (ctx.stat(&id, stat), None),
    };
    let slot_cell = if mine {
        format!(
            r#"<button class="saved-slot-pill" data-native-move="{id_html}" aria-label="Move {} from {slot_html}" {disabled}><span aria-hidden="true">&#8597;</span>{slot_html}</button>"#,
            player.e("name")
        )
    } else {
        plain_slot
    };
    let action = if mine {
        format!(r#"<button class="button small" data-native-info="{id_html}">Details</button>"#)
    } else {
        format!(r#"<button class="button small" data-native-trade="{}">Trade</button>"#, esc(member))
    };
    format!(
        r#"<div class="saved-roster-row">{slot_cell}<button class="roster-name-button" data-native-info="{id_html}">{}</button><span class="saved-points">{value}{}<small>{label}</small></span><span class="saved-row-action">{action}</span></div>"#,
        identity(&player),
        note.map(|n| format!("<small>{}</small>", esc(&n))).unwrap_or_default()
    )
}

fn lineup_check(ctx: &Context, lineup: &[&Value]) -> String {
    let week = f64::from(ctx.week);
    let starters: Vec<Starter> = ctx
        .starting_slots()
        .into_iter()
        .map(|slot| {
            let player = in_slot(lineup, &slot).map(|id| ctx.player(&id));
            let injury = player
                .as_ref()
                .and_then(|p| forecast::injury_status(p, &ctx.players, &ctx.feed, ctx.year(), week))
                .map(|status| Injury { status, source: "Sleeper".into() });
            Starter { slot, player, injury, out_for_game: false }
        })
        .collect();
    let live = ctx.feed.yes() && !ctx.feed.has("stale") && super::util::to_number(ctx.feed.at("week")) == week;
    let note = if live {
        "Injury tags are Sleeper designations matched by exact player identity.".to_string()
    } else {
        format!("Injury tags need the live Sleeper feed for week {}; none are shown.", ctx.week)
    };
    forecast::lineup_check_html(&forecast::lineup_alerts(&starters, ctx.week), &starters, &note)
}

// --- Players --------------------------------------------------------------

fn or_low(n: Option<f64>) -> f64 {
    n.unwrap_or(f64::NEG_INFINITY)
}

fn player_rows(ctx: &Context, v: &View) -> String {
    let user = ctx.user_id();
    let shown: Vec<&Value> = ctx
        .players
        .iter()
        .filter(|p| {
            let id = p.s("id");
            matches(p, ctx.owners.get(&id).map(String::as_str), v, &user)
                && (v.availability != "watch" || ctx.watch.contains(&id))
        })
        .collect();
    let score = |p: &Value| match v.sort.as_str() {
        "model" => or_low(forecast::model(&ctx.model, &p.s("id"), &p.s("pos")).points),
        "actual" => or_low(ctx.actual(&p.s("id"))),
        _ => 0.0,
    };
    let names = Names::new();
    let mut shown: Vec<_> = shown.into_iter().map(|p| (score(p), names.key(&p.s("name")), p)).collect();
    shown.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| names.compare(&a.1, &b.1)));

    let rows: String = shown.iter().map(|(_, _, p)| player_row(ctx, p, &user)).collect();
    let rows = if rows.is_empty() {
        r#"<tr><td colspan="6">No matching players. Try another name, position or roster filter.</td></tr>"#.into()
    } else {
        rows
    };
    format!(
        r#"<div class="saved-result-count">{} {} · {} in the loaded catalog</div><div class="table-scroll"><table data-interactive="true" class="saved-data-table"><thead><tr><th>Player</th><th>Position</th><th>Roster status</th><th class="number">Actual pts</th><th class="number">Playbook model</th><th>Action / Watch</th></tr></thead><tbody>{rows}</tbody></table></div>"#,
        shown.len(),
        if shown.len() == 1 { "player" } else { "players" },
        ctx.players.len()
    )
}

fn player_row(ctx: &Context, p: &Value, user: &str) -> String {
    let id = p.s("id");
    let id_html = esc(&id);
    let (status, action) = match ctx.owner(&id) {
        None => (
            "Free agent".to_string(),
            format!(r#"<button class="button small" data-native-claim="{id_html}">Add / claim</button>"#),
        ),
        Some(m) => {
            let owner = m.e("id");
            let yours = m.s("id") == user;
            (
                format!(
                    r#"<button class="text-button" data-native-team="{owner}">{}{}</button>"#,
                    m.e("label"),
                    when(yours, " · Yours")
                ),
                if yours {
                    format!(r#"<button class="button small" data-native-team="{owner}">View roster</button>"#)
                } else {
                    format!(r#"<button class="button small" data-native-trade="{owner}">Trade</button>"#)
                },
            )
        }
    };
    let watching = ctx.watch.contains(&id);
    format!(
        r#"<tr><td><button class="roster-name-button" data-native-info="{id_html}">{}</button></td><td>{}</td><td>{status}</td><td class="number">{}</td><td class="number">{}</td><td>{action} <button class="button small" data-native-watch="{id_html}" aria-pressed="{watching}" aria-label="{} {}">{}</button></td></tr>"#,
        identity(p),
        p.e("pos"),
        points(ctx.actual(&id)),
        points(forecast::model(&ctx.model, &id, &p.s("pos")).points),
        if watching { "Unwatch" } else { "Watch" },
        p.e("name"),
        if watching { "Watching" } else { "Watch" }
    )
}

fn recommendations(ctx: &Context) -> String {
    let names = Names::new();
    let mut free: Vec<_> = ctx
        .players
        .iter()
        .filter(|p| !ctx.owners.contains_key(&p.s("id")))
        .filter_map(|p| Some((ctx.actual(&p.s("id"))?, names.key(&p.s("name")), p)))
        .collect();
    free.sort_by(|a, b| b.0.total_cmp(&a.0).then_with(|| names.compare(&a.1, &b.1)));
    let rows: String = free
        .iter()
        .take(5)
        .map(|(score, _, p)| {
            let id = p.e("id");
            format!(
                r#"<div class="saved-claim-row"><button class="roster-name-button" data-native-info="{id}">{}</button><strong>{} pts</strong><button class="button small" data-native-claim="{id}">Add / claim</button></div>"#,
                identity(p),
                points(Some(*score))
            )
        })
        .collect();
    format!(
        r#"<section class="panel saved-recommendations"><h2>Free agents to research</h2><p class="source-note">Highest recorded actual points in Week {}, among available players. Historical results are not forecasts or personalized advice.</p>{}</section><section class="panel pb-trending" data-trending-slot aria-live="polite"></section>"#,
        ctx.week,
        if rows.is_empty() {
            "<p>No free agents have recorded points for this week. Choose another week or browse the catalog.</p>".into()
        } else {
            rows
        }
    )
}

fn players_view(ctx: &Context, v: &View) -> String {
    format!(
        r#"<div class="saved-section-heading"><div><h2>Find your next player</h2><p>Search the loaded league catalog and see who owns each player.</p></div>{}</div><div class="saved-filterbar"><label class="player-search-field">Search players<input id="saved-player-search" type="search" placeholder="Name, NFL team or position" value="{}" autocomplete="off"></label><label>Roster filter<select id="saved-availability">{}</select></label><label>Sort<select id="saved-player-sort">{}</select></label><button class="button" data-native-clear>Reset filters</button></div><div class="position-filter-tabs" role="group" aria-label="Player positions">{}</div>{}<section class="panel" id="saved-player-results">{}</section><p class="source-note">{}</p><p class="source-note">Provider news, game context and projections are available in player details when returned by the public feeds. Supported positions: QB/RB/WR/TE/K/DEF. K/DEF records require an attributed catalog source. Free-agent acquisitions follow this league's FAAB waiver process; a $0 claim is allowed.</p>"#,
        nav("My roster", "team"),
        esc(&v.query),
        options(
            &[("available", "Free agents"), ("all", "All players"), ("mine", "My players"), ("watch", "Watchlist")],
            &v.availability
        ),
        options(&[("name", "Name A-Z"), ("actual", "Actual points"), ("model", "Playbook model")], &v.sort),
        each(&["ALL", "QB", "RB", "WR", "TE", "K", "DEF"], |pos| {
            format!(
                r#"<button data-native-position="{pos}" aria-pressed="{}">{}</button>"#,
                v.position == *pos,
                if *pos == "ALL" { "All" } else { pos }
            )
        }),
        recommendations(ctx),
        player_rows(ctx, v),
        esc(&forecast::model_note(&ctx.model))
    )
}

// --- Standings ------------------------------------------------------------

fn standings_view(ctx: &Context, v: &View) -> String {
    let tabs = format!(
        r#"<div class="league-view-tabs" role="group" aria-label="League view">{}</div>"#,
        each(&[("standings", "Standings"), ("scoreboard", "Scoreboard"), ("playoffs", "Playoffs")], |(id, title)| {
            format!(r#"<button data-native-league-tab="{id}" aria-pressed="{}">{title}</button>"#, v.league_tab == *id)
        })
    );
    let page = match v.league_tab.as_str() {
        "playoffs" => scoreboard(ctx, true),
        "scoreboard" => scoreboard(ctx, false),
        _ => standings_table(ctx),
    };
    tabs + &page
}

fn scoreboard(ctx: &Context, playoff: bool) -> String {
    let games: Vec<&Value> = ctx
        .season
        .at("schedule")
        .list()
        .iter()
        .filter(|g| if playoff { g.s("stage") != "REGULAR" } else { g.n("week") == Some(f64::from(ctx.week)) })
        .collect();
    let list = if games.is_empty() && playoff {
        empty("Playoffs not seeded", "Your manager can seed playoffs after the regular-season results are complete.", "")
    } else if games.is_empty() {
        empty("No games this week", "Choose another week or ask your manager to create a schedule.", "")
    } else {
        let team = |g: &Value, id: &str, score: &str| {
            format!(
                r#"<div class="scoreboard-team"><button data-native-team="{}">{}</button><strong>{}</strong></div>"#,
                g.e(id),
                esc(&ctx.label(&g.s(id))),
                points(g.n(score))
            )
        };
        format!(
            r#"<div class="saved-scoreboard">{}</div>"#,
            each(&games, |g| format!(
                r#"<section class="scoreboard-game"><small>Week {week} &middot; {}</small>{}{}<button class="button small" data-native-show-game="{}" data-week="{week}">View matchup</button></section>"#,
                g.e("stage"),
                team(g, "home", "homeScore"),
                team(g, "away", "awayScore"),
                g.e("home"),
                week = g.e("week")
            ))
        )
    };
    let (title, note) = if playoff {
        ("Playoff bracket", "Saved postseason matchups and sourced results.".to_string())
    } else {
        ("League scoreboard", format!("Week {} | Actual points only", ctx.week))
    };
    format!(
        r#"<div class="saved-section-heading"><div><h2>{title}</h2><p>{note}</p></div>{}</div>{list}"#,
        nav("League settings", "commish")
    )
}

fn standings_table(ctx: &Context) -> String {
    let started = ctx.season.yes();
    let rows: Vec<Value> = if started && ctx.season.has("standings") {
        ctx.season.at("standings").list().to_vec()
    } else {
        ctx.members().iter().map(|m| json!({"owner": m.at("id")})).collect()
    };
    let user = ctx.user_id();
    let lead = rows.first().cloned().unwrap_or_default();
    let record = |t: &Value, key: &str| t.n(key).unwrap_or(0.0);
    let html: String = rows
        .iter()
        .enumerate()
        .map(|(i, t)| {
            let owner = t.s("owner");
            let owner_html = esc(&owner);
            let (wins, losses, ties) = (record(t, "wins"), record(t, "losses"), record(t, "ties"));
            let games = wins + losses + ties;
            let dash = || "—".to_string();
            let when_started = |html: String| if started { html } else { dash() };
            format!(
                r#"<tr class="{}"><td>{}</td><td><button class="roster-name-button" data-native-team="{owner_html}"><strong>{}</strong>{}</button></td><td class="number">{}</td><td class="number">{}</td><td class="number">{}</td><td class="number">{}</td><td class="number">{}</td><td class="number">${}</td><td><button class="button small" data-native-team="{owner_html}">View team</button></td></tr>"#,
                when(owner == user, "your-team"),
                when_started((i + 1).to_string()),
                esc(&ctx.label(&owner)),
                when(owner == user, "<small>Your team</small>"),
                when_started(format!("{}–{}–{}", num_text(wins), num_text(losses), num_text(ties))),
                if games > 0.0 { fixed((wins + ties / 2.0) / games, 3) } else { dash() },
                when_started(fixed(((record(&lead, "wins") - wins) + (losses - record(&lead, "losses"))) / 2.0, 1)),
                points(t.n("pointsFor")),
                points(t.n("pointsAgainst")),
                faab(ctx.member(&owner).unwrap_or(&Value::Null))
            )
        })
        .collect();
    let note = if started {
        format!("{} season · Ranked by record, then points for", ctx.season.e("year"))
    } else {
        "No season schedule yet. Records and scoring remain unavailable.".into()
    };
    format!(
        r#"<div class="saved-section-heading"><div><h2>League standings</h2><p>{note}</p></div>{}</div><section class="panel table-scroll"><table data-interactive="true" class="saved-data-table saved-standings"><thead><tr><th>Rank</th><th>Team</th><th class="number">W–L–T</th><th class="number">Win%</th><th class="number">GB</th><th class="number">PF</th><th class="number">PA</th><th class="number">FAAB</th><th>Roster</th></tr></thead><tbody>{html}</tbody></table></section><p class="source-note">Only completed, sourced matchups count. Tiebreaks: record, points for, fewer points against, then stable team ID.</p>"#,
        nav("League settings", "commish")
    )
}

// --- Matchup --------------------------------------------------------------

fn matchup_view(ctx: &Context, v: &View) -> String {
    let user = ctx.user_id();
    let games: Vec<&Value> =
        ctx.season.at("schedule").list().iter().filter(|g| g.n("week") == Some(f64::from(ctx.week))).collect();
    let game = games
        .iter()
        .find(|g| g.s("home") == v.game)
        .or_else(|| games.iter().find(|g| g.s("home") == user || g.s("away") == user))
        .or(games.first());
    let Some(game) = game else {
        let reason = if ctx.season.yes() {
            "This week may be a bye or outside your season schedule. Choose another week."
        } else {
            "Your league manager has not created a season schedule."
        };
        return empty("No matchup scheduled", reason, &nav("League settings", "commish"));
    };
    let home = game.s("home");
    let is_final = !game.at("homeScore").is_null() && !game.at("awayScore").is_null();
    let metric = if v.match_metric == "actual" { BoardMetric::Actual } else { BoardMetric::Projection };
    let source = if v.match_metric == "model" {
        esc(&forecast::model_note(&ctx.model))
    } else {
        "Reference projections: Sleeper pts_ppr, not verified league scoring or Playbook forecasts.".into()
    };
    format!(
        r#"<div class="saved-actions"><label class="compact-field">Points view<select id="saved-match-metric">{}</select></label><label class="compact-field">Matchup<select id="saved-game">{}</select></label></div>{}<p class="source-note">{source} Partial subtotals appear in team captions; only complete starter coverage produces a total or comparison. Provider update/retrieval times appear per player. {}</p>"#,
        options(
            &[("actual", "Actual points"), ("projection", "Sleeper reference PPR"), ("model", "Playbook model")],
            &v.match_metric
        ),
        each(&games, |g| format!(
            r#"<option value="{}" {}>{} vs {}</option>"#,
            g.e("home"),
            when(g.s("home") == home, "selected"),
            esc(&ctx.label(&g.s("home"))),
            esc(&ctx.label(&g.s("away")))
        )),
        board(
            &matchup_side(ctx, v, &home, game.n("homeScore")),
            &matchup_side(ctx, v, &game.s("away"), game.n("awayScore")),
            &ctx.starting_slots(),
            is_final,
            metric
        ),
        esc(&ctx.feed_error)
    )
}

fn matchup_side(ctx: &Context, v: &View, id: &str, score: Option<f64>) -> BoardSide {
    let lookup = if v.match_metric == "model" { Lookup::Model } else { Lookup::Sleeper };
    let lineup = lineup_of(ctx, id);
    let decorate = |id: &str| {
        let p = ctx.player(id);
        let forecast = ctx.look_up(id, lookup);
        BoardPlayer {
            id: id.into(),
            name: p.s("name"),
            team: p.s("team"),
            pos: p.s("pos"),
            questionable: p.has("questionable"),
            points: if v.match_metric == "actual" { ctx.actual(id) } else { forecast.points },
            context: match v.match_metric.as_str() {
                "projection" => forecast.text,
                "model" => forecast.note,
                _ => "Final NFL statistics".into(),
            },
        }
    };
    let coverage = ctx.coverage(&lineup, lookup);
    let bench = ctx.member(id).map(|m| m.at("roster").list()).unwrap_or(&[]);
    BoardSide {
        name: ctx.label(id),
        record: if id == ctx.user_id() { "Your team".into() } else { "League member".into() },
        caption: coverage.text(),
        score,
        projection: coverage.total,
        starters: ctx.starting_slots().iter().map(|slot| in_slot(&lineup, slot).map(|p| decorate(&p))).collect(),
        bench: bench
            .iter()
            .map(Json::text)
            .filter(|p| !lineup.iter().any(|r| r.s("player") == *p))
            .map(|p| Some(decorate(&p)))
            .collect(),
    }
}

// --- Transactions ---------------------------------------------------------

fn in_activity(kind: &str, m: &Value) -> bool {
    let action = m.s("type");
    match kind {
        "trade" => action == "trade.accept",
        "drop" => action == "roster.drop" || m.has("dropPlayer"),
        "waiver" => action == "waiver.award",
        "add" => action == "waiver.award" || action == "draft.pick",
        _ => true,
    }
}

fn transactions_view(ctx: &Context, v: &View) -> String {
    let user = ctx.user_id();
    let or = |html: String, fallback: &str| if html.is_empty() { fallback.to_string() } else { html };
    let moves: String =
        ctx.d.at("movements").list().iter().filter(|m| in_activity(&v.kind, m)).map(|m| movement_row(ctx, m)).collect();
    let claims: String = ctx
        .claims
        .iter()
        .filter(|c| c.s("status") == "PENDING")
        .map(|c| {
            format!(
                r#"<div class="saved-claim-row"><span>{}<small>${} bid · Priority {}</small></span><button class="button small" data-native-edit-claim="{id}">Edit</button><button class="button small" data-native-cancel-claim="{id}">Cancel</button></div>"#,
                esc(&ctx.name(&c.s("player"))),
                c.e("bid"),
                c.e("priority"),
                id = c.e("id")
            )
        })
        .collect();
    let trades = each(ctx.d.at("trades").list(), |t| trade_offer(ctx, t, &user));
    format!(
        r#"<div class="saved-section-heading"><div><h2>Roster movement</h2><p>Completed adds, drops, waiver awards, trades and commissioner changes.</p></div>{}<button class="button" data-native-trade="">Propose trade</button></div><label class="compact-field">Activity<select id="saved-transaction-type">{}</select></label><section class="panel table-scroll"><table data-interactive="true" class="saved-data-table"><thead><tr><th>When</th><th>Team</th><th>Move</th><th>Player(s)</th><th class="number">FAAB</th></tr></thead><tbody>{}</tbody></table></section><h2 class="saved-subheading">Your pending waiver claims</h2>{}<h2 class="saved-subheading">Your trade offers</h2>{}"#,
        nav("Find players", "players"),
        options(
            &[("all", "All activity"), ("add", "Adds"), ("drop", "Drops"), ("trade", "Trades"), ("waiver", "Waivers / FAAB")],
            &v.kind
        ),
        or(moves, r#"<tr><td colspan="5">No completed moves in this view.</td></tr>"#),
        or(claims, r#"<p class="source-note">No pending claims. Find a free agent to submit one.</p>"#),
        or(trades, r#"<p class="source-note">No trade offers.</p>"#)
    )
}

fn movement_row(ctx: &Context, m: &Value) -> String {
    let action = m.s("type");
    let title = match action.as_str() {
        "roster.drop" => "Drop",
        "roster.correction" => "Commissioner change",
        "trade.accept" => "Trade",
        "draft.pick" => "Draft add",
        "waiver.award" => "Waiver add",
        other => other,
    };
    let team = if m.has("sender") { m.s("sender") } else { m.s("owner") };
    let players = if m.has("give") {
        format!("{} ↔ {}", esc(&ctx.names(m.at("give"))), esc(&ctx.names(m.at("take"))))
    } else {
        esc(&ctx.name(&m.s("player")))
    };
    format!(
        r#"<tr><td>{}{}</td><td>{}{}</td><td>{}</td><td>{players}{}</td><td class="number">{}</td></tr>"#,
        esc(&date_time(m.at("created"))),
        when(action == "waiver.award", "<small>Claim submission time</small>"),
        esc(&ctx.label(&team)),
        when(m.has("recipient"), format!(" ↔ {}", esc(&ctx.label(&m.s("recipient"))))),
        esc(title),
        when(m.has("dropPlayer"), format!("<small>Dropped {}</small>", esc(&ctx.name(&m.s("dropPlayer"))))),
        m.n("bid").map_or_else(|| "—".into(), |bid| format!("${}", num_text(bid)))
    )
}

fn trade_offer(ctx: &Context, t: &Value, user: &str) -> String {
    let id = t.e("id");
    let button = |action: &str, label: &str, class: &str| {
        format!(r#"<button class="{class}" data-native-trade-action="{action}" data-id="{id}">{label}</button>"#)
    };
    let actions = if t.s("status") != "PENDING" {
        String::new()
    } else if t.s("sender") == user {
        button("cancel", "Cancel", "button")
    } else {
        button("accept", "Accept", "button primary") + &button("reject", "Decline", "button")
    };
    format!(
        r#"<div class="saved-offer"><div><strong>{} ↔ {}</strong><p>{} for {}</p><small>{}</small></div><div class="saved-actions">{actions}</div></div>"#,
        esc(&ctx.label(&t.s("sender"))),
        esc(&ctx.label(&t.s("recipient"))),
        esc(&ctx.names(t.at("give_players"))),
        esc(&ctx.names(t.at("take_players"))),
        t.e("status")
    )
}

/// Player scores by week, for the player card's league history.
pub fn history(ctx: &Context, id: &str) -> BTreeMap<u8, f64> {
    let weeks = ctx.season.at("playerScores").as_object();
    weeks
        .into_iter()
        .flatten()
        .filter_map(|(week, scores)| Some((week.parse().ok()?, scores.get(id)?.num()?)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slots() -> Slots {
        Slots::from(&json!({"RB1": ["RB"], "FLEX": ["RB", "WR"], "WR1": ["WR"]}))
    }

    fn position(id: &str) -> String {
        if id.starts_with('r') { "RB".into() } else { "WR".into() }
    }

    #[test]
    fn a_move_swaps_only_when_the_other_player_fits() {
        let lineup = [json!({"player": "r1", "slot": "RB1"}), json!({"player": "w1", "slot": "FLEX"})];
        let next = plan_move(&lineup, "r1", "FLEX", position, &slots()).unwrap();
        assert_eq!(next, vec![json!({"player": "r1", "slot": "FLEX"})]);
        let lineup = [json!({"player": "r1", "slot": "RB1"}), json!({"player": "r2", "slot": "FLEX"})];
        let next = plan_move(&lineup, "r1", "FLEX", position, &slots()).unwrap();
        assert_eq!(next, vec![json!({"player": "r2", "slot": "RB1"}), json!({"player": "r1", "slot": "FLEX"})]);
        assert!(plan_move(&lineup, "r1", "WR1", position, &slots()).is_err());
        assert_eq!(plan_move(&lineup, "r1", "BENCH", position, &slots()).unwrap().len(), 1);
    }

    #[test]
    fn filters_combine_search_position_and_ownership() {
        let p = json!({"id": "a", "name": "Josh Allen", "team": "BUF", "pos": "QB"});
        let mut v = View::default();
        assert!(matches(&p, None, &v, "me"));
        assert!(!matches(&p, Some("me"), &v, "me"));
        v.availability = "mine".into();
        v.query = " buf ".into();
        assert!(matches(&p, Some("me"), &v, "me"));
        assert!(!matches(&p, Some("you"), &v, "me"));
        v.position = "WR".into();
        assert!(!matches(&p, Some("me"), &v, "me"));
    }
}
