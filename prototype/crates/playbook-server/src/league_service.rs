//! League engine, league workspace, player catalog, and shared NFL data service.
//!
//! Consolidates `backend/league-engine.mjs`, `backend/league-workspace.mjs`,
//! `backend/nfl-data.mjs`, and `backend/player-catalog.mjs` on top of `playbook_db::Db`,
//! `CatalogIndex`, and explicit state machines from `playbook_core`.

use std::collections::{HashMap, HashSet};
use std::fmt;
use std::future::Future;
use std::path::Path;
use std::str::FromStr;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, RwLock};

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use chrono::{DateTime, Utc};
use playbook_core::league::{
    advance_playoffs as core_advance_playoffs, compute_standings, playoff_champion,
    resolve_waiver_claims, round_robin, seed_playoffs as core_seed_playoffs,
    validate_trade_rosters, CompletedMatchup, PendingClaim, StandingRow,
};
use playbook_core::scoring::{
    roster_slots, score_stats_json, score_team_lineup, slot_matches, starting_slots,
    LeagueFormatConfig, LeagueLimits, Position,
};
use playbook_core::state_machines::{
    derive_season_phase, draft_phase, effective_trade_status, on_clock, ClaimEvent, ClaimStatus,
    DraftEvent, DraftPhase, DraftPick, DraftRecord, DraftState, DraftStatus, LeagueFormatWindow,
    MessageEvent, MessageLifecycle, ReportEvent, ReportStatus, RosterMutabilityGate, SeasonEvent,
    SeasonPhase, TradeEvent, TradeStatus, TransitionError, WaiverWindow, WeekLockState,
};
use playbook_db::catalog::{CatalogIndex, CatalogPlayer};
use playbook_db::transaction::DbTx;
use playbook_db::{Db, DbError, SqlParam};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::cache_feeds::{FeedError, FeedsService};
use crate::config::ServerConfig;
use crate::live_drafts::{DraftEventMsg, LiveDraftHub};

pub const STATS_PROVIDER: &str = "Sleeper weekly stats (unofficial endpoint)";
const FORECAST_SCHEMA: &str = "nfl-predictions.weekly-forecast";

// ============================================================================
// Structured API Error
// ============================================================================

/// One checked stat import, ready to store.
#[derive(Clone)]
struct StatBatch {
    provider: String,
    version: String,
    as_of: String,
    rows_json: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ApiErr {
    pub status: u16,
    pub code: String,
    pub message: String,
}

impl ApiErr {
    pub fn new(status: u16, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            status,
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::new(400, "VALIDATION", message)
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(401, "AUTH_REQUIRED", message)
    }

    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::new(403, "FORBIDDEN", message)
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::new(404, "NOT_FOUND", message)
    }

    pub fn method_not_allowed(message: impl Into<String>) -> Self {
        Self::new(405, "METHOD_NOT_ALLOWED", message)
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::new(409, "CONFLICT", message)
    }

    pub fn conflict_code(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self::new(409, code, message)
    }

    pub fn rate_limited(message: impl Into<String>) -> Self {
        Self::new(429, "RATE_LIMITED", message)
    }

    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::new(503, "UNAVAILABLE", message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(500, "INTERNAL", message)
    }
}

impl fmt::Display for ApiErr {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({}): {}", self.status, self.code, self.message)
    }
}

impl std::error::Error for ApiErr {}

impl From<DbError> for ApiErr {
    fn from(err: DbError) -> Self {
        Self {
            status: err.status_code(),
            code: err.error_code().to_string(),
            message: err.to_string(),
        }
    }
}

impl From<TransitionError> for ApiErr {
    fn from(err: TransitionError) -> Self {
        Self {
            status: err.status,
            code: err.code.unwrap_or_else(|| "CONFLICT".to_string()),
            message: err.message,
        }
    }
}

impl From<FeedError> for ApiErr {
    fn from(err: FeedError) -> Self {
        let code = match err.status {
            400 => "VALIDATION",
            404 => "NOT_FOUND",
            503 => "UNAVAILABLE",
            _ => "INTERNAL",
        };
        Self::new(err.status, code, err.message)
    }
}

impl IntoResponse for ApiErr {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        (
            status,
            Json(json!({
                "error": self.message,
                "code": self.code,
            })),
        )
            .into_response()
    }
}

// ============================================================================
// Persisted Draft JSON representation (compatible with generated drafts.due_at)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PersistedDraft {
    status: String,
    teams: Vec<String>,
    rounds: usize,
    #[serde(default = "default_draft_clock")]
    clock: u64,
    picks: Vec<DraftPick>,
    revision: u64,
    deadline: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    remaining: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stalled: Option<bool>,
}

// Early saved drafts omitted the clock. Use the same default as draft-start.
fn default_draft_clock() -> u64 {
    90
}

impl PersistedDraft {
    fn to_record(&self) -> Result<DraftRecord, ApiErr> {
        let st = DraftStatus::from_str(&self.status)?;
        let state = match st {
            DraftStatus::Active => DraftState::Active {
                deadline: self.deadline.unwrap_or(0),
            },
            DraftStatus::Paused => DraftState::Paused {
                remaining_ms: self.remaining.unwrap_or(1_000),
            },
            DraftStatus::Stalled => DraftState::Stalled,
            DraftStatus::Complete => DraftState::Complete,
        };
        Ok(DraftRecord {
            state,
            teams: self.teams.clone(),
            rounds: self.rounds,
            clock_seconds: self.clock,
            picks: self.picks.clone(),
            revision: self.revision,
            legacy_stalled: self.stalled.unwrap_or(false),
        })
    }

    fn to_event_msg(&self, picked: bool) -> DraftEventMsg {
        let now = now_ms();
        let rec = self.to_record().ok();
        let phase = draft_phase(rec.as_ref(), now).as_str().to_string();
        let clock_owner = rec.as_ref().and_then(|r| on_clock(r).map(str::to_string));
        DraftEventMsg {
            revision: self.revision,
            status: self.status.clone(),
            deadline: self.deadline,
            phase,
            on_clock: clock_owner,
            count: self.picks.len(),
            saved_at: now,
            teams: if self.revision == 1 {
                Some(self.teams.clone())
            } else {
                None
            },
            rounds: if self.revision == 1 {
                Some(self.rounds)
            } else {
                None
            },
            clock: if self.revision == 1 {
                Some(self.clock)
            } else {
                None
            },
            pick: if picked {
                self.picks.last().cloned()
            } else {
                None
            },
        }
    }
}

/// Due background job returned by `find_due`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DueJob {
    pub kind: String,
    pub league: String,
    pub deadline: i64,
    pub request_id: Option<String>,
}

#[derive(Debug, Clone)]
struct CachedStatBatch {
    shared: bool,
    stats: Value,
    scores: HashMap<String, f64>,
    scored_only: HashMap<String, f64>,
}

// ============================================================================
// LeagueService
// ============================================================================

#[derive(Clone)]
pub struct LeagueService {
    db: Db,
    catalog: CatalogIndex,
    draft_hub: LiveDraftHub,
    feeds: Arc<FeedsService>,
    config: Arc<ServerConfig>,
    stat_cache: Arc<RwLock<HashMap<String, CachedStatBatch>>>,
    nfl_next_refresh_ms: Arc<AtomicI64>,
}

impl LeagueService {
    pub fn new(
        db: Db,
        catalog: CatalogIndex,
        draft_hub: LiveDraftHub,
        feeds: Arc<FeedsService>,
        config: Arc<ServerConfig>,
    ) -> Self {
        Self {
            db,
            catalog,
            draft_hub,
            feeds,
            config,
            stat_cache: Arc::new(RwLock::new(HashMap::new())),
            nfl_next_refresh_ms: Arc::new(AtomicI64::new(0)),
        }
    }

    pub fn db(&self) -> &Db {
        &self.db
    }

    pub fn catalog(&self) -> &CatalogIndex {
        &self.catalog
    }

    pub fn draft_hub(&self) -> &LiveDraftHub {
        &self.draft_hub
    }

    pub fn feeds(&self) -> &Arc<FeedsService> {
        &self.feeds
    }

    pub fn config(&self) -> &Arc<ServerConfig> {
        &self.config
    }

    // ------------------------------------------------------------------------
    // Transaction & Audit Helpers
    // ------------------------------------------------------------------------

    pub(crate) async fn run_tx<F, Fut, T>(
        &self,
        lock_key: Option<&str>,
        mut f: F,
    ) -> Result<T, ApiErr>
    where
        F: FnMut(DbTx) -> Fut,
        Fut: Future<Output = Result<T, ApiErr>>,
    {
        let api_err_slot: Arc<StdMutex<Option<ApiErr>>> = Arc::new(StdMutex::new(None));
        let res = self
            .db
            .transaction(lock_key, |tx| {
                let slot = Arc::clone(&api_err_slot);
                let fut = f(tx);
                async move {
                    match fut.await {
                        Ok(val) => Ok(val),
                        Err(err) => {
                            let is_busy = err.status == 503;
                            *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(err);
                            if is_busy {
                                Err(DbError::Unavailable("database busy".to_string()))
                            } else {
                                Err(DbError::Validation("tx_aborted".to_string()))
                            }
                        }
                    }
                }
            })
            .await;

        match res {
            Ok(v) => Ok(v),
            Err(db_err) => {
                if let Some(api_err) = api_err_slot
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .take()
                {
                    Err(api_err)
                } else {
                    Err(ApiErr::from(db_err))
                }
            }
        }
    }

    pub async fn audit_db(
        &self,
        actor: &str,
        action: &str,
        detail: &Value,
        league: Option<&str>,
    ) -> Result<(), ApiErr> {
        let league_col = league.map(str::to_string).or_else(|| {
            detail
                .get("league")
                .and_then(Value::as_str)
                .map(str::to_string)
        });
        self.db
            .execute(
                "INSERT INTO audit(actor, action, detail, created, league) VALUES(?, ?, ?, ?, ?)",
                &[
                    actor.into(),
                    action.into(),
                    detail.to_string().into(),
                    now_ms().into(),
                    league_col.into(),
                ],
            )
            .await?;
        Ok(())
    }

    pub async fn audit_tx(
        tx: &DbTx,
        actor: &str,
        action: &str,
        detail: &Value,
        league: Option<&str>,
    ) -> Result<(), DbError> {
        let league_col = league.map(str::to_string).or_else(|| {
            detail
                .get("league")
                .and_then(Value::as_str)
                .map(str::to_string)
        });
        tx.execute(
            "INSERT INTO audit(actor, action, detail, created, league) VALUES(?, ?, ?, ?, ?)",
            &[
                actor.into(),
                action.into(),
                detail.to_string().into(),
                now_ms().into(),
                league_col.into(),
            ],
        )
        .await?;
        Ok(())
    }

    async fn notify_tx(
        tx: &DbTx,
        owners: &[String],
        league_id: &str,
        kind: &str,
        detail: &Value,
    ) -> Result<(), DbError> {
        let now = now_ms();
        let detail_str = detail.to_string();
        for owner in owners {
            let disabled = tx
                .query_one(
                    "SELECT 1 FROM notification_preferences WHERE owner = ? AND enabled = 0",
                    &[owner.as_str().into()],
                )
                .await?
                .is_some();
            if !disabled {
                tx.execute(
                    "INSERT INTO notifications(owner, league, kind, detail, created) VALUES(?, ?, ?, ?, ?)",
                    &[
                        owner.as_str().into(),
                        league_id.into(),
                        kind.into(),
                        detail_str.as_str().into(),
                        now.into(),
                    ],
                )
                .await?;
            }
        }
        Ok(())
    }

    async fn notify_each_tx(
        tx: &DbTx,
        league_id: &str,
        kind: &str,
        notices: &[(String, Value)],
    ) -> Result<(), DbError> {
        let now = now_ms();
        for (owner, detail) in notices {
            let disabled = tx
                .query_one(
                    "SELECT 1 FROM notification_preferences WHERE owner = ? AND enabled = 0",
                    &[owner.as_str().into()],
                )
                .await?
                .is_some();
            if !disabled {
                tx.execute(
                    "INSERT INTO notifications(owner, league, kind, detail, created) VALUES(?, ?, ?, ?, ?)",
                    &[
                        owner.as_str().into(),
                        league_id.into(),
                        kind.into(),
                        detail.to_string().into(),
                        now.into(),
                    ],
                )
                .await?;
            }
        }
        Ok(())
    }

    // ------------------------------------------------------------------------
    // Internal Membership / Format / Gate Helpers
    // ------------------------------------------------------------------------

    async fn require_member_db(
        &self,
        league_id: &str,
        user_id: &str,
    ) -> Result<LeagueMeta, ApiErr> {
        let row = self
            .db
            .query_one(
                "SELECT l.id, l.name, l.owner_id, l.code, l.settings, l.simulation, f.config AS format_config \
                 FROM leagues l \
                 JOIN members m ON m.league_id = l.id \
                 LEFT JOIN league_formats f ON f.league = l.id \
                 WHERE l.id = ? AND m.user_id = ?",
                &[league_id.into(), user_id.into()],
            )
            .await?
            .ok_or_else(|| ApiErr::not_found("League not found"))?;
        LeagueMeta::from_row(&row)
    }

    async fn require_member_tx(
        tx: &DbTx,
        league_id: &str,
        user_id: &str,
    ) -> Result<LeagueMeta, ApiErr> {
        let row = tx
            .query_one(
                "SELECT l.id, l.name, l.owner_id, l.code, l.settings, l.simulation, f.config AS format_config \
                 FROM leagues l \
                 JOIN members m ON m.league_id = l.id \
                 LEFT JOIN league_formats f ON f.league = l.id \
                 WHERE l.id = ? AND m.user_id = ?",
                &[league_id.into(), user_id.into()],
            )
            .await?
            .ok_or_else(|| ApiErr::not_found("League not found"))?;
        LeagueMeta::from_row(&row)
    }

    fn require_manager(meta: &LeagueMeta, user_id: &str) -> Result<(), ApiErr> {
        if meta.owner_id != user_id {
            return Err(ApiErr::forbidden("League manager access required"));
        }
        Ok(())
    }

