//! AI assistant service, CLI provider runner, secretary action planner, and WebSocket helper relay.
//!
//! Mirrors `prototype/backend/assistant.mjs`, `assistant-actions.mjs`,
//! `assistant-cli-providers.mjs`, `assistant-helper.mjs`, `assistant-tools.mjs`,
//! `assistant-tracing.mjs`, and `helper-router.mjs`.

use std::collections::{BTreeMap, HashSet};


use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use chrono::{Datelike, Utc};

use playbook_core::assistant::{
    calculate_trade, comparison_card, find_players, parse_llm_reply, route_question,
    AssistantPlayerRef, AssistantTask, QuestionScope,
    SnapshotPlayer, CLASSIFY_NOTE, PROMPT_VERSION, SCOPE_REFUSAL, SYSTEM_PROMPT,
};
use playbook_core::sample::eligible_for_slot;
use playbook_db::catalog::CatalogIndex;
use playbook_db::{Db, DbError};
use tokio_util::sync::CancellationToken;
use regex::Regex;
use serde_json::{json, Map, Value};
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::cache_feeds::{iso_ms, CatalogPlayerRow, FeedsService};
use crate::config::ServerConfig;
/// Offense points per unit, shown to the model with the league.
const PPR_WEIGHTS: [(&str, f64); 10] = [
    ("passYards", 0.04),
    ("passTD", 4.0),
    ("interceptions", -2.0),
    ("rushYards", 0.1),
    ("rushTD", 6.0),
    ("receptions", 1.0),
    ("receiveYards", 0.1),
    ("receiveTD", 6.0),
    ("fumblesLost", -2.0),
    ("twoPoint", 2.0),
];
const MAX_PROPOSALS: usize = 3;
const PROPOSAL_TTL_MS: i64 = 10 * 60_000;

/// Structured assistant service error mapped directly to HTTP status codes.
#[derive(Debug, thiserror::Error)]
#[error("{message}")]
pub struct AssistantError {
    pub status: u16,
    pub code: &'static str,
    pub message: String,
    pub safe: bool,
}

impl AssistantError {
    pub fn new(status: u16, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            status,
            code,
            message: message.into(),
            safe: true,
        }
    }

    fn unexpected(message: impl Into<String>) -> Self {
        Self { status: 500, code: "INTERNAL", safe: false, message: message.into() }
    }
    fn provider_error(status:u16, message:impl Into<String>) -> Self {
        Self::new(status, match status { 400=>"VALIDATION",429=>"RATE_LIMITED",_=>"UNAVAILABLE" },message)
    }
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(400, "VALIDATION", message)
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(403, "FORBIDDEN", message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(404, "NOT_FOUND", message)
    }

    pub fn conflict(code: &'static str, message: impl Into<String>) -> Self {
        Self::new(409, code, message)
    }

    pub fn rate_limited(message: impl Into<String>) -> Self {
        Self::new(429, "RATE_LIMITED", message)
    }

    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::new(503, "UNAVAILABLE", message)
    }
}

impl From<DbError> for AssistantError {
    fn from(err: DbError) -> Self {
        Self {
            status: err.status_code(),
            code: err.error_code(),
            message: err.to_string(),
            safe: false,
        }
    }
}

/// Authenticated user context passed from HTTP routes.
#[derive(Debug, Clone)]
pub struct AssistantUser {
    pub id: String,
    pub email: String,
    pub role: String,
}

mod evidence;
pub mod trace;
mod helper_hub;
mod providers;
mod local_cli;

pub use helper_hub::HelperHub;
use providers::{Active, Choice, CliHealth, Provider, Prompt, PROVIDERS};
use trace::{Outcome, Trace};
use evidence::{bar_chart, forecast_rows, lineup_comparison, research_charts, short_name, summarize_research};
use local_cli::LocalCli;

struct BusyGuard {
    user_id: String,
    busy: Arc<StdMutex<HashSet<String>>>,
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = self.busy.lock() {
            set.remove(&self.user_id);
        }
    }
}

#[derive(Clone)]
pub struct AssistantService {
    db: Db,
    catalog: CatalogIndex,
    feeds: Arc<FeedsService>,
    config: ServerConfig,
    busy: Arc<StdMutex<HashSet<String>>>,
    cli_semaphore: Arc<Semaphore>,
    local: Arc<LocalCli>,
    helper: Option<Arc<HelperHub>>,
}

impl AssistantService {
    pub fn new(
        db: Db,
        catalog: CatalogIndex,
        feeds: Arc<FeedsService>,
        config: ServerConfig,
        redis: Option<crate::redis_link::RedisLink>,
    ) -> Self {
        let helper = config.assistant_helper_enabled.then(|| HelperHub::start(db.clone(), redis, config.helper_providers.clone()));
        Self {
            db,
            catalog,
            feeds,
            cli_semaphore: Arc::new(Semaphore::new(config.cli_concurrent_limit.unwrap_or(1))),
            config,
            busy: Arc::new(StdMutex::new(HashSet::new())),
            local: Arc::default(),
            helper,
        }
    }

    pub fn helper(&self) -> Option<Arc<HelperHub>> {
        self.helper.clone()
    }

    pub fn is_cli_enabled(&self) -> bool {
        self.helper.is_some() || self.config.local_cli_providers_enabled
    }

    async fn check_all_providers(&self, user: &AssistantUser) -> Result<Vec<CliHealth>, AssistantError> {
        match &self.helper {
            Some(hub) => hub.check_all(&user.id).await,
            None if self.is_cli_enabled() => Ok(self.local.check_all().await),
            None => Ok(vec![]),
        }
    }

    async fn selection(&self, user: &AssistantUser) -> Result<(Active, bool, Vec<CliHealth>), AssistantError> {
        let saved = self.db.query_one("SELECT mode, provider, model, effort FROM assistant_preferences WHERE user_id=?", &[user.id.as_str().into()]).await?;
        let enabled = self.is_cli_enabled();
        let health = self.check_all_providers(user).await?;
        let active = match saved.filter(|r| r.get_opt_str("mode") != Some("byom")) {
            Some(r) if enabled && r.get_opt_str("mode")==Some("cli") => Active::Cli(Choice {
                provider: r.get_opt_str("provider").unwrap_or_default().into(),
                model: r.get_opt_str("model").unwrap_or_default().into(),
                effort: r.get_opt_str("effort").map(str::to_owned),
            }),
            Some(_) => Active::None,
            None => PROVIDERS.iter().find(|p| health.iter().any(|h| h.provider.id==p.id && h.usable()))
                .map_or(Active::None, |p| Active::Cli(Choice { provider:p.id.into(), model:p.models[0].0.into(), effort:Some("low".into()) })),
        };
        Ok((active, enabled, health))
    }

    /// `GET /api/assistant/status`
    pub async fn status(&self, user: &AssistantUser) -> Result<Value, AssistantError> {
        let (active, local_cli_enabled, health) = self.selection(user).await?;
        let choice = active.choice();
        let cli = choice.and_then(|c| health.iter().find(|h| h.provider.id==c.provider));
        let provider_label = choice.map(|c| Provider::find(&c.provider).map_or(c.provider.as_str(), |p| p.label));
        let own = choice.is_some();
        let active = active.to_json();
        let cli_summary: Vec<_> = health.iter().map(CliHealth::summary).collect();
        Ok(json!({
            "promptVersion": PROMPT_VERSION,
            "configured": cli.is_some_and(CliHealth::usable),
            "model": active["model"],
            "provider": provider_label,
            "ownModel": own,
            "thinking": active["effort"],
            "mode": active["mode"],
            "activeProvider": active["provider"],
            "activeModel": active["model"],
            "activeEffort": active["effort"],
            "localCliEnabled": local_cli_enabled,
            "cliProviders": cli_summary,
            "singleTurn": true,
            "tasks": assistant_capabilities(),
            "canPrepareChanges": true,
            "tokens": Value::Null,
        }))
    }

    /// `GET /api/assistant/providers`
    pub async fn providers(&self, user: &AssistantUser) -> Result<Value, AssistantError> {
        let (active, local_cli_enabled, health) = self.selection(user).await?;
        let mut out = Map::new();
        out.insert("localCliEnabled".into(), Value::Bool(local_cli_enabled));
        if let Some(ref hub) = self.helper {
            out.insert("devices".into(),hub.list_devices(&user.id).await?);
        }
        out.insert("active".into(),active.to_json());
        out.insert("cliProviders".into(),health.iter().map(CliHealth::details).collect());
        Ok(Value::Object(out))
    }

