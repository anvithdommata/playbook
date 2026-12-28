//! App-wide browser state: which workspace and page are showing, the player
//! filters, and the assistant drawer.
//! State is shared by event handlers through `Rc<RefCell<AppState>>`.

use std::cell::RefCell;
use std::rc::Rc;

use serde::{Deserialize, Serialize};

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
        saved_league_name: String,
    },
    SampleFixed {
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

/// The app-owned panel over the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum OverlayState {
    #[default]
    None,
    DrawerAssistant,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AssistantRequestState {
    #[default]
    Idle,
    Waiting {
        ask_seq: u64,
    },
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
    pub overlay: OverlayState,
    pub assistant_request: AssistantRequestState,
}

impl AppState {
    pub fn new_shared(route: Route, force_sample: bool) -> SharedState {
        let sample = force_sample || storage_get_json::<String>(STORAGE_DATA_MODE).as_deref() == Some("sample");
        let workspace = if sample {
            WorkspaceMode::SampleFixed { saved_week_backup: SAMPLE_WEEK }
        } else {
            WorkspaceMode::Saved {
                week: SAMPLE_WEEK,
                saved_league_name: "Saved leagues".into(),
            }
        };
        Rc::new(RefCell::new(Self {
            workspace,
            route,
            sample_league: "syndicate".into(),
            player_filters: PlayerFilters::default(),
            compare: Vec::new(),
            watch: storage_get_json(STORAGE_WATCH).unwrap_or_default(),
            overlay: OverlayState::None,
            assistant_request: AssistantRequestState::Idle,
        }))
    }

    /// Switches between saved leagues and the sample, keeping the saved week.
    pub fn use_sample(&mut self, sample: bool) {
        self.workspace = match (&self.workspace, sample) {
            (WorkspaceMode::Saved { week, .. }, true) => {
                WorkspaceMode::SampleFixed { saved_week_backup: *week }
            }
            (WorkspaceMode::SampleFixed { saved_week_backup, .. }, true) => WorkspaceMode::SampleFixed {
                saved_week_backup: *saved_week_backup,
            },
            (WorkspaceMode::SampleFixed { saved_week_backup, .. }, false) => WorkspaceMode::Saved {
                week: *saved_week_backup,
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
