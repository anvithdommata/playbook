use serde::{Deserialize, Serialize};
use std::fmt;
use std::str::FromStr;

/// Conflict / illegal-transition error shared across all state machines.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[error("{message}")]
pub struct TransitionError {
    pub message: String,
    pub status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl TransitionError {
    pub fn conflict(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            status: 409,
            code: None,
        }
    }

    pub fn conflict_with_code(message: impl Into<String>, code: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            status: 409,
            code: Some(code.into()),
        }
    }
}

// ============================================================================
// 1. Persisted League Lifecycles
// ============================================================================

/// Declares a saved lifecycle: its stored state names, its event names and the one table of legal
/// moves. Every other move is a 409 conflict.
macro_rules! lifecycle {
    (
        $(#[$doc:meta])*
        $state:ident ($label:literal) { $($name:ident = $text:literal),+ $(,)? }
        $event:ident { $($ev:ident = $ev_text:literal),+ $(,)? }
        moves { $($from:ident + $on:ident => $to:ident),+ $(,)? }
    ) => {
        $(#[$doc])*
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        pub enum $state { $(#[serde(rename = $text)] $name),+ }

        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
        pub enum $event { $(#[serde(rename = $ev_text)] $ev),+ }

        impl $event {
            pub const ALL: &[Self] = &[$(Self::$ev),+];

            pub const fn as_str(self) -> &'static str {
                match self { $(Self::$ev => $ev_text),+ }
            }
        }

        impl $state {
            pub const ALL: &[Self] = &[$(Self::$name),+];

            pub const fn as_str(self) -> &'static str {
                match self { $(Self::$name => $text),+ }
            }

            const fn target(self, event: $event) -> Option<Self> {
                match (self, event) {
                    $((Self::$from, $event::$on) => Some(Self::$to),)+
                    _ => None,
                }
            }

            pub const fn can(self, event: $event) -> bool {
                self.target(event).is_some()
            }

            pub fn transition(self, event: $event) -> Result<Self, TransitionError> {
                self.transition_with(event, None, None)
            }

            /// Same as `transition`, with a caller-supplied message and code for an illegal move.
            pub fn transition_with(
                self,
                event: $event,
                message: Option<&str>,
                code: Option<&str>,
            ) -> Result<Self, TransitionError> {
                self.target(event).ok_or_else(|| TransitionError {
                    message: message.map_or_else(
                        || format!("Cannot {} from {}", event.as_str(), self.as_str().to_lowercase()),
                        str::to_string,
                    ),
                    status: 409,
                    code: code.map(str::to_string),
                })
            }
        }

        impl fmt::Display for $state {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl FromStr for $state {
            type Err = TransitionError;

            fn from_str(s: &str) -> Result<Self, Self::Err> {
                match s {
                    $($text => Ok(Self::$name),)+
                    other => Err(TransitionError::conflict(format!("Unknown {}: {other}", $label))),
                }
            }
        }
    };
}

lifecycle! {
    DraftStatus ("draft status") {
        Active = "ACTIVE", Stalled = "STALLED", Paused = "PAUSED", Complete = "COMPLETE",
    }
    DraftEvent {
        Pick = "pick", Finish = "finish", Pause = "pause", Stall = "stall",
        Resume = "resume", Undo = "undo",
    }
    moves {
        Active + Pick => Active,
        Active + Finish => Complete,
        Active + Pause => Paused,
        Active + Stall => Stalled,
        Stalled + Pause => Paused,
        Paused + Resume => Active,
        Paused + Undo => Paused,
    }
}

lifecycle! {
    ClaimStatus ("claim status") {
        Pending = "PENDING", Won = "WON", Lost = "LOST", Cancelled = "CANCELLED",
    }
    ClaimEvent { Edit = "edit", Win = "win", Lose = "lose", Cancel = "cancel" }
    moves {
        Pending + Edit => Pending,
        Pending + Win => Won,
        Pending + Lose => Lost,
        Pending + Cancel => Cancelled,
    }
}

lifecycle! {
    /// `EXPIRED` is only shown, never stored; see `effective_trade_status`.
    TradeStatus ("trade status") {
        Pending = "PENDING", Accepted = "ACCEPTED", Rejected = "REJECTED",
        Cancelled = "CANCELLED", Expired = "EXPIRED",
    }
    TradeEvent { Accept = "accept", Reject = "reject", Cancel = "cancel" }
    moves {
        Pending + Accept => Accepted,
        Pending + Reject => Rejected,
        Pending + Cancel => Cancelled,
    }
}

lifecycle! {
    ReportStatus ("report status") { Open = "OPEN", Resolved = "RESOLVED" }
    ReportEvent { Resolve = "resolve" }
    moves { Open + Resolve => Resolved }
}

lifecycle! {
    /// Derived from the saved season row; see `derive_season_phase`.
    SeasonPhase ("season phase") {
        None = "NONE", Regular = "REGULAR", PlayoffsSemis = "PLAYOFFS_SEMIS",
        PlayoffsFinal = "PLAYOFFS_FINAL", Archived = "ARCHIVED", RolledOver = "ROLLED_OVER",
    }
    SeasonEvent {
        Create = "create", ImportRegular = "importRegular", ActivateStats = "activateStats",
        Seed2 = "seed2", Seed4 = "seed4", ImportPlayoff = "importPlayoff", Advance = "advance",
        Archive = "archive", Rollover = "rollover",
    }
    moves {
        None + Create => Regular,
        Regular + ImportRegular => Regular,
        Regular + ActivateStats => Regular,
        Regular + Seed2 => PlayoffsFinal,
        Regular + Seed4 => PlayoffsSemis,
        Regular + Archive => Archived,
        PlayoffsSemis + ImportPlayoff => PlayoffsSemis,
        PlayoffsSemis + Advance => PlayoffsFinal,
        PlayoffsFinal + ImportPlayoff => PlayoffsFinal,
        PlayoffsFinal + Archive => Archived,
        Archived + Rollover => RolledOver,
    }
}

lifecycle! {
    /// Derived from the saved `mfa` row; see `derive_mfa_state`.
    MfaState ("MFA state") { Disabled = "DISABLED", Pending = "PENDING", Enabled = "ENABLED" }
    MfaEvent { Start = "start", Enable = "enable", Disable = "disable" }
    moves {
        Disabled + Start => Pending,
        Pending + Start => Pending,
        Pending + Enable => Enabled,
        Enabled + Disable => Disabled,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DraftPhase {
    None,
    Active,
    AwaitingAutopick,
    Paused,
    Stalled,
    Complete,
}

impl DraftPhase {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "NONE",
            Self::Active => "ACTIVE",
            Self::AwaitingAutopick => "AWAITING_AUTOPICK",
            Self::Paused => "PAUSED",
            Self::Stalled => "STALLED",
            Self::Complete => "COMPLETE",
        }
    }
}

impl fmt::Display for DraftPhase {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DraftPick {
    pub player: String,
    pub owner: String,
    pub automatic: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DraftState {
    Active { deadline: i64 },
    Paused { remaining_ms: i64 },
    Stalled,
    Complete,
}

impl DraftState {
    pub const fn status(&self) -> DraftStatus {
        match self {
            Self::Active { .. } => DraftStatus::Active,
            Self::Paused { .. } => DraftStatus::Paused,
            Self::Stalled => DraftStatus::Stalled,
            Self::Complete => DraftStatus::Complete,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DraftRecord {
    pub state: DraftState,
    pub teams: Vec<String>,
    pub rounds: usize,
    pub clock_seconds: u64,
    pub picks: Vec<DraftPick>,
    pub revision: u64,
    #[serde(default)]
    pub legacy_stalled: bool,
}

impl DraftRecord {
    pub const fn status(&self) -> DraftStatus {
        self.state.status()
    }
}

/// Stored draft status plus the time-derived phase the UI and API act on.
pub fn draft_phase(draft: Option<&DraftRecord>, now_ms: i64) -> DraftPhase {
    let Some(d) = draft else {
        return DraftPhase::None;
    };
    match d.state {
        DraftState::Stalled => DraftPhase::Stalled,
        DraftState::Active { .. } if d.legacy_stalled => DraftPhase::Stalled,
        DraftState::Active { deadline } if deadline <= now_ms => DraftPhase::AwaitingAutopick,
        DraftState::Active { .. } => DraftPhase::Active,
        DraftState::Paused { .. } => DraftPhase::Paused,
        DraftState::Complete => DraftPhase::Complete,
    }
}

/// Snake-order team on the clock, or `None` once every pick is made.
pub fn on_clock(draft: &DraftRecord) -> Option<&str> {
    if draft.teams.is_empty() || draft.picks.len() >= draft.rounds.saturating_mul(draft.teams.len())
    {
        return None;
    }
    let turn = draft.picks.len();
    let round = turn / draft.teams.len();
    let seat = turn % draft.teams.len();
    let idx = if round % 2 == 1 {
        draft.teams.len() - 1 - seat
    } else {
        seat
    };
    draft.teams.get(idx).map(String::as_str)
}

/// EXPIRED is never stored: a PENDING offer past its deadline reads as EXPIRED.
pub fn effective_trade_status(stored: TradeStatus, expires_ms: i64, now_ms: i64) -> TradeStatus {
    if stored == TradeStatus::Pending && expires_ms <= now_ms {
        TradeStatus::Expired
    } else {
        stored
    }
}

/// Derived season phase from persisted season, playoff final, and rollover records.
pub fn derive_season_phase(
    exists: bool,
    playoffs: i64,
    archived: bool,
    has_final: bool,
    rolled_over: bool,
) -> SeasonPhase {
    if !exists {
        return SeasonPhase::None;
    }
    if archived {
        return if rolled_over {
            SeasonPhase::RolledOver
        } else {
            SeasonPhase::Archived
        };
    }
    if playoffs == 4 {
        return if has_final {
            SeasonPhase::PlayoffsFinal
        } else {
            SeasonPhase::PlayoffsSemis
        };
    }
    if playoffs == 2 {
        return SeasonPhase::PlayoffsFinal;
    }
    SeasonPhase::Regular
}

pub fn derive_mfa_state(row_exists: bool, enabled: bool) -> MfaState {
    if !row_exists {
        MfaState::Disabled
    } else if enabled {
        MfaState::Enabled
    } else {
        MfaState::Pending
    }
}

// ============================================================================
// 2. Backend / Ops Explicit State Machines
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServerLifecycle {
    Running,
    Draining,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ServerEvent {
    Stop,
    Close,
}

impl ServerLifecycle {
    pub fn transition(self, event: ServerEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Running, ServerEvent::Stop) => Ok(Self::Draining),
            (Self::Draining, ServerEvent::Close) => Ok(Self::Closed),
            _ => Err(TransitionError::conflict(format!(
                "Invalid server lifecycle transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ProcessRole {
    All,
    Web,
    Worker,
}

impl ProcessRole {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Web => "web",
            Self::Worker => "worker",
        }
    }

    pub const fn runs_web(self) -> bool {
        matches!(self, Self::All | Self::Web)
    }

    pub const fn runs_worker(self) -> bool {
        matches!(self, Self::All | Self::Worker)
    }
}

impl fmt::Display for ProcessRole {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for ProcessRole {
    type Err = TransitionError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "all" => Ok(Self::All),
            "web" => Ok(Self::Web),
            "worker" => Ok(Self::Worker),
            other => Err(TransitionError::conflict(format!(
                "Unknown process role: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum WorkerHealth {
    Starting,
    Healthy { last_tick_at: i64 },
    Degraded { last_tick_at: Option<i64> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum WorkerHealthEvent {
    TickSucceeded { at_ms: i64 },
    TickFailed,
    Stale,
}

impl WorkerHealth {
    pub fn transition(self, event: WorkerHealthEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (_, WorkerHealthEvent::TickSucceeded { at_ms }) => Ok(Self::Healthy {
                last_tick_at: at_ms,
            }),
            (Self::Starting, WorkerHealthEvent::TickFailed | WorkerHealthEvent::Stale) => {
                Ok(Self::Degraded { last_tick_at: None })
            }
            (
                Self::Healthy { last_tick_at },
                WorkerHealthEvent::TickFailed | WorkerHealthEvent::Stale,
            ) => Ok(Self::Degraded {
                last_tick_at: Some(last_tick_at),
            }),
            (
                Self::Degraded { last_tick_at },
                WorkerHealthEvent::TickFailed | WorkerHealthEvent::Stale,
            ) => Ok(Self::Degraded { last_tick_at }),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RosterMutabilityGate {
    Open,
    DraftInProgress,
    ArchivedReadOnly,
}

impl RosterMutabilityGate {
    pub const fn derive(archived: bool, draft: DraftPhase) -> Self {
        if archived {
            Self::ArchivedReadOnly
        } else if !matches!(draft, DraftPhase::None | DraftPhase::Complete) {
            Self::DraftInProgress
        } else {
            Self::Open
        }
    }

    pub fn ensure_mutable(self) -> Result<(), TransitionError> {
        match self {
            Self::Open => Ok(()),
            Self::DraftInProgress => Err(TransitionError::conflict(
                "Roster transactions are unavailable until the draft is complete",
            )),
            Self::ArchivedReadOnly => Err(TransitionError::conflict_with_code(
                "Archived season rosters are read-only",
                "CONFLICT_LOCKED",
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LeagueFormatWindow {
    Configurable,
    Frozen,
}

impl LeagueFormatWindow {
    pub fn ensure_configurable(self) -> Result<(), TransitionError> {
        match self {
            Self::Configurable => Ok(()),
            Self::Frozen => Err(TransitionError::conflict(
                "Configure format before ownership, claims, drafts, seasons, locks, lineups, stats or trades exist",
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum WeekLockState {
    Unscheduled,
    Open { locks_at: i64 },
    Locked { locks_at: i64 },
}

impl WeekLockState {
    pub const fn derive(locks_at: Option<i64>, now_ms: i64) -> Self {
        match locks_at {
            None => Self::Unscheduled,
            Some(ts) if ts <= now_ms => Self::Locked { locks_at: ts },
            Some(ts) => Self::Open { locks_at: ts },
        }
    }

    pub fn ensure_open(self) -> Result<(), TransitionError> {
        match self {
            Self::Open { .. } => Ok(()),
            Self::Unscheduled => Err(TransitionError::conflict(
                "Manager must set an explicit week lock before saving lineups",
            )),
            Self::Locked { .. } => Err(TransitionError::conflict_with_code(
                "This week is locked",
                "CONFLICT_LOCKED",
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum WaiverWindow {
    NoDeadline,
    Sealed { deadline: i64 },
    ProcessingPending { deadline: i64 },
}

impl WaiverWindow {
    pub const fn derive(deadline: Option<i64>, now_ms: i64) -> Self {
        match deadline {
            None => Self::NoDeadline,
            Some(ts) if ts <= now_ms => Self::ProcessingPending { deadline: ts },
            Some(ts) => Self::Sealed { deadline: ts },
        }
    }

    pub fn ensure_submissions_open(self) -> Result<(), TransitionError> {
        match self {
            Self::NoDeadline | Self::Sealed { .. } => Ok(()),
            Self::ProcessingPending { .. } => Err(TransitionError::conflict_with_code(
                "Waiver deadline passed; processing is pending",
                "CONFLICT_LOCKED",
            )),
        }
    }

    pub fn ensure_resolvable(self) -> Result<(), TransitionError> {
        match self {
            Self::NoDeadline | Self::ProcessingPending { .. } => Ok(()),
            Self::Sealed { .. } => Err(TransitionError::conflict(
                "Cannot process sealed bids before the deadline",
            )),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum MessageLifecycle {
    Visible { body: String },
    Removed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MessageEvent {
    Remove,
}

impl MessageLifecycle {
    pub fn transition(self, event: MessageEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Visible { .. }, MessageEvent::Remove) => Ok(Self::Removed),
            (Self::Removed, MessageEvent::Remove) => {
                Err(TransitionError::conflict("Message is already removed"))
            }
        }
    }

    pub fn display_body(&self) -> &str {
        match self {
            Self::Visible { body } => body.as_str(),
            Self::Removed => "[Message removed]",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CachedSourcePhase {
    Empty,
    Loading,
    Fresh,
    Refreshing,
    Stale,
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CachedSourceEvent {
    BeginLoad,
    LoadOk,
    LoadErr,
    Expire,
    BeginRefresh,
    Invalidate,
}

impl CachedSourcePhase {
    pub fn transition(self, event: CachedSourceEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Empty | Self::Failed, CachedSourceEvent::BeginLoad) => Ok(Self::Loading),
            (Self::Loading | Self::Refreshing, CachedSourceEvent::LoadOk) => Ok(Self::Fresh),
            (Self::Loading, CachedSourceEvent::LoadErr) => Ok(Self::Failed),
            (Self::Refreshing, CachedSourceEvent::LoadErr) => Ok(Self::Stale),
            (Self::Fresh, CachedSourceEvent::Expire) => Ok(Self::Stale),
            (Self::Fresh | Self::Stale, CachedSourceEvent::BeginRefresh) => Ok(Self::Refreshing),
            (_, CachedSourceEvent::Invalidate) => Ok(Self::Empty),
            _ => Err(TransitionError::conflict(format!(
                "Invalid cached source transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WsGatewayState {
    Subscribing,
    Ready,
    Closing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WsGatewayEvent {
    Subscribed,
    Close,
}

impl WsGatewayState {
    pub fn transition(self, event: WsGatewayEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Subscribing, WsGatewayEvent::Subscribed) => Ok(Self::Ready),
            (Self::Subscribing | Self::Ready, WsGatewayEvent::Close) => Ok(Self::Closing),
            _ => Err(TransitionError::conflict(format!(
                "Invalid WS gateway transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionLiveness {
    Alive,
    AwaitingPong,
    Terminated,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionLivenessEvent {
    PingSent,
    PongReceived,
    Timeout,
    Close,
}

impl ConnectionLiveness {
    pub fn transition(self, event: ConnectionLivenessEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Alive, ConnectionLivenessEvent::PingSent) => Ok(Self::AwaitingPong),
            (Self::AwaitingPong, ConnectionLivenessEvent::PongReceived) => Ok(Self::Alive),
            (Self::AwaitingPong, ConnectionLivenessEvent::Timeout) => Ok(Self::Terminated),
            (Self::Alive | Self::AwaitingPong, ConnectionLivenessEvent::Close) => {
                Ok(Self::Terminated)
            }
            _ => Err(TransitionError::conflict(format!(
                "Invalid connection liveness transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum JobAttemptState {
    Pending,
    Running,
    Stale,
    Succeeded,
    DelayedBusy,
    RetryBackoff { attempt: u8, delay_ms: u64 },
    Failed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum JobAttemptEvent {
    Start,
    MarkStale,
    Succeed,
    Busy,
    ScheduleRetry { attempt: u8, delay_ms: u64 },
    Requeue,
    Fail,
}

impl JobAttemptState {
    pub fn transition(self, event: JobAttemptEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (
                Self::Pending | Self::DelayedBusy | Self::RetryBackoff { .. },
                JobAttemptEvent::Start,
            ) => Ok(Self::Running),
            (Self::Running, JobAttemptEvent::MarkStale) => Ok(Self::Stale),
            (Self::Running, JobAttemptEvent::Succeed) => Ok(Self::Succeeded),
            (Self::Running, JobAttemptEvent::Busy) => Ok(Self::DelayedBusy),
            (Self::Running | Self::Stale, JobAttemptEvent::ScheduleRetry { attempt, delay_ms }) => {
                Ok(Self::RetryBackoff { attempt, delay_ms })
            }
            (
                Self::Stale | Self::DelayedBusy | Self::RetryBackoff { .. },
                JobAttemptEvent::Requeue,
            ) => Ok(Self::Pending),
            (Self::Running | Self::Stale, JobAttemptEvent::Fail) => Ok(Self::Failed),
            _ => Err(TransitionError::conflict(format!(
                "Invalid job attempt transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RateLimitScope {
    Flood,
    Auth,
    Session,
    Network,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "decision", content = "scope", rename_all = "snake_case")]
pub enum RateLimitDecision {
    Allowed,
    Denied(RateLimitScope),
}

impl RateLimitDecision {
    pub const fn is_allowed(self) -> bool {
        matches!(self, Self::Allowed)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LiveHeartbeatStatus {
    NotStarted,
    Unverified,
    Idle,
    RawCollected,
    Ready,
    NeedsLogin,
    SourceError,
}

impl LiveHeartbeatStatus {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NotStarted => "not_started",
            Self::Unverified => "unverified",
            Self::Idle => "idle",
            Self::RawCollected => "raw_collected",
            Self::Ready => "ready",
            Self::NeedsLogin => "needs_login",
            Self::SourceError => "source_error",
        }
    }
}

impl FromStr for LiveHeartbeatStatus {
    type Err = TransitionError;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "not_started" => Ok(Self::NotStarted),
            "unverified" => Ok(Self::Unverified),
            "idle" => Ok(Self::Idle),
            "raw_collected" => Ok(Self::RawCollected),
            "ready" => Ok(Self::Ready),
            "needs_login" => Ok(Self::NeedsLogin),
            "source_error" => Ok(Self::SourceError),
            other => Err(TransitionError::conflict(format!(
                "Unknown live heartbeat status: {other}"
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "phase", rename_all = "snake_case")]
pub enum LiveEstimatePhase {
    Pregame,
    InGameRegulation { period: u8, clock_seconds: u32 },
    InGameHalftime,
    InGameOvertime,
    InGameOut,
    Final,
    MissingClock,
    Missing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GameDayWindowState {
    Closed,
    Open,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GameDayWindowEvent {
    Open,
    Close,
}

impl GameDayWindowState {
    pub fn transition(self, event: GameDayWindowEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Closed, GameDayWindowEvent::Open) => Ok(Self::Open),
            (Self::Open, GameDayWindowEvent::Close) => Ok(Self::Closed),
            _ => Err(TransitionError::conflict(format!(
                "Invalid game-day window transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HelperRouterState {
    NotReady,
    Subscribing,
    Ready,
    Interrupted,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HelperRouterEvent {
    BeginSubscribe,
    Subscribed,
    Interrupt,
    Close,
}

impl HelperRouterState {
    pub fn transition(self, event: HelperRouterEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::NotReady | Self::Interrupted, HelperRouterEvent::BeginSubscribe) => {
                Ok(Self::Subscribing)
            }
            (Self::Subscribing, HelperRouterEvent::Subscribed) => Ok(Self::Ready),
            (Self::Subscribing | Self::Ready, HelperRouterEvent::Interrupt) => {
                Ok(Self::Interrupted)
            }
            (
                Self::NotReady | Self::Subscribing | Self::Ready | Self::Interrupted,
                HelperRouterEvent::Close,
            ) => Ok(Self::Closed),
            _ => Err(TransitionError::conflict(format!(
                "Invalid helper router transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum HelperClientState {
    Unpaired,
    Paired,
    Connecting,
    Authenticating,
    Ready,
    ActiveJob { request_id: String },
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "event", rename_all = "snake_case")]
pub enum HelperClientEvent {
    Pair,
    Unpair,
    Connect,
    SocketOpened,
    Authenticated,
    StartJob { request_id: String },
    FinishJob,
    Disconnect,
    Close,
}

impl HelperClientState {
    pub fn transition(self, event: HelperClientEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Unpaired, HelperClientEvent::Pair) => Ok(Self::Paired),
            (Self::Paired, HelperClientEvent::Unpair) => Ok(Self::Unpaired),
            (Self::Paired, HelperClientEvent::Connect) => Ok(Self::Connecting),
            (Self::Connecting, HelperClientEvent::SocketOpened) => Ok(Self::Authenticating),
            (Self::Authenticating, HelperClientEvent::Authenticated) => Ok(Self::Ready),
            (Self::Ready, HelperClientEvent::StartJob { request_id }) => {
                Ok(Self::ActiveJob { request_id })
            }
            (Self::ActiveJob { .. }, HelperClientEvent::FinishJob) => Ok(Self::Ready),
            (
                Self::Connecting | Self::Authenticating | Self::Ready | Self::ActiveJob { .. },
                HelperClientEvent::Disconnect,
            ) => Ok(Self::Paired),
            (
                Self::Unpaired
                | Self::Paired
                | Self::Connecting
                | Self::Authenticating
                | Self::Ready
                | Self::ActiveJob { .. },
                HelperClientEvent::Close,
            ) => Ok(Self::Closed),
            (state, event) => Err(TransitionError::conflict(format!(
                "Invalid helper client transition: {:?} -> {:?}",
                state, event
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionProposalState {
    Pending,
    Saving,
    Done,
    Failed,
    Dismissed,
    Expired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionProposalEvent {
    Confirm,
    Succeed,
    Fail,
    Retry,
    Dismiss,
    Expire,
}

impl ActionProposalState {
    pub fn transition(self, event: ActionProposalEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Pending, ActionProposalEvent::Confirm) => Ok(Self::Saving),
            (Self::Saving, ActionProposalEvent::Succeed) => Ok(Self::Done),
            (Self::Saving, ActionProposalEvent::Fail) => Ok(Self::Failed),
            (Self::Failed, ActionProposalEvent::Retry) => Ok(Self::Saving),
            (Self::Pending | Self::Failed, ActionProposalEvent::Dismiss) => Ok(Self::Dismissed),
            (Self::Pending, ActionProposalEvent::Expire) => Ok(Self::Expired),
            _ => Err(TransitionError::conflict(format!(
                "Invalid action proposal transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

// ============================================================================
// 3. Frontend UI Explicit State Machines
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SavedMutationState {
    Idle,
    Pending,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SavedMutationEvent {
    Start,
    Done,
}

impl SavedMutationState {
    pub fn transition(self, event: SavedMutationEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Idle, SavedMutationEvent::Start) => Ok(Self::Pending),
            (Self::Pending, SavedMutationEvent::Done) => Ok(Self::Idle),
            _ => Err(TransitionError::conflict(format!(
                "Invalid saved mutation transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OnboardingFlow {
    Editing,
    Submitting,
    Done,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OnboardingFlowEvent {
    Submit,
    Fail,
    Complete,
    Reset,
}

impl OnboardingFlow {
    pub fn transition(self, event: OnboardingFlowEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Editing, OnboardingFlowEvent::Submit) => Ok(Self::Submitting),
            (Self::Submitting, OnboardingFlowEvent::Fail) => Ok(Self::Editing),
            (Self::Submitting, OnboardingFlowEvent::Complete) => Ok(Self::Done),
            (Self::Done, OnboardingFlowEvent::Reset) => Ok(Self::Editing),
            _ => Err(TransitionError::conflict(format!(
                "Invalid onboarding flow transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OnboardingAccount {
    Unknown,
    Checking,
    SignedIn,
    SignedOut,
    Authenticating,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OnboardingAccountEvent {
    Check,
    ResolvedSignedIn,
    ResolvedSignedOut,
    BeginAuth,
    AuthFailed,
    SignOut,
}

impl OnboardingAccount {
    pub fn transition(self, event: OnboardingAccountEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Unknown | Self::SignedOut, OnboardingAccountEvent::Check) => Ok(Self::Checking),
            (Self::Checking | Self::Authenticating, OnboardingAccountEvent::ResolvedSignedIn) => {
                Ok(Self::SignedIn)
            }
            (Self::Checking, OnboardingAccountEvent::ResolvedSignedOut) => Ok(Self::SignedOut),
            (Self::SignedOut, OnboardingAccountEvent::BeginAuth) => Ok(Self::Authenticating),
            (Self::Authenticating, OnboardingAccountEvent::AuthFailed) => Ok(Self::SignedOut),
            (Self::SignedIn, OnboardingAccountEvent::SignOut) => Ok(Self::SignedOut),
            _ => Err(TransitionError::conflict(format!(
                "Invalid onboarding account transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum DraftWsPhase {
    Connecting,
    Connected,
    Reconnecting { attempts: u32 },
    Stopped,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DraftWsEvent {
    Opened,
    Disconnected,
    Retry,
    Stop,
}

impl DraftWsPhase {
    pub fn transition(self, event: DraftWsEvent) -> Result<Self, TransitionError> {
        match (self, event) {
            (Self::Connecting | Self::Reconnecting { .. }, DraftWsEvent::Opened) => {
                Ok(Self::Connected)
            }
            (Self::Connecting | Self::Connected, DraftWsEvent::Disconnected) => {
                Ok(Self::Reconnecting { attempts: 1 })
            }
            (Self::Reconnecting { attempts }, DraftWsEvent::Disconnected | DraftWsEvent::Retry) => {
                Ok(Self::Reconnecting {
                    attempts: attempts.saturating_add(1),
                })
            }
            (Self::Stopped, DraftWsEvent::Retry) => Ok(Self::Connecting),
            (_, DraftWsEvent::Stop) => Ok(Self::Stopped),
            _ => Err(TransitionError::conflict(format!(
                "Invalid draft WS transition: {:?} -> {:?}",
                self, event
            ))),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draft_lifecycle_allows_only_listed_moves() {
        assert_eq!(
            DraftStatus::Active.transition(DraftEvent::Pause).unwrap(),
            DraftStatus::Paused
        );
        assert_eq!(
            DraftStatus::Active.transition(DraftEvent::Stall).unwrap(),
            DraftStatus::Stalled
        );
        assert_eq!(
            DraftStatus::Stalled.transition(DraftEvent::Pause).unwrap(),
            DraftStatus::Paused
        );
        assert_eq!(
            DraftStatus::Paused.transition(DraftEvent::Resume).unwrap(),
            DraftStatus::Active
        );
        assert_eq!(
            DraftStatus::Paused.transition(DraftEvent::Undo).unwrap(),
            DraftStatus::Paused
        );
        assert_eq!(
            DraftStatus::Active.transition(DraftEvent::Finish).unwrap(),
            DraftStatus::Complete
        );

        let err = DraftStatus::Active
            .transition(DraftEvent::Undo)
            .unwrap_err();
        assert_eq!(err.status, 409);
        assert_eq!(
            DraftStatus::Stalled
                .transition(DraftEvent::Pick)
                .unwrap_err()
                .status,
            409
        );
        assert_eq!(
            DraftStatus::Complete
                .transition(DraftEvent::Resume)
                .unwrap_err()
                .status,
            409
        );
        let msg = DraftStatus::Paused
            .transition(DraftEvent::Pick)
            .unwrap_err()
            .message;
        assert!(msg.contains("Cannot pick from paused"));
        let custom = DraftStatus::Active
            .transition_with(
                DraftEvent::Undo,
                Some("Custom message"),
                Some("CONFLICT_CUSTOM"),
            )
            .unwrap_err();
        assert_eq!(custom.message, "Custom message");
        assert_eq!(custom.code.as_deref(), Some("CONFLICT_CUSTOM"));
    }

    #[test]
    fn season_and_mfa_lifecycles_enforce_valid_transitions() {
        assert_eq!(
            derive_season_phase(false, 0, false, false, false),
            SeasonPhase::None
        );
        assert_eq!(
            derive_season_phase(true, 0, false, false, false),
            SeasonPhase::Regular
        );
        assert_eq!(
            derive_season_phase(true, 4, false, false, false),
            SeasonPhase::PlayoffsSemis
        );
        assert_eq!(
            derive_season_phase(true, 4, false, true, false),
            SeasonPhase::PlayoffsFinal
        );
        assert_eq!(
            derive_season_phase(true, 2, false, false, false),
            SeasonPhase::PlayoffsFinal
        );
        assert_eq!(
            derive_season_phase(true, 2, true, false, false),
            SeasonPhase::Archived
        );
        assert_eq!(
            derive_season_phase(true, 2, true, false, true),
            SeasonPhase::RolledOver
        );

        assert_eq!(
            SeasonPhase::None.transition(SeasonEvent::Create).unwrap(),
            SeasonPhase::Regular
        );
        assert_eq!(
            SeasonPhase::Regular.transition(SeasonEvent::Seed4).unwrap(),
            SeasonPhase::PlayoffsSemis
        );
        assert_eq!(
            SeasonPhase::PlayoffsSemis
                .transition(SeasonEvent::Advance)
                .unwrap(),
            SeasonPhase::PlayoffsFinal
        );
        assert_eq!(
            SeasonPhase::PlayoffsFinal
                .transition(SeasonEvent::Archive)
                .unwrap(),
            SeasonPhase::Archived
        );
        assert_eq!(
            SeasonPhase::Archived
                .transition(SeasonEvent::Rollover)
                .unwrap(),
            SeasonPhase::RolledOver
        );

        assert_eq!(
            SeasonPhase::PlayoffsSemis
                .transition(SeasonEvent::Archive)
                .unwrap_err()
                .status,
            409
        );
        assert_eq!(
            SeasonPhase::PlayoffsFinal
                .transition(SeasonEvent::ImportRegular)
                .unwrap_err()
                .status,
            409
        );
        let locked = SeasonPhase::Archived
            .transition_with(
                SeasonEvent::ActivateStats,
                Some("Locked"),
                Some("CONFLICT_LOCKED"),
            )
            .unwrap_err();
        assert_eq!(locked.status, 409);
        assert_eq!(locked.code.as_deref(), Some("CONFLICT_LOCKED"));

        assert_eq!(derive_mfa_state(false, false), MfaState::Disabled);
        assert_eq!(derive_mfa_state(true, false), MfaState::Pending);
        assert_eq!(derive_mfa_state(true, true), MfaState::Enabled);
        assert_eq!(
            MfaState::Disabled.transition(MfaEvent::Start).unwrap(),
            MfaState::Pending
        );
        assert_eq!(
            MfaState::Pending.transition(MfaEvent::Enable).unwrap(),
            MfaState::Enabled
        );
        assert_eq!(
            MfaState::Enabled.transition(MfaEvent::Disable).unwrap(),
            MfaState::Disabled
        );
        assert_eq!(
            MfaState::Pending
                .transition(MfaEvent::Disable)
                .unwrap_err()
                .status,
            409
        );
        assert_eq!(
            MfaState::Enabled
                .transition(MfaEvent::Start)
                .unwrap_err()
                .status,
            409
        );
    }

    #[test]
    fn claims_trades_and_reports_end_in_terminal_states() {
        for end in [ClaimStatus::Won, ClaimStatus::Lost, ClaimStatus::Cancelled] {
            for ev in [
                ClaimEvent::Edit,
                ClaimEvent::Win,
                ClaimEvent::Lose,
                ClaimEvent::Cancel,
            ] {
                assert!(!end.can(ev));
            }
        }
        for end in [
            TradeStatus::Accepted,
            TradeStatus::Rejected,
            TradeStatus::Cancelled,
            TradeStatus::Expired,
        ] {
            for ev in [TradeEvent::Accept, TradeEvent::Reject, TradeEvent::Cancel] {
                assert!(!end.can(ev));
            }
        }
        assert_eq!(
            ReportStatus::Open.transition(ReportEvent::Resolve).unwrap(),
            ReportStatus::Resolved
        );
        assert_eq!(
            ReportStatus::Resolved
                .transition(ReportEvent::Resolve)
                .unwrap_err()
                .status,
            409
        );
    }

    #[test]
    fn time_derived_phases_and_snake_order() {
        let now = 1_000_000;
        let mut d = DraftRecord {
            state: DraftState::Active { deadline: now + 1 },
            teams: vec!["a".into(), "b".into(), "c".into()],
            rounds: 2,
            clock_seconds: 90,
            picks: vec![],
            revision: 0,
            legacy_stalled: false,
        };
        assert_eq!(draft_phase(None, now), DraftPhase::None);
        assert_eq!(draft_phase(Some(&d), now), DraftPhase::Active);

        d.state = DraftState::Active { deadline: now };
        assert_eq!(draft_phase(Some(&d), now), DraftPhase::AwaitingAutopick);

        d.legacy_stalled = true;
        assert_eq!(draft_phase(Some(&d), now), DraftPhase::Stalled);

        d.legacy_stalled = false;
        d.state = DraftState::Stalled;
        assert_eq!(draft_phase(Some(&d), now), DraftPhase::Stalled);

        d.state = DraftState::Paused { remaining_ms: 5000 };
        assert_eq!(draft_phase(Some(&d), now), DraftPhase::Paused);

        assert_eq!(
            effective_trade_status(TradeStatus::Pending, now, now),
            TradeStatus::Expired
        );
        assert_eq!(
            effective_trade_status(TradeStatus::Pending, now + 1, now),
            TradeStatus::Pending
        );
        assert_eq!(
            effective_trade_status(TradeStatus::Accepted, 0, now),
            TradeStatus::Accepted
        );

        let mut order = Vec::new();
        for i in 0..6 {
            let owner = on_clock(&d).unwrap().to_string();
            order.push(owner.clone());
            d.picks.push(DraftPick {
                player: format!("p{i}"),
                owner,
                automatic: false,
            });
        }
        assert_eq!(order, vec!["a", "b", "c", "c", "b", "a"]);
        assert_eq!(on_clock(&d), None);
    }

    #[test]
    fn backend_ops_and_ui_state_machines_reject_illegal_moves() {
        assert_eq!(
            ServerLifecycle::Running
                .transition(ServerEvent::Stop)
                .unwrap(),
            ServerLifecycle::Draining
        );
        assert!(ServerLifecycle::Running
            .transition(ServerEvent::Close)
            .is_err());
        assert_eq!(
            ServerLifecycle::Draining
                .transition(ServerEvent::Close)
                .unwrap(),
            ServerLifecycle::Closed
        );
        assert!(ServerLifecycle::Closed
            .transition(ServerEvent::Stop)
            .is_err());

        assert_eq!(
            ProcessRole::from_str("worker").unwrap(),
            ProcessRole::Worker
        );
        assert!(!ProcessRole::Worker.runs_web());
        assert!(ProcessRole::Worker.runs_worker());

        assert!(RosterMutabilityGate::Open.ensure_mutable().is_ok());
        assert_eq!(
            RosterMutabilityGate::ArchivedReadOnly
                .ensure_mutable()
                .unwrap_err()
                .code
                .as_deref(),
            Some("CONFLICT_LOCKED")
        );

        assert!(WeekLockState::derive(Some(200), 100).ensure_open().is_ok());
        assert!(WeekLockState::derive(Some(100), 100).ensure_open().is_err());
        assert!(WeekLockState::derive(None, 100).ensure_open().is_err());

        assert_eq!(
            SavedMutationState::Idle
                .transition(SavedMutationEvent::Start)
                .unwrap(),
            SavedMutationState::Pending
        );
        assert!(SavedMutationState::Pending
            .transition(SavedMutationEvent::Start)
            .is_err());
    }
}