    /// `POST /api/assistant/providers/select`
    pub async fn select_provider(
        &self,
        user: &AssistantUser,
        body: &Value,
    ) -> Result<Value, AssistantError> {
        let mode = body.get("mode").and_then(Value::as_str).unwrap_or("");
        if mode != "cli" {
            return Err(AssistantError::bad_request("Invalid assistant mode."));
        }
        if !self.is_cli_enabled() {
            return Err(AssistantError::forbidden("Local CLI providers are disabled."));
        }
        let (entry,Choice{provider,model,effort}) = providers::read_choice(body)?;
        if self.helper.is_some() && !entry.has_model(&model) {
            return Err(AssistantError::bad_request("Select a supported model."));
        }
        let health = self.check_all_providers(user).await?;
        let found = health.iter().find(|h| h.provider.id == provider);
        if !found.is_some_and(CliHealth::usable) {
            let hint = found
                .and_then(|h| h.hint.clone())
                .unwrap_or_else(|| format!("{} is not available.", entry.label));
            return Err(AssistantError::conflict("PROVIDER_UNAVAILABLE", hint));
        }

        let now_ms = Utc::now().timestamp_millis();
        self.db
            .execute(
                "INSERT INTO assistant_preferences(user_id, mode, provider, model, effort, updated) \
                 VALUES(?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET mode=excluded.mode, \
                 provider=excluded.provider, model=excluded.model, effort=excluded.effort, updated=excluded.updated",
                &[
                    user.id.as_str().into(),
                    mode.into(),
                    provider.into(),
                    model.into(),
                    effort.unwrap_or_default().into(),
                    now_ms.into(),
                ],
            )
            .await?;

        self.providers(user).await
    }

    /// `POST /api/assistant/providers/refresh`
    pub async fn refresh_providers(&self, user: &AssistantUser) -> Result<Value, AssistantError> {
        if self.is_cli_enabled() {
            self.local.forget().await;
        }
        self.providers(user).await
    }