    async fn members_tx(tx: &DbTx, league_id: &str) -> Result<Vec<String>, DbError> {
        let rows = tx
            .query_all(
                "SELECT user_id FROM members WHERE league_id = ? ORDER BY user_id",
                &[league_id.into()],
            )
            .await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| r.get_opt_str("user_id").map(str::to_string))
            .collect())
    }

    async fn roster_tx(tx: &DbTx, league_id: &str, owner: &str) -> Result<Vec<String>, DbError> {
        let rows = tx
            .query_all(
                "SELECT player FROM ownership WHERE league_id = ? AND user_id = ? ORDER BY player",
                &[league_id.into(), owner.into()],
            )
            .await?;
        Ok(rows
            .into_iter()
            .filter_map(|r| r.get_opt_str("player").map(str::to_string))
            .collect())
    }

    async fn get_draft_tx(tx: &DbTx, league_id: &str) -> Result<Option<PersistedDraft>, ApiErr> {
        let row = tx
            .query_one(
                "SELECT state FROM drafts WHERE league = ?",
                &[league_id.into()],
            )
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let raw = row.get_str("state")?;
        let d: PersistedDraft = serde_json::from_str(raw)
            .map_err(|e| ApiErr::internal(format!("corrupt draft state: {e}")))?;
        Ok(Some(d))
    }

    async fn save_draft_tx(
        &self,
        tx: &DbTx,
        league_id: &str,
        draft: &mut PersistedDraft,
        picked: bool,
    ) -> Result<(), ApiErr> {
        draft.revision += 1;
        let state_json = serde_json::to_string(draft)
            .map_err(|e| ApiErr::internal(format!("serialize draft: {e}")))?;
        tx.execute(
            "INSERT INTO drafts(league, state, request_id) VALUES(?, ?, ?) \
             ON CONFLICT(league) DO UPDATE SET state = excluded.state, request_id = CASE WHEN drafts.due_at IS DISTINCT FROM excluded.due_at THEN excluded.request_id ELSE drafts.request_id END",
            &[league_id.into(), state_json.into(), crate::logging::current_request_id().map_or(SqlParam::Null, SqlParam::Text)],
        )
        .await?;

        let msg = draft.to_event_msg(picked);
        let hub = self.draft_hub.clone();
        let league_owned = league_id.to_string();
        tx.after_commit(Box::new(move || {
            hub.publish(&league_owned, msg);
        }));
        Ok(())
    }

    async fn ensure_roster_mutable_tx(tx: &DbTx, league_id: &str) -> Result<(), ApiErr> {
        let archived = tx
            .query_one(
                "SELECT archived FROM seasons WHERE league = ?",
                &[league_id.into()],
            )
            .await?
            .and_then(|r| r.get_opt_i64("archived"))
            .unwrap_or(0)
            != 0;
        let draft = Self::get_draft_tx(tx, league_id).await?;
        let rec = match draft {
            Some(ref d) => Some(d.to_record()?),
            None => None,
        };
        let phase = draft_phase(rec.as_ref(), now_ms());
        let gate = RosterMutabilityGate::derive(archived, phase);
        gate.ensure_mutable()?;
        Ok(())
    }

    /// Access rules of an action, in the order they are reported. Actions check their fields
    /// before they open a transaction, so a bad request asks here first: someone without access
    /// hears about that, not about their fields.
    pub async fn check_access(&self, league_id: &str, user_id: &str, action: &str) -> Result<(), ApiErr> {
        #[derive(Clone, Copy)]
        enum Rule {
            Manager,
            RosterOpen,
        }
        use Rule::{Manager, RosterOpen};
        let rules: &[Rule] = match action {
            "claims" | "lineup" | "trades" => &[RosterOpen],
            "roster-format" | "reserve-authorize" | "week-lock" => &[RosterOpen, Manager],
            "roster-adjust" | "waiver-deadline" => &[Manager, RosterOpen],
            "report-resolve" => &[Manager],
            _ => &[],
        };
        let meta = self.require_member_db(league_id, user_id).await?;
        for rule in rules {
            match rule {
                Manager => Self::require_manager(&meta, user_id)?,
                RosterOpen => {
                    let league = league_id.to_string();
                    self.run_tx(None, |tx| {
                        let league = league.clone();
                        async move { Self::ensure_roster_mutable_tx(&tx, &league).await }
                    })
                    .await?;
                }
            }
        }
        Ok(())
    }

    async fn ensure_waiver_submissions_open_tx(tx: &DbTx, league_id: &str) -> Result<(), ApiErr> {
        let deadline = tx
            .query_one(
                "SELECT deadline FROM waiver_runs WHERE league = ?",
                &[league_id.into()],
            )
            .await?
            .and_then(|r| r.get_opt_i64("deadline"));
        let window = WaiverWindow::derive(deadline, now_ms());
        window.ensure_submissions_open()?;
        Ok(())
    }

    async fn ensure_week_unlocked_tx(tx: &DbTx, league_id: &str, week: i64) -> Result<(), ApiErr> {
        let locks_at = tx
            .query_one(
                "SELECT locks_at FROM league_locks WHERE league = ? AND week = ?",
                &[league_id.into(), week.into()],
            )
            .await?
            .and_then(|r| r.get_opt_i64("locks_at"));
        let state = WeekLockState::derive(locks_at, now_ms());
        state.ensure_open()?;
        Ok(())
    }

    async fn can_drop_tx(tx: &DbTx, league_id: &str, player: &str) -> Result<bool, DbError> {
        let locked = tx
            .query_one(
                "SELECT 1 AS hit FROM lineups x \
                 JOIN league_locks w ON x.league = w.league AND x.week = w.week \
                 WHERE x.league = ? AND x.player = ? AND w.locks_at > ?",
                &[league_id.into(), player.into(), now_ms().into()],
            )
            .await?;
        Ok(locked.is_none())
    }

    async fn ensure_movable_tx(
        tx: &DbTx,
        league_id: &str,
        players: &[String],
    ) -> Result<(), ApiErr> {
        if players.is_empty() {
            return Ok(());
        }
        let rows = tx
            .query_all(
                "SELECT x.player FROM lineups x \
                 JOIN league_locks w ON w.league = x.league AND w.week = x.week \
                 WHERE x.league = ? AND w.locks_at > ?",
                &[league_id.into(), now_ms().into()],
            )
            .await?;
        let started: HashSet<String> = rows
            .into_iter()
            .filter_map(|r| r.get_opt_str("player").map(str::to_string))
            .collect();
        for p in players {
            if started.contains(p) {
                return Err(ApiErr::conflict(
                    "Bench this player in every open week before a drop or trade",
                ));
            }
        }
        Ok(())
    }

    async fn limits_for_tx(
        tx: &DbTx,
        league_id: &str,
    ) -> Result<(LeagueFormatConfig, LeagueLimits), ApiErr> {
        let row = tx
            .query_one(
                "SELECT l.settings, f.config AS format_config \
                 FROM leagues l LEFT JOIN league_formats f ON f.league = l.id \
                 WHERE l.id = ?",
                &[league_id.into()],
            )
            .await?
            .ok_or_else(|| ApiErr::not_found("League not found"))?;
        let settings: Value = serde_json::from_str(row.get_str("settings")?)
            .unwrap_or_else(|_| json!({ "teams": 12, "faab": 100 }));
        let max_teams = settings.get("teams").and_then(Value::as_u64).unwrap_or(12) as u32;
        let cfg = parse_format_config(row.get_opt_str("format_config"));
        let limits = LeagueLimits::compute(max_teams, &cfg, true);
        Ok((cfg, limits))
    }

    // ------------------------------------------------------------------------
    // 1. League CRUD & Membership + Sheets
    // ------------------------------------------------------------------------

    pub async fn list_leagues(&self, user_id: &str) -> Result<Value, ApiErr> {
        let rows = self
            .db
            .query_all(
                "SELECT l.id, l.name, l.owner_id, l.code, l.settings, l.simulation, m.faab \
                 FROM leagues l JOIN members m ON m.league_id = l.id \
                 WHERE m.user_id = ?",
                &[user_id.into()],
            )
            .await?;
        let mut out = Vec::with_capacity(rows.len());
        for r in rows {
            let owner_id = r.get_str("owner_id")?;
            let is_manager = owner_id == user_id;
            let settings: Value =
                serde_json::from_str(r.get_str("settings")?).unwrap_or_else(|_| json!({}));
            let mut obj = Map::new();
            obj.insert("id".into(), Value::String(r.get_str("id")?.to_string()));
            obj.insert("name".into(), Value::String(r.get_str("name")?.to_string()));
            obj.insert("owner_id".into(), Value::String(owner_id.to_string()));
            if is_manager {
                obj.insert("code".into(), Value::String(r.get_str("code")?.to_string()));
            }
            obj.insert("settings".into(), settings);
            obj.insert(
                "simulation".into(),
                Value::Number(r.get_opt_i64("simulation").unwrap_or(0).into()),
            );
            obj.insert("faab".into(), Value::Number(r.get_i64("faab")?.into()));
            obj.insert("manager".into(), Value::Bool(is_manager));
            out.push(Value::Object(obj));
        }
        Ok(Value::Array(out))
    }

    pub async fn create_league(
        &self,
        user_id: &str,
        name: &str,
        faab: Option<i64>,
    ) -> Result<Value, ApiErr> {
        let trimmed = name.trim();
        if trimmed.len() < 3 || trimmed.len() > 80 {
            return Err(ApiErr::bad_request("League name must have 3–80 characters"));
        }
        let budget = faab.unwrap_or(100);
        if !(0..=10_000).contains(&budget) {
            return Err(ApiErr::bad_request("FAAB budget must be 0–10000"));
        }
        let id = Uuid::new_v4().to_string();
        let code = random_hex(6);
        let settings = json!({ "scoring": "PPR", "faab": budget, "teams": 12 }).to_string();
        let uid = user_id.to_string();
        let name_owned = trimmed.to_string();
        let id_cl = id.clone();
        let code_cl = code.clone();

        self.run_tx(None, |tx| {
            let uid = uid.clone();
            let name_owned = name_owned.clone();
            let id_cl = id_cl.clone();
            let code_cl = code_cl.clone();
            let settings = settings.clone();
            async move {
                tx.execute(
                    "INSERT INTO leagues(id, name, owner_id, code, settings, simulation) VALUES(?, ?, ?, ?, ?, 0)",
                    &[
                        id_cl.as_str().into(),
                        name_owned.as_str().into(),
                        uid.as_str().into(),
                        code_cl.as_str().into(),
                        settings.as_str().into(),
                    ],
                )
                .await?;
                tx.execute(
                    "INSERT INTO members(league_id, user_id, faab) VALUES(?, ?, ?)",
                    &[id_cl.as_str().into(), uid.as_str().into(), budget.into()],
                )
                .await?;
                Self::audit_tx(&tx, &uid, "league.create", &json!({ "id": id_cl }), None).await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "id": id, "code": code }))
    }

    pub async fn join_league(&self, user_id: &str, code: &str) -> Result<Value, ApiErr> {
        let league_row = self
            .db
            .query_one(
                "SELECT id, settings FROM leagues WHERE code = ? AND simulation = 0",
                &[code.into()],
            )
            .await?
            .ok_or_else(|| ApiErr::not_found("Invite code not found"))?;
        let league_id = league_row.get_str("id")?.to_string();
        let settings: Value = serde_json::from_str(league_row.get_str("settings")?)
            .unwrap_or_else(|_| json!({ "faab": 100, "teams": 12 }));
        let faab = settings.get("faab").and_then(Value::as_i64).unwrap_or(100);
        let max_teams = settings.get("teams").and_then(Value::as_i64).unwrap_or(12);
        let lock_key = format!("league:{league_id}");
        let lid = league_id.clone();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            async move {
                let already = tx
                    .query_one(
                        "SELECT 1 AS ok FROM members WHERE league_id = ? AND user_id = ?",
                        &[lid.as_str().into(), uid.as_str().into()],
                    )
                    .await?
                    .is_some();
                if !already {
                    let has_draft = tx
                        .query_one(
                            "SELECT 1 AS ok FROM drafts WHERE league = ?",
                            &[lid.as_str().into()],
                        )
                        .await?
                        .is_some();
                    let has_season = tx
                        .query_one(
                            "SELECT 1 AS ok FROM seasons WHERE league = ?",
                            &[lid.as_str().into()],
                        )
                        .await?
                        .is_some();
                    if has_draft || has_season {
                        return Err(ApiErr::conflict(
                            "Membership is frozen after drafting or scheduling begins",
                        ));
                    }
                    let count = tx
                        .query_one(
                            "SELECT count(*) AS n FROM members WHERE league_id = ?",
                            &[lid.as_str().into()],
                        )
                        .await?
                        .and_then(|r| r.get_opt_i64("n"))
                        .unwrap_or(0);
                    if count >= max_teams {
                        return Err(ApiErr::conflict("League is full"));
                    }
                    tx.execute(
                        "INSERT INTO members(league_id, user_id, faab) VALUES(?, ?, ?)",
                        &[lid.as_str().into(), uid.as_str().into(), faab.into()],
                    )
                    .await?;
                }
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "id": league_id }))
    }

    pub async fn create_sandbox_league(
        &self,
        admin_id: &str,
        teams: Option<i64>,
    ) -> Result<Value, ApiErr> {
        let n = teams.unwrap_or(12);
        if !(2..=12).contains(&n) {
            return Err(ApiErr::bad_request("Use 2–12 teams"));
        }
        let id = Uuid::new_v4().to_string();
        let code = random_hex(6);
        let name = format!("Simulation {}", Utc::now().to_rfc3339());
        let settings = json!({ "scoring": "PPR", "faab": 100, "teams": n }).to_string();
        let uid = admin_id.to_string();
        let id_cl = id.clone();

        self.run_tx(None, |tx| {
            let uid = uid.clone();
            let id_cl = id_cl.clone();
            let code = code.clone();
            let name = name.clone();
            let settings = settings.clone();
            async move {
                tx.execute(
                    "INSERT INTO leagues(id, name, owner_id, code, settings, simulation) VALUES(?, ?, ?, ?, ?, 1)",
                    &[
                        id_cl.as_str().into(),
                        name.as_str().into(),
                        uid.as_str().into(),
                        code.as_str().into(),
                        settings.as_str().into(),
                    ],
                )
                .await?;
                tx.execute(
                    "INSERT INTO members(league_id, user_id, faab) VALUES(?, ?, 100)",
                    &[id_cl.as_str().into(), uid.as_str().into()],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "simulation.create",
                    &json!({ "id": id_cl, "teams": n }),
                    None,
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({
            "id": id,
            "teams": n,
            "simulation": true,
            "status": "Sandbox league created; participants not provisioned",
        }))
    }

    pub async fn list_sheets(&self, user_id: &str) -> Result<Value, ApiErr> {
        let rows = self
            .db
            .query_all(
                "SELECT name, players FROM sheets WHERE user_id = ?",
                &[user_id.into()],
            )
            .await?;
        let out: Vec<Value> = rows
            .into_iter()
            .map(|r| {
                let name = r.get_opt_str("name").unwrap_or_default().to_string();
                let players: Value = r
                    .get_opt_str("players")
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or_else(|| json!([]));
                json!({ "name": name, "players": players })
            })
            .collect();
        Ok(Value::Array(out))
    }

    pub async fn save_sheet(
        &self,
        user_id: &str,
        name: &str,
        players: Vec<String>,
    ) -> Result<Value, ApiErr> {
        if name.is_empty()
            || name.len() > 60
            || players.len() > 1000
            || players.iter().any(|p| p.len() > 60)
        {
            return Err(ApiErr::bad_request("Invalid cheat sheet"));
        }
        let mut seen = HashSet::with_capacity(players.len());
        let unique: Vec<String> = players
            .into_iter()
            .filter(|p| seen.insert(p.clone()))
            .collect();
        self.db
            .execute(
                "INSERT INTO sheets(user_id, name, players) VALUES(?, ?, ?) \
                 ON CONFLICT(user_id, name) DO UPDATE SET players = excluded.players",
                &[
                    user_id.into(),
                    name.into(),
                    serde_json::to_string(&unique)
                        .unwrap_or_else(|_| "[]".to_string())
                        .into(),
                ],
            )
            .await?;
        Ok(json!({ "ok": true }))
    }

    // ------------------------------------------------------------------------
    // 2. Format & IR Authorization
    // ------------------------------------------------------------------------

    pub async fn get_format(&self, league_id: &str) -> Result<Value, ApiErr> {
        let row = self
            .db
            .query_one(
                "SELECT config FROM league_formats WHERE league = ?",
                &[league_id.into()],
            )
            .await?;
        let cfg = parse_format_config(row.as_ref().and_then(|r| r.get_opt_str("config")));
        Ok(format_payload(&cfg))
    }

    pub async fn set_roster_format(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        for key in obj.keys() {
            if !matches!(key.as_str(), "kicker" | "defense" | "irSlots") {
                return Err(ApiErr::bad_request(
                    "Provide kicker/defense booleans and irSlots integer 0-4",
                ));
            }
        }
        let kicker = obj.get("kicker").and_then(Value::as_bool).ok_or_else(|| {
            ApiErr::bad_request("Provide kicker/defense booleans and irSlots integer 0-4")
        })?;
        let defense = obj.get("defense").and_then(Value::as_bool).ok_or_else(|| {
            ApiErr::bad_request("Provide kicker/defense booleans and irSlots integer 0-4")
        })?;
        let ir_slots = obj
            .get("irSlots")
            .and_then(Value::as_i64)
            .filter(|n| (0..=4).contains(n))
            .ok_or_else(|| {
                ApiErr::bad_request("Provide kicker/defense booleans and irSlots integer 0-4")
            })? as u8;

        let cfg = LeagueFormatConfig {
            kicker,
            defense,
            ir_slots,
        };
        cfg.validate().map_err(ApiErr::bad_request)?;

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();
        let cfg_json = serde_json::to_string(&cfg).unwrap();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let cfg_json = cfg_json.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                Self::ensure_roster_mutable_tx(&tx, &lid).await?;

                let checks = [
                    ("ownership", "league_id"),
                    ("claims", "league_id"),
                    ("drafts", "league"),
                    ("seasons", "league"),
                    ("lineups", "league"),
                    ("league_weeks", "league"),
                    ("stat_imports", "league"),
                    ("trades", "league"),
                ];
                let mut has_any = false;
                for (table, col) in checks {
                    let sql = format!("SELECT 1 AS hit FROM {table} WHERE {col} = ?");
                    if tx.query_one(&sql, &[lid.as_str().into()]).await?.is_some() {
                        has_any = true;
                        break;
                    }
                }
                let window = if has_any {
                    LeagueFormatWindow::Frozen
                } else {
                    LeagueFormatWindow::Configurable
                };
                window.ensure_configurable()?;

                tx.execute(
                    "INSERT INTO league_formats(league, config) VALUES(?, ?) \
                     ON CONFLICT(league) DO UPDATE SET config = excluded.config",
                    &[lid.as_str().into(), cfg_json.as_str().into()],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "league.format",
                    &json!({ "league": lid, "kicker": kicker, "defense": defense, "irSlots": ir_slots }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn authorize_reserve(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let week = parse_week(obj.get("week"))?;
        let player = obj
            .get("player")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let reason_raw = obj.get("reason").and_then(Value::as_str).unwrap_or("");
        let reason = reason_raw.trim().to_string();
        if crate::js::length(&reason) < 10 || crate::js::length(reason_raw) > 500 || !self.catalog.has(&player) {
            return Err(ApiErr::bad_request(
                "Require configured IR, an owned player and a 10-500 character manager authorization reason",
            ));
        }

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let player = player.clone();
            let reason = reason.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                Self::ensure_roster_mutable_tx(&tx, &lid).await?;
                Self::ensure_week_unlocked_tx(&tx, &lid, week).await?;

                let (cfg, _) = Self::limits_for_tx(&tx, &lid).await?;
                let owned = tx
                    .query_one(
                        "SELECT 1 AS ok FROM ownership WHERE league_id = ? AND player = ?",
                        &[lid.as_str().into(), player.as_str().into()],
                    )
                    .await?
                    .is_some();
                if cfg.ir_slots == 0 || !owned {
                    return Err(ApiErr::bad_request(
                        "Require configured IR, an owned player and a 10-500 character manager authorization reason",
                    ));
                }
                let now = now_ms();
                tx.execute(
                    "INSERT INTO reserve_authorizations(league, week, player, reason, actor, created) \
                     VALUES(?, ?, ?, ?, ?, ?) \
                     ON CONFLICT(league, week, player) DO UPDATE SET reason = excluded.reason, actor = excluded.actor, created = excluded.created",
                    &[
                        lid.as_str().into(),
                        week.into(),
                        player.as_str().into(),
                        reason.as_str().into(),
                        uid.as_str().into(),
                        now.into(),
                    ],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "reserve.manager-authorized",
                    &json!({
                        "league": lid,
                        "week": week,
                        "player": player,
                        "reason": reason,
                        "officialInjuryValidation": false,
                    }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    // ------------------------------------------------------------------------
    // 3. Draft Lifecycle
    // ------------------------------------------------------------------------

    pub async fn draft_state(&self, league_id: &str, user_id: &str) -> Result<Value, ApiErr> {
        let _ = self.require_member_db(league_id, user_id).await?;
        let draft_row = self
            .db
            .query_one(
                "SELECT state FROM drafts WHERE league = ?",
                &[league_id.into()],
            )
            .await?;
        let draft: Option<PersistedDraft> = match draft_row {
            Some(r) => Some(
                serde_json::from_str(r.get_str("state")?)
                    .map_err(|e| ApiErr::internal(format!("corrupt draft: {e}")))?,
            ),
            None => None,
        };
        let rec = match &draft {
            Some(d) => Some(d.to_record()?),
            None => None,
        };
        let phase = draft_phase(rec.as_ref(), now_ms());
        let clock_owner = rec.as_ref().and_then(|r| on_clock(r).map(str::to_string));

        let queue_row = self
            .db
            .query_one(
                "SELECT players FROM draft_queues WHERE league = ? AND owner = ?",
                &[league_id.into(), user_id.into()],
            )
            .await?;
        let queue: Value = queue_row
            .and_then(|r| {
                r.get_opt_str("players")
                    .and_then(|s| serde_json::from_str(s).ok())
            })
            .unwrap_or_else(|| json!([]));

        Ok(json!({
            "draft": draft,
            "phase": phase.as_str(),
            "onClock": clock_owner,
            "queue": queue,
        }))
    }

    pub async fn draft_start(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();
        let rounds_raw = obj.get("rounds").cloned();
        let clock_raw = obj.get("clock").filter(|v| !v.is_null()).cloned();
        let catalog_size = self.catalog.size();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let rounds_raw = rounds_raw.clone();
            let clock_raw = clock_raw.clone();
            let this = self.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;

                let has_existing = Self::get_draft_tx(&tx, &lid).await?.is_some()
                    || tx
                        .query_one("SELECT 1 FROM waiver_runs WHERE league = ?", &[lid.as_str().into()])
                        .await?
                        .is_some()
                    || tx
                        .query_one("SELECT 1 FROM seasons WHERE league = ?", &[lid.as_str().into()])
                        .await?
                        .is_some()
                    || tx
                        .query_one("SELECT 1 FROM ownership WHERE league_id = ?", &[lid.as_str().into()])
                        .await?
                        .is_some()
                    || tx
                        .query_one(
                            "SELECT 1 FROM claims WHERE league_id = ? AND status = 'PENDING'",
                            &[lid.as_str().into()],
                        )
                        .await?
                        .is_some();
                if has_existing {
                    return Err(ApiErr::conflict(
                        "Start a draft only in a new league without rosters, pending claims or a season",
                    ));
                }

                let teams = Self::members_tx(&tx, &lid).await?;
                if teams.len() < 2 {
                    return Err(ApiErr::conflict("At least two members are required"));
                }
                let (_, limits) = Self::limits_for_tx(&tx, &lid).await?;
                let rounds = parse_int_range(rounds_raw.as_ref(), 1, limits.roster_size as i64)? as usize;
                let clock = parse_int_range(
                    clock_raw.as_ref().or(Some(&json!(90))),
                    10,
                    600,
                )? as u64;
                if rounds.saturating_mul(teams.len()) > catalog_size {
                    return Err(ApiErr::bad_request(
                        "The current catalog cannot fill that many draft picks",
                    ));
                }

                let mut d = PersistedDraft {
                    status: DraftStatus::Active.as_str().to_string(),
                    teams,
                    rounds,
                    clock,
                    picks: Vec::new(),
                    revision: 0,
                    deadline: Some(now_ms() + (clock as i64) * 1000),
                    remaining: None,
                    stalled: None,
                };
                this.save_draft_tx(&tx, &lid, &mut d, false).await?;
                Self::audit_tx(&tx, &uid, "draft.start", &json!({ "league": lid }), Some(&lid))
                    .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    async fn apply_pick_tx(
        &self,
        tx: &DbTx,
        league_id: &str,
        d: &mut PersistedDraft,
        player: &str,
        automatic: bool,
    ) -> Result<(), ApiErr> {
        if !self.catalog.has(player)
            || tx
                .query_one(
                    "SELECT 1 FROM ownership WHERE league_id = ? AND player = ?",
                    &[league_id.into(), player.into()],
                )
                .await?
                .is_some()
        {
            return Err(ApiErr::conflict("Player is unavailable"));
        }
        let rec = d.to_record()?;
        let owner = on_clock(&rec)
            .ok_or_else(|| ApiErr::conflict("Draft is complete"))?
            .to_string();
        let (_, limits) = Self::limits_for_tx(tx, league_id).await?;
        if Self::roster_tx(tx, league_id, &owner).await?.len() >= limits.roster_size {
            return Err(ApiErr::conflict("Roster is full"));
        }

        tx.execute(
            "INSERT INTO ownership(league_id, player, user_id) VALUES(?, ?, ?)",
            &[league_id.into(), player.into(), owner.as_str().into()],
        )
        .await?;

        d.picks.push(DraftPick {
            player: player.to_string(),
            owner: owner.clone(),
            automatic,
        });
        let done = d.picks.len() == d.rounds.saturating_mul(d.teams.len());
        let cur_status = DraftStatus::from_str(&d.status)?;
        let next_status = cur_status.transition(if done {
            DraftEvent::Finish
        } else {
            DraftEvent::Pick
        })?;
        d.status = next_status.as_str().to_string();
        d.deadline = if done {
            None
        } else {
            Some(now_ms() + (d.clock as i64) * 1000)
        };
        self.save_draft_tx(tx, league_id, d, true).await?;
        Self::notify_tx(
            tx,
            std::slice::from_ref(&owner),
            league_id,
            "draft.pick",
            &json!({ "player": player, "automatic": automatic }),
        )
        .await?;
        let actor = if automatic {
            "league-worker"
        } else {
            owner.as_str()
        };
        let detail = if automatic {
            json!({ "league": league_id, "player": player, "owner": owner, "automatic": true })
        } else {
            json!({ "league": league_id, "player": player, "owner": owner })
        };
        Self::audit_tx(tx, actor, "draft.pick", &detail, Some(league_id)).await?;
        Ok(())
    }

    pub async fn draft_pick(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let revision = obj.get("revision").and_then(Value::as_u64);
        let player = obj
            .get("player")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let player = player.clone();
            let this = self.clone();
            async move {
                let _ = Self::require_member_tx(&tx, &lid, &uid).await?;
                let mut d = Self::get_draft_tx(&tx, &lid)
                    .await?
                    .ok_or_else(|| ApiErr::conflict("Draft not started"))?;
                if revision != Some(d.revision) {
                    return Err(ApiErr::conflict_code(
                        "CONFLICT_DRAFT_REVISION",
                        "Draft changed; refresh before acting",
                    ));
                }
                let rec = d.to_record()?;
                if draft_phase(Some(&rec), now_ms()) != DraftPhase::Active {
                    return Err(ApiErr::conflict(
                        "Draft is paused, complete or awaiting timeout processing",
                    ));
                }
                if on_clock(&rec) != Some(uid.as_str()) {
                    return Err(ApiErr::forbidden("Another team is on the clock"));
                }
                this.apply_pick_tx(&tx, &lid, &mut d, &player, false).await
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn draft_control(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let revision = obj.get("revision").and_then(Value::as_u64);
        let action = obj
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let action = action.clone();
            let this = self.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                let mut d = Self::get_draft_tx(&tx, &lid)
                    .await?
                    .ok_or_else(|| ApiErr::conflict("Draft not started"))?;
                if revision != Some(d.revision) {
                    return Err(ApiErr::conflict_code(
                        "CONFLICT_DRAFT_REVISION",
                        "Draft changed; refresh before acting",
                    ));
                }
                Self::require_manager(&meta, &uid)?;
                let event = match action.as_str() {
                    "pause" => DraftEvent::Pause,
                    "resume" => DraftEvent::Resume,
                    "undo" => DraftEvent::Undo,
                    _ => {
                        return Err(ApiErr::conflict(
                            "Pause before undoing; completed drafts cannot be changed",
                        ));
                    }
                };
                let cur = DraftStatus::from_str(&d.status)?;
                if event == DraftEvent::Undo && cur == DraftStatus::Paused && d.picks.is_empty() {
                    return Err(ApiErr::conflict("No picks to undo"));
                }
                let next_status = cur.transition_with(
                    event,
                    Some("Pause before undoing; completed drafts cannot be changed"),
                    None,
                )?;
                let now = now_ms();
                match event {
                    DraftEvent::Pause => {
                        let rem = d.deadline.map(|dl| (dl - now).max(1_000)).unwrap_or(1_000);
                        d.remaining = Some(rem);
                        d.deadline = None;
                    }
                    DraftEvent::Resume => {
                        let rem = d.remaining.unwrap_or((d.clock as i64) * 1000);
                        d.deadline = Some(now + rem);
                    }
                    DraftEvent::Undo => {
                        let popped = d
                            .picks
                            .pop()
                            .ok_or_else(|| ApiErr::conflict("No picks to undo"))?;
                        let owned = Self::roster_tx(&tx, &lid, &popped.owner).await?;
                        if !owned.contains(&popped.player) {
                            return Err(ApiErr::conflict("Pick ownership changed"));
                        }
                        tx.execute(
                            "DELETE FROM ownership WHERE league_id = ? AND player = ?",
                            &[lid.as_str().into(), popped.player.as_str().into()],
                        )
                        .await?;
                        d.remaining = Some((d.clock as i64) * 1000);
                    }
                    _ => {}
                }
                d.stalled = None;
                d.status = next_status.as_str().to_string();
                this.save_draft_tx(&tx, &lid, &mut d, false).await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    &format!("draft.{action}"),
                    &json!({ "league": lid }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn draft_queue(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let arr = obj
            .get("players")
            .and_then(Value::as_array)
            .ok_or_else(|| ApiErr::bad_request("Queue must contain unique supported player IDs"))?;
        if arr.len() > 100 {
            return Err(ApiErr::bad_request(
                "Queue must contain unique supported player IDs",
            ));
        }
        let mut seen = HashSet::with_capacity(arr.len());
        let mut players = Vec::with_capacity(arr.len());
        for item in arr {
            let Some(pid) = item.as_str() else {
                return Err(ApiErr::bad_request(
                    "Queue must contain unique supported player IDs",
                ));
            };
            if !self.catalog.has(pid) || !seen.insert(pid) {
                return Err(ApiErr::bad_request(
                    "Queue must contain unique supported player IDs",
                ));
            }
            players.push(pid.to_string());
        }

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();
        let players_json = serde_json::to_string(&players).unwrap_or_else(|_| "[]".to_string());

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let players_json = players_json.clone();
            async move {
                let _ = Self::require_member_tx(&tx, &lid, &uid).await?;
                tx.execute(
                    "INSERT INTO draft_queues(league, owner, players) VALUES(?, ?, ?) \
                     ON CONFLICT(league, owner) DO UPDATE SET players = excluded.players",
                    &[
                        lid.as_str().into(),
                        uid.as_str().into(),
                        players_json.as_str().into(),
                    ],
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    /// Executes an automatic pick for a timed-out draft, or stalls it if no players remain.
    /// Returns `Ok(Some(revision))` if the draft changed, or `Ok(None)` if stale/already moved.
    pub async fn run_autopick(
        &self,
        league_id: &str,
        expected_deadline: i64,
    ) -> Result<Option<u64>, ApiErr> {
        if expected_deadline > now_ms() {
            return Ok(None);
        }
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let mut all_ids: Vec<String> = self.catalog.all().into_iter().map(|p| p.id).collect();
        all_ids.sort();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let all_ids = all_ids.clone();
            let this = self.clone();
            async move {
                if expected_deadline > now_ms() {
                    return Ok(None);
                }
                let Some(mut d) = Self::get_draft_tx(&tx, &lid).await? else {
                    return Ok(None);
                };
                let rec = d.to_record()?;
                if d.deadline != Some(expected_deadline)
                    || draft_phase(Some(&rec), now_ms()) != DraftPhase::AwaitingAutopick
                {
                    return Ok(None);
                }
                let Some(owner) = on_clock(&rec).map(str::to_string) else {
                    return Ok(None);
                };
                let queue_row = tx
                    .query_one(
                        "SELECT players FROM draft_queues WHERE league = ? AND owner = ?",
                        &[lid.as_str().into(), owner.as_str().into()],
                    )
                    .await?;
                let queue: Vec<String> = queue_row
                    .and_then(|r| {
                        r.get_opt_str("players")
                            .and_then(|s| serde_json::from_str(s).ok())
                    })
                    .unwrap_or_default();

                let taken_rows = tx
                    .query_all(
                        "SELECT player FROM ownership WHERE league_id = ?",
                        &[lid.as_str().into()],
                    )
                    .await?;
                let taken: HashSet<String> = taken_rows
                    .into_iter()
                    .filter_map(|r| r.get_opt_str("player").map(str::to_string))
                    .collect();

                let candidate = queue
                    .iter()
                    .chain(all_ids.iter())
                    .find(|p| this.catalog.has(p) && !taken.contains(*p))
                    .cloned();

                if let Some(player) = candidate {
                    this.apply_pick_tx(&tx, &lid, &mut d, &player, true).await?;
                    return Ok(Some(d.revision));
                }

                let cur = DraftStatus::from_str(&d.status)?;
                let next_status = cur.transition(DraftEvent::Stall)?;
                d.status = next_status.as_str().to_string();
                d.stalled = None;
                this.save_draft_tx(&tx, &lid, &mut d, false).await?;
                if let Some(owner_row) = tx
                    .query_one(
                        "SELECT owner_id FROM leagues WHERE id = ?",
                        &[lid.as_str().into()],
                    )
                    .await?
                {
                    if let Some(commish) = owner_row.get_opt_str("owner_id") {
                        Self::notify_tx(
                            &tx,
                            &[commish.to_string()],
                            &lid,
                            "draft.stalled",
                            &json!({ "reason": "No available player" }),
                        )
                        .await?;
                    }
                }
                Ok(Some(d.revision))
            }
        })
        .await
    }

    // ------------------------------------------------------------------------
    // 4. Season Lifecycle & Scoring
    // ------------------------------------------------------------------------

    async fn load_stat_batches(
        &self,
        ids: &[String],
    ) -> Result<HashMap<String, CachedStatBatch>, ApiErr> {
        let mut out = HashMap::new();
        let mut missing = Vec::new();
        {
            let cache = self.stat_cache.read().unwrap_or_else(|e| e.into_inner());
            for id in ids {
                if let Some(entry) = cache.get(id) {
                    out.insert(id.clone(), entry.clone());
                } else {
                    missing.push(id.clone());
                }
            }
        }
        if !missing.is_empty() {
            for id in missing {
                let Some(row) = self
                    .db
                    .query_one(
                        "SELECT id, league, rows FROM stat_imports WHERE id = ?",
                        &[id.as_str().into()],
                    )
                    .await?
                else {
                    continue;
                };
                let is_shared = row.get_opt_str("league").is_none();
                let batch: Value = serde_json::from_str(row.get_str("rows")?)
                    .map_err(|e| ApiErr::internal(format!("invalid stat_imports json: {e}")))?;
                let stats_obj = if is_shared {
                    batch.get("players").cloned().unwrap_or_else(|| json!({}))
                } else {
                    batch.clone()
                };
                let mut scores: HashMap<String, f64> = HashMap::new();
                if is_shared {
                    if let Some(dnp) = batch.get("dnp").and_then(Value::as_array) {
                        for p in dnp {
                            if let Some(pid) = p.as_str() {
                                scores.insert(pid.to_string(), 0.0);
                            }
                        }
                    }
                }
                let mut scored_only = HashMap::new();
                if let Some(map) = stats_obj.as_object() {
                    for (player, st) in map {
                        let pos = self.catalog.position(player).unwrap_or_default();
                        let pts = score_stats_json(st, &pos).map_err(ApiErr::internal)?;
                        scores.insert(player.clone(), pts);
                        scored_only.insert(player.clone(), pts);
                    }
                }
                let entry = CachedStatBatch {
                    shared: is_shared,
                    stats: stats_obj,
                    scores,
                    scored_only,
                };
                {
                    let mut cache = self.stat_cache.write().unwrap_or_else(|e| e.into_inner());
                    if cache.len() >= 256 {
                        if let Some(k) = cache.keys().next().cloned() {
                            cache.remove(&k);
                        }
                    }
                    cache.insert(id.clone(), entry.clone());
                }
                out.insert(id, entry);
            }
        }
        Ok(out)
    }

    async fn compute_season_internal(
        &self,
        league_id: &str,
        include_stats: bool,
    ) -> Result<Option<SeasonComputed>, ApiErr> {
        let season_row = self
            .db
            .query_one(
                "SELECT s.league, s.year, s.weeks, s.teams, s.playoffs, s.archived, \
                        l.settings, f.config AS format_config \
                 FROM seasons s \
                 JOIN leagues l ON l.id = s.league \
                 LEFT JOIN league_formats f ON f.league = s.league \
                 WHERE s.league = ?",
                &[league_id.into()],
            )
            .await?;
        let Some(srow) = season_row else {
            return Ok(None);
        };

        let year = srow.get_i64("year")?;
        let weeks = srow.get_i64("weeks")?;
        let teams: Vec<String> = serde_json::from_str(srow.get_str("teams")?)
            .map_err(|e| ApiErr::internal(format!("corrupt season teams: {e}")))?;
        let playoffs = srow.get_opt_i64("playoffs").unwrap_or(0);
        let archived = srow.get_opt_i64("archived").unwrap_or(0);
        let settings: Value = serde_json::from_str(srow.get_str("settings")?)
            .unwrap_or_else(|_| json!({ "teams": 12 }));
        let format_cfg = parse_format_config(srow.get_opt_str("format_config"));
        let max_teams = settings.get("teams").and_then(Value::as_u64).unwrap_or(12) as u32;
        let limits = LeagueLimits::compute(max_teams, &format_cfg, true);

        let import_rows = self
            .db
            .query_all(
                "SELECT i.id, i.league, i.week, i.provider, i.as_of, i.version, i.created \
                 FROM league_stats ac JOIN stat_imports i ON i.id = ac.import_id \
                 WHERE ac.league = ? ORDER BY i.week",
                &[league_id.into()],
            )
            .await?;
        let lock_rows = self
            .db
            .query_all(
                "SELECT week, locks_at FROM league_locks WHERE league = ?",
                &[league_id.into()],
            )
            .await?;
        let lineup_rows = self
            .db
            .query_all(
                "SELECT week, owner, player FROM lineups WHERE league = ? AND slot NOT LIKE 'IR%'",
                &[league_id.into()],
            )
            .await?;
        let matchup_rows = self
            .db
            .query_all(
                "SELECT league, week, home, away, stage FROM matchups WHERE league = ? ORDER BY week, home",
                &[league_id.into()],
            )
            .await?;
        let history_rows = self
            .db
            .query_all(
                "SELECT id, week, provider, version, as_of, created \
                 FROM stat_imports WHERE league = ? ORDER BY created DESC LIMIT 100",
                &[league_id.into()],
            )
            .await?;
        let mut locks: HashMap<i64, i64> = HashMap::new();
        for r in lock_rows {
            locks.insert(r.get_i64("week")?, r.get_i64("locks_at")?);
        }

        let mut lineups: HashMap<(i64, String), Vec<String>> = HashMap::new();
        for r in lineup_rows {
            let w = r.get_i64("week")?;
            let owner = r.get_str("owner")?.to_string();
            let player = r.get_str("player")?.to_string();
            lineups.entry((w, owner)).or_default().push(player);
        }

        let now = now_ms();
        let mut imports_json = Vec::with_capacity(import_rows.len());
        let mut locked_ids = Vec::new();
        let mut locked_week_to_id: Vec<(i64, String)> = Vec::new();
        for r in &import_rows {
            let id = r.get_str("id")?.to_string();
            let week = r.get_i64("week")?;
            imports_json.push(json!({
                "id": id,
                "league": r.get_opt_str("league"),
                "week": week,
                "provider": r.get_opt_str("provider"),
                "as_of": r.get_opt_str("as_of"),
                "version": r.get_opt_str("version"),
                "created": r.get_opt_i64("created"),
            }));
            if locks.get(&week).is_some_and(|&ts| ts <= now) {
                locked_ids.push(id.clone());
                locked_week_to_id.push((week, id));
            }
        }

        let batches = self.load_stat_batches(&locked_ids).await?;
        let mut week_scores: HashMap<i64, &HashMap<String, f64>> = HashMap::new();
        for (week, id) in &locked_week_to_id {
            if let Some(b) = batches.get(id) {
                week_scores.insert(*week, &b.scores);
            }
        }

        let score_team = |week: i64, owner: &str| -> Option<f64> {
            let ws = week_scores.get(&week)?;
            let starters = lineups
                .get(&(week, owner.to_string()))
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            score_team_lineup(starters, ws)
        };

        let mut schedule: Vec<CompletedMatchup> = Vec::with_capacity(matchup_rows.len());
        let mut high: Option<Value> = None;
        let mut high_pts = f64::NEG_INFINITY;

        for r in &matchup_rows {
            let week = r.get_i64("week")?;
            let home = r.get_str("home")?.to_string();
            let away = r.get_str("away")?.to_string();
            let stage = r.get_str("stage")?.to_string();
            let hs = score_team(week, &home);
            let as_ = score_team(week, &away);
            if let (Some(h), Some(a)) = (hs, as_) {
                if h > high_pts {
                    high_pts = h;
                    high = Some(json!({ "owner": home, "week": week, "points": h }));
                }
                if a > high_pts {
                    high_pts = a;
                    high = Some(json!({ "owner": away, "week": week, "points": a }));
                }
            }
            schedule.push(CompletedMatchup {
                week,
                home,
                away,
                stage,
                home_score: hs,
                away_score: as_,
            });
        }

        let standings = compute_standings(&teams, &schedule);
        let champion = playoff_champion(&standings, &schedule, playoffs);
        let has_final = schedule.iter().any(|g| g.stage == "FINAL");
        // The browser only knows ARCHIVED; the next season is a league of its own.
        let phase = derive_season_phase(true, playoffs, archived != 0, has_final, false);

        let history: Vec<Value> = history_rows
            .into_iter()
            .map(|r| {
                json!({
                    "id": r.get_opt_str("id"),
                    "week": r.get_opt_i64("week"),
                    "provider": r.get_opt_str("provider"),
                    "version": r.get_opt_str("version"),
                    "as_of": r.get_opt_str("as_of"),
                    "created": r.get_opt_i64("created"),
                })
            })
            .collect();

        let mut player_stats = Map::new();
        let mut player_scores = Map::new();
        if include_stats {
            for (week, id) in &locked_week_to_id {
                if let Some(b) = batches.get(id) {
                    if !b.shared {
                        player_stats.insert(week.to_string(), b.stats.clone());
                        player_scores.insert(week.to_string(), json!(b.scored_only));
                    }
                }
            }
        }

        let json_val = json!({
            "league": league_id,
            "year": year,
            "weeks": weeks,
            "teams": teams,
            "playoffs": playoffs,
            "archived": archived,
            "phase": phase.as_str(),
            "format": format_payload(&format_cfg),
            "limits": limits,
            "champion": champion,
            "recordBook": { "highestTeamScore": high },
            "schedule": schedule,
            "standings": standings,
            "imports": imports_json,
            "history": history,
            "rules": season_rules_json(),
            "playerStats": Value::Object(player_stats),
            "playerScores": Value::Object(player_scores),
        });

        Ok(Some(SeasonComputed {
            weeks,
            playoffs,
            archived: archived != 0,
            phase,
            schedule,
            standings,
            json: json_val,
        }))
    }

    pub async fn season_view(&self, league_id: &str, user_id: &str) -> Result<Value, ApiErr> {
        let _ = self.require_member_db(league_id, user_id).await?;
        let computed = self.compute_season_internal(league_id, true).await?;
        Ok(computed.map(|c| c.json).unwrap_or(Value::Null))
    }

    pub async fn season_create(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let weeks = parse_int_range(obj.get("weeks"), 1, 16);
        let year = parse_int_range(obj.get("year"), 2020, 2100);
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let (weeks, year) = (weeks.clone(), year.clone());
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                Self::ensure_roster_mutable_tx(&tx, &lid).await?;

                let existing = tx
                    .query_one("SELECT playoffs, archived FROM seasons WHERE league = ?", &[lid.as_str().into()])
                    .await?;
                let phase = match existing {
                    None => SeasonPhase::None,
                    Some(r) => derive_season_phase(
                        true,
                        r.get_opt_i64("playoffs").unwrap_or(0),
                        r.get_opt_i64("archived").unwrap_or(0) != 0,
                        false,
                        false,
                    ),
                };
                phase.transition_with(SeasonEvent::Create, Some("Season already exists"), None)?;
                let (weeks, year) = (weeks?, year?);

                let teams = Self::members_tx(&tx, &lid).await?;
                if teams.len() < 2 {
                    return Err(ApiErr::conflict("At least two teams are required"));
                }
                let teams_json = serde_json::to_string(&teams).unwrap_or_else(|_| "[]".to_string());
                tx.execute(
                    "INSERT INTO seasons(league, year, weeks, teams, created) VALUES(?, ?, ?, ?, ?)",
                    &[
                        lid.as_str().into(),
                        year.into(),
                        weeks.into(),
                        teams_json.as_str().into(),
                        now_ms().into(),
                    ],
                )
                .await?;
                for g in round_robin(&teams, weeks as usize) {
                    tx.execute(
                        "INSERT INTO matchups(league, week, home, away, stage) VALUES(?, ?, ?, ?, ?)",
                        &[
                            lid.as_str().into(),
                            g.week.into(),
                            g.home.as_str().into(),
                            g.away.as_str().into(),
                            g.stage.as_str().into(),
                        ],
                    )
                    .await?;
                }
                Self::audit_tx(
                    &tx,
                    &uid,
                    "season.create",
                    &json!({ "league": lid, "year": year, "weeks": weeks }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    fn read_stat_batch(&self, obj: &Map<String, Value>) -> Result<StatBatch, ApiErr> {
        let provider = parse_text(obj.get("provider"), 100)?;
        let version = parse_text(obj.get("version"), 100)?;
        let as_of = parse_text(obj.get("asOf"), 50)?;
        if parse_rfc3339_ms(&as_of).is_none_or(|ms| ms > now_ms() + 60_000) {
            return Err(ApiErr::bad_request("Use a valid past as-of timestamp"));
        }
        let rows = expect_object(obj.get("rows").unwrap_or(&Value::Null))?;
        if rows.is_empty() || rows.len() > self.catalog.size() {
            return Err(ApiErr::bad_request("Provide supported player stat lines"));
        }
        for (player, stats) in rows {
            if !self.catalog.has(player) {
                return Err(ApiErr::bad_request("Unsupported player"));
            }
            let position = self.catalog.position(player).unwrap_or_default();
            score_stats_json(stats, &position).map_err(ApiErr::bad_request)?;
        }
        let rows_json = Value::Object(rows.clone()).to_string();
        Ok(StatBatch { provider, version, as_of, rows_json })
    }

    pub async fn stat_import(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        // Pure checks, reported only once the league, role, season and week were checked.
        let batch = self.read_stat_batch(obj);
        let week_raw = obj.get("week").cloned();
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let batch = batch.clone();
            let week_raw = week_raw.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                let s = tx
                    .query_one(
                        "SELECT weeks, playoffs, archived FROM seasons WHERE league = ?",
                        &[lid.as_str().into()],
                    )
                    .await?;
                let Some(srow) = s else {
                    return Err(ApiErr::conflict("An open season is required"));
                };
                let weeks = srow.get_i64("weeks")?;
                let playoffs = srow.get_opt_i64("playoffs").unwrap_or(0);
                let archived = srow.get_opt_i64("archived").unwrap_or(0) != 0;
                let has_final = tx
                    .query_one(
                        "SELECT 1 FROM matchups WHERE league = ? AND stage = 'FINAL'",
                        &[lid.as_str().into()],
                    )
                    .await?
                    .is_some();
                let phase = derive_season_phase(true, playoffs, archived, has_final, false);
                if !phase.can(SeasonEvent::ImportRegular) && !phase.can(SeasonEvent::ImportPlayoff)
                {
                    return Err(if phase == SeasonPhase::Archived {
                        ApiErr::conflict_code("CONFLICT_LOCKED", "An open season is required")
                    } else {
                        ApiErr::conflict("An open season is required")
                    });
                }
                let max_week = weeks + if playoffs == 4 { 2 } else if playoffs == 2 { 1 } else { 0 };
                let week = parse_int_range(week_raw.as_ref(), 1, max_week)?;
                let ev = if week <= weeks {
                    SeasonEvent::ImportRegular
                } else {
                    SeasonEvent::ImportPlayoff
                };
                phase.transition_with(
                    ev,
                    Some("Regular-season imports freeze once playoffs are seeded"),
                    None,
                )?;

                if tx
                    .query_one(
                        "SELECT 1 FROM matchups WHERE league = ? AND week = ?",
                        &[lid.as_str().into(), week.into()],
                    )
                    .await?
                    .is_none()
                {
                    return Err(ApiErr::conflict("No matchups scheduled for this week"));
                }
                let StatBatch { provider, version, as_of, rows_json } = batch?;
                if tx
                    .query_one(
                        "SELECT 1 FROM stat_imports WHERE league = ? AND week = ? AND provider = ? AND version = ?",
                        &[
                            lid.as_str().into(),
                            week.into(),
                            provider.as_str().into(),
                            version.as_str().into(),
                        ],
                    )
                    .await?
                    .is_some()
                {
                    return Err(ApiErr::conflict("This source version is already imported"));
                }
                let import_id = Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO stat_imports(id, league, week, provider, as_of, version, rows, created) \
                     VALUES(?, ?, ?, ?, ?, ?, ?, ?)",
                    &[
                        import_id.as_str().into(),
                        lid.as_str().into(),
                        week.into(),
                        provider.as_str().into(),
                        as_of.as_str().into(),
                        version.as_str().into(),
                        rows_json.as_str().into(),
                        now_ms().into(),
                    ],
                )
                .await?;
                tx.execute(
                    "INSERT INTO active_stats(league, week, import_id) VALUES(?, ?, ?) \
                     ON CONFLICT(league, week) DO UPDATE SET import_id = excluded.import_id",
                    &[lid.as_str().into(), week.into(), import_id.as_str().into()],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "stats.import",
                    &json!({ "league": lid, "week": week, "provider": provider, "version": version }),
                    Some(&lid),
                )
                .await?;
                let mems = Self::members_tx(&tx, &lid).await?;
                Self::notify_tx(
                    &tx,
                    &mems,
                    &lid,
                    "scoring.updated",
                    &json!({ "week": week, "provider": provider, "version": version }),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn stat_activate(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let import_id = obj
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let import_id = import_id.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                let s = tx
                    .query_one(
                        "SELECT playoffs, archived FROM seasons WHERE league = ?",
                        &[lid.as_str().into()],
                    )
                    .await?;
                let phase = match s {
                    None => SeasonPhase::None,
                    Some(r) => derive_season_phase(
                        true,
                        r.get_opt_i64("playoffs").unwrap_or(0),
                        r.get_opt_i64("archived").unwrap_or(0) != 0,
                        false,
                        false,
                    ),
                };
                phase.transition_with(
                    SeasonEvent::ActivateStats,
                    Some("Cannot revise a seeded or archived season"),
                    if phase == SeasonPhase::Archived {
                        Some("CONFLICT_LOCKED")
                    } else {
                        Some("CONFLICT")
                    },
                )?;
                let batch = tx
                    .query_one(
                        "SELECT id, week FROM stat_imports WHERE id = ? AND league = ?",
                        &[import_id.as_str().into(), lid.as_str().into()],
                    )
                    .await?
                    .ok_or_else(|| ApiErr::not_found("Import not found"))?;
                let week = batch.get_i64("week")?;
                tx.execute(
                    "UPDATE active_stats SET import_id = ? WHERE league = ? AND week = ?",
                    &[import_id.as_str().into(), lid.as_str().into(), week.into()],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "stats.rollback",
                    &json!({ "league": lid, "import": import_id }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    async fn pin_stats_tx(tx: &DbTx, league_id: &str, through_week: i64) -> Result<(), DbError> {
        tx.execute(
            "INSERT INTO active_stats(league, week, import_id) \
             SELECT league, week, import_id FROM league_stats WHERE league = ? AND week <= ? \
             ON CONFLICT(league, week) DO NOTHING",
            &[league_id.into(), through_week.into()],
        )
        .await?;
        Ok(())
    }

    pub async fn seed_playoffs(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let n = parse_int_range(obj.get("teams"), 2, 4)? as usize;
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        // Compute season view first (read-only) and verify inside transaction under league lock.
        let computed = self.compute_season_internal(league_id, false).await?;

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let computed = computed.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                let Some(view) = computed else {
                    return Err(ApiErr::conflict(
                        "Playoffs already seeded or season missing/archived",
                    ));
                };
                if !view.phase.can(SeasonEvent::Seed2) {
                    return Err(if view.phase == SeasonPhase::Archived {
                        ApiErr::conflict_code(
                            "CONFLICT_LOCKED",
                            "Playoffs already seeded or season missing/archived",
                        )
                    } else {
                        ApiErr::conflict("Playoffs already seeded or season missing/archived")
                    });
                }
                if view
                    .schedule
                    .iter()
                    .any(|g| g.home_score.is_none() || g.away_score.is_none())
                {
                    return Err(ApiErr::conflict(
                        "Every regular-season matchup needs completed sourced scoring",
                    ));
                }
                let matchups = core_seed_playoffs(&view.standings, n, view.weeks)
                    .map_err(ApiErr::bad_request)?;
                let ev = if n == 4 {
                    SeasonEvent::Seed4
                } else {
                    SeasonEvent::Seed2
                };
                view.phase.transition(ev)?;

                for g in matchups {
                    tx.execute(
                        "INSERT INTO matchups(league, week, home, away, stage) VALUES(?, ?, ?, ?, 'PLAYOFF')",
                        &[
                            lid.as_str().into(),
                            g.week.into(),
                            g.home.as_str().into(),
                            g.away.as_str().into(),
                        ],
                    )
                    .await?;
                }
                Self::pin_stats_tx(&tx, &lid, view.weeks).await?;
                tx.execute(
                    "UPDATE seasons SET playoffs = ? WHERE league = ?",
                    &[(n as i64).into(), lid.as_str().into()],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "playoffs.seed",
                    &json!({ "league": lid, "teams": n }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn advance_playoffs(&self, league_id: &str, user_id: &str) -> Result<Value, ApiErr> {
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();
        let computed = self.compute_season_internal(league_id, false).await?;

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let computed = computed.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                let Some(view) = computed else {
                    return Err(ApiErr::conflict("A four-team playoff is required"));
                };
                if view.playoffs != 4 || view.archived {
                    return Err(if view.phase == SeasonPhase::Archived {
                        ApiErr::conflict_code("CONFLICT_LOCKED", "A four-team playoff is required")
                    } else {
                        ApiErr::conflict("A four-team playoff is required")
                    });
                }
                view.phase.transition_with(
                    SeasonEvent::Advance,
                    Some("Complete semifinals first; final may already exist"),
                    None,
                )?;
                if view.schedule.iter().any(|g| g.week == view.weeks + 2) {
                    return Err(ApiErr::conflict(
                        "Complete semifinals first; final may already exist",
                    ));
                }
                let final_game =
                    core_advance_playoffs(&view.standings, &view.schedule, view.weeks)
                        .map_err(ApiErr::conflict)?;
                tx.execute(
                    "INSERT INTO matchups(league, week, home, away, stage) VALUES(?, ?, ?, ?, 'FINAL')",
                    &[
                        lid.as_str().into(),
                        final_game.week.into(),
                        final_game.home.as_str().into(),
                        final_game.away.as_str().into(),
                    ],
                )
                .await?;
                Self::pin_stats_tx(&tx, &lid, view.weeks + 1).await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "playoffs.advance",
                    &json!({ "league": lid }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn season_archive(&self, league_id: &str, user_id: &str) -> Result<Value, ApiErr> {
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();
        let computed = self.compute_season_internal(league_id, false).await?;

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let computed = computed.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                let has_blockers = tx
                    .query_one(
                        "SELECT 1 FROM claims WHERE league_id = ? AND status = 'PENDING'",
                        &[lid.as_str().into()],
                    )
                    .await?
                    .is_some()
                    || tx
                        .query_one(
                            "SELECT 1 FROM waiver_runs WHERE league = ?",
                            &[lid.as_str().into()],
                        )
                        .await?
                        .is_some()
                    || tx
                        .query_one(
                            "SELECT 1 FROM trades WHERE league = ? AND status = 'PENDING' AND expires > ?",
                            &[lid.as_str().into(), now_ms().into()],
                        )
                        .await?
                        .is_some();
                if has_blockers {
                    return Err(ApiErr::conflict(
                        "Resolve pending claims, waiver deadlines and active trade offers before archiving",
                    ));
                }
                let Some(view) = computed else {
                    return Err(ApiErr::conflict("Complete every matchup before archiving"));
                };
                view.phase.transition_with(
                    SeasonEvent::Archive,
                    Some("Complete every matchup before archiving"),
                    if view.phase == SeasonPhase::Archived {
                        Some("CONFLICT_LOCKED")
                    } else {
                        Some("CONFLICT")
                    },
                )?;
                if view
                    .schedule
                    .iter()
                    .any(|g| g.home_score.is_none() || g.away_score.is_none())
                {
                    return Err(ApiErr::conflict("Complete every matchup before archiving"));
                }
                Self::pin_stats_tx(&tx, &lid, 18).await?;
                tx.execute(
                    "UPDATE seasons SET archived = 1 WHERE league = ?",
                    &[lid.as_str().into()],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "season.archive",
                    &json!({ "league": lid }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn season_export(&self, league_id: &str, user_id: &str) -> Result<Value, ApiErr> {
        let _ = self.require_member_db(league_id, user_id).await?;
        let computed = self
            .compute_season_internal(league_id, true)
            .await?
            .ok_or_else(|| ApiErr::not_found("Season not found"))?;
        let mut obj = computed.json.as_object().cloned().unwrap_or_default();

        let reserve_rows = self
            .db
            .query_all(
                "SELECT league, week, player, reason, actor, created FROM reserve_authorizations WHERE league = ?",
                &[league_id.into()],
            )
            .await?;
        let lineup_rows = self
            .db
            .query_all(
                "SELECT owner, week, player, slot FROM lineups WHERE league = ?",
                &[league_id.into()],
            )
            .await?;
        let stat_rows = self
            .db
            .query_all(
                "SELECT id, league, week, provider, as_of, version, rows, created \
                 FROM stat_imports WHERE league = ? ORDER BY created",
                &[league_id.into()],
            )
            .await?;

        obj.insert(
            "reserveAuthorizations".into(),
            Value::Array(reserve_rows.iter().map(|r| r.to_json()).collect()),
        );
        obj.insert(
            "lineups".into(),
            Value::Array(lineup_rows.iter().map(|r| r.to_json()).collect()),
        );
        let stat_imports: Vec<Value> = stat_rows
            .into_iter()
            .map(|r| {
                let mut m = r.to_json().as_object().cloned().unwrap_or_default();
                if let Some(raw) = m.get("rows").and_then(Value::as_str) {
                    if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
                        m.insert("rows".into(), parsed);
                    }
                }
                Value::Object(m)
            })
            .collect();
        obj.insert("statImports".into(), Value::Array(stat_imports));
        Ok(Value::Object(obj))
    }

    pub async fn season_rollover(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let year_raw = obj.get("year").cloned();
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        let next_id = self
            .run_tx(Some(&lock_key), |tx| {
                let lid = lid.clone();
                let uid = uid.clone();
                let year_raw = year_raw.clone();
                async move {
                    let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                    Self::require_manager(&meta, &uid)?;
                    let season = tx
                        .query_one(
                            "SELECT year, playoffs, archived FROM seasons WHERE league = ?",
                            &[lid.as_str().into()],
                        )
                        .await?;
                    let rolled_over = tx
                        .query_one(
                            "SELECT 1 FROM season_rollovers WHERE previous = ?",
                            &[lid.as_str().into()],
                        )
                        .await?
                        .is_some();
                    let (cur_year, phase) = match season {
                        None => (0, SeasonPhase::None),
                        Some(r) => (
                            r.get_i64("year")?,
                            derive_season_phase(
                                true,
                                r.get_opt_i64("playoffs").unwrap_or(0),
                                r.get_opt_i64("archived").unwrap_or(0) != 0,
                                false,
                                rolled_over,
                            ),
                        ),
                    };
                    phase.transition_with(
                        SeasonEvent::Rollover,
                        Some(if phase == SeasonPhase::RolledOver {
                            "A next-season league already exists"
                        } else {
                            "Archive this season first"
                        }),
                        None,
                    )?;
                    let year = parse_int_range(year_raw.as_ref(), cur_year + 1, 2100)?;
                    let next_id = Uuid::new_v4().to_string();
                    let next_name = format!(
                        "{} {}",
                        meta.name.chars().take(70).collect::<String>(),
                        year
                    );
                    let code = random_hex(6);
                    let settings_val: Value = serde_json::from_str(&meta.settings_raw)
                        .unwrap_or_else(|_| json!({ "faab": 100 }));
                    let faab = settings_val
                        .get("faab")
                        .and_then(Value::as_i64)
                        .unwrap_or(100);

                    tx.execute(
                        "INSERT INTO leagues(id, name, owner_id, code, settings, simulation) VALUES(?, ?, ?, ?, ?, 0)",
                        &[
                            next_id.as_str().into(),
                            next_name.as_str().into(),
                            uid.as_str().into(),
                            code.as_str().into(),
                            meta.settings_raw.as_str().into(),
                        ],
                    )
                    .await?;
                    let mems = Self::members_tx(&tx, &lid).await?;
                    for owner in &mems {
                        tx.execute(
                            "INSERT INTO members(league_id, user_id, faab) VALUES(?, ?, ?)",
                            &[next_id.as_str().into(), owner.as_str().into(), faab.into()],
                        )
                        .await?;
                    }
                    tx.execute(
                        "INSERT INTO league_formats(league, config) \
                         SELECT ?, config FROM league_formats WHERE league = ?",
                        &[next_id.as_str().into(), lid.as_str().into()],
                    )
                    .await?;
                    tx.execute(
                        "INSERT INTO season_rollovers(previous, next) VALUES(?, ?)",
                        &[lid.as_str().into(), next_id.as_str().into()],
                    )
                    .await?;
                    Self::audit_tx(
                        &tx,
                        &uid,
                        "season.rollover",
                        &json!({ "league": lid, "next": next_id, "year": year }),
                        Some(&lid),
                    )
                    .await?;
                    Self::notify_tx(&tx, &mems, &next_id, "season.created", &json!({ "year": year }))
                        .await?;
                    Ok(next_id)
                }
            })
            .await?;

        Ok(json!({ "ok": true, "nextLeague": next_id }))
    }

    // ------------------------------------------------------------------------
    // 5. FAAB Waivers
    // ------------------------------------------------------------------------

    pub async fn list_claims(&self, league_id: &str, user_id: &str) -> Result<Value, ApiErr> {
        let _ = self.require_member_db(league_id, user_id).await?;
        let rows = self
            .db
            .query_all(
                "SELECT id, player, bid, status, created, drop_player, priority \
                 FROM claims WHERE league_id = ? AND user_id = ? ORDER BY created DESC",
                &[league_id.into(), user_id.into()],
            )
            .await?;
        Ok(Value::Array(rows.iter().map(|r| r.to_json()).collect()))
    }

    pub async fn submit_claim(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let bid = parse_int_range(obj.get("bid"), 0, 10_000)?;
        let priority = parse_int_range(obj.get("priority").or(Some(&json!(0))), 0, 1000)?;
        let player = obj
            .get("player")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let drop_player = obj
            .get("drop_player")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let player = player.clone();
            let drop_player = drop_player.clone();
            let catalog = self.catalog.clone();
            async move {
                let _ = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::ensure_roster_mutable_tx(&tx, &lid).await?;
                Self::ensure_waiver_submissions_open_tx(&tx, &lid).await?;

                let balance = tx
                    .query_one(
                        "SELECT faab FROM members WHERE league_id = ? AND user_id = ?",
                        &[lid.as_str().into(), uid.as_str().into()],
                    )
                    .await?
                    .and_then(|r| r.get_opt_i64("faab"))
                    .unwrap_or(0);
                if !catalog.has(&player) || bid > balance {
                    return Err(ApiErr::bad_request(
                        "Use a supported player and a bid within your budget",
                    ));
                }
                if let Some(ref drop) = drop_player {
                    let owned = Self::roster_tx(&tx, &lid, &uid).await?;
                    if !owned.contains(drop) || !Self::can_drop_tx(&tx, &lid, drop).await? {
                        return Err(ApiErr::conflict(
                            "Contingent drop must be owned and benched in every open week",
                        ));
                    }
                }
                if tx
                    .query_one(
                        "SELECT 1 FROM ownership WHERE league_id = ? AND player = ?",
                        &[lid.as_str().into(), player.as_str().into()],
                    )
                    .await?
                    .is_some()
                {
                    return Err(ApiErr::conflict("Player already rostered"));
                }
                if tx
                    .query_one(
                        "SELECT 1 FROM claims WHERE league_id = ? AND user_id = ? AND player = ? AND status = 'PENDING'",
                        &[lid.as_str().into(), uid.as_str().into(), player.as_str().into()],
                    )
                    .await?
                    .is_some()
                {
                    return Err(ApiErr::conflict(
                        "A claim for this player is already pending",
                    ));
                }
                let claim_id = Uuid::new_v4().to_string();
                tx.execute(
                    "INSERT INTO claims(id, league_id, user_id, player, bid, status, created, drop_player, priority) \
                     VALUES(?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)",
                    &[
                        claim_id.as_str().into(),
                        lid.as_str().into(),
                        uid.as_str().into(),
                        player.as_str().into(),
                        bid.into(),
                        now_ms().into(),
                        drop_player.into(),
                        priority.into(),
                    ],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "waiver.submit",
                    &json!({ "league": lid, "player": player }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn edit_claim(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let claim_id = obj
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 80)
            .ok_or_else(|| ApiErr::bad_request("Invalid record ID"))?
            .to_string();
        let bid = parse_int_range(obj.get("bid"), 0, i64::MAX)
            .map_err(|_| ApiErr::bad_request("Bid must be within your remaining budget"))?;
        let drop_override = obj.get("drop_player").cloned();
        let priority_override = obj.get("priority").cloned();

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let claim_id = claim_id.clone();
            let drop_override = drop_override.clone();
            let priority_override = priority_override.clone();
            async move {
                let _ = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::ensure_waiver_submissions_open_tx(&tx, &lid).await?;
                let balance = tx
                    .query_one(
                        "SELECT faab FROM members WHERE league_id = ? AND user_id = ?",
                        &[lid.as_str().into(), uid.as_str().into()],
                    )
                    .await?
                    .and_then(|r| r.get_opt_i64("faab"))
                    .unwrap_or(0);
                if bid < 0 || bid > balance {
                    return Err(ApiErr::bad_request(
                        "Bid must be within your remaining budget",
                    ));
                }
                let prior = tx
                    .query_one(
                        "SELECT status, drop_player, priority FROM claims WHERE id = ? AND league_id = ? AND user_id = ?",
                        &[claim_id.as_str().into(), lid.as_str().into(), uid.as_str().into()],
                    )
                    .await?
                    .ok_or_else(|| ApiErr::conflict("Pending claim not found"))?;
                let status = ClaimStatus::from_str(prior.get_str("status")?)?;
                status.transition_with(ClaimEvent::Edit, Some("Pending claim not found"), None)?;

                let drop = match drop_override {
                    None => prior.get_opt_str("drop_player").map(str::to_string),
                    Some(Value::Null) => None,
                    Some(Value::String(s)) if s.is_empty() => None,
                    Some(Value::String(s)) => Some(s),
                    Some(_) => None,
                };
                let priority = match priority_override {
                    None => prior.get_opt_i64("priority").unwrap_or(0),
                    Some(ref v) => parse_int_range(Some(v), 0, 1000)
                        .map_err(|_| ApiErr::bad_request("Priority must be 0–1000"))?,
                };
                if let Some(ref d) = drop {
                    let owned = Self::roster_tx(&tx, &lid, &uid).await?;
                    if !owned.contains(d) {
                        return Err(ApiErr::conflict("Contingent drop must be owned"));
                    }
                    Self::ensure_movable_tx(&tx, &lid, std::slice::from_ref(d)).await?;
                }
                tx.execute(
                    "UPDATE claims SET bid = ?, created = ?, drop_player = ?, priority = ? WHERE id = ?",
                    &[
                        bid.into(),
                        now_ms().into(),
                        drop.into(),
                        priority.into(),
                        claim_id.as_str().into(),
                    ],
                )
                .await?;
                Self::audit_tx(&tx, &uid, "waiver.edit", &json!({ "league": lid }), Some(&lid))
                    .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn cancel_claim(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let claim_id = obj
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 80)
            .ok_or_else(|| ApiErr::bad_request("Invalid record ID"))?
            .to_string();

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let claim_id = claim_id.clone();
            async move {
                let _ = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::ensure_waiver_submissions_open_tx(&tx, &lid).await?;
                let row = tx
                    .query_one(
                        "SELECT id, status FROM claims WHERE id = ? AND league_id = ? AND user_id = ?",
                        &[claim_id.as_str().into(), lid.as_str().into(), uid.as_str().into()],
                    )
                    .await?
                    .ok_or_else(|| ApiErr::conflict("Pending claim not found"))?;
                let next_status = ClaimStatus::from_str(row.get_str("status")?)?.transition_with(
                    ClaimEvent::Cancel,
                    Some("Pending claim not found"),
                    None,
                )?;
                tx.execute(
                    "UPDATE claims SET status = ? WHERE id = ?",
                    &[next_status.as_str().into(), claim_id.as_str().into()],
                )
                .await?;
                Self::audit_tx(&tx, &uid, "waiver.cancel", &json!({ "league": lid }), Some(&lid))
                    .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn get_waiver_deadline(
        &self,
        league_id: &str,
        user_id: &str,
    ) -> Result<Value, ApiErr> {
        let _ = self.require_member_db(league_id, user_id).await?;
        let deadline = self
            .db
            .query_one(
                "SELECT deadline FROM waiver_runs WHERE league = ?",
                &[league_id.into()],
            )
            .await?
            .and_then(|r| r.get_opt_i64("deadline"));
        Ok(json!({ "deadline": deadline }))
    }

    pub async fn set_waiver_deadline(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let dl_str = obj
            .get("deadline")
            .and_then(Value::as_str)
            .ok_or_else(|| ApiErr::bad_request("Choose a future deadline"))?;
        let deadline = parse_rfc3339_ms(dl_str)
            .filter(|&ms| ms > now_ms())
            .ok_or_else(|| ApiErr::bad_request("Choose a future deadline"))?;

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                Self::ensure_roster_mutable_tx(&tx, &lid).await?;
                if tx
                    .query_one(
                        "SELECT 1 FROM waiver_runs WHERE league = ?",
                        &[lid.as_str().into()],
                    )
                    .await?
                    .is_some()
                {
                    return Err(ApiErr::conflict("Existing deadlines are immutable"));
                }
                tx.execute(
                    "INSERT INTO waiver_runs(league, deadline, request_id) VALUES(?, ?, ?)",
                    &[
                        lid.as_str().into(),
                        deadline.into(),
                        crate::logging::current_request_id().map_or(SqlParam::Null, SqlParam::Text),
                    ],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "waiver.deadline",
                    &json!({ "league": lid, "deadline": deadline }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    /// Settles pending FAAB waivers for `league_id`.
    /// When `is_manual` is true, refuses to process sealed bids before the scheduled deadline.
    pub async fn settle_waivers(&self, league_id: &str, is_manual: bool) -> Result<Value, ApiErr> {
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();

        let won = self
            .run_tx(Some(&lock_key), |tx| {
                let lid = lid.clone();
                async move {
                    let deadline = tx
                        .query_one(
                            "SELECT deadline FROM waiver_runs WHERE league = ?",
                            &[lid.as_str().into()],
                        )
                        .await?
                        .and_then(|r| r.get_opt_i64("deadline"));
                    if is_manual {
                        WaiverWindow::derive(deadline, now_ms()).ensure_resolvable()?;
                    }
                    Self::settle_waivers_tx(&tx, &lid).await
                }
            })
            .await?;

        Ok(json!({ "won": won }))
    }

    pub async fn settle_waivers_as_manager(
        &self,
        league_id: &str,
        user_id: &str,
    ) -> Result<Value, ApiErr> {
        let meta = self.require_member_db(league_id, user_id).await?;
        Self::require_manager(&meta, user_id)?;
        self.settle_waivers(league_id, true).await
    }

    async fn settle_waivers_tx(tx: &DbTx, league_id: &str) -> Result<usize, ApiErr> {
        let (_, limits) = Self::limits_for_tx(tx, league_id).await?;
        Self::ensure_roster_mutable_tx(tx, league_id).await?;

        let claim_rows = tx
            .query_all(
                "SELECT id, user_id, player, bid, priority, created, drop_player \
                 FROM claims WHERE league_id = ? AND status = 'PENDING' \
                 ORDER BY bid DESC, created ASC, id ASC",
                &[league_id.into()],
            )
            .await?;
        let pending: Vec<PendingClaim> = claim_rows
            .into_iter()
            .map(|r| {
                Ok(PendingClaim {
                    id: r.get_str("id")?.to_string(),
                    user_id: r.get_str("user_id")?.to_string(),
                    player: r.get_str("player")?.to_string(),
                    bid: r.get_i64("bid")?,
                    priority: r.get_opt_i64("priority").unwrap_or(0),
                    created: r.get_i64("created")?,
                    drop_player: r.get_opt_str("drop_player").map(str::to_string),
                })
            })
            .collect::<Result<Vec<_>, DbError>>()?;

        let own_rows = tx
            .query_all(
                "SELECT player, user_id FROM ownership WHERE league_id = ?",
                &[league_id.into()],
            )
            .await?;
        let mut before: HashMap<String, String> = HashMap::with_capacity(own_rows.len());
        for r in own_rows {
            before.insert(
                r.get_str("player")?.to_string(),
                r.get_str("user_id")?.to_string(),
            );
        }

        let mem_rows = tx
            .query_all(
                "SELECT user_id, faab FROM members WHERE league_id = ?",
                &[league_id.into()],
            )
            .await?;
        let mut budgets: HashMap<String, i64> = HashMap::with_capacity(mem_rows.len());
        for r in mem_rows {
            budgets.insert(r.get_str("user_id")?.to_string(), r.get_i64("faab")?);
        }

        let started_rows = tx
            .query_all(
                "SELECT x.player FROM lineups x \
                 JOIN league_locks w ON x.league = w.league AND x.week = w.week \
                 WHERE x.league = ? AND w.locks_at > ?",
                &[league_id.into(), now_ms().into()],
            )
            .await?;
        let locked_starters: HashSet<String> = started_rows
            .into_iter()
            .filter_map(|r| r.get_opt_str("player").map(str::to_string))
            .collect();

        let settled = resolve_waiver_claims(
            &pending,
            &before,
            &budgets,
            &locked_starters,
            limits.roster_size,
        );

        if settled.won_count > 0 {
            for (player, owner) in &before {
                if settled.ownership_after.get(player) != Some(owner) {
                    tx.execute(
                        "DELETE FROM ownership WHERE league_id = ? AND player = ?",
                        &[league_id.into(), player.as_str().into()],
                    )
                    .await?;
                }
            }
            for (player, owner) in &settled.ownership_after {
                if before.get(player) != Some(owner) {
                    tx.execute(
                        "INSERT INTO ownership(league_id, player, user_id) VALUES(?, ?, ?)",
                        &[
                            league_id.into(),
                            player.as_str().into(),
                            owner.as_str().into(),
                        ],
                    )
                    .await?;
                }
            }
            for (owner, spent) in &settled.spent_by_user {
                tx.execute(
                    "UPDATE members SET faab = faab - ? WHERE league_id = ? AND user_id = ?",
                    &[(*spent).into(), league_id.into(), owner.as_str().into()],
                )
                .await?;
            }
        }

        if !settled.results.is_empty() {
            let mut notices = Vec::with_capacity(settled.results.len());
            for r in &settled.results {
                tx.execute(
                    "UPDATE claims SET status = ? WHERE id = ?",
                    &[r.status.as_str().into(), r.claim.id.as_str().into()],
                )
                .await?;
                notices.push((
                    r.claim.user_id.clone(),
                    json!({
                        "player": r.claim.player,
                        "status": r.status.as_str(),
                        "bid": r.claim.bid,
                    }),
                ));
            }
            Self::notify_each_tx(tx, league_id, "waiver.result", &notices).await?;
        }

        tx.execute(
            "DELETE FROM waiver_runs WHERE league = ?",
            &[league_id.into()],
        )
        .await?;
        Self::audit_tx(
            tx,
            "league-worker",
            "waiver.resolve",
            &json!({ "league": league_id, "won": settled.won_count }),
            Some(league_id),
        )
        .await?;
        Ok(settled.won_count)
    }

    // ------------------------------------------------------------------------
    // 6. Workspace
    // ------------------------------------------------------------------------

    pub async fn workspace_view(
        &self,
        league_id: &str,
        user_id: &str,
        week: i64,
    ) -> Result<Value, ApiErr> {
        let meta = self.require_member_db(league_id, user_id).await?;
        if !(1..=18).contains(&week) {
            return Err(ApiErr::bad_request("Week must be 1–18"));
        }
        let now = now_ms();

        let lock = self
            .db
            .query_one(
                "SELECT locks_at FROM league_locks WHERE league = ? AND week = ?",
                &[league_id.into(), week.into()],
            )
            .await?
            .and_then(|r| r.get_opt_i64("locks_at"));

        let member_rows = self
            .db
            .query_all(
                "SELECT user_id, faab FROM members WHERE league_id = ? ORDER BY user_id",
                &[league_id.into()],
            )
            .await?;
        let own_rows = self
            .db
            .query_all(
                "SELECT user_id, player FROM ownership WHERE league_id = ? ORDER BY player",
                &[league_id.into()],
            )
            .await?;
        let mut by_owner: HashMap<String, Vec<String>> = HashMap::new();
        for r in own_rows {
            by_owner
                .entry(r.get_str("user_id")?.to_string())
                .or_default()
                .push(r.get_str("player")?.to_string());
        }
        let members: Vec<Value> = member_rows
            .iter()
            .enumerate()
            .map(|(i, m)| {
                let uid = m.get_opt_str("user_id").unwrap_or_default().to_string();
                let faab = m.get_opt_i64("faab").unwrap_or(0);
                let roster = by_owner.get(&uid).cloned().unwrap_or_default();
                json!({
                    "id": uid,
                    "label": format!("Team {}", i + 1),
                    "faab": faab,
                    "roster": roster,
                })
            })
            .collect();
        let my_roster = by_owner.get(user_id).cloned().unwrap_or_default();

        let week_lineups = self
            .db
            .query_all(
                "SELECT owner, player, slot FROM lineups WHERE league = ? AND week = ?",
                &[league_id.into(), week.into()],
            )
            .await?;
        let team_lineups: Vec<Value> = week_lineups
            .iter()
            .map(|r| {
                json!({
                    "owner": r.get_opt_str("owner"),
                    "player": r.get_opt_str("player"),
                    "slot": r.get_opt_str("slot"),
                })
            })
            .collect();
        let my_lineup: Vec<Value> = week_lineups
            .iter()
            .filter(|r| r.get_opt_str("owner") == Some(user_id))
            .map(|r| {
                json!({
                    "player": r.get_opt_str("player"),
                    "slot": r.get_opt_str("slot"),
                })
            })
            .collect();

        let blocked_rows = self
            .db
            .query_all(
                "SELECT blocked FROM blocked_members WHERE league = ? AND owner = ?",
                &[league_id.into(), user_id.into()],
            )
            .await?;
        let blocked: Vec<String> = blocked_rows
            .into_iter()
            .filter_map(|r| r.get_opt_str("blocked").map(str::to_string))
            .collect();

        let reserve_rows = self
            .db
            .query_all(
                "SELECT week, player, reason, actor, created \
                 FROM reserve_authorizations WHERE league = ? AND week = ?",
                &[league_id.into(), week.into()],
            )
            .await?;
        let reserve_auths: Vec<Value> = reserve_rows
            .into_iter()
            .map(|r| {
                json!({
                    "week": r.get_opt_i64("week"),
                    "player": r.get_opt_str("player"),
                    "reason": r.get_opt_str("reason"),
                    "actor": r.get_opt_str("actor"),
                    "created": r.get_opt_i64("created"),
                    "officialInjuryValidation": false,
                })
            })
            .collect();

        let trade_rows = self
            .db
            .query_all(
                "SELECT id, league, sender, recipient, give_players, take_players, status, expires, created \
                 FROM trades WHERE league = ? AND (sender = ? OR recipient = ?) \
                 ORDER BY created DESC LIMIT 100",
                &[league_id.into(), user_id.into(), user_id.into()],
            )
            .await?;
        let trades: Vec<Value> = trade_rows
            .into_iter()
            .map(|r| {
                let stored = TradeStatus::from_str(r.get_opt_str("status").unwrap_or("PENDING"))
                    .unwrap_or(TradeStatus::Pending);
                let expires = r.get_opt_i64("expires").unwrap_or(0);
                let eff = effective_trade_status(stored, expires, now);
                json!({
                    "id": r.get_opt_str("id"),
                    "league": r.get_opt_str("league"),
                    "sender": r.get_opt_str("sender"),
                    "recipient": r.get_opt_str("recipient"),
                    "give_players": r.get_opt_str("give_players").and_then(|s| serde_json::from_str::<Value>(s).ok()).unwrap_or_else(|| json!([])),
                    "take_players": r.get_opt_str("take_players").and_then(|s| serde_json::from_str::<Value>(s).ok()).unwrap_or_else(|| json!([])),
                    "status": eff.as_str(),
                    "expires": expires,
                    "created": r.get_opt_i64("created"),
                })
            })
            .collect();

        let activity_rows = self
            .db
            .query_all(
                "SELECT action, detail, created FROM audit WHERE league = ? ORDER BY id DESC LIMIT 30",
                &[league_id.into()],
            )
            .await?;
        let activity: Vec<Value> = activity_rows
            .into_iter()
            .map(|r| {
                let reason = r
                    .get_opt_str("detail")
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    .and_then(|v| v.get("reason").and_then(Value::as_str).map(str::to_string));
                json!({
                    "action": r.get_opt_str("action"),
                    "created": r.get_opt_i64("created"),
                    "reason": reason,
                })
            })
            .collect();

        // Movements (audit + won claims)
        let audit_mov_rows = self
            .db
            .query_all(
                "SELECT id, actor, action, detail, created FROM audit \
                 WHERE league = ? AND action IN ('roster.drop', 'roster.correction', 'trade.accept', 'draft.pick') \
                 ORDER BY id DESC LIMIT 200",
                &[league_id.into()],
            )
            .await?;
        let claim_mov_rows = self
            .db
            .query_all(
                "SELECT id, user_id, player, bid, drop_player, created FROM claims \
                 WHERE league_id = ? AND status = 'WON' ORDER BY created DESC LIMIT 200",
                &[league_id.into()],
            )
            .await?;

        let has_trade_accept = audit_mov_rows
            .iter()
            .any(|r| r.get_opt_str("action") == Some("trade.accept"));
        let mut accepted_trades: HashMap<String, (String, String, Value, Value)> = HashMap::new();
        if has_trade_accept {
            let trade_rows = self
                .db
                .query_all(
                    "SELECT id, sender, recipient, give_players, take_players FROM trades WHERE league = ?",
                    &[league_id.into()],
                )
                .await?;
            for tr in trade_rows {
                if let (Some(id), Some(sender), Some(recipient)) = (
                    tr.get_opt_str("id"),
                    tr.get_opt_str("sender"),
                    tr.get_opt_str("recipient"),
                ) {
                    let give = tr
                        .get_opt_str("give_players")
                        .and_then(|s| serde_json::from_str::<Value>(s).ok())
                        .unwrap_or_else(|| json!([]));
                    let take = tr
                        .get_opt_str("take_players")
                        .and_then(|s| serde_json::from_str::<Value>(s).ok())
                        .unwrap_or_else(|| json!([]));
                    accepted_trades.insert(
                        id.to_string(),
                        (sender.to_string(), recipient.to_string(), give, take),
                    );
                }
            }
        }

        // Old automatic picks did not record their owner; the draft still knows it.
        let picks = if audit_mov_rows.iter().any(|r| r.get_opt_str("actor") == Some("league-worker")) {
            let row = self.db.query_one("SELECT state FROM drafts WHERE league = ?", &[league_id.into()]).await?;
            row.and_then(|r| serde_json::from_str::<Value>(r.get_opt_str("state")?).ok())
                .and_then(|state| state["picks"].as_array().cloned())
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let mut movements: Vec<(i64, Value)> = Vec::new();
        for r in audit_mov_rows {
            let id = r.get_opt_i64("id").unwrap_or(0);
            let actor = r.get_opt_str("actor").unwrap_or_default();
            let action = r.get_opt_str("action").unwrap_or_default();
            let created = r.get_opt_i64("created").unwrap_or(0);
            let detail: Value = r
                .get_opt_str("detail")
                .and_then(|s| serde_json::from_str(s).ok())
                .unwrap_or_else(|| json!({}));
            let player = detail.get("player").and_then(Value::as_str).filter(|p| !p.is_empty());
            let by_worker = actor == "league-worker";
            let owner = match action {
                "draft.pick" if by_worker => {
                    person(&detail["owner"]).or_else(|| automatic_pick_owner(&picks, player?))
                }
                "draft.pick" | "roster.correction" => person(&detail["owner"]).or(Some(actor)),
                _ => Some(actor),
            };
            let mut m = Map::new();
            m.insert("id".into(), Value::String(format!("audit-{id}")));
            m.insert("type".into(), Value::String(action.to_string()));
            m.insert("owner".into(), json!(owner));
            m.insert(
                "player".into(),
                player
                    .map(|s| Value::String(s.to_string()))
                    .unwrap_or(Value::Null),
            );
            m.insert("created".into(), Value::Number(created.into()));
            if action == "draft.pick" {
                m.insert("automatic".into(), Value::Bool(by_worker || crate::js::truthy(&detail["automatic"])));
                if owner.is_none() {
                    m.insert("ownerLabel".into(), "Automatic pick".into());
                }
            }
            if action == "trade.accept" {
                if let Some(tid) = detail.get("id").and_then(Value::as_str) {
                    if let Some((sender, recipient, give, take)) = accepted_trades.get(tid) {
                        m.insert("sender".into(), Value::String(sender.clone()));
                        m.insert("recipient".into(), Value::String(recipient.clone()));
                        m.insert("give".into(), give.clone());
                        m.insert("take".into(), take.clone());
                    }
                }
            }
            movements.push((created, Value::Object(m)));
        }
        for r in claim_mov_rows {
            let created = r.get_opt_i64("created").unwrap_or(0);
            movements.push((
                created,
                json!({
                    "id": format!("claim-{}", r.get_opt_str("id").unwrap_or_default()),
                    "type": "waiver.award",
                    "owner": r.get_opt_str("user_id"),
                    "player": r.get_opt_str("player"),
                    "bid": r.get_opt_i64("bid"),
                    "dropPlayer": r.get_opt_str("drop_player"),
                    "created": created,
                }),
            ));
        }
        movements.sort_by(|a, b| b.0.cmp(&a.0));
        let movements_out: Vec<Value> = movements.into_iter().take(200).map(|(_, v)| v).collect();

        let format_cfg = parse_format_config(meta.format_config.as_deref());
        let settings: Value =
            serde_json::from_str(&meta.settings_raw).unwrap_or_else(|_| json!({ "teams": 12 }));
        let max_teams = settings.get("teams").and_then(Value::as_u64).unwrap_or(12) as u32;
        let limits = LeagueLimits::compute(max_teams, &format_cfg, true);

        let mut root = Map::new();
        root.insert("movements".into(), Value::Array(movements_out));
        root.insert("week".into(), Value::Number(week.into()));
        root.insert("limits".into(), json!(limits));
        root.insert("members".into(), Value::Array(members));
        root.insert("roster".into(), json!(my_roster));
        root.insert(
            "lock".into(),
            lock.map(|v| Value::Number(v.into())).unwrap_or(Value::Null),
        );
        if let Some(fmt_map) = format_payload(&format_cfg).as_object() {
            for (k, v) in fmt_map {
                root.insert(k.clone(), v.clone());
            }
        }
        root.insert("teamLineups".into(), Value::Array(team_lineups));
        root.insert("lineup".into(), Value::Array(my_lineup));
        root.insert("blocked".into(), json!(blocked));
        root.insert("reserveAuthorizations".into(), Value::Array(reserve_auths));
        root.insert("trades".into(), Value::Array(trades));
        root.insert("activity".into(), Value::Array(activity));
        root.insert("catalog".into(), json!(self.catalog.all()));

        Ok(Value::Object(root))
    }

    pub async fn set_week_lock(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let week = parse_week(obj.get("week"))?;
        let locks_at_str = obj
            .get("locksAt")
            .and_then(Value::as_str)
            .ok_or_else(|| ApiErr::bad_request("Choose a future lock time with a timezone"))?;
        let time = parse_rfc3339_ms(locks_at_str)
            .filter(|&ms| ms > now_ms())
            .ok_or_else(|| ApiErr::bad_request("Choose a future lock time with a timezone"))?;

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                Self::ensure_roster_mutable_tx(&tx, &lid).await?;
                if tx
                    .query_one(
                        "SELECT 1 FROM league_weeks WHERE league = ? AND week = ?",
                        &[lid.as_str().into(), week.into()],
                    )
                    .await?
                    .is_some()
                {
                    return Err(ApiErr::conflict("Existing lock times are immutable"));
                }
                let shared = tx
                    .query_one(
                        "SELECT n.locks_at FROM nfl_weeks n JOIN seasons s ON s.year = n.season \
                         WHERE s.league = ? AND n.week = ? AND n.locks_at > s.created",
                        &[lid.as_str().into(), week.into()],
                    )
                    .await?
                    .and_then(|r| r.get_opt_i64("locks_at"));
                if shared.is_some_and(|ts| ts <= now_ms()) {
                    return Err(ApiErr::conflict_code(
                        "CONFLICT_LOCKED",
                        "This NFL week has already started",
                    ));
                }
                tx.execute(
                    "INSERT INTO league_weeks(league, week, locks_at) VALUES(?, ?, ?)",
                    &[lid.as_str().into(), week.into(), time.into()],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "lineup.lock-set",
                    &json!({ "league": lid, "week": week, "time": time }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn save_lineup(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let week = parse_week(obj.get("week"))?;
        let lineup_arr = obj
            .get("lineup")
            .and_then(Value::as_array)
            .ok_or_else(|| ApiErr::bad_request("Invalid lineup"))?;
        let mut entries: Vec<(String, String)> = Vec::with_capacity(lineup_arr.len());
        for item in lineup_arr {
            let player = item
                .get("player")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ApiErr::bad_request(
                        "Lineup contains an unowned player, duplicate or ineligible slot",
                    )
                })?
                .to_string();
            let slot = item
                .get("slot")
                .and_then(Value::as_str)
                .ok_or_else(|| {
                    ApiErr::bad_request(
                        "Lineup contains an unowned player, duplicate or ineligible slot",
                    )
                })?
                .to_string();
            entries.push((player, slot));
        }
        let expected = obj.get("expected").cloned();

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let entries = entries.clone();
            let expected = expected.clone();
            let catalog = self.catalog.clone();
            async move {
                let _ = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::ensure_roster_mutable_tx(&tx, &lid).await?;
                Self::ensure_week_unlocked_tx(&tx, &lid, week).await?;

                let existing_rows = tx
                    .query_all(
                        "SELECT player, slot FROM lineups WHERE league = ? AND owner = ? AND week = ? ORDER BY player",
                        &[lid.as_str().into(), uid.as_str().into(), week.into()],
                    )
                    .await?;
                let existing_json: Value = Value::Array(
                    existing_rows
                        .into_iter()
                        .map(|r| {
                            json!({
                                "player": r.get_opt_str("player"),
                                "slot": r.get_opt_str("slot"),
                            })
                        })
                        .collect(),
                );
                if let Some(ref exp) = expected {
                    if *exp != existing_json {
                        return Err(ApiErr::conflict(
                            "Lineup changed in another session. Refresh before saving",
                        ));
                    }
                }

                let (cfg, _) = Self::limits_for_tx(&tx, &lid).await?;
                let allowed_slots: HashSet<String> = starting_slots(&cfg).into_iter().collect();
                if entries.len() > allowed_slots.len() {
                    return Err(ApiErr::bad_request("Invalid lineup"));
                }
                let owned: HashSet<String> =
                    Self::roster_tx(&tx, &lid, &uid).await?.into_iter().collect();
                let mut seen_players = HashSet::with_capacity(entries.len());
                let mut seen_slots = HashSet::with_capacity(entries.len());

                for (player, slot) in &entries {
                    let pos = catalog.position(player).unwrap_or_default();
                    if !owned.contains(player)
                        || !allowed_slots.contains(slot)
                        || !slot_matches(&pos, slot)
                        || !seen_players.insert(player.as_str())
                        || !seen_slots.insert(slot.as_str())
                    {
                        return Err(ApiErr::bad_request(
                            "Lineup contains an unowned player, duplicate or ineligible slot",
                        ));
                    }
                    if slot.starts_with("IR")
                        && tx
                            .query_one(
                                "SELECT 1 FROM reserve_authorizations WHERE league = ? AND week = ? AND player = ?",
                                &[lid.as_str().into(), week.into(), player.as_str().into()],
                            )
                            .await?
                            .is_none()
                    {
                        return Err(ApiErr::bad_request(
                            "IR requires week-specific manager authorization, not official injury validation",
                        ));
                    }
                }

                tx.execute(
                    "DELETE FROM lineups WHERE league = ? AND owner = ? AND week = ?",
                    &[lid.as_str().into(), uid.as_str().into(), week.into()],
                )
                .await?;
                for (player, slot) in &entries {
                    tx.execute(
                        "INSERT INTO lineups(league, owner, week, player, slot) VALUES(?, ?, ?, ?, ?)",
                        &[
                            lid.as_str().into(),
                            uid.as_str().into(),
                            week.into(),
                            player.as_str().into(),
                            slot.as_str().into(),
                        ],
                    )
                    .await?;
                }
                Self::audit_tx(
                    &tx,
                    &uid,
                    "lineup.save",
                    &json!({ "league": lid, "week": week }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn drop_player(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let player = obj
            .get("player")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let player = player.clone();
            async move {
                let _ = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::ensure_roster_mutable_tx(&tx, &lid).await?;
                let owned = Self::roster_tx(&tx, &lid, &uid).await?;
                if !owned.contains(&player) {
                    return Err(ApiErr::conflict("Player is not on your roster"));
                }
                Self::ensure_movable_tx(&tx, &lid, std::slice::from_ref(&player)).await?;
                tx.execute(
                    "DELETE FROM ownership WHERE league_id = ? AND user_id = ? AND player = ?",
                    &[
                        lid.as_str().into(),
                        uid.as_str().into(),
                        player.as_str().into(),
                    ],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "roster.drop",
                    &json!({ "league": lid, "player": player }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn roster_adjust(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let reason = parse_text(obj.get("reason"), 500)?;
        if reason.len() < 10 {
            return Err(ApiErr::bad_request(
                "Explain the correction in at least 10 characters",
            ));
        }
        let player = obj
            .get("player")
            .and_then(Value::as_str)
            .filter(|p| self.catalog.has(p))
            .ok_or_else(|| ApiErr::bad_request("Unsupported player"))?
            .to_string();
        let owner = obj
            .get("owner")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let player = player.clone();
            let owner = owner.clone();
            let reason = reason.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                Self::ensure_roster_mutable_tx(&tx, &lid).await?;
                if let Some(ref dest) = owner {
                    let mems = Self::members_tx(&tx, &lid).await?;
                    if !mems.contains(dest) {
                        return Err(ApiErr::bad_request("Choose a league member"));
                    }
                }
                let prior = tx
                    .query_one(
                        "SELECT user_id FROM ownership WHERE league_id = ? AND player = ?",
                        &[lid.as_str().into(), player.as_str().into()],
                    )
                    .await?
                    .and_then(|r| r.get_opt_str("user_id").map(str::to_string));
                let (_, limits) = Self::limits_for_tx(&tx, &lid).await?;
                if let Some(ref dest) = owner {
                    if prior.as_deref() != Some(dest.as_str())
                        && Self::roster_tx(&tx, &lid, dest).await?.len() >= limits.roster_size
                    {
                        return Err(ApiErr::conflict("Destination roster is full"));
                    }
                }
                if !Self::can_drop_tx(&tx, &lid, &player).await? {
                    return Err(ApiErr::conflict(
                        "Bench the player in all open weeks before correcting ownership",
                    ));
                }
                tx.execute(
                    "DELETE FROM ownership WHERE league_id = ? AND player = ?",
                    &[lid.as_str().into(), player.as_str().into()],
                )
                .await?;
                if let Some(ref dest) = owner {
                    tx.execute(
                        "INSERT INTO ownership(league_id, player, user_id) VALUES(?, ?, ?)",
                        &[
                            lid.as_str().into(),
                            player.as_str().into(),
                            dest.as_str().into(),
                        ],
                    )
                    .await?;
                }
                Self::audit_tx(
                    &tx,
                    &uid,
                    "roster.correction",
                    &json!({ "league": lid, "player": player, "owner": owner, "reason": reason }),
                    Some(&lid),
                )
                .await?;
                let mut recipients: Vec<String> = Vec::new();
                if let Some(p) = prior {
                    recipients.push(p);
                }
                if let Some(d) = owner {
                    if !recipients.contains(&d) {
                        recipients.push(d);
                    }
                }
                Self::notify_tx(
                    &tx,
                    &recipients,
                    &lid,
                    "roster.corrected",
                    &json!({ "player": player, "reason": reason }),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn propose_trade(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let recipient = obj
            .get("recipient")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 80 && *s != user_id)
            .ok_or_else(|| ApiErr::bad_request("Choose another league member"))?
            .to_string();
        let give_raw = obj.get("give").cloned();
        let take_raw = obj.get("take").cloned();

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let recipient = recipient.clone();
            let give_raw = give_raw.clone();
            let take_raw = take_raw.clone();
            let catalog = self.catalog.clone();
            async move {
                let _ = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::ensure_roster_mutable_tx(&tx, &lid).await?;
                if tx
                    .query_one(
                        "SELECT 1 FROM members WHERE league_id = ? AND user_id = ?",
                        &[lid.as_str().into(), recipient.as_str().into()],
                    )
                    .await?
                    .is_none()
                {
                    return Err(ApiErr::bad_request("Choose another league member"));
                }
                let (_, limits) = Self::limits_for_tx(&tx, &lid).await?;
                let give = parse_player_list(give_raw.as_ref(), limits.roster_size, &catalog)?;
                let take = parse_player_list(take_raw.as_ref(), limits.roster_size, &catalog)?;
                let mine = Self::roster_tx(&tx, &lid, &uid).await?;
                let theirs = Self::roster_tx(&tx, &lid, &recipient).await?;
                if give.iter().any(|p| !mine.contains(p)) || take.iter().any(|p| !theirs.contains(p))
                {
                    return Err(ApiErr::conflict("Trade ownership changed"));
                }
                let mut involved = give.clone();
                involved.extend(take.iter().cloned());
                Self::ensure_movable_tx(&tx, &lid, &involved).await?;

                let now = now_ms();
                let open_count = tx
                    .query_one(
                        "SELECT count(*) AS n FROM trades WHERE league = ? AND sender = ? AND status = 'PENDING' AND expires > ?",
                        &[lid.as_str().into(), uid.as_str().into(), now.into()],
                    )
                    .await?
                    .and_then(|r| r.get_opt_i64("n"))
                    .unwrap_or(0);
                if open_count >= 20 {
                    return Err(ApiErr::conflict("Resolve existing offers first"));
                }
                let trade_id = Uuid::new_v4().to_string();
                let give_json = serde_json::to_string(&give).unwrap();
                let take_json = serde_json::to_string(&take).unwrap();
                tx.execute(
                    "INSERT INTO trades(id, league, sender, recipient, give_players, take_players, status, expires, created) \
                     VALUES(?, ?, ?, ?, ?, ?, 'PENDING', ?, ?)",
                    &[
                        trade_id.as_str().into(),
                        lid.as_str().into(),
                        uid.as_str().into(),
                        recipient.as_str().into(),
                        give_json.as_str().into(),
                        take_json.as_str().into(),
                        (now + 48 * 3_600_000).into(),
                        now.into(),
                    ],
                )
                .await?;
                Self::audit_tx(&tx, &uid, "trade.offer", &json!({ "league": lid }), Some(&lid))
                    .await?;
                Self::notify_tx(&tx, &[recipient], &lid, "trade.offer", &json!({})).await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn act_on_trade(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let trade_id = obj
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty() && s.len() <= 80)
            .ok_or_else(|| ApiErr::bad_request("Invalid record ID"))?
            .to_string();
        let action = obj
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let trade_id = trade_id.clone();
            let action = action.clone();
            async move {
                let _ = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::ensure_roster_mutable_tx(&tx, &lid).await?;
                let trade = tx
                    .query_one(
                        "SELECT id, sender, recipient, give_players, take_players, status, expires \
                         FROM trades WHERE id = ? AND league = ?",
                        &[trade_id.as_str().into(), lid.as_str().into()],
                    )
                    .await?
                    .ok_or_else(|| ApiErr::conflict("Offer is no longer pending"))?;
                let stored = TradeStatus::from_str(trade.get_str("status")?)?;
                let expires = trade.get_i64("expires")?;
                let eff = effective_trade_status(stored, expires, now_ms());
                if eff != TradeStatus::Pending {
                    return Err(ApiErr::conflict("Offer is no longer pending"));
                }
                let sender = trade.get_str("sender")?.to_string();
                let recipient = trade.get_str("recipient")?.to_string();
                let ev = match action.as_str() {
                    "cancel" => {
                        if sender != uid {
                            return Err(ApiErr::forbidden("Only the sender can cancel"));
                        }
                        TradeEvent::Cancel
                    }
                    "accept" => {
                        if recipient != uid {
                            return Err(ApiErr::forbidden("Only the recipient can respond"));
                        }
                        TradeEvent::Accept
                    }
                    "reject" => {
                        if recipient != uid {
                            return Err(ApiErr::forbidden("Only the recipient can respond"));
                        }
                        TradeEvent::Reject
                    }
                    _ => return Err(ApiErr::bad_request("Choose accept, reject or cancel")),
                };

                if ev == TradeEvent::Accept {
                    let (_, limits) = Self::limits_for_tx(&tx, &lid).await?;
                    let give: Vec<String> = serde_json::from_str(trade.get_str("give_players")?)
                        .map_err(|_| ApiErr::internal("Invalid stored trade players"))?;
                    let take: Vec<String> = serde_json::from_str(trade.get_str("take_players")?)
                        .map_err(|_| ApiErr::internal("Invalid stored trade players"))?;
                    let sender_roster = Self::roster_tx(&tx, &lid, &sender).await?;
                    let recipient_roster = Self::roster_tx(&tx, &lid, &recipient).await?;
                    validate_trade_rosters(
                        &sender_roster,
                        &recipient_roster,
                        &give,
                        &take,
                        limits.roster_size,
                    )?;
                    let mut involved = give.clone();
                    involved.extend(take.iter().cloned());
                    Self::ensure_movable_tx(&tx, &lid, &involved).await?;
                    for p in &give {
                        tx.execute(
                            "UPDATE ownership SET user_id = ? WHERE league_id = ? AND player = ?",
                            &[
                                recipient.as_str().into(),
                                lid.as_str().into(),
                                p.as_str().into(),
                            ],
                        )
                        .await?;
                    }
                    for p in &take {
                        tx.execute(
                            "UPDATE ownership SET user_id = ? WHERE league_id = ? AND player = ?",
                            &[
                                sender.as_str().into(),
                                lid.as_str().into(),
                                p.as_str().into(),
                            ],
                        )
                        .await?;
                    }
                }

                let next_status = TradeStatus::Pending.transition(ev)?;
                tx.execute(
                    "UPDATE trades SET status = ? WHERE id = ?",
                    &[next_status.as_str().into(), trade_id.as_str().into()],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    &format!("trade.{action}"),
                    &json!({ "league": lid, "id": trade_id }),
                    Some(&lid),
                )
                .await?;
                let other = if sender == uid { recipient } else { sender };
                Self::notify_tx(
                    &tx,
                    &[other],
                    &lid,
                    &format!("trade.{action}"),
                    &json!({ "id": trade_id }),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn list_messages(
        &self,
        league_id: &str,
        user_id: &str,
        before: Option<i64>,
    ) -> Result<Value, ApiErr> {
        let _ = self.require_member_db(league_id, user_id).await?;
        let cursor = before.unwrap_or(i64::MAX);
        if cursor < 1 {
            return Err(ApiErr::bad_request("Invalid message cursor"));
        }
        let rows = self
            .db
            .query_all(
                "SELECT id, author, body, created, deleted \
                 FROM league_messages m \
                 WHERE m.league = ? AND m.id < ? \
                   AND NOT EXISTS(SELECT 1 FROM blocked_members b WHERE b.league = ? AND b.owner = ? AND b.blocked = m.author) \
                 ORDER BY m.id DESC LIMIT 50",
                &[league_id.into(), cursor.into(), league_id.into(), user_id.into()],
            )
            .await?;
        let mut out: Vec<Value> = rows
            .into_iter()
            .rev()
            .map(|r| {
                let author = r.get_opt_str("author").unwrap_or_default();
                let deleted = r.get_opt_i64("deleted").unwrap_or(0);
                let lifecycle = if deleted != 0 {
                    MessageLifecycle::Removed
                } else {
                    MessageLifecycle::Visible {
                        body: r.get_opt_str("body").unwrap_or_default().to_string(),
                    }
                };
                json!({
                    "id": r.get_opt_i64("id"),
                    "author": author,
                    "body": lifecycle.display_body(),
                    "created": r.get_opt_i64("created"),
                    "deleted": deleted,
                    "mine": author == user_id,
                })
            })
            .collect();
        // Ensure ascending by id
        out.sort_by_key(|v| v.get("id").and_then(Value::as_i64).unwrap_or(0));
        Ok(Value::Array(out))
    }

    pub async fn post_message(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let raw = obj.get("text").and_then(Value::as_str).unwrap_or("");
        let text = raw.trim();
        if text.is_empty() || text.len() > 2000 || has_forbidden_control_chars(text) {
            return Err(ApiErr::bad_request(
                "Message must contain 1–2000 plain-text characters",
            ));
        }

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();
        let text_owned = text.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let text_owned = text_owned.clone();
            async move {
                let _ = Self::require_member_tx(&tx, &lid, &uid).await?;
                let now = now_ms();
                if tx
                    .query_one(
                        "SELECT 1 FROM league_messages WHERE author = ? AND created > ?",
                        &[uid.as_str().into(), (now - 3_000).into()],
                    )
                    .await?
                    .is_some()
                {
                    return Err(ApiErr::rate_limited("Wait three seconds between messages"));
                }
                tx.execute(
                    "INSERT INTO league_messages(league, author, body, created) VALUES(?, ?, ?, ?)",
                    &[
                        lid.as_str().into(),
                        uid.as_str().into(),
                        text_owned.as_str().into(),
                        now.into(),
                    ],
                )
                .await?;
                let recipients_rows = tx
                    .query_all(
                        "SELECT user_id FROM members \
                         WHERE league_id = ? AND user_id <> ? \
                           AND user_id NOT IN (SELECT owner FROM blocked_members WHERE league = ? AND blocked = ?)",
                        &[
                            lid.as_str().into(),
                            uid.as_str().into(),
                            lid.as_str().into(),
                            uid.as_str().into(),
                        ],
                    )
                    .await?;
                let recipients: Vec<String> = recipients_rows
                    .into_iter()
                    .filter_map(|r| r.get_opt_str("user_id").map(str::to_string))
                    .collect();
                Self::notify_tx(&tx, &recipients, &lid, "message.new", &json!({})).await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn delete_message(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let msg_id = parse_int_range(obj.get("id"), 1, i64::MAX)
            .map_err(|_| ApiErr::bad_request("Invalid message ID"))?;
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                let msg = tx
                    .query_one(
                        "SELECT id, author, body, deleted FROM league_messages WHERE id = ? AND league = ?",
                        &[msg_id.into(), lid.as_str().into()],
                    )
                    .await?
                    .ok_or_else(|| ApiErr::not_found("Message not found"))?;
                let author = msg.get_str("author")?;
                if author != uid && meta.owner_id != uid {
                    return Err(ApiErr::forbidden(
                        "Only the author or league manager can remove a message",
                    ));
                }
                let deleted = msg.get_opt_i64("deleted").unwrap_or(0);
                if deleted == 0 {
                    let lifecycle = MessageLifecycle::Visible {
                        body: msg.get_opt_str("body").unwrap_or_default().to_string(),
                    };
                    let _ = lifecycle.transition(MessageEvent::Remove)?;
                }
                tx.execute(
                    "UPDATE league_messages SET deleted = 1, body = '' WHERE id = ?",
                    &[msg_id.into()],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "message.remove",
                    &json!({ "league": lid, "id": msg_id }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn list_player_comments(
        &self,
        league_id: &str,
        user_id: &str,
        player: &str,
    ) -> Result<Value, ApiErr> {
        let _ = self.require_member_db(league_id, user_id).await?;
        if !self.catalog.has(player) {
            return Err(ApiErr::bad_request("Choose a supported player"));
        }
        let rows = self
            .db
            .query_all(
                "SELECT author, body, created FROM player_comments \
                 WHERE league = ? AND player = ? ORDER BY id DESC LIMIT 50",
                &[league_id.into(), player.into()],
            )
            .await?;
        let out: Vec<Value> = rows
            .into_iter()
            .map(|r| {
                let author = r.get_opt_str("author").unwrap_or_default();
                json!({
                    "author": if author == user_id { "You" } else { "League member" },
                    "body": r.get_opt_str("body"),
                    "created": r.get_opt_i64("created"),
                })
            })
            .collect();
        Ok(Value::Array(out))
    }

    pub async fn post_player_comment(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let _ = self.require_member_db(league_id, user_id).await?;
        let obj = expect_object(payload)?;
        let player = obj
            .get("player")
            .and_then(Value::as_str)
            .filter(|p| self.catalog.has(p))
            .ok_or_else(|| ApiErr::bad_request("Choose a supported player"))?;
        let text = obj
            .get("body")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 1000)
            .ok_or_else(|| ApiErr::bad_request("Use 1-1000 characters"))?;
        self.db
            .execute(
                "INSERT INTO player_comments(league, player, author, body, created) VALUES(?, ?, ?, ?, ?)",
                &[
                    league_id.into(),
                    player.into(),
                    user_id.into(),
                    text.into(),
                    now_ms().into(),
                ],
            )
            .await?;
        Ok(json!({ "ok": true }))
    }

    pub async fn report_message(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let msg_id = parse_int_range(obj.get("message"), 1, i64::MAX)?;
        let reason = parse_text(obj.get("reason"), 500)?;
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let reason = reason.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                if tx
                    .query_one(
                        "SELECT 1 FROM league_messages WHERE id = ? AND league = ?",
                        &[msg_id.into(), lid.as_str().into()],
                    )
                    .await?
                    .is_none()
                {
                    return Err(ApiErr::not_found("Message not found"));
                }
                tx.execute(
                    "INSERT INTO message_reports(league, message, reporter, reason) \
                     VALUES(?, ?, ?, ?) ON CONFLICT(message, reporter) DO NOTHING",
                    &[
                        lid.as_str().into(),
                        msg_id.into(),
                        uid.as_str().into(),
                        reason.as_str().into(),
                    ],
                )
                .await?;
                Self::notify_tx(
                    &tx,
                    &[meta.owner_id],
                    &lid,
                    "moderation.report",
                    &json!({ "message": msg_id }),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn list_reports(&self, league_id: &str, user_id: &str) -> Result<Value, ApiErr> {
        let meta = self.require_member_db(league_id, user_id).await?;
        Self::require_manager(&meta, user_id)?;
        let rows = self
            .db
            .query_all(
                "SELECT r.id, r.league, r.message, r.reporter, r.reason, r.status, m.body \
                 FROM message_reports r JOIN league_messages m ON m.id = r.message \
                 WHERE r.league = ? ORDER BY r.id DESC LIMIT 100",
                &[league_id.into()],
            )
            .await?;
        Ok(Value::Array(rows.iter().map(|r| r.to_json()).collect()))
    }

    pub async fn resolve_report(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let report_id = parse_int_range(obj.get("id"), 1, i64::MAX)?;
        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            async move {
                let meta = Self::require_member_tx(&tx, &lid, &uid).await?;
                Self::require_manager(&meta, &uid)?;
                let row = tx
                    .query_one(
                        "SELECT id, status FROM message_reports WHERE id = ? AND league = ?",
                        &[report_id.into(), lid.as_str().into()],
                    )
                    .await?
                    .ok_or_else(|| ApiErr::not_found("Report not found"))?;
                let cur = ReportStatus::from_str(row.get_opt_str("status").unwrap_or("OPEN"))?;
                let next = cur.transition_with(
                    ReportEvent::Resolve,
                    Some("Report is already resolved"),
                    None,
                )?;
                tx.execute(
                    "UPDATE message_reports SET status = ? WHERE id = ?",
                    &[next.as_str().into(), report_id.into()],
                )
                .await?;
                Self::audit_tx(
                    &tx,
                    &uid,
                    "report.resolve",
                    &json!({ "league": lid, "id": report_id }),
                    Some(&lid),
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn block_member(
        &self,
        league_id: &str,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let member = obj
            .get("member")
            .and_then(Value::as_str)
            .filter(|m| !m.is_empty() && *m != user_id)
            .ok_or_else(|| ApiErr::bad_request("Choose another member and block state"))?
            .to_string();
        let blocked = obj
            .get("blocked")
            .and_then(Value::as_bool)
            .ok_or_else(|| ApiErr::bad_request("Choose another member and block state"))?;

        let lock_key = format!("league:{league_id}");
        let lid = league_id.to_string();
        let uid = user_id.to_string();

        self.run_tx(Some(&lock_key), |tx| {
            let lid = lid.clone();
            let uid = uid.clone();
            let member = member.clone();
            async move {
                let _ = Self::require_member_tx(&tx, &lid, &uid).await?;
                let mems = Self::members_tx(&tx, &lid).await?;
                if !mems.contains(&member) {
                    return Err(ApiErr::bad_request("Choose another member and block state"));
                }
                if blocked {
                    tx.execute(
                        "INSERT INTO blocked_members(league, owner, blocked) VALUES(?, ?, ?) \
                         ON CONFLICT(league, owner, blocked) DO NOTHING",
                        &[lid.as_str().into(), uid.as_str().into(), member.as_str().into()],
                    )
                    .await?;
                } else {
                    tx.execute(
                        "DELETE FROM blocked_members WHERE league = ? AND owner = ? AND blocked = ?",
                        &[lid.as_str().into(), uid.as_str().into(), member.as_str().into()],
                    )
                    .await?;
                }
                Ok(())
            }
        })
        .await?;

        Ok(json!({ "ok": true }))
    }

    pub async fn get_watchlist(&self, user_id: &str) -> Result<Value, ApiErr> {
        let rows = self
            .db
            .query_all(
                "SELECT player FROM watchlists WHERE owner = ? ORDER BY player",
                &[user_id.into()],
            )
            .await?;
        let out: Vec<String> = rows
            .into_iter()
            .filter_map(|r| r.get_opt_str("player").map(str::to_string))
            .collect();
        Ok(json!(out))
    }

    pub async fn set_watchlist(&self, user_id: &str, payload: &Value) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let player = obj
            .get("player")
            .and_then(Value::as_str)
            .filter(|p| self.catalog.has(p))
            .ok_or_else(|| ApiErr::bad_request("Choose a player and saved state"))?;
        let saved = obj
            .get("saved")
            .and_then(Value::as_bool)
            .ok_or_else(|| ApiErr::bad_request("Choose a player and saved state"))?;
        if saved {
            self.db
                .execute(
                    "INSERT INTO watchlists(owner, player) VALUES(?, ?) ON CONFLICT(owner, player) DO NOTHING",
                    &[user_id.into(), player.into()],
                )
                .await?;
        } else {
            self.db
                .execute(
                    "DELETE FROM watchlists WHERE owner = ? AND player = ?",
                    &[user_id.into(), player.into()],
                )
                .await?;
        }
        Ok(json!({ "ok": true }))
    }

    pub async fn get_notifications(&self, user_id: &str) -> Result<Value, ApiErr> {
        let pref = self
            .db
            .query_one(
                "SELECT enabled FROM notification_preferences WHERE owner = ?",
                &[user_id.into()],
            )
            .await?
            .and_then(|r| r.get_opt_i64("enabled"))
            .unwrap_or(1);
        let rows = self
            .db
            .query_all(
                "SELECT id, owner, league, kind, detail, created, seen \
                 FROM notifications WHERE owner = ? ORDER BY id DESC LIMIT 100",
                &[user_id.into()],
            )
            .await?;
        let items: Vec<Value> = rows
            .into_iter()
            .map(|r| {
                let detail: Value = r
                    .get_opt_str("detail")
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or_else(|| json!({}));
                json!({
                    "id": r.get_opt_i64("id"),
                    "owner": r.get_opt_str("owner"),
                    "league": r.get_opt_str("league"),
                    "kind": r.get_opt_str("kind"),
                    "detail": detail,
                    "created": r.get_opt_i64("created"),
                    "seen": r.get_opt_i64("seen").unwrap_or(0),
                })
            })
            .collect();
        Ok(json!({ "enabled": pref != 0, "items": items }))
    }

    pub async fn update_notifications(
        &self,
        user_id: &str,
        payload: &Value,
    ) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        if let Some(enabled) = obj.get("enabled").and_then(Value::as_bool) {
            self.db
                .execute(
                    "INSERT INTO notification_preferences(owner, enabled) VALUES(?, ?) \
                     ON CONFLICT(owner) DO UPDATE SET enabled = excluded.enabled",
                    &[user_id.into(), (if enabled { 1i64 } else { 0i64 }).into()],
                )
                .await?;
        }
        if obj.get("seen").and_then(Value::as_bool) == Some(true) {
            self.db
                .execute(
                    "UPDATE notifications SET seen = 1 WHERE owner = ?",
                    &[user_id.into()],
                )
                .await?;
        }
        Ok(json!({ "ok": true }))
    }

    pub async fn get_board_notes(&self, user_id: &str) -> Result<Value, ApiErr> {
        let rows = self
            .db
            .query_all(
                "SELECT player, tier, note FROM board_notes WHERE owner = ?",
                &[user_id.into()],
            )
            .await?;
        Ok(Value::Array(rows.iter().map(|r| r.to_json()).collect()))
    }

    pub async fn save_board_note(&self, user_id: &str, payload: &Value) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let player = obj
            .get("player")
            .and_then(Value::as_str)
            .filter(|p| self.catalog.has(p))
            .ok_or_else(|| ApiErr::bad_request("Unsupported player"))?;
        let tier = parse_int_range(obj.get("tier"), 1, 20)?;
        let note = obj
            .get("note")
            .and_then(Value::as_str)
            .filter(|s| s.len() <= 2000)
            .ok_or_else(|| ApiErr::bad_request("Note must contain at most 2000 characters"))?;
        self.db
            .execute(
                "INSERT INTO board_notes(owner, player, tier, note) VALUES(?, ?, ?, ?) \
                 ON CONFLICT(owner, player) DO UPDATE SET tier = excluded.tier, note = excluded.note",
                &[user_id.into(), player.into(), tier.into(), note.into()],
            )
            .await?;
        Ok(json!({ "ok": true }))
    }

    // ------------------------------------------------------------------------
    // 7. Player Catalog & Shared NFL Data
    // ------------------------------------------------------------------------

    pub async fn get_catalog(&self) -> Result<Value, ApiErr> {
        let players = self
            .db
            .query_all(
                "SELECT c.id, c.name, c.position, c.team, \
                        i.sleeper AS sleeperId, i.gsis AS gsisId, i.espn AS espnId, \
                        i.status, i.injury, i.as_of AS rosterAsOf \
                 FROM player_catalog c \
                 LEFT JOIN player_identity i ON i.player = c.id \
                 ORDER BY c.name",
                &[],
            )
            .await?;
        let sources = self
            .db
            .query_all(
                "SELECT * FROM catalog_versions ORDER BY id DESC LIMIT 30",
                &[],
            )
            .await?;
        Ok(json!({
            "players": players.iter().map(|r| r.to_json()).collect::<Vec<_>>(),
            "sources": sources.iter().map(|r| r.to_json()).collect::<Vec<_>>(),
        }))
    }

    pub async fn import_catalog(&self, admin_id: &str, payload: &Value) -> Result<Value, ApiErr> {
        let obj = expect_object(payload)?;
        let provider = obj
            .get("provider")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty() && s.len() <= 100)
            .ok_or_else(|| {
                ApiErr::bad_request(
                    "Provide provider, unique version, past asOf timestamp and 1–2000 player records",
                )
            })?
            .to_string();
        let version = obj
            .get("version")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty() && s.len() <= 100)
            .ok_or_else(|| {
                ApiErr::bad_request(
                    "Provide provider, unique version, past asOf timestamp and 1–2000 player records",
                )
            })?
            .to_string();
        let as_of = obj
            .get("asOf")
            .and_then(Value::as_str)
            .filter(|s| parse_rfc3339_ms(s).is_some_and(|ms| ms <= now_ms() + 60_000))
            .ok_or_else(|| {
                ApiErr::bad_request(
                    "Provide provider, unique version, past asOf timestamp and 1–2000 player records",
                )
            })?
            .to_string();
        let arr = obj
            .get("players")
            .and_then(Value::as_array)
            .filter(|a| !a.is_empty() && a.len() <= 2000)
            .ok_or_else(|| {
                ApiErr::bad_request(
                    "Provide provider, unique version, past asOf timestamp and 1–2000 player records",
                )
            })?;

        let mut seen = HashSet::with_capacity(arr.len());
        let mut parsed: Vec<CatalogPlayer> = Vec::with_capacity(arr.len());
        for item in arr {
            let id = item.get("id").and_then(Value::as_str).unwrap_or("");
            let name = item.get("name").and_then(Value::as_str).unwrap_or("");
            let pos = item.get("position").and_then(Value::as_str).unwrap_or("");
            let team = item.get("team").and_then(Value::as_str).unwrap_or("");
            if !is_valid_player_id(id)
                || matches!(id, "__proto__" | "constructor" | "prototype")
                || name.trim().is_empty()
                || name.len() > 100
                || !matches!(pos, "QB" | "RB" | "WR" | "TE" | "K" | "DEF")
                || team.len() > 10
                || !seen.insert(id.to_string())
            {
                return Err(ApiErr::bad_request(
                    "Invalid or duplicate player record; supported format uses QB/RB/WR/TE/K/DEF",
                ));
            }
            if let Some(existing_pos) = self.catalog.position(id) {
                if existing_pos != pos {
                    return Err(ApiErr::conflict(
                        "Existing player positions cannot change while saved lineups depend on them",
                    ));
                }
            }
            parsed.push(CatalogPlayer {
                id: id.to_string(),
                name: name.to_string(),
                position: pos.to_string(),
                team: team.to_string(),
                sleeper: None,
                gsis: None,
                espn: None,
                status: None,
                injury: None,
                as_of: None,
            });
        }

        let count = parsed.len();
        let uid = admin_id.to_string();
        let parsed_for_tx = parsed.clone();

        self.run_tx(Some("catalog"), |tx| {
            let uid = uid.clone();
            let provider = provider.clone();
            let version = version.clone();
            let as_of = as_of.clone();
            let parsed_for_tx = parsed_for_tx.clone();
            async move {
                for p in &parsed_for_tx {
                    if let Some(row) = tx
                        .query_one(
                            "SELECT position FROM player_catalog WHERE id = ?",
                            &[p.id.as_str().into()],
                        )
                        .await?
                    {
                        if row.get_opt_str("position") != Some(p.position.as_str()) {
                            return Err(ApiErr::conflict(
                                "Existing player positions cannot change while saved lineups depend on them",
                            ));
                        }
                    }
                }
                if tx
                    .query_one(
                        "SELECT 1 FROM catalog_versions WHERE version = ?",
                        &[version.as_str().into()],
                    )
                    .await?
                    .is_some()
                {
                    return Err(ApiErr::conflict("Catalog version already imported"));
                }
                let ver_row = tx
                    .query_one(
                        "INSERT INTO catalog_versions(provider, version, as_of, created) VALUES(?, ?, ?, ?) RETURNING id",
                        &[
                            provider.as_str().into(),
                            version.as_str().into(),
                            as_of.as_str().into(),
                            now_ms().into(),
                        ],
                    )
                    .await?
                    .ok_or_else(|| ApiErr::internal("Failed to insert catalog version"))?;
                let ver_id = ver_row.get_i64("id")?;
                for p in &parsed_for_tx {
                    tx.execute(
                        "INSERT INTO player_catalog(id, name, position, team, source) VALUES(?, ?, ?, ?, ?) \
                         ON CONFLICT(id) DO UPDATE SET name = excluded.name, team = excluded.team, source = excluded.source",
                        &[
                            p.id.as_str().into(),
                            p.name.as_str().into(),
                            p.position.as_str().into(),
                            p.team.as_str().into(),
                            ver_id.into(),
                        ],
                    )
                    .await?;
                }
                Self::audit_tx(
                    &tx,
                    &uid,
                    "catalog.import",
                    &json!({ "version": version, "count": parsed_for_tx.len() }),
                    None,
                )
                .await?;
                Ok(())
            }
        })
        .await?;

        self.catalog.add_players(parsed);
        Ok(json!({ "count": count }))
    }

    pub async fn get_shared_stats(&self, id: &str) -> Result<Value, ApiErr> {
        let row = self
            .db
            .query_one(
                "SELECT id FROM stat_imports WHERE id = ? AND league IS NULL",
                &[id.into()],
            )
            .await?
            .ok_or_else(|| ApiErr::not_found("Stats not found"))?;
        let sid = row.get_str("id")?.to_string();
        let batches = self.load_stat_batches(std::slice::from_ref(&sid)).await?;
        let entry = batches
            .get(&sid)
            .filter(|b| b.shared)
            .ok_or_else(|| ApiErr::not_found("Stats not found"))?;
        Ok(json!({
            "playerStats": entry.stats,
            "playerScores": entry.scored_only,
        }))
    }

    pub async fn get_forecast(
        &self,
        season: Option<i64>,
        week: Option<i64>,
    ) -> Result<Option<Value>, ApiErr> {
        let head = match (season, week) {
            (Some(s), Some(w)) => {
                self.db
                    .query_one(
                        "SELECT id FROM forecasts WHERE season = ? AND week = ? ORDER BY issued DESC LIMIT 1",
                        &[s.into(), w.into()],
                    )
                    .await?
            }
            _ => {
                self.db
                    .query_one(
                        "SELECT id FROM forecasts ORDER BY season DESC, week DESC, issued DESC LIMIT 1",
                        &[],
                    )
                    .await?
            }
        };
        let Some(head_row) = head else {
            return Ok(None);
        };
        let id = head_row.get_str("id")?;
        let Some(r) = self
            .db
            .query_one("SELECT * FROM forecasts WHERE id = ?", &[id.into()])
            .await?
        else {
            return Ok(None);
        };
        let issued_ms = r.get_i64("issued")?;
        let issued_at = DateTime::<Utc>::from_timestamp_millis(issued_ms)
            .map(|dt| dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
            .unwrap_or_default();
        let meta: Value = serde_json::from_str(r.get_str("meta")?).unwrap_or_else(|_| json!({}));
        let players: Value =
            serde_json::from_str(r.get_str("players")?).unwrap_or_else(|_| json!({}));

        let mut out = Map::new();
        out.insert(
            "provider".into(),
            Value::String("Playbook model".to_string()),
        );
        out.insert("id".into(), Value::String(id.to_string()));
        out.insert("season".into(), Value::Number(r.get_i64("season")?.into()));
        out.insert("week".into(), Value::Number(r.get_i64("week")?.into()));
        out.insert("issuedAt".into(), Value::String(issued_at));
        out.insert("scoring".into(), Value::String("fixed-ppr-v1".to_string()));
        if let Some(m) = meta.as_object() {
            for (k, v) in m {
                out.insert(k.clone(), v.clone());
            }
        }
        out.insert("players".into(), players);
        Ok(Some(Value::Object(out)))
    }

    /// Refreshes shared NFL stats (ESPN scoreboard + Sleeper weekly stats) and optional
    /// model forecast directory at most once every 15 minutes.
    pub async fn refresh_nfl_data(&self) -> Result<(), ApiErr> {
        let now = now_ms();
        let next_at = self.nfl_next_refresh_ms.load(Ordering::Relaxed);
        if now < next_at
            || self
                .nfl_next_refresh_ms
                .compare_exchange(next_at, now + 900_000, Ordering::AcqRel, Ordering::Relaxed)
                .is_err()
        {
            return Ok(());
        }

        let mut problems = Vec::new();
        if let Some(ref dir) = self.config.forecast_dir {
            if let Err(e) = self.import_forecast_dir(dir).await {
                problems.push(format!("forecast: {}", e.message));
            }
        }
        if let Err(e) = self.sync_current_nfl_weeks().await {
            problems.push(format!("stats: {}", e.message));
        }
        if !problems.is_empty() {
            return Err(ApiErr::unavailable(problems.join("; ")));
        }
        Ok(())
    }

    /// Saves the newest forecast in the model project's output folder and says what happened.
    pub async fn import_forecast_dir(&self, dir: &Path) -> Result<Value, ApiErr> {
        let pointer_raw = tokio::fs::read_to_string(dir.join("latest.json"))
            .await
            .map_err(|e| ApiErr::bad_request(format!("latest.json unreadable: {e}")))?;
        let pointer: Value = serde_json::from_str(&pointer_raw)
            .map_err(|e| ApiErr::bad_request(format!("invalid latest.json: {e}")))?;
        let sha_expected = pointer
            .get("sha256")
            .and_then(Value::as_str)
            .ok_or_else(|| ApiErr::bad_request("missing sha256"))?;
        if self
            .db
            .query_one(
                "SELECT 1 FROM forecasts WHERE id = ?",
                &[sha_expected.into()],
            )
            .await?
            .is_some()
        {
            return Ok(json!({ "status": "UNCHANGED", "id": sha_expected }));
        }
        let rel = pointer
            .get("forecast")
            .and_then(Value::as_str)
            .ok_or_else(|| ApiErr::bad_request("missing forecast path"))?;
        let canon_dir = std::fs::canonicalize(dir)
            .map_err(|e| ApiErr::bad_request(format!("forecast dir invalid: {e}")))?;
        let canon_file = std::fs::canonicalize(canon_dir.join(rel))
            .map_err(|_| ApiErr::bad_request("Forecast path leaves its folder"))?;
        if !canon_file.starts_with(&canon_dir) {
            return Err(ApiErr::bad_request("Forecast path leaves its folder"));
        }
        let raw_bytes = tokio::fs::read(&canon_file)
            .await
            .map_err(|e| ApiErr::bad_request(format!("read forecast failed: {e}")))?;
        let actual_sha = hex::encode(Sha256::digest(&raw_bytes));
        if actual_sha != sha_expected {
            return Err(ApiErr::bad_request(
                "Forecast file does not match its published hash",
            ));
        }
        let f: Value = serde_json::from_slice(&raw_bytes)
            .map_err(|e| ApiErr::bad_request(format!("invalid forecast json: {e}")))?;
        if f.get("schema").and_then(Value::as_str) != Some(FORECAST_SCHEMA)
            || !f["schema_version"]
                .as_str()
                .is_some_and(|version| version.starts_with("1."))
        {
            return Err(ApiErr::bad_request("Unsupported forecast format"));
        }
        let season = f
            .get("season")
            .and_then(Value::as_i64)
            .filter(|s| (2000..=2100).contains(s))
            .ok_or_else(|| ApiErr::bad_request("A regular-season year and week are required"))?;
        let week = f
            .get("week")
            .and_then(Value::as_i64)
            .filter(|w| (1..=18).contains(w))
            .ok_or_else(|| ApiErr::bad_request("A regular-season year and week are required"))?;
        if f.get("replay").and_then(Value::as_bool) == Some(true)
            || f.get("season_type").and_then(Value::as_str) != Some("REG")
        {
            return Err(ApiErr::bad_request(
                "Only current regular-season forecasts can be published",
            ));
        }
        let issued = f
            .get("issued_utc")
            .and_then(Value::as_str)
            .and_then(parse_rfc3339_ms)
            .filter(|&ms| ms <= now_ms() + 60_000)
            .ok_or_else(|| ApiErr::bad_request("Forecast needs a past issue time"))?;
        for (key, weight) in [
            ("passing_yards", 0.04),
            ("passing_tds", 4.0),
            ("passing_interceptions", -2.0),
            ("rushing_yards", 0.1),
            ("rushing_tds", 6.0),
            ("receptions", 1.0),
            ("receiving_yards", 0.1),
            ("receiving_tds", 6.0),
            ("rushing_fumbles_lost", -2.0),
        ] {
            if f["scoring"][key].as_f64() != Some(weight) {
                return Err(ApiErr::bad_request(format!(
                    "Forecast scoring differs from league scoring: {key}"
                )));
            }
        }
        let players_arr = f
            .get("players")
            .and_then(Value::as_array)
            .filter(|a| (200..=3000).contains(&a.len()))
            .ok_or_else(|| ApiErr::bad_request("Unexpected number of forecast players"))?;

        let all_cat = self.catalog.all();
        let by_sleeper: HashMap<&str, &CatalogPlayer> = all_cat
            .iter()
            .filter_map(|c| c.sleeper.as_deref().map(|s| (s, c)))
            .collect();
        let defenses: HashMap<&str, &CatalogPlayer> = all_cat
            .iter()
            .filter(|c| c.position == "DEF")
            .map(|c| (c.team.as_str(), c))
            .collect();

        let mut players_map = Map::new();
        let mut seen = HashSet::new();
        let mut forecast_cnt = 0usize;
        let mut matched_cnt = 0usize;

        for p in players_arr {
            let pid = &p["player_id"];
            if !seen.insert(pid) {
                return Err(ApiErr::bad_request("Forecast lists a player twice"));
            }
            for key in ["expected_points", "low", "high"] {
                if !p.get(key).is_some_and(|v| {
                    v.is_null() || v.as_f64().is_some_and(|n| n > -20.0 && n < 80.0)
                }) {
                    return Err(ApiErr::bad_request("Forecast has an impossible number"));
                }
            }
            let n = p["expected_points"].as_f64();
            let excluded = crate::js::truthy(&p["excluded"]);
            if excluded != n.is_none() || (excluded && !crate::js::truthy(&p["exclusion_reason"])) {
                return Err(ApiErr::bad_request(
                    "Forecast has a missing value without a reason",
                ));
            }
            if p["low"].as_f64().is_some_and(|v| v > n.unwrap_or_default())
                || p["high"]
                    .as_f64()
                    .is_some_and(|v| v < n.unwrap_or_default())
            {
                return Err(ApiErr::bad_request(
                    "Forecast range does not contain its value",
                ));
            }
            let pos = p.get("position").and_then(Value::as_str).unwrap_or("");
            let is_def = matches!(pos, "DST" | "DEF" | "D/ST");
            let team = normalize_nfl_team(p.get("team").and_then(Value::as_str).unwrap_or(""));
            if n.is_some() && !is_def {
                forecast_cnt += 1;
            }
            let cat = if is_def {
                defenses.get(team).copied()
            } else {
                p.get("sleeper_id")
                    .and_then(|v| {
                        v.as_str()
                            .map(str::to_string)
                            .or_else(|| v.as_i64().map(|i| i.to_string()))
                    })
                    .and_then(|s| by_sleeper.get(s.as_str()).copied())
            };
            let Some(c) = cat else { continue };
            if c.position != (if is_def { "DEF" } else { pos }) || c.team != team {
                continue;
            }
            if n.is_some() && !is_def {
                matched_cnt += 1;
            }
            players_map.insert(
                c.id.clone(),
                json!({
                    "points": n,
                    "low": p.get("low").cloned().unwrap_or(Value::Null),
                    "high": p.get("high").cloned().unwrap_or(Value::Null),
                    "reason": p.get("exclusion_reason").cloned().unwrap_or(Value::Null),
                    "injury": p.get("injury_status").cloned().unwrap_or(Value::Null),
                    "opponent": p.get("opponent").and_then(Value::as_str).map(normalize_nfl_team),
                    "home": p.get("home").cloned().unwrap_or(Value::Null),
                    "kickoff": p.get("kickoff_utc").cloned().unwrap_or(Value::Null),
                }),
            );
        }

        if forecast_cnt < 100 || (matched_cnt as f64) / (forecast_cnt as f64) < 0.8 {
            return Err(ApiErr::bad_request(
                "Too few forecast players match the catalog",
            ));
        }

        let mut models = Map::new();
        for (key, model) in f["models"]
            .as_object()
            .ok_or_else(|| ApiErr::bad_request("Missing forecast models"))?
        {
            let position = if key == "DST" { "DEF" } else { key };
            models.insert(
                position.to_string(),
                json!({"version":model["version"],"trainedThrough":model["trained_through"]}),
            );
        }
        let meta_json = json!({
            "schemaVersion": f.get("schema_version").cloned().unwrap_or(Value::Null),
            "cutoff": f.get("statistical_cutoff").cloned().unwrap_or(Value::Null),
            "notes": f.get("notes").cloned().unwrap_or(Value::Null),
            "models": models,
        });
        let now = now_ms();
        self.db
            .execute(
                "INSERT INTO forecasts(id, season, week, issued, meta, players, imported) \
                 VALUES(?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
                &[
                    sha_expected.into(),
                    season.into(),
                    week.into(),
                    issued.into(),
                    meta_json.to_string().into(),
                    Value::Object(players_map).to_string().into(),
                    now.into(),
                ],
            )
            .await?;
        self.audit_db(
            "nfl-worker",
            "nfl.forecast",
            &json!({ "season": season, "week": week, "id": sha_expected, "matched": matched_cnt, "forecast": forecast_cnt }),
            None,
        )
        .await?;
        Ok(json!({ "status": "IMPORTED", "id": sha_expected, "season": season, "week": week,
            "matched": matched_cnt, "forecast": forecast_cnt }))
    }

    async fn sync_current_nfl_weeks(&self) -> Result<(), ApiErr> {
        let board = self
            .fetch_json("https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard")
            .await?;
        if board.pointer("/season/type").and_then(Value::as_i64) != Some(2) {
            return Ok(());
        }
        let Some(season) = board.pointer("/season/year").and_then(Value::as_i64) else {
            return Ok(());
        };
        let Some(week) = board.pointer("/week/number").and_then(Value::as_i64) else {
            return Ok(());
        };
        self.sync_nfl_week(season, week, Some(board)).await?;
        if week > 1 {
            self.sync_nfl_week(season, week - 1, None).await?;
        }
        Ok(())
    }

    /// Saves a week's lock time and, once every game is over, its stats. Says what happened.
    pub async fn sync_nfl_week(
        &self,
        season: i64,
        week: i64,
        schedule_opt: Option<Value>,
    ) -> Result<Value, ApiErr> {
        let skipped = |status: &str| Ok(json!({ "season": season, "week": week, "status": status }));
        if !(2000..=2100).contains(&season) || !(1..=18).contains(&week) {
            return Err(ApiErr::bad_request(
                "A regular-season year and week are required",
            ));
        }
        let schedule = match schedule_opt {
            Some(s) => s,
            None => {
                let url = format!(
                    "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates={season}&seasontype=2&week={week}"
                );
                self.fetch_json(&url).await?
            }
        };
        if schedule.pointer("/season/year").and_then(Value::as_i64) != Some(season)
            || schedule.pointer("/week/number").and_then(Value::as_i64) != Some(week)
        {
            return Err(ApiErr::bad_request("Schedule is for another week"));
        }
        let events = schedule
            .get("events")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let kickoffs: Vec<i64> = events
            .iter()
            .filter_map(|e| {
                e.get("date")
                    .and_then(Value::as_str)
                    .and_then(parse_rfc3339_ms)
            })
            .collect();
        let Some(&min_kickoff) = kickoffs.iter().min() else {
            return skipped("NO_SCHEDULE");
        };
        let now = now_ms();
        self.db
            .execute(
                "INSERT INTO nfl_weeks(season, week, locks_at) VALUES(?, ?, ?) \
                 ON CONFLICT(season, week) DO UPDATE SET locks_at = excluded.locks_at WHERE nfl_weeks.locks_at > ?",
                &[season.into(), week.into(), min_kickoff.into(), now.into()],
            )
            .await?;

        let all_finished = events.iter().all(|e| {
            e.pointer("/status/type/completed").and_then(Value::as_bool) == Some(true)
                || e.pointer("/status/type/name").and_then(Value::as_str) == Some("STATUS_CANCELED")
        });
        if !all_finished {
            return skipped("NOT_FINISHED");
        }

        let identities: Vec<CatalogPlayer> = self
            .catalog
            .all()
            .into_iter()
            .filter(|c| c.sleeper.is_some())
            .collect();
        if identities.is_empty() {
            return skipped("NO_PLAYER_IDENTITIES");
        }
        let stats_url =
            format!("https://api.sleeper.app/stats/nfl/{season}/{week}?season_type=regular");
        let rows_val = self.fetch_json(&stats_url).await?;
        let rows = rows_val
            .as_array()
            .ok_or_else(|| ApiErr::bad_request("Expected weekly stat rows"))?;
        let mut by_id = HashMap::new();
        for r in rows {
            if crate::js::number(&r["season"]) != season as f64
                || crate::js::number(&r["week"]) != week as f64
            {
                return Err(ApiErr::bad_request("Provider rows are for another week"));
            }
            if by_id
                .insert(crate::js::string(&r["player_id"]), r)
                .is_some()
            {
                return Err(ApiErr::bad_request("Provider returned a player twice"));
            }
        }
        let (mut checked, mut differ) = (0usize, 0usize);
        let mut players_map = Map::new();
        let mut dnp: Vec<String> = Vec::new();
        for c in &identities {
            let sid = c.sleeper.as_deref().unwrap_or("");
            let st = by_id.get(sid).and_then(|r| r.get("stats"));
            let gp = st
                .and_then(|s| s.get("gp"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            if gp <= 0.0 {
                dnp.push(c.id.clone());
                continue;
            }
            let stats = st.expect("a positive gp requires a stat record");
            if let Some(line) = build_sleeper_stat_line(stats, &c.position) {
                if let Some(expected) = stats["pts_ppr"].as_f64() {
                    checked += 1;
                    // Sleeper awards extra defensive recoveries and deducts only one point per thrown interception.
                    let adjustment = match c.position.as_str() {
                        "DEF" => ["ff", "def_st_ff", "def_st_fum_rec"]
                            .iter()
                            .filter_map(|key| stats[*key].as_f64())
                            .sum(),
                        "K" => 0.0,
                        _ => line["interceptions"].as_f64().unwrap_or_default(),
                    };
                    let scored =
                        score_stats_json(&line, &c.position).map_err(ApiErr::bad_request)?;
                    if (scored + adjustment - expected).abs() > 0.011 {
                        differ += 1;
                    }
                }
                players_map.insert(c.id.clone(), line);
            }
        }
        if players_map.len() < 200 {
            return Err(ApiErr::bad_request(
                "Too few players have stats for a finished week",
            ));
        }
        if checked < 200 || differ * 50 > checked {
            return Err(ApiErr::bad_request(format!(
                "{differ} of {checked} players do not match the provider's own points"
            )));
        }
        dnp.sort();
        // JSON.stringify emits whole yardage without a decimal. Preserve that representation
        // so re-importing an unchanged JS batch produces the same content version.
        let rows_str = json!({ "players": players_map, "dnp": dnp }).to_string();
        let ver_hash = hex::encode(Sha256::digest(rows_str.as_bytes()));
        let version = &ver_hash[..16];
        let import_id = format!("nfl-{season}-{week}-{version}");
        let as_of = Utc::now().to_rfc3339();
        let import_id_cl = import_id.clone();
        let version_cl = version.to_string();
        let p_count = players_map.len();

        let added = self.run_tx(Some("nfl-stats"), |tx| {
            let import_id_cl = import_id_cl.clone();
            let version_cl = version_cl.clone();
            let as_of = as_of.clone();
            let rows_str = rows_str.clone();
            async move {
                let added = tx
                    .execute(
                        "INSERT INTO stat_imports(id, league, week, provider, as_of, version, rows, created) \
                         VALUES(?, NULL, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING",
                        &[
                            import_id_cl.as_str().into(),
                            week.into(),
                            STATS_PROVIDER.into(),
                            as_of.as_str().into(),
                            version_cl.as_str().into(),
                            rows_str.as_str().into(),
                            now_ms().into(),
                        ],
                    )
                    .await?;
                tx.execute(
                    "UPDATE nfl_weeks SET import_id = ? WHERE season = ? AND week = ?",
                    &[import_id_cl.as_str().into(), season.into(), week.into()],
                )
                .await?;
                if added > 0 {
                    Self::audit_tx(
                        &tx,
                        "nfl-worker",
                        "nfl.stats",
                        &json!({ "season": season, "week": week, "version": version_cl, "players": p_count, "checked": checked, "differ": differ }),
                        None,
                    )
                    .await?;
                }
                Ok(added > 0)
            }
        })
        .await?;
        let status = if added { "IMPORTED" } else { "UNCHANGED" };
        Ok(json!({ "season": season, "week": week, "status": status, "id": import_id,
            "players": p_count, "checked": checked, "differ": differ }))
    }

    async fn fetch_json(&self, url: &str) -> Result<Value, ApiErr> {
        use crate::cache_feeds::FetchError;
        (self.feeds.fetcher)(url.to_owned(), std::time::Duration::from_secs(15))
            .await
            .map_err(|err| match err {
                FetchError::Status(status) => {
                    ApiErr::unavailable(format!("NFL data source returned {status}"))
                }
                FetchError::Failed(message) => {
                    ApiErr::unavailable(format!("NFL data source failed: {message}"))
                }
            })
    }

    // ------------------------------------------------------------------------
    // 8. Worker Support
    // ------------------------------------------------------------------------

    pub async fn find_due(&self, now: i64) -> Result<Vec<DueJob>, ApiErr> {
        let rows = self
            .db
            .query_all(
                "SELECT 'autopick' AS kind, league, due_at AS deadline, request_id FROM drafts WHERE due_at <= ? \
                 UNION ALL \
                 SELECT 'waiver' AS kind, league, deadline, request_id FROM waiver_runs WHERE deadline <= ?",
                &[now.into(), now.into()],
            )
            .await?;
        let mut out = Vec::with_capacity(rows.len());
        for r in rows {
            out.push(DueJob {
                kind: r.get_str("kind")?.to_string(),
                league: r.get_str("league")?.to_string(),
                deadline: r.get_i64("deadline")?,
                request_id: r.get_opt_str("request_id").map(str::to_string),
            });
        }
        Ok(out)
    }

    /// Runs a single due job. Returns `Ok(true)` if state changed, `Ok(false)` if stale/no-op.
    pub async fn run_due_job(&self, job: &DueJob) -> Result<bool, ApiErr> {
        if job.deadline > now_ms() {
            return Ok(false);
        }
        match job.kind.as_str() {
            "autopick" => Ok(self
                .run_autopick(&job.league, job.deadline)
                .await?
                .is_some()),
            "waiver" => {
                let lock_key = format!("league:{}", job.league);
                let lid = job.league.clone();
                let dl = job.deadline;
                self.run_tx(Some(&lock_key), |tx| {
                    let lid = lid.clone();
                    async move {
                        if tx
                            .query_one(
                                "SELECT 1 FROM waiver_runs WHERE league = ? AND deadline = ?",
                                &[lid.as_str().into(), dl.into()],
                            )
                            .await?
                            .is_some()
                        {
                            let _ = Self::settle_waivers_tx(&tx, &lid).await?;
                            Ok(true)
                        } else {
                            Ok(false)
                        }
                    }
                })
                .await
            }
            _ => Ok(false),
        }
    }

    pub async fn record_worker_failure(&self, league_id: &str, kind: &str, code: &str) {
        let _ = self
            .audit_db(
                "league-worker",
                "worker.failure",
                &json!({ "league": league_id, "kind": kind, "code": code }),
                Some(league_id),
            )
            .await;
    }

    pub async fn purge_expired_sessions(&self, now: i64) -> Result<u64, ApiErr> {
        let idle_cutoff = now - self.config.session_idle_ms;
        let deleted = self
            .db
            .execute(
                "DELETE FROM sessions WHERE expires <= ? OR last_seen <= ?",
                &[now.into(), idle_cutoff.into()],
            )
            .await?;
        Ok(deleted)
    }
}

// ============================================================================
// Private Data & Parsing Helpers
// ============================================================================

struct LeagueMeta {
    name: String,
    owner_id: String,
    settings_raw: String,
    format_config: Option<String>,
}

impl LeagueMeta {
    fn from_row(r: &playbook_db::DbRow) -> Result<Self, ApiErr> {
        Ok(Self {
            name: r.get_str("name")?.to_string(),
            owner_id: r.get_str("owner_id")?.to_string(),
            settings_raw: r.get_str("settings")?.to_string(),
            format_config: r.get_opt_str("format_config").map(str::to_string),
        })
    }
}

#[derive(Clone)]
struct SeasonComputed {
    weeks: i64,
    playoffs: i64,
    archived: bool,
    phase: SeasonPhase,
    schedule: Vec<CompletedMatchup>,
    standings: Vec<StandingRow>,
    json: Value,
}

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn random_hex(num_bytes: usize) -> String {
    let mut buf = vec![0u8; num_bytes];
    rand::rngs::OsRng.fill_bytes(&mut buf);
    hex::encode(buf)
}

fn expect_object(v: &Value) -> Result<&Map<String, Value>, ApiErr> {
    v.as_object()
        .ok_or_else(|| ApiErr::bad_request("JSON object required"))
}

fn parse_int_range(v: Option<&Value>, min: i64, max: i64) -> Result<i64, ApiErr> {
    let n = match v {
        Some(Value::Number(num)) => num.as_i64(),
        Some(Value::String(s)) if !s.is_empty() => s.parse::<i64>().ok(),
        _ => return Err(ApiErr::bad_request("Numeric value required")),
    }
    .ok_or_else(|| ApiErr::bad_request(format!("Use an integer from {min} to {max}")))?;
    if n < min || n > max {
        return Err(ApiErr::bad_request(format!(
            "Use an integer from {min} to {max}"
        )));
    }
    Ok(n)
}

fn parse_week(v: Option<&Value>) -> Result<i64, ApiErr> {
    parse_int_range(v, 1, 18).map_err(|_| ApiErr::bad_request("Week must be 1–18"))
}

fn parse_text(v: Option<&Value>, max: usize) -> Result<String, ApiErr> {
    let s = v
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty() && s.len() <= max)
        .ok_or_else(|| ApiErr::bad_request(format!("Text must contain 1–{max} characters")))?;
    Ok(s.trim().to_string())
}

fn parse_rfc3339_ms(raw: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(raw)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

fn parse_player_list(
    v: Option<&Value>,
    roster_size: usize,
    catalog: &CatalogIndex,
) -> Result<Vec<String>, ApiErr> {
    let arr = v
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty() && a.len() <= roster_size)
        .ok_or_else(|| ApiErr::bad_request("Choose unique supported players"))?;
    let mut seen = HashSet::with_capacity(arr.len());
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let Some(p) = item.as_str() else {
            return Err(ApiErr::bad_request("Choose unique supported players"));
        };
        if !catalog.has(p) || !seen.insert(p) {
            return Err(ApiErr::bad_request("Choose unique supported players"));
        }
        out.push(p.to_string());
    }
    Ok(out)
}

fn has_forbidden_control_chars(s: &str) -> bool {
    s.chars().any(|c| {
        let code = c as u32;
        (code <= 0x08) || code == 0x0B || code == 0x0C || (0x0E..=0x1F).contains(&code)
    })
}

fn is_valid_player_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 60
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// A user ID, which the worker's name is not.
fn person(owner: &Value) -> Option<&str> {
    owner.as_str().filter(|id| !id.trim().is_empty() && *id != "league-worker")
}

/// Who an automatic pick was for, when the saved draft leaves no doubt.
fn automatic_pick_owner<'a>(picks: &'a [Value], player: &str) -> Option<&'a str> {
    let owners = |automatic: Option<bool>| -> Vec<&'a str> {
        let made = picks.iter().filter(|p| p["player"] == player && p["automatic"].as_bool() == automatic);
        made.filter_map(|p| person(&p["owner"])).collect()
    };
    let marked = owners(Some(true));
    match (if marked.is_empty() { owners(None) } else { marked })[..] {
        [owner] => Some(owner),
        _ => None,
    }
}

pub(crate) fn parse_format_config(raw: Option<&str>) -> LeagueFormatConfig {
    raw.and_then(|s| serde_json::from_str::<LeagueFormatConfig>(s).ok())
        .unwrap_or_default()
}

pub(crate) fn format_payload(cfg: &LeagueFormatConfig) -> Value {
    let all_slots = roster_slots(cfg);
    let mut starting_map = Map::new();
    let mut reserve_map = Map::new();
    let mut combined_map = Map::new();
    for s in all_slots {
        let elig: Vec<Value> = s
            .eligible
            .iter()
            .map(|p| Value::String(p.as_str().to_string()))
            .collect();
        combined_map.insert(s.name.clone(), Value::Array(elig.clone()));
        if s.is_reserve {
            reserve_map.insert(s.name, Value::Array(elig));
        } else {
            starting_map.insert(s.name, Value::Array(elig));
        }
    }
    json!({
        "config": cfg,
        "startingSlots": starting_map,
        "reserveSlots": reserve_map,
        "slots": combined_map,
        "rosterLimit": playbook_core::scoring::DEFAULT_ROSTER_LIMIT,
        "reserveCountsTowardRosterLimit": true,
        "scoringConfig": {
            "offense": "fixed-ppr-v1",
            "kicker": if cfg.kicker {
                json!({ "fg0to39": 3, "fg40to49": 4, "fg50plus": 5, "extraPoints": 1, "missedFieldGoals": -1, "missedExtraPoints": -1 })
            } else {
                Value::Null
            },
            "defense": if cfg.defense {
                json!({
                    "sacks": 1, "interceptions": 2, "fumbleRecoveries": 2,
                    "touchdowns": 6, "safeties": 2, "blockedKicks": 2,
                    "pointsAllowedBands": [[0, 10], [6, 7], [13, 4], [20, 1], [27, 0], [34, -1], [1000, -4]]
                })
            } else {
                Value::Null
            },
        },
        "reserveEligibility": "week-specific audited manager authorization; not official injury validation",
    })
}

fn season_rules_json() -> Value {
    json!({
        "scoring": "Fixed PPR",
        "weights": {
            "passYards": 0.04,
            "passTD": 4,
            "interceptions": -2,
            "rushYards": 0.1,
            "rushTD": 6,
            "receptions": 1,
            "receiveYards": 0.1,
            "receiveTD": 6,
            "fumblesLost": -2,
            "twoPoint": 2,
        },
        "tiebreak": "Record, points for, fewer points against, stable team ID",
        "playoffTie": "Higher regular-season seed wins",
        "data": "Final NFL stats shared by every league, or a manager import; not a live feed",
    })
}

fn normalize_nfl_team(raw: &str) -> &str {
    match raw {
        "LA" => "LAR",
        "JAC" => "JAX",
        "WSH" => "WAS",
        other => other,
    }
}

fn build_sleeper_stat_line(s: &Value, position: &str) -> Option<Value> {
    let get_f = |k: &str| s.get(k).and_then(Value::as_f64).unwrap_or(0.0);
    let get_i = |k: &str| get_f(k).round() as i64;
    let yards = |key: &str| {
        let value = get_f(key);
        if value.fract() == 0.0 {
            json!(value as i64)
        } else {
            json!(value)
        }
    };
    match Position::from_code(position) {
        Some(Position::K) => {
            let fg50 = s
                .get("fgm_50p")
                .and_then(Value::as_f64)
                .map(|v| v.round() as i64)
                .unwrap_or_else(|| get_i("fgm_50_59") + get_i("fgm_60p"));
            let fg40 = get_i("fgm_40_49");
            let fg0 = get_i("fgm") - fg40 - fg50;
            Some(json!({
                "fg0to39": fg0,
                "fg40to49": fg40,
                "fg50plus": fg50,
                "extraPoints": get_i("xpm"),
                "missedFieldGoals": get_i("fgmiss"),
                "missedExtraPoints": get_i("xpmiss"),
            }))
        }
        Some(Position::DEF) => {
            let pa = s.get("pts_allow").and_then(Value::as_f64)?.round() as i64;
            Some(json!({
                "sacks": get_f("sack").floor() as i64,
                "interceptions": get_i("int"),
                "fumbleRecoveries": get_i("fum_rec"),
                "touchdowns": get_i("def_td") + get_i("def_st_td"),
                "safeties": get_i("safe"),
                "blockedKicks": get_i("blk_kick"),
                "pointsAllowed": pa,
            }))
        }
        _ => Some(json!({
            "passYards": yards("pass_yd"),
            "passTD": get_i("pass_td"),
            "interceptions": get_i("pass_int"),
            "rushYards": yards("rush_yd"),
            "rushTD": get_i("rush_td"),
            "receptions": get_i("rec"),
            "receiveYards": yards("rec_yd"),
            "receiveTD": get_i("rec_td"),
            "fumblesLost": get_i("fum_lost"),
            "twoPoint": get_i("pass_2pt") + get_i("rush_2pt") + get_i("rec_2pt"),
        })),
    }
}
