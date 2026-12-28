//! App-wide browser state: which workspace and page are showing, the player
//! filters, and the lifecycles of the saved-league and assistant panels.
//! State is shared by event handlers through `Rc<RefCell<AppState>>`.

use std::cell::RefCell;
use std::collections::BTreeMap;
use std::rc::Rc;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::shell::Route;

pub const STORAGE_DATA_MODE: &str = "pb-data-mode";
pub const STORAGE_SELECTED_LEAGUE: &str = "pb-selected-league";
pub const STORAGE_WATCH: &str = "gl-watch";

/// The screenshot sample is always shown as one fixed week.
pub const SAMPLE_WEEK: u8 = 8;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct UserInfo {
    pub id: String,
    pub email: String,
    pub display_name: String,
    pub role: String,
    pub verified: bool,
    pub mfa_enabled: bool,
}

impl UserInfo {
    pub fn is_admin(&self) -> bool {
        self.role == "ADMIN"
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkspaceMode {
    Saved {
        week: u8,
        selected_league: Option<String>,
        saved_league_name: String,
    },
    SampleFixed {
        league_key: String,
        saved_week_backup: u8,
    },
}

impl WorkspaceMode {
    pub fn active_week(&self) -> u8 {
        match self {
            Self::Saved { week, .. } => *week,
            Self::SampleFixed { .. } => SAMPLE_WEEK,
        }
    }

    pub fn is_sample(&self) -> bool {
        matches!(self, Self::SampleFixed { .. })
    }
}

/// Which app-owned overlay is open. `return_focus` is a selector.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum OverlayState {
    #[default]
    None,
    PlayerCard { player_id:String, return_focus:Option<String> },
    DrawerAssistant {
        return_focus: Option<String>,
    },
    Onboarding {
        return_focus: Option<String>,
    },
}

impl OverlayState {
    /// Closes the overlay and returns the selector that should get focus back.
    pub fn close(&mut self) -> Option<String> {
        match std::mem::replace(self, Self::None) {
            Self::None => None,
            Self::PlayerCard { return_focus, .. } | Self::DrawerAssistant { return_focus } | Self::Onboarding { return_focus } => return_focus,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum DevSwitchState {
    #[default]
    Idle,
    Switching {
        target_role: String,
        seq: u64,
    },
    Failed(String),
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum AuthSessionState {
    #[default]
    Unknown,
    Loading,
    SignedOut {
        email_delivery: bool,
    },
    SignedIn {
        user: UserInfo,
        email_delivery: bool,
    },
    DevPreview {
        user: UserInfo,
        switch_state: DevSwitchState,
    },
}

impl AuthSessionState {
    pub fn user(&self) -> Option<&UserInfo> {
        match self {
            Self::SignedIn { user, .. } | Self::DevPreview { user, .. } => Some(user),
            Self::Unknown | Self::Loading | Self::SignedOut { .. } => None,
        }
    }

    pub fn is_signed_in(&self) -> bool {
        self.user().is_some()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SavedMutationState {
    #[default]
    Idle,
    Pending,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AssistantRequestState {
    #[default]
    Idle,
    Waiting {
        ask_seq: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Default)]
pub enum ProviderPanelState {
    #[default]
    Idle,
    Loading {
        seq: u64,
    },
    SignedOut,
    Error(String),
    Ready {
        data: Value,
    },
    Saving {
        seq: u64,
        data: Value,
    },
    Refreshing {
        seq: u64,
        data: Value,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum ActionCardState {
    #[default]
    Pending,
    Saving,
    Done,
    Failed(String),
    Dismissed,
    Expired,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum DraftWsClientState {
    #[default]
    Stopped,
    Connecting,
    Connected,
    Reconnecting {
        attempts: u32,
    },
}

#[derive(Debug, Clone, PartialEq, Default)]
pub enum FootballPanelState {
    #[default]
    Idle,
    Loading {
        gen: u64,
    },
    Ready {
        gen: u64,
        data: Value,
    },
    Refreshing {
        gen: u64,
        data: Value,
    },
    Failed {
        gen: u64,
    },
}

#[derive(Debug, Clone, PartialEq, Default)]
pub enum OnboardingFlowState {
    #[default]
    Editing,
    Submitting,
    Done(Value),
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum OnboardingAccountState {
    #[default]
    Unknown,
    Checking,
    SignedIn(UserInfo),
    SignedOut {
        register: bool,
        need_mfa: bool,
    },
    Authenticating,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct OnboardingState {
    pub flow: OnboardingFlowState,
    pub account: OnboardingAccountState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortKey {
    Projection,
    Delta,
    Name,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PlayerFilters {
    pub position: String,
    pub query: String,
    pub availability: String,
    pub nfl_team: String,
    pub health: String,
    pub min_points: String,
    pub max_points: String,
    pub sort: SortKey,
    pub sort_desc: bool,
}

impl Default for PlayerFilters {
    fn default() -> Self {
        Self {
            position: "ALL".into(),
            query: String::new(),
            availability: "all".into(),
            nfl_team: "ALL".into(),
            health: "all".into(),
            min_points: String::new(),
            max_points: String::new(),
            sort: SortKey::Projection,
            sort_desc: true,
        }
    }
}

impl PlayerFilters {
    /// The reset button clears every filter but keeps the chosen sort.
    pub fn reset(&mut self) {
        *self = Self { sort: self.sort, sort_desc: self.sort_desc, ..Self::default() };
    }

    /// Changing page clears the quick filters only.
    pub fn leave_page(&mut self) {
        self.position = "ALL".into();
        self.query.clear();
        self.availability = "all".into();
    }
}

pub type SharedState = Rc<RefCell<AppState>>;

#[derive(Debug, Clone)]
pub struct AppState {
    pub workspace: WorkspaceMode,
    pub route: Route,
    /// The sample matchup last chosen; kept while saved leagues are showing.
    pub sample_league: String,
    pub player_filters: PlayerFilters,
    /// Players ticked for comparison, at most two.
    pub compare: Vec<String>,
    pub watch: Vec<String>,
    pub player_card: PlayerCardState,
    pub overlay: OverlayState,
    pub auth: AuthSessionState,
    pub saved_mutation: SavedMutationState,
    pub assistant_request: AssistantRequestState,
    pub provider_panel: ProviderPanelState,
    pub action_cards: BTreeMap<String, ActionCardState>,
    pub draft_ws: DraftWsClientState,
    pub football_panel: FootballPanelState,
    pub onboarding: OnboardingState,
    seq_counter: u64,
}

impl AppState {
    pub fn new_shared(route: Route, force_sample: bool) -> SharedState {
        let sample_league = "syndicate".to_string();
        let sample = force_sample || storage_get_json::<String>(STORAGE_DATA_MODE).as_deref() == Some("sample");
        let workspace = if sample {
            WorkspaceMode::SampleFixed { league_key: sample_league.clone(), saved_week_backup: SAMPLE_WEEK }
        } else {
            WorkspaceMode::Saved {
                week: SAMPLE_WEEK,
                selected_league: load_selected_league(),
                saved_league_name: "Saved leagues".into(),
            }
        };
        Rc::new(RefCell::new(Self {
            workspace,
            route,
            sample_league,
            player_filters: PlayerFilters::default(),
            compare: Vec::new(),
            watch: storage_get_json(STORAGE_WATCH).unwrap_or_default(),
            overlay: OverlayState::None,
            player_card: PlayerCardState::default(),
            auth: AuthSessionState::Unknown,
            saved_mutation: SavedMutationState::Idle,
            assistant_request: AssistantRequestState::Idle,
            provider_panel: ProviderPanelState::Idle,
            action_cards: BTreeMap::new(),
            draft_ws: DraftWsClientState::Stopped,
            football_panel: FootballPanelState::Idle,
            onboarding: OnboardingState::default(),
            seq_counter: 0,
        }))
    }

    pub fn next_seq(&mut self) -> u64 {
        self.seq_counter += 1;
        self.seq_counter
    }

    /// Switches between saved leagues and the sample, keeping the saved week.
    pub fn use_sample(&mut self, sample: bool) {
        self.workspace = match (&self.workspace, sample) {
            (WorkspaceMode::Saved { week, .. }, true) => {
                WorkspaceMode::SampleFixed { league_key: self.sample_league.clone(), saved_week_backup: *week }
            }
            (WorkspaceMode::SampleFixed { saved_week_backup, .. }, true) => WorkspaceMode::SampleFixed {
                league_key: self.sample_league.clone(),
                saved_week_backup: *saved_week_backup,
            },
            (WorkspaceMode::SampleFixed { saved_week_backup, .. }, false) => WorkspaceMode::Saved {
                week: *saved_week_backup,
                selected_league: load_selected_league(),
                saved_league_name: "Saved leagues".into(),
            },
            (WorkspaceMode::Saved { .. }, false) => return,
        };
    }
}

fn local_storage() -> Option<web_sys::Storage> {
    web_sys::window()?.local_storage().ok().flatten()
}

pub fn storage_get(key: &str) -> Option<String> {
    local_storage()?.get_item(key).ok().flatten()
}

/// Storage may be blocked or full; the session still works without it.
pub fn storage_set(key: &str, value: &str) -> bool {
    local_storage().is_some_and(|s| s.set_item(key, value).is_ok())
}

pub fn storage_remove(key: &str) {
    if let Some(s) = local_storage() {
        let _ = s.remove_item(key);
    }
}

pub fn storage_get_json<T: for<'de> Deserialize<'de>>(key: &str) -> Option<T> {
    serde_json::from_str(&storage_get(key)?).ok()
}

pub fn storage_set_json<T: Serialize>(key: &str, value: &T) -> bool {
    serde_json::to_string(value).is_ok_and(|raw| storage_set(key, &raw))
}

pub fn load_selected_league() -> Option<String> {
    storage_get(STORAGE_SELECTED_LEAGUE).filter(|s| !s.is_empty())
}

pub fn save_selected_league(league_id: Option<&str>) {
    match league_id {
        Some(id) if !id.is_empty() => {
            storage_set(STORAGE_SELECTED_LEAGUE, id);
        }
        _ => storage_remove(STORAGE_SELECTED_LEAGUE),
    }
}

#[derive(Debug,Clone,Default)]
pub enum PlayerCardResearchState { #[default] Idle, Loading{seq:u64}, Ready{data:Value}, Failed(String) }
#[derive(Debug,Clone,Default)]
pub enum PlayerCardCompareState { #[default] Idle, Loading{seq:u64,target_id:String}, Ready{data:Value,target_id:String}, Failed(String) }
#[derive(Debug,Clone,Default)]
pub enum PlayerCardWatchState { #[default] NotWatched, Watched, Toggling, Failed(String) }
#[derive(Debug,Clone,Default)]
pub struct PlayerCardState {
 pub research:PlayerCardResearchState, pub compare:PlayerCardCompareState, pub watch:PlayerCardWatchState,
 pub active_tab:PlayerCardTab, pub season:i32, pub stat_group:StatGroup
}
#[derive(Debug,Clone,Copy,PartialEq,Eq,Default)]
pub enum PlayerCardTab { #[default] Overview,News,GameLog,Stats,Projections,Compare,Discussion }
impl PlayerCardTab {
 pub fn as_str(self)->&'static str { match self {Self::Overview=>"Overview",Self::News=>"News",Self::GameLog=>"Game log",Self::Stats=>"Stats",Self::Projections=>"Projections",Self::Compare=>"Compare",Self::Discussion=>"Discussion", } }
 pub fn parse(label:&str)->Self { match label {"Overview"=>Self::Overview,"News"=>Self::News,"Game log"=>Self::GameLog,"Stats"=>Self::Stats,"Projections"=>Self::Projections,"Compare"=>Self::Compare,"Discussion"=>Self::Discussion,_=>Self::default() } }
}
#[derive(Debug,Clone,Copy,PartialEq,Eq,Default)]
pub enum StatGroup { #[default] All,Passing,Rushing,Receiving,Fantasy }
impl StatGroup {
 pub fn as_str(self)->&'static str { match self {Self::All=>"All",Self::Passing=>"Passing",Self::Rushing=>"Rushing",Self::Receiving=>"Receiving",Self::Fantasy=>"Misc", } }
 pub fn parse(label:&str)->Self { match label {"All"=>Self::All,"Passing"=>Self::Passing,"Rushing"=>Self::Rushing,"Receiving"=>Self::Receiving,"Misc"=>Self::Fantasy,_=>Self::default() } }
}