    /// `POST /api/assistant`
    pub async fn answer(
        &self,
        user: &AssistantUser,
        payload: &Value,
        disconnected: &CancellationToken,
    ) -> Result<Value, AssistantError> {

        let question_raw = payload
            .get("question")
            .and_then(Value::as_str)
            .unwrap_or("");
        let question = question_raw.trim();
        if question.is_empty() || question_raw.encode_utf16().count() > 500 {
            return Err(AssistantError::bad_request(
                "Ask a question with 1–500 characters",
            ));
        }

        if self.config.cli_concurrent_limit.is_none() {
            return Err(AssistantError::unavailable("Invalid assistant limit: PLAYBOOK_ASSISTANT_CLI_CONCURRENT_LIMIT"));
        }
        // Per-user in-memory busy lock (429).
        {
            let mut set = self.busy.lock().unwrap_or_else(|e| e.into_inner());
            if !set.insert(user.id.clone()) {
                return Err(AssistantError::rate_limited(
                    "Your previous assistant request is still running",
                ));
            }
        }
        let _busy_guard = BusyGuard {
            user_id: user.id.clone(),
            busy: Arc::clone(&self.busy),
        };

        let source = if payload.get("source").and_then(Value::as_str) == Some("sleeper") {
            "sleeper"
        } else {
            "playbook"
        };

        let league_id = match payload.get("leagueId") {
            None | Some(Value::Null) => None,
            Some(Value::String(s)) if !s.is_empty() && s.len() <= 80 => Some(s.clone()),
            Some(Value::String(s)) if s.is_empty() => None,
            _ => return Err(AssistantError::bad_request("Invalid league")),
        };

        if let Some(ref lid) = league_id {
            let member = self
                .db
                .query_one(
                    "SELECT 1 AS ok FROM members WHERE league_id=? AND user_id=?",
                    &[lid.as_str().into(), user.id.as_str().into()],
                )
                .await?;
            if member.is_none() {
                return Err(AssistantError::not_found("League not found"));
            }
        }

        let snapshot = self.load_snapshot(source).await?;
        let snapshot_season = snapshot.get("season").and_then(Value::as_i64).unwrap_or(2025);
        let snapshot_week = snapshot.get("week").and_then(Value::as_i64).unwrap_or(8);
        let snapshot_issued = snapshot
            .get("issuedAt")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let snapshot_archived = snapshot.get("archived").and_then(Value::as_bool) != Some(false);
        let snapshot_players = parse_snapshot_players(&snapshot);

        let chosen_ids: Option<Vec<String>> = match payload.get("playerIds") {
            None => None,
            Some(ids) => Some(
                ids.as_array()
                    .filter(|ids| ids.len() <= 10)
                    .and_then(|ids| ids.iter().map(|v| v.as_str().filter(|id| crate::js::length(id) <= 80).map(str::to_string)).collect())
                    .ok_or_else(|| AssistantError::bad_request("Invalid player selection"))?,
            ),
        };
        let req_week = match payload.get("week") {
            None => snapshot_week,
            Some(v) if v.is_number() || v.is_string() => crate::js::integer(v.as_f64().unwrap_or_else(|| crate::js::number_str(v.as_str().unwrap_or_default())),1,18).ok_or_else(||AssistantError::bad_request("Choose a week from 1 to 18"))?,
            _ => return Err(AssistantError::bad_request("Invalid week")),
        };

        let league_context = match league_id.as_deref() {
            Some(lid) => Some(self.build_league_context(lid, &user.id, req_week, &snapshot_players).await?),
            None => None,
        };

        // Build candidate player pool for routing.
        let mut pool: Vec<AssistantPlayerRef> = snapshot_players
            .iter()
            .map(|p| AssistantPlayerRef {
                id: p.id.clone(),
                name: p.name.clone(),
                pos: p.pos.clone(),
                team: p.team.clone(),
            })
            .collect();
        if let Some(ref ctx) = league_context {
            if let Some(roster) = ctx.get("roster").and_then(Value::as_array) {
                for r in roster {
                    let rid = r.get("id").and_then(Value::as_str).unwrap_or("");
                    if !rid.is_empty() && !pool.iter().any(|p| p.id == rid) {
                        pool.push(AssistantPlayerRef {
                            id: rid.to_string(),
                            name: r.get("name").and_then(Value::as_str).unwrap_or(rid).to_string(),
                            pos: r.get("position").and_then(Value::as_str).map(str::to_string),
                            team: r.get("team").and_then(Value::as_str).map(str::to_string),
                        });
                    }
                }
            }
        }

        let explicit_task = payload.get("task").and_then(Value::as_str);
        let routed = route_question(question, explicit_task, &pool);
        let task = routed.task;
        let task_str = task.map(|t| t.as_str());

        let source_meta = json!({
            "season": snapshot_season,
            "week": snapshot_week,
            "issuedAt": snapshot_issued,
            "archived": snapshot_archived,
        });

        let make_local = |answer_text: String, mode: &str, task_val: Option<&str>, extra: Value| {
            let mut obj = json!({
                "answer": answer_text,
                "model": Value::Null,
                "thinking": Value::Null,
                "task": task_val,
                "mode": mode,
                "usage": { "inputTokens": 0, "outputTokens": 0 },
                "source": source_meta,
            });
            if let (Some(dst), Some(src)) = (obj.as_object_mut(), extra.as_object()) {
                for (k, v) in src {
                    dst.insert(k.clone(), v.clone());
                }
            }
            obj
        };

        // Zero-token local short-circuits.
        if routed.scope == QuestionScope::Blocked {
            return Ok(make_local(
                SCOPE_REFUSAL.to_string(),
                "scope_refusal",
                None,
                json!({}),
            ));
        }

        if task == Some(AssistantTask::Help) {
            let caps = assistant_capabilities();
            let bullets = caps
                .as_object()
                .map(|m| {
                    m.values()
                        .filter_map(Value::as_str)
                        .map(|v| format!("• {v}"))
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
            let text = format!(
                "{bullets}\n• Prepare lineup moves, waiver claims with FAAB bids, and trade offers for you to confirm\n\nNothing changes until you tap Confirm. I can’t accept trades, change league settings, or act for other managers."
            );
            return Ok(make_local(text, "capabilities", task_str, json!({})));
        }

        if task == Some(AssistantTask::TradeCalculator) {
            let give = extract_string_list(payload.get("give"));
            let receive = extract_string_list(payload.get("receive"));
            match calculate_trade(&give, &receive, source, &snapshot_players) {
                Err(msg) => {
                    return Ok(make_local(
                        format!("{msg} Open Trade calculator and fill in both sides."),
                        "needs_input",
                        task_str,
                        json!({}),
                    ));
                }
                Ok(res) => {
                    let chart = bar_chart(
                        &[
                            ("You give".to_string(), Some(res.give_points), None),
                            ("You get".to_string(), Some(res.receive_points), None),
                        ],
                        "Saved weekly points",
                        "Weekly points",
                        "",
                        &format!(
                            "{} · saved {} week {}",
                            if source == "sleeper" {
                                "Sleeper approximation"
                            } else {
                                "Playbook"
                            },
                            snapshot_season,
                            snapshot_week
                        ),
                    );
                    let charts = chart.clone().into_iter().collect::<Vec<_>>();
                    let text = format!(
                        "Hypothetical {} comparison — saved {} Week {}:\nGive: {} — {:.2} pts\nReceive: {} — {:.2} pts\nRaw weekly difference: {}{:.2} pts.\n\nThis is not a trade fairness score or a rest-of-season valuation. Multi-player totals ignore roster slots, replacement players, injuries and future weeks. No trade was offered or accepted.",
                        if source == "sleeper" { "Sleeper approximation" } else { "Playbook" },
                        snapshot_season,
                        snapshot_week,
                        res.give.join(", "),
                        res.give_points,
                        res.receive.join(", "),
                        res.receive_points,
                        if res.difference >= 0.0 { "+" } else { "" },
                        res.difference,
                    );
                    return Ok(make_local(
                        text,
                        "calculation",
                        task_str,
                        json!({
                            "calculation": {
                                "give": res.give,
                                "receive": res.receive,
                                "givePoints": res.give_points,
                                "receivePoints": res.receive_points,
                                "difference": res.difference,
                            },
                            "chart": chart,
                            "charts": charts,
                        }),
                    ));
                }
            }
        }

        if task == Some(AssistantTask::Trending) {
            match self.feeds.get_trending().await {
                Ok(trends) => {
                    let stale_prefix = if trends.get("stale").and_then(Value::as_bool) == Some(true)
                    {
                        "Sleeper is unavailable right now, so this is the last successful fetch. "
                    } else {
                        ""
                    };
                    let hours = trends.get("lookbackHours").and_then(Value::as_i64).unwrap_or(24);
                    let retrieved = trends.get("retrievedAt").and_then(Value::as_str).unwrap_or("");
                    let fmt_list = |key: &str, verb: &str| {
                        trends
                            .get(key)
                            .and_then(Value::as_array)
                            .map(|arr| {
                                arr.iter()
                                    .map(|p| {
                                        format!(
                                            "{} ({}): {} {verb}",
                                            p.get("name").and_then(Value::as_str).unwrap_or("Player"),
                                            p.get("position").and_then(Value::as_str).unwrap_or(""),
                                            p.get("count").and_then(Value::as_i64).unwrap_or(0),
                                        )
                                    })
                                    .collect::<Vec<_>>()
                                    .join("\n")
                            })
                            .unwrap_or_default()
                    };
                    let note = trends.get("note").and_then(Value::as_str).unwrap_or("");
                    let text = format!(
                        "{stale_prefix}Sleeper add/drop activity — last {hours} hours, fetched {retrieved}:\nMost added:\n{}\n\nMost dropped:\n{}\n\n{note}",
                        fmt_list("adds", "adds"),
                        fmt_list("drops", "drops"),
                    );
                    return Ok(make_local(
                        text,
                        "trending",
                        task_str,
                        json!({ "trends": trends }),
                    ));
                }
                Err(_) => {
                    return Ok(make_local(
                        "Sleeper trending data is unavailable right now. I cannot infer current trends from archived predictions.".to_string(),
                        "data_unavailable",
                        task_str,
                        json!({}),
                    ));
                }
            }
        }

        if league_context.is_none()
            && matches!(
                task,
                Some(AssistantTask::Roster | AssistantTask::TradeIdeas | AssistantTask::Manage)
            )
        {
            let prefix = if task == Some(AssistantTask::Manage) {
                "Pick one of your saved leagues in the assistant first, then I can prepare that change for you to confirm. "
            } else {
                "Select a connected league first. "
            };
            let detail = if task == Some(AssistantTask::TradeIdeas) {
                "trade ideas require your complete roster, potential partners’ rosters, scoring, league format and a matching valuation horizon."
            } else {
                "lineup help requires your full roster, starting slots, scoring and current player availability."
            };
            return Ok(make_local(
                format!("{prefix}Personalized {detail} I will not invent those inputs. You can use Player comparison, Draft prep strategy, or the hypothetical Trade calculator now."),
                "needs_data",
                task_str,
                json!({}),
            ));
        }

        // Verify connected AI provider & acquire global CLI concurrency permit.
        let (active, _, health) = self.selection(user).await?;
        let choice = active.choice().ok_or_else(|| AssistantError::conflict("NO_AI_CONNECTED", "Connect your AI to use the assistant."))?;
        let active_provider = &choice.provider;
        let active_model = &choice.model;
        let active_effort = choice.effort.as_deref().unwrap_or("low");
        let cli = health.iter().find(|h| h.provider.id==active_provider);
        if !cli.is_some_and(CliHealth::usable) {
            return Err(AssistantError::unavailable(cli.and_then(|h|h.hint.clone()).unwrap_or_else(|| "Check the selected CLI and refresh providers.".into())));
        }
        let provider_label = cli.unwrap().provider.label;
        let _cli_permit = self.cli_semaphore.clone().try_acquire_owned().map_err(|_| {
            AssistantError::rate_limited(
                "Too many local CLI requests are running right now. Try again shortly.",
            )
        })?;


        // Gather deterministic tool results, decision card, and charts.
        let mut tool_results: Vec<Value> = Vec::new();
        let mut decision: Option<Value> = None;
        let mut chart: Option<Value> = None;
        let mut charts: Vec<Value> = Vec::new();

        let matching_league_week = league_context
            .as_ref()
            .map(|ctx| {
                ctx.get("week").and_then(Value::as_i64) == Some(snapshot_week)
                    && ctx.get("season").and_then(Value::as_i64) == Some(snapshot_season)
            })
            .unwrap_or(true);

        let provider_source = json!({
            "provider": if source == "sleeper" { "Sleeper scoring approximation" } else { "Playbook" },
            "season": snapshot_season,
            "week": snapshot_week,
            "issuedAt": snapshot_issued,
            "archived": snapshot_archived,
        });
        let named_ids: HashSet<&str> = routed.players.iter().map(|p| p.id.as_str()).collect();
        let rows = forecast_rows(&snapshot, &named_ids, question, source);

        if task != Some(AssistantTask::Unclear) {
            if let Some(ref ctx) = league_context {
                tool_results.push(json!({ "name": "get_league_context", "result": ctx }));
            }
            if matches!(task, Some(AssistantTask::Compare | AssistantTask::Projections)) {
                let lower = question.to_lowercase();
                let asked: Vec<&SnapshotPlayer> = snapshot_players
                    .iter()
                    .filter(|p| chosen_ids.as_ref().is_some_and(|ids| ids.contains(&p.id)) || lower.contains(&p.name.to_lowercase()))
                    .collect();
                let asked = if asked.is_empty() { snapshot_players.iter().collect() } else { asked };
                let players: Vec<Value> = asked
                    .into_iter()
                    .take(10)
                    .map(|p| {
                        json!({ "id": p.id, "name": p.name, "position": p.pos, "team": p.team, "points": p.value_for(source) })
                    })
                    .collect();
                tool_results.push(json!({
                    "name": "get_player_projections",
                    "result": { "source": provider_source, "matchingLeagueWeek": matching_league_week, "players": players },
                }));
            }
            if let (Some(ref lid), Some(_)) = (&league_id, &league_context) {
                if matches!(
                    task,
                    Some(AssistantTask::Waivers | AssistantTask::Manage | AssistantTask::TradeIdeas)
                ) {
                    let avail = self.available_players_for_league(lid).await?;
                    tool_results.push(json!({ "name": "get_available_players", "result": avail }));
                }
                if matches!(task, Some(AssistantTask::TradeIdeas | AssistantTask::Manage)) {
                    let others = self.other_rosters_for_league(lid, &user.id).await?;
                    tool_results.push(json!({ "name": "get_other_rosters", "result": others }));
                }
            }

            if task == Some(AssistantTask::Compare) {
                let in_forecast = |id: &str| snapshot_players.iter().any(|s| s.id == id);
                let cmp_ids: Vec<String> = match &chosen_ids {
                    Some(ids) if ids.len() != 2 || ids[0] == ids[1] => {
                        return Err(AssistantError::bad_request("Choose two distinct covered players"));
                    }
                    Some(ids) => ids.clone(),
                    None if routed.players.len() >= 2 && routed.players[..2].iter().all(|p| in_forecast(&p.id)) => {
                        routed.players[..2].iter().map(|p| p.id.clone()).collect()
                    }
                    None => {
                        let lower = question.to_lowercase();
                        let named = snapshot_players.iter().filter(|p| lower.contains(&p.name.to_lowercase()));
                        named.take(2).map(|p| p.id.clone()).collect()
                    }
                };
                if let Some(card) = comparison_card(&cmp_ids, source, &snapshot_players) {
                    decision = Some(json!({
                        "title": card.title,
                        "summary": card.summary,
                        "metrics": card.metrics,
                        "reasons": card.reasons,
                        "source": {
                            "provider": card.source_provider,
                            "season": snapshot_season,
                            "week": snapshot_week,
                            "issuedAt": snapshot_issued,
                            "archived": snapshot_archived,
                        },
                        "followUp": card.follow_up,
                    }));
                    if let (Some(card), Some(_)) = (decision.as_mut(), &league_context) {
                        card["source"]["matchingLeagueWeek"] = json!(matching_league_week);
                    }
                }
            }

            if matches!(task, Some(AssistantTask::Compare | AssistantTask::Projections)) {
                let compared: Vec<(String, Option<f64>, Option<f64>)> = routed
                    .players
                    .iter()
                    .filter_map(|p| snapshot_players.iter().find(|s| s.id == p.id))
                    .take(6)
                    .map(|p| (short_name(&p.name), p.playbook, p.sleeper))
                    .collect();
                if !compared.is_empty() {
                    chart = bar_chart(
                        &compared,
                        "Saved weekly projections",
                        "Playbook projection",
                        "Sleeper reference",
                        &format!(
                            "PPR · saved {} week {}{}",
                            snapshot_season,
                            snapshot_week,
                            if snapshot_archived { " · archived, not live" } else { "" }
                        ),
                    );
                }
            }

            if matches!(task, Some(AssistantTask::Roster | AssistantTask::Manage)) {
                if let Some(ref ctx) = league_context {
                    let comparison =
                        lineup_comparison(ctx, matching_league_week, source, &provider_source, &snapshot_players);
                    let best = comparison["swaps"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .find(|s| s["delta"].as_f64().is_some_and(|d| d > 0.0));
                    let best_reason = match (best, comparison["reason"].as_str()) {
                        (Some(s), _) => format!(
                            "{} for {}: +{} saved points at {}. Ask me to make the swap and I’ll prepare it for you to confirm.",
                            s["in"]["name"].as_str().unwrap_or_default(),
                            s["out"]["name"].as_str().unwrap_or_default(),
                            playbook_core::js::to_fixed(s["delta"].as_f64().unwrap_or_default(), 2),
                            s["slot"].as_str().unwrap_or_default(),
                        ),
                        (None, Some(reason)) => reason.to_string(),
                        (None, None) => "No positive covered single-player swap found.".to_string(),
                    };
                    let starters = ctx["lineup"].as_array().map_or(&[][..], Vec::as_slice);
                    if matching_league_week {
                        let bars: Vec<_> = starters
                            .iter()
                            .map(|p| {
                                let saved = snapshot_players.iter().find(|s| p["id"] == s.id.as_str());
                                (short_name(p["name"].as_str().unwrap_or_default()), saved.and_then(|s| s.value_for(source)), None)
                            })
                            .collect();
                        let context = format!(
                            "{} · saved week {snapshot_week}",
                            provider_source["provider"].as_str().unwrap_or_default()
                        );
                        chart = bar_chart(&bars, "Your starters · saved projection", "Projection", "", &context);
                    }
                    tool_results.push(json!({ "name": "compare_eligible_lineups", "result": comparison }));
                    let filled = starters.len();
                    let rostered = ctx["roster"].as_array().map_or(0, Vec::len);
                    let total_slots = ctx["slots"].as_object().map(|m| m.len()).unwrap_or(0);
                    let empty = ctx["emptySlots"].as_array().map(|a| a.len()).unwrap_or(0);
                    decision = Some(json!({
                        "title": "Saved lineup review",
                        "summary": format!("{filled} of {total_slots} starting slots filled. {empty} empty."),
                        "metrics": [
                            { "label": "Roster", "value": format!("{rostered}/{}", ctx["rosterLimit"].as_i64().unwrap_or(16)) },
                            { "label": "Lock", "value": ctx["lockState"] },
                            { "label": "FAAB", "value": ctx["faabRemaining"].to_string() },
                        ],
                        "reasons": [
                            best_reason,
                            "Current injuries and game status are not connected.",
                        ],
                        "source": {
                            "provider": if source == "sleeper" { "Sleeper scoring approximation" } else { "Playbook" },
                            "season": snapshot_season,
                            "week": snapshot_week,
                            "issuedAt": snapshot_issued,
                            "archived": snapshot_archived,
                            "rosterAsOf": iso_ms(Utc::now().timestamp_millis()),
                            "matchingLeagueWeek": matching_league_week,
                        },
                        "followUp": "Review saved lineup",
                    }));
                }
            }
        }

        // Optional research stats & charts for up to 3 named players (12s timeout).
        let mut player_stats: Vec<Value> = Vec::new();
        if task != Some(AssistantTask::Unclear)
            && !routed.players.is_empty()
            && matches!(
                task,
                Some(
                    AssistantTask::Compare
                        | AssistantTask::Projections
                        | AssistantTask::Roster
                        | AssistantTask::Waivers
                        | AssistantTask::TradeIdeas
                        | AssistantTask::Manage
                )
            )
        {
            let packs = tokio::time::timeout(
                Duration::from_secs(12),
                self.fetch_research_summaries(&routed.players[..routed.players.len().min(3)]),
            )
            .await
            .unwrap_or_default();
            player_stats = packs;
            charts = research_charts(&player_stats);
            if let Some(first) = charts.first() {
                chart = Some(first.clone());
            }
        }

        let charts_shown: Vec<Value> = if !charts.is_empty() {
            charts.clone()
        } else {
            chart.clone().into_iter().collect()
        };

        let mut evidence_val = if task == Some(AssistantTask::Unclear) {
            json!({
                "task": task_str,
                "note": CLASSIFY_NOTE,
                "leagueConnected": league_context.is_some(),
                "playerNamesInQuestion": routed.players.iter().map(|p| &p.name).collect::<Vec<_>>(),
            })
        } else {
            let stats_for_prompt: Vec<Value> = player_stats
                .iter()
                .map(|s| {
                    let mut m = s.as_object().cloned().unwrap_or_default();
                    m.remove("weekly");
                    Value::Object(m)
                })
                .collect();
            json!({
                "task": task_str,
                "wantsChange": routed.wants_action,
                "taskRules": if task == Some(AssistantTask::Predraft) {
                    "No ADP, season-long projections or complete draft room is connected. Only general fantasy drafting/cheat-sheet strategy is supportable; archived single-week points must not be used as predraft rankings."
                } else {
                    "Use saved projections only at the indicated season/week. No current injury news or season-long trade values. Explain supplied deterministic results without changing numbers."
                },
                "season": snapshot_season,
                "week": snapshot_week,
                "issuedAt": snapshot_issued,
                "selectedSource": source,
                "league": league_context,
                "players": rows,
                "playerStats": stats_for_prompt,
                "toolResults": tool_results,
                "decision": decision,
                "chartShown": charts_shown.iter().map(|c| json!({ "type": c["type"], "title": c["title"] })).collect::<Vec<_>>(),
            })
        };

        if task != Some(AssistantTask::Unclear) {
            for key in ["status", "note"] {
                if let Some(value) = snapshot.get(key) {
                    evidence_val[key] = value.clone();
                }
            }
        }

        let evidence = serde_json::to_string(&evidence_val).unwrap_or_else(|_| "{}".into());
        if crate::js::length(&evidence) > 24_000 {
            return Err(AssistantError::new(
                413,
                "PAYLOAD_TOO_LARGE",
                "Assistant context is too large; select fewer players.",
            ));
        }

        // Record token estimate in assistant_token_events before calling provider.
        let now_ms = Utc::now().timestamp_millis();
        let estimate = (crate::js::length(SYSTEM_PROMPT) + crate::js::length(&evidence) + crate::js::length(question)).div_ceil(4) as i64;
        let event_row = self
            .db
            .query_one(
                "INSERT INTO assistant_token_events(user_id, at, tokens, byo) VALUES(?,?,?,1) RETURNING id",
                &[user.id.as_str().into(), now_ms.into(), estimate.into()],
            )
            .await?;
        let event_id = event_row.and_then(|r| r.get_opt_i64("id"));

        let trace = Trace::start(
            self.config.langsmith.as_ref(),
            trace::Details {
                task: task_str,
                provider: active_provider,
                model: active_model,
                effort: active_effort,
                question_chars: crate::js::length(question),
                evidence_chars: crate::js::length(&evidence),
                has_league: league_context.is_some(),
                tools: tool_results.iter().filter_map(|t| t["name"].as_str()).collect(),
            },
        )
        .await;

        let human = format!("Evidence JSON:\n{evidence}\n\nQuestion:\n{question}");

        let prompt = Prompt { system:SYSTEM_PROMPT, user:&human };
        let call_res = match &self.helper {
            Some(hub) => hub.call(&user.id, choice, &prompt, disconnected).await,
            None => self.local.call(choice, &prompt, disconnected).await,
        };
        let response = match call_res {
            Ok(r) => r,
            Err(err) => {
                if let Some(id) = event_id {
                    let _ = self.db.execute("UPDATE assistant_token_events SET settled=1 WHERE id=?", &[id.into()]).await;
                }
                if let Some(trace) = trace {
                    trace.finish(Outcome::Failed(err.status)).await;
                }
                return Err(err);
            }
        };

        // Settle token ledger and daily usage.
        let settled_tokens = if response.input_tokens + response.output_tokens > 0 {
            response.input_tokens + response.output_tokens
        } else {
            estimate
        };
        if let Some(eid) = event_id {
            let _ = self
                .db
                .execute(
                    "UPDATE assistant_token_events SET tokens=?, settled=1 WHERE id=?",
                    &[settled_tokens.into(), eid.into()],
                )
                .await;
        }
        let day_str = Utc::now().format("%Y-%m-%d").to_string();
        let _ = self
            .db
            .execute(
                "INSERT INTO assistant_usage(user_id, day, requests, input_tokens, output_tokens) \
                 VALUES(?,?,1,?,?) ON CONFLICT(user_id, day) DO UPDATE SET \
                 requests = assistant_usage.requests + 1, \
                 input_tokens = assistant_usage.input_tokens + excluded.input_tokens, \
                 output_tokens = assistant_usage.output_tokens + excluded.output_tokens",
                &[
                    user.id.as_str().into(),
                    day_str.into(),
                    response.input_tokens.into(),
                    response.output_tokens.into(),
                ],
            )
            .await;

        let parsed = parse_llm_reply(&response.text);
        let empty = !parsed.off_topic && parsed.answer.is_empty() && parsed.clarify.is_none();
        if let Some(trace) = trace {
            let outcome = if empty {
                Outcome::Failed(502)
            } else {
                Outcome::Answered {
                    input_tokens: response.input_tokens,
                    output_tokens: response.output_tokens,
                    answer_chars: crate::js::length(&parsed.answer),
                }
            };
            trace.finish(outcome).await;
        }

        let base = json!({
            "task": task_str,
            "model": active_model,
            "provider": provider_label,
            "ownModel": true,
            "thinking": active_effort,
            "promptVersion": PROMPT_VERSION,
            "usage": {
                "inputTokens": response.input_tokens,
                "outputTokens": response.output_tokens,
            },
            "source": source_meta,
        });

        if parsed.off_topic {
            let mut out = base;
            out["answer"] = Value::String(SCOPE_REFUSAL.to_string());
            out["mode"] = Value::String("scope_refusal".to_string());
            out["actions"] = json!([]);
            out["decision"] = Value::Null;
            out["chart"] = Value::Null;
            return Ok(out);
        }

        if empty {
            return Err(AssistantError::new(
                502,
                "UNAVAILABLE",
                format!("{provider_label} returned no answer. Try a shorter question."),
            ));
        }

        let raw_actions = if parsed.clarify.is_some() {
            Vec::new()
        } else {
            parsed.actions
        };
        let (proposals, problems) = self
            .plan_actions(
                &user.id,
                league_id.as_deref(),
                req_week,
                league_context.as_ref(),
                &raw_actions,
            )
            .await?;

        let mut parts: Vec<String> = Vec::new();
        if !parsed.answer.is_empty() {
            parts.push(parsed.answer.clone());
        }
        if let Some(ref clar) = parsed.clarify {
            if !parsed.answer.contains(clar.as_str()) {
                parts.push(clar.clone());
            }
        }
        if !problems.is_empty() {
            parts.push(format!("I couldn’t prepare everything: {}", problems.join(" ")));
        }
        let final_text: String = parts.join("\n\n").chars().take(5000).collect();

        let mut out = base;
        out["answer"] = Value::String(final_text);
        out["clarify"] = parsed
            .clarify
            .map(Value::String)
            .unwrap_or(Value::Null);
        out["mode"] = Value::String("own_model".to_string());
        out["decision"] = decision.unwrap_or(Value::Null);
        out["chart"] = chart.unwrap_or(Value::Null);
        out["charts"] = Value::Array(charts_shown);
        out["actions"] = Value::Array(proposals);
        out["toolsUsed"] = Value::Array(
            tool_results
                .iter()
                .filter_map(|t| t.get("name").cloned())
                .collect(),
        );
        out["requestsRemaining"] = Value::Null;
        Ok(out)
    }

    async fn load_snapshot(&self, source: &str) -> Result<Value, AssistantError> {
        if source != "sleeper" {
            let newest = self
                .db
                .query_one(
                    "SELECT season, week, issued, players FROM forecasts ORDER BY season DESC, week DESC, issued DESC LIMIT 1",
                    &[],
                )
                .await?;
            if let Some(row) = newest {
                let forecast: Value = row
                    .get_opt_str("players")
                    .and_then(|s| serde_json::from_str(s).ok())
                    .ok_or_else(|| AssistantError::unavailable("Projection snapshot invalid"))?;
                let (season, week) = (row.get_opt_i64("season"), row.get_opt_i64("week"));
                let issued = row.get_opt_i64("issued").and_then(iso_ms);
                // The forecast holds points by catalog ID; names and teams come from the catalog.
                let players: Vec<Value> = self
                    .catalog
                    .all()
                    .into_iter()
                    .filter(|p| !forecast[&p.id]["points"].is_null())
                    .map(|p| {
                        json!({
                            "id": p.id, "name": p.name, "position": p.position, "team": p.team,
                            "season": season, "week": week,
                            "playbook": forecast[&p.id]["points"], "sleeper": null,
                            "designation": forecast[&p.id]["injury"],
                            "pointsBasis": "expected points if active", "sourceTime": issued,
                        })
                    })
                    .collect();
                return Ok(json!({
                    "status": "model forecast",
                    "issuedAt": issued,
                    "season": season,
                    "week": week,
                    "archived": false,
                    "note": "Playbook model forecast. It assumes each player plays; missing values are unknown, not zero.",
                    "players": players,
                }));
            }
        }
        let path = self.config.data_dir.join("projection-snapshot.json");
        let raw = tokio::fs::read_to_string(&path).await.map_err(|_| {
            AssistantError::unavailable("Projection snapshot not connected")
        })?;
        serde_json::from_str(&raw)
            .map_err(|_| AssistantError::unavailable("Projection snapshot invalid"))
    }

    async fn build_league_context(
        &self,
        league_id: &str,
        user_id: &str,
        week: i64,
        snapshot_players: &[SnapshotPlayer],
    ) -> Result<Value, AssistantError> {
        let league = self
            .db
            .query_one(
                "SELECT l.name, l.settings, m.faab FROM leagues l JOIN members m ON m.league_id=l.id WHERE l.id=? AND m.user_id=?",
                &[league_id.into(), user_id.into()],
            )
            .await?
            .ok_or_else(|| AssistantError::not_found("League not found"))?;

        let members = self
            .db
            .query_all(
                "SELECT user_id FROM members WHERE league_id=? ORDER BY user_id",
                &[league_id.into()],
            )
            .await?;
        let label_of = |uid: &str| -> String {
            members
                .iter()
                .position(|m| m.get_opt_str("user_id") == Some(uid))
                .map(|i| format!("Team {}", i + 1))
                .unwrap_or_else(|| "Unknown team".to_string())
        };

        let resolve_player = |pid: &str| -> Value {
            if let Some(p) = self.catalog.get(pid) {
                json!({ "id": p.id, "name": p.name, "position": p.position, "team": p.team })
            } else if let Some(s) = snapshot_players.iter().find(|x| x.id == pid) {
                json!({ "id": s.id, "name": s.name, "position": s.pos, "team": s.team })
            } else {
                json!({ "id": pid, "name": pid, "position": Value::Null, "team": Value::Null })
            }
        };

        let roster_rows = self
            .db
            .query_all(
                "SELECT player FROM ownership WHERE league_id=? AND user_id=? ORDER BY player",
                &[league_id.into(), user_id.into()],
            )
            .await?;
        let roster: Vec<Value> = roster_rows
            .iter()
            .filter_map(|r| r.get_opt_str("player"))
            .map(&resolve_player)
            .collect();

        let saved_lineup = self
            .db
            .query_all(
                "SELECT player, slot FROM lineups WHERE league=? AND owner=? AND week=? ORDER BY slot",
                &[league_id.into(), user_id.into(), week.into()],
            )
            .await?;

        let format = self.league_format(league_id).await?;

        let mut lineup = Vec::new();
        let mut reserves = Vec::new();
        for row in saved_lineup {
            let pid = row.get_opt_str("player").unwrap_or("");
            let slot = row.get_opt_str("slot").unwrap_or("");
            let mut p = resolve_player(pid);
            p["slot"] = Value::String(slot.to_string());
            if format["startingSlots"].get(slot).is_some() {
                lineup.push(p);
            } else if format["reserveSlots"].get(slot).is_some() {
                reserves.push(p);
            }
        }

        let lock_at = self
            .db
            .query_one(
                "SELECT locks_at FROM league_locks WHERE league=? AND week=?",
                &[league_id.into(), week.into()],
            )
            .await?
            .and_then(|r| r.get_opt_i64("locks_at"));
        let now_ms = Utc::now().timestamp_millis();
        let lock_state = match lock_at {
            None => "not_configured",
            Some(ts) if ts <= now_ms => "locked",
            Some(_) => "open",
        };

        let season_row = self
            .db
            .query_one("SELECT year, archived FROM seasons WHERE league=?", &[league_id.into()])
            .await?;
        let matchup_row = self
            .db
            .query_one(
                "SELECT home, away, stage FROM matchups WHERE league=? AND week=? AND (home=? OR away=?)",
                &[league_id.into(), week.into(), user_id.into(), user_id.into()],
            )
            .await?;

        let filled_slots: HashSet<&str> = lineup
            .iter()
            .filter_map(|p| p.get("slot").and_then(Value::as_str))
            .collect();
        let empty_slots: Vec<&String> = format["startingSlots"]
            .as_object()
            .into_iter()
            .flat_map(|slots| slots.keys())
            .filter(|s| !filled_slots.contains(s.as_str()))
            .collect();

        Ok(json!({
            "name": league.get_opt_str("name").unwrap_or(""),
            "team": label_of(user_id),
            "week": week,
            "season": season_row.as_ref().and_then(|r| r.get_opt_i64("year")),
            "archived": season_row.as_ref().and_then(|r| r.get_opt_i64("archived")).unwrap_or(0) != 0,
            "scoring": { "format": "PPR", "weights": PPR_WEIGHTS.iter().map(|(k, v)| (k.to_string(), json!(v))).collect::<Map<_, _>>() },
            "faabRemaining": league.get_opt_i64("faab").unwrap_or(0),
            "rosterLimit": format["rosterLimit"],
            "roster": roster,
            "lineup": lineup,
            "reserves": reserves,
            "slots": format["startingSlots"],
            "scoringConfig": format["scoringConfig"],
            "emptySlots": empty_slots,
            "lockAt": lock_at.and_then(iso_ms),
            "lockState": lock_state,
            "matchup": matchup_row.map(|m| json!({
                "home": label_of(m.get_opt_str("home").unwrap_or("")),
                "away": label_of(m.get_opt_str("away").unwrap_or("")),
                "stage": m.get_opt_str("stage").unwrap_or("REGULAR"),
            })),
            "newsStatus": "not_connected",
            "gameStatus": "not_connected",
            "rosterSource": "Saved native league ownership and week-specific lineups; no external league sync.",
        }))
    }

    /// The league's slots, roster limit and scoring, in the shape the browser also gets.
    async fn league_format(&self, league_id: &str) -> Result<Value, AssistantError> {
        let config = self
            .db
            .query_one("SELECT config FROM league_formats WHERE league=?", &[league_id.into()])
            .await?;
        Ok(crate::league_service::format_payload(&crate::league_service::parse_format_config(
            config.as_ref().and_then(|r| r.get_opt_str("config")),
        )))
    }

    async fn available_players_for_league(&self, league_id: &str) -> Result<Value, AssistantError> {
        let owned_rows = self
            .db
            .query_all(
                "SELECT player FROM ownership WHERE league_id=?",
                &[league_id.into()],
            )
            .await?;
        let owned: HashSet<String> = owned_rows
            .into_iter()
            .filter_map(|r| r.get_opt_str("player").map(str::to_string))
            .collect();
        let avail: Vec<Value> = self
            .catalog
            .all()
            .into_iter()
            .filter(|p| !owned.contains(&p.id))
            .take(50)
            .map(|p| json!({ "id": p.id, "name": p.name, "position": p.position, "team": p.team }))
            .collect();
        Ok(json!({
            "scope": "native_league_only",
            "players": avail,
            "note": "Limited loaded catalog. No pending bids or claim details are returned.",
        }))
    }

    async fn other_rosters_for_league(
        &self,
        league_id: &str,
        user_id: &str,
    ) -> Result<Value, AssistantError> {
        let members = self
            .db
            .query_all(
                "SELECT user_id FROM members WHERE league_id=? ORDER BY user_id",
                &[league_id.into()],
            )
            .await?;
        let owned = self
            .db
            .query_all(
                "SELECT user_id, player FROM ownership WHERE league_id=? ORDER BY player",
                &[league_id.into()],
            )
            .await?;
        let out: Vec<Value> = members
            .iter()
            .enumerate()
            .map(|(i, m)| {
                let uid = m.get_opt_str("user_id").unwrap_or("");
                let is_you = uid == user_id;
                if is_you {
                    json!({ "team": format!("Team {}", i + 1), "you": true })
                } else {
                    let roster: Vec<Value> = owned
                        .iter()
                        .filter(|o| o.get_opt_str("user_id") == Some(uid))
                        .filter_map(|o| o.get_opt_str("player"))
                        .map(|pid| {
                            if let Some(p) = self.catalog.get(pid) {
                                json!({ "name": p.name, "pos": p.position, "team": p.team })
                            } else {
                                json!({ "name": pid, "pos": Value::Null, "team": Value::Null })
                            }
                        })
                        .collect();
                    json!({ "team": format!("Team {}", i + 1), "you": false, "roster": roster })
                }
            })
            .collect();
        Ok(Value::Array(out))
    }

    async fn fetch_research_summaries(&self, players: &[AssistantPlayerRef]) -> Vec<Value> {
        let feed = self.feeds.get_football_feed().await.ok();
        let positive = |key: &str| feed.as_ref().and_then(|f| f[key].as_i64()).filter(|n| *n > 0);
        let season = positive("season").unwrap_or_else(|| Utc::now().year().into()) as i32;
        let week = positive("week").unwrap_or(18).clamp(1, 18) as i32;
        let catalog = self.catalog.all();
        let catalog_rows: Vec<CatalogPlayerRow> = catalog
            .iter()
            .map(|p| CatalogPlayerRow {
                id: p.id.clone(),
                name: p.name.clone(),
                position: p.position.clone(),
                team: p.team.clone(),
                sleeper: p.sleeper.clone(),
                espn: p.espn.clone(),
            })
            .collect();
        // Forecasts use NFL (GSIS) IDs and research uses catalog IDs: match by ID, then GSIS ID,
        // then a name only one player has.
        let plain = |name: &str| name.trim().to_lowercase();
        let resolve = |p: &AssistantPlayerRef| {
            let mut same_name = catalog.iter().filter(|c| plain(&c.name) == plain(&p.name));
            catalog
                .iter()
                .find(|c| c.id == p.id)
                .or_else(|| catalog.iter().find(|c| c.gsis.as_deref() == Some(p.id.as_str())))
                .or_else(|| same_name.next().filter(|_| same_name.next().is_none()))
                .map(|c| c.id.clone())
        };

        let mut out = Vec::new();
        for p in players {
            let Some(cid) = resolve(p) else { continue };
            if let Ok(pack) = self
                .feeds
                .get_player_research(&cid, season, week, &catalog_rows)
                .await
            {
                if let Some(summary) = summarize_research(&pack) {
                    out.push(summary);
                }
            }
        }
        out
    }

    /// Secretary action planner: validates up to 3 proposals (`lineup`, `waiver_claim`, `trade_offer`)
    /// with 10m expiry and optimistic `expected` lineup, never mutating DB!
    async fn plan_actions(
        &self,
        user_id: &str,
        league_id: Option<&str>,
        week: i64,
        league_context: Option<&Value>,
        actions: &[Value],
    ) -> Result<(Vec<Value>, Vec<String>), AssistantError> {
        let mut proposals: Vec<Value> = Vec::new();
        let mut problems: Vec<String> = Vec::new();

        let (Some(lid), Some(ctx)) = (league_id, league_context) else {
            if !actions.is_empty() {
                problems.push(
                    "Select a saved league in the assistant so I can prepare changes.".to_string(),
                );
            }
            return Ok((proposals, problems));
        };

        let catalog_all = self.catalog.all();
        let catalog_refs: Vec<AssistantPlayerRef> = catalog_all
            .iter()
            .map(|p| AssistantPlayerRef {
                id: p.id.clone(),
                name: p.name.clone(),
                pos: Some(p.position.clone()),
                team: Some(p.team.clone()),
            })
            .collect();

        let mine: Vec<AssistantPlayerRef> = ctx["roster"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|r| {
                let id = r.get("id")?.as_str()?.to_string();
                let name = r.get("name").and_then(Value::as_str).unwrap_or(&id).to_string();
                let pos = r.get("position").and_then(Value::as_str).map(str::to_string);
                let team = r.get("team").and_then(Value::as_str).map(str::to_string);
                Some(AssistantPlayerRef { id, name, pos, team })
            })
            .collect();

        let faab_remaining = ctx["faabRemaining"].as_i64().unwrap_or(0);
        let roster_size = ctx["rosterLimit"].as_u64().unwrap_or(16) as usize;
        let lock_state = ctx["lockState"].as_str().unwrap_or("not_configured");
        let slots: BTreeMap<String, Vec<String>> =
            serde_json::from_value(self.league_format(lid).await?["startingSlots"].take()).unwrap_or_default();

        let members: Vec<String> = self
            .db
            .query_all(
                "SELECT user_id FROM members WHERE league_id=? ORDER BY user_id",
                &[lid.into()],
            )
            .await?
            .into_iter()
            .filter_map(|r| r.get_opt_str("user_id").map(str::to_string))
            .collect();

        let now_ms = Utc::now().timestamp_millis();
        let started_set: HashSet<String> = self
            .db
            .query_all(
                "SELECT x.player FROM lineups x JOIN league_locks w ON w.league=x.league AND w.week=x.week WHERE x.league=? AND w.locks_at>?",
                &[lid.into(), now_ms.into()],
            )
            .await?
            .into_iter()
            .filter_map(|r| r.get_opt_str("player").map(str::to_string))
            .collect();

        let mut lineup_rows: Vec<(String, String)> = self
            .db
            .query_all(
                "SELECT player, slot FROM lineups WHERE league=? AND owner=? AND week=? ORDER BY player",
                &[lid.into(), user_id.into(), week.into()],
            )
            .await?
            .into_iter()
            .filter_map(|r| {
                Some((
                    r.get_opt_str("player")?.to_string(),
                    r.get_opt_str("slot")?.to_string(),
                ))
            })
            .collect();
        let expected: Vec<Value> = lineup_rows
            .iter()
            .map(|(p, s)| json!({ "player": p, "slot": s }))
            .collect();
        let mut lineup_changes: Vec<String> = Vec::new();

        let team_re = Regex::new(r"(?i)^team\s*(\d{1,2})$").unwrap();
        for action in actions
            .iter()
            .filter(|a| {
                matches!(
                    a.get("type").and_then(Value::as_str),
                    Some("lineup" | "waiver_claim" | "trade_offer")
                )
            })
            .take(MAX_PROPOSALS)
        {
            let kind = action.get("type").and_then(Value::as_str).unwrap_or("");
            match kind {
                "lineup" => {
                    if lock_state == "locked" {
                        problems.push(format!(
                            "Week {week} lineups are locked, so I can't prepare a lineup change."
                        ));
                        continue;
                    }
                    let pname = action.get("player").and_then(Value::as_str).unwrap_or("");
                    let Some(p) = pick_player(pname, &mine) else {
                        problems.push(format!(
                            "I couldn't find \"{}\" on your roster.",
                            pname.chars().take(40).collect::<String>()
                        ));
                        continue;
                    };
                    let raw_slot = action.get("slot").and_then(Value::as_str).unwrap_or("");
                    let Some(slot) = resolve_slot(raw_slot, &slots, &lineup_rows) else {
                        problems.push(format!(
                            "\"{}\" isn't a lineup slot in this league.",
                            raw_slot.chars().take(20).collect::<String>()
                        ));
                        continue;
                    };
                    let pos = p
                        .pos
                        .clone()
                        .or_else(|| self.catalog.position(&p.id))
                        .unwrap_or_default();
                    if slot != "BENCH" {
                        let allowed = slots
                            .get(&slot)
                            .map(|list| list.iter().any(|x| x == &pos))
                            .unwrap_or_else(|| eligible_for_slot(&pos, &slot));
                        if !allowed {
                            problems.push(format!(
                                "{} ({}) can't play {slot}.",
                                p.name,
                                if pos.is_empty() { "unknown position" } else { &pos }
                            ));
                            continue;
                        }
                    }
                    let from = lineup_rows
                        .iter()
                        .find(|(pid, _)| pid == &p.id)
                        .map(|(_, s)| s.clone())
                        .unwrap_or_else(|| "BENCH".to_string());
                    if from == slot {
                        problems.push(format!(
                            "{} is already {}.",
                            p.name,
                            if slot == "BENCH" {
                                "on your bench".to_string()
                            } else {
                                format!("in {slot}")
                            }
                        ));
                        continue;
                    }
                    let occupant = if slot == "BENCH" {
                        None
                    } else {
                        lineup_rows
                            .iter()
                            .find(|(_, s)| s == &slot)
                            .map(|(pid, _)| pid.clone())
                    };
                    lineup_rows.retain(|(pid, s)| pid != &p.id && s != &slot);
                    if slot != "BENCH" {
                        lineup_rows.push((p.id.clone(), slot.clone()));
                    }
                    let mut occupant_to = "BENCH".to_string();
                    if let Some(ref occ_id) = occupant {
                        if from != "BENCH" {
                            let occ_pos = self.catalog.position(occ_id).unwrap_or_default();
                            let occ_ok = slots
                                .get(&from)
                                .map(|list| list.iter().any(|x| x == &occ_pos))
                                .unwrap_or(false);
                            if occ_ok {
                                lineup_rows.push((occ_id.clone(), from.clone()));
                                occupant_to = from.clone();
                            }
                        }
                    }
                    lineup_changes.push(format!("{}: {from} → {slot}", p.name));
                    if let Some(ref occ_id) = occupant {
                        let occ_name = self
                            .catalog
                            .get(occ_id)
                            .map(|c| c.name)
                            .unwrap_or_else(|| occ_id.clone());
                        lineup_changes.push(format!("{occ_name}: {slot} → {occupant_to}"));
                    } else if from != "BENCH" {
                        lineup_changes.push(format!("{from} will be empty"));
                    }
                }
                "waiver_claim" => {
                    let pname = action.get("player").and_then(Value::as_str).unwrap_or("");
                    let Some(p) = pick_player(pname, &catalog_refs) else {
                        problems.push(format!(
                            "I couldn't find a player named \"{}\".",
                            pname.chars().take(40).collect::<String>()
                        ));
                        continue;
                    };
                    let owned = self
                        .db
                        .query_one(
                            "SELECT 1 AS ok FROM ownership WHERE league_id=? AND player=?",
                            &[lid.into(), p.id.as_str().into()],
                        )
                        .await?;
                    if owned.is_some() {
                        problems.push(format!("{} is already on a roster in this league.", p.name));
                        continue;
                    }
                    let bid = match playbook_core::assistant::validate_action_bid(action.get("bid"), faab_remaining) {
                        Ok(bid) => bid,
                        Err(problem) => { problems.push(problem); continue; }
                    };
                    let drop_player = if let Some(dname) =
                        action.get("drop").and_then(Value::as_str).filter(|s| !s.is_empty())
                    {
                        match pick_player(dname, &mine) {
                            Some(dp) => Some(dp),
                            None => {
                                problems.push(format!(
                                    "I couldn't find \"{}\" on your roster to drop.",
                                    dname.chars().take(40).collect::<String>()
                                ));
                                continue;
                            }
                        }
                    } else if mine.len() >= roster_size {
                        problems.push(format!(
                            "Your roster is full ({roster_size}). Tell me who to drop for {}.",
                            p.name
                        ));
                        continue;
                    } else {
                        None
                    };

                    if let Some(ref dp) = drop_player {
                        if started_set.contains(&dp.id) {
                            problems.push(format!(
                                "{} is in an open week's lineup. Bench them first (I can prepare that), then the claim can drop them.",
                                dp.name
                            ));
                            continue;
                        }
                    }

                    let mut req_body = json!({ "player": p.id, "bid": bid });
                    if let Some(ref dp) = drop_player {
                        req_body["drop_player"] = Value::String(dp.id.clone());
                    }
                    
                    proposals.push(json!({
                        "id": Uuid::new_v4().to_string(),
                        "kind": "waiver_claim",
                        
                        "title": format!("Waiver claim: {}", p.name),
                        "lines": [
                            format!("Add {}{}", p.name, p.pos.as_deref().map(|s| format!(" ({s})")).unwrap_or_default()),
                            format!("Bid ${bid} of your ${faab_remaining} FAAB"),
                            drop_player.as_ref().map(|d| format!("Drop {} if the claim wins", d.name)).unwrap_or_else(|| "No drop".to_string()),
                        ],
                        "note": "Claims are blind and settle at the waiver deadline. You can edit or cancel it on Transactions.",
                        "request": {
                            "path": format!("/leagues/{lid}/claims"),
                            "body": req_body,
                        },
                    }));
                }
                "trade_offer" => {
                    let team_str = action.get("team").and_then(Value::as_str).unwrap_or("").trim();
                    let recipient = team_re
                        .captures(team_str)
                        .and_then(|c| c.get(1)?.as_str().parse::<usize>().ok())
                        .and_then(|idx| idx.checked_sub(1).and_then(|i| members.get(i)))
                        .cloned();
                    let Some(recipient_id) = recipient.filter(|r| r != user_id) else {
                        problems.push(format!(
                            "Tell me which team to send the offer to (Team 1–{}, not your own).",
                            members.len()
                        ));
                        continue;
                    };
                    let rec_label = members
                        .iter()
                        .position(|m| m == &recipient_id)
                        .map(|i| format!("Team {}", i + 1))
                        .unwrap_or_else(|| "Team".to_string());

                    let their_rows = self
                        .db
                        .query_all(
                            "SELECT player FROM ownership WHERE league_id=? AND user_id=?",
                            &[lid.into(), recipient_id.as_str().into()],
                        )
                        .await?;
                    let theirs: Vec<AssistantPlayerRef> = their_rows
                        .into_iter()
                        .filter_map(|r| r.get_opt_str("player").map(str::to_string))
                        .map(|pid| {
                            let c = self.catalog.get(&pid);
                            AssistantPlayerRef {
                                id: pid.clone(),
                                name: c.as_ref().map(|x| x.name.clone()).unwrap_or(pid),
                                pos: c.as_ref().map(|x| x.position.clone()),
                                team: c.as_ref().map(|x| x.team.clone()),
                            }
                        })
                        .collect();

                    let give_names = extract_string_list(action.get("give"));
                    let take_names = extract_string_list(action.get("receive"));
                    if give_names.is_empty() || take_names.is_empty() {
                        problems.push("A trade offer needs at least one player on each side.".to_string());
                        continue;
                    }
                    let give: Vec<Option<AssistantPlayerRef>> =
                        give_names.iter().take(4).map(|n| pick_player(n, &mine)).collect();
                    let take: Vec<Option<AssistantPlayerRef>> =
                        take_names.iter().take(4).map(|n| pick_player(n, &theirs)).collect();
                    if give.iter().any(Option::is_none) {
                        problems.push("One of the players you would give is not on your roster.".to_string());
                        continue;
                    }
                    if take.iter().any(Option::is_none) {
                        problems.push(format!("One of the players you asked for is not on {rec_label}'s roster."));
                        continue;
                    }
                    let give_p: Vec<AssistantPlayerRef> = give.into_iter().flatten().collect();
                    let take_p: Vec<AssistantPlayerRef> = take.into_iter().flatten().collect();

                    if mine.len() - give_p.len() + take_p.len() > roster_size
                        || theirs.len() - take_p.len() + give_p.len() > roster_size
                    {
                        problems.push("Ownership or roster limits changed".to_string());
                        continue;
                    }
                    let locked_names: Vec<String> = give_p
                        .iter()
                        .chain(take_p.iter())
                        .filter(|p| started_set.contains(&p.id))
                        .map(|p| p.name.clone())
                        .collect();
                    if !locked_names.is_empty() {
                        problems.push(format!(
                            "{} {} in an open week's lineup, and league rules require benching before a trade.",
                            locked_names.join(" and "),
                            if locked_names.len() > 1 { "are" } else { "is" }
                        ));
                        continue;
                    }

                    proposals.push(json!({
                        "id": Uuid::new_v4().to_string(),
                        "kind": "trade_offer",
                        
                        "title": format!("Trade offer to {rec_label}"),
                        "lines": [
                            format!("You give: {}", give_p.iter().map(|x| x.name.as_str()).collect::<Vec<_>>().join(", ")),
                            format!("You get: {}", take_p.iter().map(|x| x.name.as_str()).collect::<Vec<_>>().join(", ")),
                        ],
                        "note": "The other manager has 48 hours to accept. You can cancel it on Transactions.",
                        "request": {
                            "path": format!("/leagues/{lid}/trades"),
                            "body": {
                                "recipient": recipient_id,
                                "give": give_p.iter().map(|x| &x.id).collect::<Vec<_>>(),
                                "take": take_p.iter().map(|x| &x.id).collect::<Vec<_>>(),
                            },
                        },
                    }));
                }
                _ => {}
            }
        }

        if !lineup_changes.is_empty() {
            lineup_rows.sort_by(|a, b| a.0.cmp(&b.0));
            let sorted: Vec<Value> = lineup_rows
                .iter()
                .map(|(p, s)| json!({ "player": p, "slot": s }))
                .collect();
            proposals.insert(
                0,
                json!({
                    "id": Uuid::new_v4().to_string(),
                    "kind": "lineup",
                    
                    "title": format!("Week {week} lineup change"),
                    "lines": lineup_changes,
                    "note": "Saved only if your lineup has not changed since this was prepared.",
                    "request": {
                        "path": format!("/leagues/{lid}/lineup"),
                        "body": {
                            "week": week,
                            "lineup": sorted,
                            "expected": expected,
                        },
                    },
                }),
            );
        }

        let expires_at = iso_ms(now_ms + PROPOSAL_TTL_MS).unwrap_or_default();
        for p in &mut proposals {
            p["expiresAt"] = Value::String(expires_at.clone());
        }

        Ok((proposals, problems))
    }
}

// ============================================================================
// Pure helpers: charts, research summaries, player picking, slots
// ============================================================================

fn assistant_capabilities() -> Value {
    json!({
    "projections": "Explain saved Playbook/Sleeper forecasts",
    "compare": "Compare covered players",
    "trade_calculator": "Calculate hypothetical archived weekly point differences",
    "trade_ideas": "Discuss trade approaches; personal recommendations need complete rosters",
    "waivers": "Waiver/FAAB research; current availability must be connected",
    "roster": "Roster planning with authorized league context",
    "predraft": "Draft strategy and cheat-sheet planning; no invented ADP",
    "trending": "Sleeper 24-hour add/drop activity",
    "help": "Explain Playbook fantasy features"
})
}

fn parse_snapshot_players(snapshot: &Value) -> Vec<SnapshotPlayer> {
    snapshot
        .get("players")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let id = p.get("id")?.as_str()?.to_string();
            let name = p.get("name").and_then(Value::as_str).unwrap_or(&id).to_string();
            let pos = p
                .get("position")
                .or_else(|| p.get("pos"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let team = p.get("team").and_then(Value::as_str).map(str::to_string);
            let playbook = p.get("playbook").and_then(Value::as_f64);
            let sleeper = p.get("sleeper").and_then(Value::as_f64);
            Some(SnapshotPlayer {
                id,
                name,
                pos,
                team,
                playbook,
                sleeper,
            })
        })
        .collect()
}

fn extract_string_list(val: Option<&Value>) -> Vec<String> {
    val.and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn pick_player(name: &str, pool: &[AssistantPlayerRef]) -> Option<AssistantPlayerRef> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return None;
    }
    if let Some(exact) = pool
        .iter()
        .find(|p| p.id == trimmed || p.name.eq_ignore_ascii_case(trimmed))
    {
        return Some(exact.clone());
    }
    let found = find_players(trimmed, pool);
    if found.len() == 1 {
        Some(found[0].clone())
    } else {
        None
    }
}

fn resolve_slot(
    raw: &str,
    slots: &BTreeMap<String, Vec<String>>,
    lineup_rows: &[(String, String)],
) -> Option<String> {
    let s: String = raw
        .trim()
        .to_uppercase()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    if matches!(s.as_str(), "BENCH" | "BN" | "BE" | "SIT") {
        return Some("BENCH".to_string());
    }
    if slots.contains_key(&s) {
        return Some(s);
    }
    let family: Vec<&String> = slots
        .keys()
        .filter(|k| k.trim_end_matches(|c: char| c.is_ascii_digit()) == s)
        .collect();
    if family.is_empty() {
        return None;
    }
    family
        .iter()
        .find(|k| !lineup_rows.iter().any(|(_, slot)| slot == **k))
        .or_else(|| family.first())
        .map(|k| (*k).clone())
}

#[cfg(test)]
mod planner_tests {
    use super::*;
    use std::collections::HashMap;
    use playbook_db::{DbTarget, MigrationsMode};

    #[tokio::test]
    async fn waiver_bids_match_js_and_never_write_claims() {
        let db = Db::open(DbTarget::Memory,MigrationsMode::Auto).await.unwrap();
        let mut config = ServerConfig::from_map(&HashMap::new()).unwrap();
        config.role = crate::config::ProcessRole::Web;
        config.local_cli_providers_enabled = false;
        let app = crate::create_app(config, db.clone()).await.unwrap();
        let context = json!({"roster":[], "faabRemaining":10});
        let whole = "FAAB bids must be whole dollars, $0 or more.";
        for (bid, result) in [
            (json!(0),Ok(0)), (json!(5),Ok(5)), (json!("7"),Ok(7)),
            (json!(1.25),Err(whole)), (json!("abc"),Err(whole)), (json!(-1),Err(whole)),
            (json!(11),Err("A $11 bid is more than your remaining $10 FAAB.")),
        ] {
            let action=json!({"type":"waiver_claim","player":"allen","bid":bid});
            let (proposals, problems)=app.assistant.plan_actions("a",Some("test"),1,Some(&context),&[action]).await.unwrap();
            match result {
                Ok(expected)=> {
                    assert!(problems.is_empty(),"{problems:?}");
                    assert_eq!(proposals[0]["request"]["body"]["bid"],expected);
                }
                Err(message)=> {
                    assert!(proposals.is_empty(),"{proposals:?}");
                    assert_eq!(problems,[message]);
                }
            }
        }
        assert!(db.query_one("SELECT id FROM claims LIMIT 1",&[]).await.unwrap().is_none());
        db.close().await;
    }
}
