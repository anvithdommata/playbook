//! Sample workspace fixtures, 12-team PPR screenshot fixture, CSV prediction parser,
//! fuzzy command search, team color palettes, and local portrait registry.
//!
//! Compiles identically for native (`x86_64-pc-windows-gnu`) and `wasm32-unknown-unknown`.

use crate::js;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::OnceLock;

pub const SAMPLE_KEY: &str = "pb-sample-workspace-12ppr-v1";
pub const TEAM_FIXTURE_VERSION: &str = "user-12ppr-screenshot-v1";

pub const LEAGUE_SLOTS: [&str; 9] = ["QB", "RB", "RB", "WR", "WR", "TE", "FLEX", "D/ST", "K"];

/// Exact 9 starters from the user's 12-team PPR screenshot fixture.
pub const USER_STARTERS: [&str; 9] = [
    "sl_6804",       // QB: Jordan Love (GB)
    "bijan",         // RB: Bijan Robinson (ATL) Q
    "sl_9506",       // RB: Sean Tucker (TB)
    "sl_8167",       // WR: Christian Watson (GB)
    "sl_11632",      // WR: Malik Nabers (NYG)
    "bowers",        // TE: Brock Bowers (LV)
    "sl_13279",      // FLEX: Carnell Tate (TEN) Q
    "fx_def_kc",     // D/ST: Chiefs D/ST (KC)
    "fx_k_reichard", // K: Will Reichard (MIN)
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SampleCatalogPlayer {
    pub id: String,
    pub name: String,
    pub pos: String,
    #[serde(default)]
    pub team: String,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(rename = "asOf", alias = "as_of", default)]
    pub as_of: Option<String>,
    /// Only sample players that are missing from the catalog carry a demo projection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub projection: Option<f64>,
}

static SAMPLE_CATALOG_JSON: &str = include_str!("../data/sample-catalog.json");
static SAMPLE_CATALOG: OnceLock<Vec<SampleCatalogPlayer>> = OnceLock::new();

/// Lazily deserialized embedded sample player catalog (`../data/sample-catalog.json`).
pub fn sample_catalog() -> &'static [SampleCatalogPlayer] {
    SAMPLE_CATALOG.get_or_init(|| {
        serde_json::from_str(SAMPLE_CATALOG_JSON)
            .expect("embedded sample-catalog.json must be valid JSON")
    })
}

/// Everyone a practice workspace can use: the catalog, then sample players it does not list.
pub fn workspace_players() -> &'static [SampleCatalogPlayer] {
    static PLAYERS: OnceLock<Vec<SampleCatalogPlayer>> = OnceLock::new();
    PLAYERS.get_or_init(|| {
        let demo = SAMPLE_PLAYERS
            .iter()
            .filter(|d| catalog_player(d.id).is_none());
        let demo = demo.map(|d| SampleCatalogPlayer {
            id: d.id.into(),
            name: d.name.into(),
            pos: d.pos.into(),
            team: d.team.into(),
            provider: None,
            version: None,
            as_of: None,
            projection: Some(d.projection),
        });
        sample_catalog().iter().cloned().chain(demo).collect()
    })
}

/// Look up a player by ID in the embedded sample catalog.
pub fn catalog_player(id: &str) -> Option<&'static SampleCatalogPlayer> {
    sample_catalog().iter().find(|p| p.id == id)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SamplePlayer {
    pub id: &'static str,
    pub name: &'static str,
    pub team: &'static str,
    pub pos: &'static str,
    pub projection: f64,
    pub host: f64,
    pub opp: &'static str,
    pub time: &'static str,
    pub questionable: bool,
}

/// Exact 18 illustrative sample players from `prototype/dist/app.js`.
pub const SAMPLE_PLAYERS: [SamplePlayer; 18] = [
    SamplePlayer {
        id: "allen",
        name: "Josh Allen",
        team: "BUF",
        pos: "QB",
        projection: 24.6,
        host: 22.9,
        opp: "SEA",
        time: "4:25 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "jackson",
        name: "Lamar Jackson",
        team: "BAL",
        pos: "QB",
        projection: 23.1,
        host: 22.3,
        opp: "CLE",
        time: "1:00 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "bijan",
        name: "Bijan Robinson",
        team: "ATL",
        pos: "RB",
        projection: 21.8,
        host: 19.4,
        opp: "TB",
        time: "1:00 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "gibbs",
        name: "Jahmyr Gibbs",
        team: "DET",
        pos: "RB",
        projection: 20.6,
        host: 19.8,
        opp: "TEN",
        time: "1:00 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "jefferson",
        name: "Justin Jefferson",
        team: "MIN",
        pos: "WR",
        projection: 22.4,
        host: 19.6,
        opp: "LAR",
        time: "8:15 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "chase",
        name: "Ja\u{2019}Marr Chase",
        team: "CIN",
        pos: "WR",
        projection: 21.2,
        host: 20.1,
        opp: "PHI",
        time: "1:00 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "wilson",
        name: "Garrett Wilson",
        team: "NYJ",
        pos: "WR",
        projection: 18.3,
        host: 16.2,
        opp: "NE",
        time: "1:00 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "bowers",
        name: "Brock Bowers",
        team: "LV",
        pos: "TE",
        projection: 16.4,
        host: 14.8,
        opp: "KC",
        time: "4:25 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "cook",
        name: "James Cook",
        team: "BUF",
        pos: "RB",
        projection: 16.7,
        host: 15.1,
        opp: "SEA",
        time: "4:25 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "reed",
        name: "Jayden Reed",
        team: "GB",
        pos: "WR",
        projection: 15.6,
        host: 16.1,
        opp: "JAX",
        time: "1:00 PM",
        questionable: true,
    },
    SamplePlayer {
        id: "mcbride",
        name: "Trey McBride",
        team: "ARI",
        pos: "TE",
        projection: 15.9,
        host: 15.1,
        opp: "MIA",
        time: "1:00 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "mooney",
        name: "Darnell Mooney",
        team: "ATL",
        pos: "WR",
        projection: 14.8,
        host: 11.9,
        opp: "TB",
        time: "1:00 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "downs",
        name: "Josh Downs",
        team: "IND",
        pos: "WR",
        projection: 14.1,
        host: 11.8,
        opp: "HOU",
        time: "1:00 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "bigsby",
        name: "Tank Bigsby",
        team: "JAX",
        pos: "RB",
        projection: 13.2,
        host: 11.6,
        opp: "GB",
        time: "1:00 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "otton",
        name: "Cade Otton",
        team: "TB",
        pos: "TE",
        projection: 12.9,
        host: 10.5,
        opp: "ATL",
        time: "1:00 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "darnold",
        name: "Sam Darnold",
        team: "MIN",
        pos: "QB",
        projection: 17.8,
        host: 16.8,
        opp: "LAR",
        time: "8:15 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "shakir",
        name: "Khalil Shakir",
        team: "BUF",
        pos: "WR",
        projection: 12.8,
        host: 11.9,
        opp: "SEA",
        time: "4:25 PM",
        questionable: false,
    },
    SamplePlayer {
        id: "dell",
        name: "Tank Dell",
        team: "HOU",
        pos: "WR",
        projection: 11.9,
        host: 12.4,
        opp: "IND",
        time: "1:00 PM",
        questionable: false,
    },
];

pub fn sample_player(id: &str) -> Option<&'static SamplePlayer> {
    SAMPLE_PLAYERS.iter().find(|p| p.id == id)
}

/// Model projection for one of the 18 sample players, shifted from its week 8 value. A prediction
/// imported for the week replaces it.
pub fn sample_week_projection(
    id: &str,
    week: i32,
    imported: Option<&BTreeMap<String, f64>>,
) -> Option<f64> {
    let index = SAMPLE_PLAYERS.iter().position(|p| p.id == id)?;
    if let Some(points) = imported.and_then(|map| map.get(id)) {
        return Some(*points);
    }
    let weekly = f64::from(index as i32 % 5 - 2) * 0.45;
    Some(js::fixed(
        SAMPLE_PLAYERS[index].projection + f64::from(week - 8) * weekly,
        1,
    ))
}

/// Host projection for one of the 18 sample players, shifted from its week 8 value.
pub fn sample_week_host_projection(id: &str, week: i32) -> Option<f64> {
    Some(js::fixed(
        sample_player(id)?.host + f64::from(week - 8) * 0.2,
        1,
    ))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScreenshotInjury {
    pub status: String,
    pub label: String,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScreenshotPlayer {
    pub slot: String,
    pub actual: Option<f64>,
    #[serde(rename = "hostProjection")]
    pub host_projection: f64,
    #[serde(rename = "gameState")]
    pub game_state: String,
    #[serde(rename = "gameText")]
    pub game_text: String,
    #[serde(rename = "statLine")]
    pub stat_line: String,
    pub injury: Option<ScreenshotInjury>,
    pub source: String,
}

/// Exact ground-truth screenshot player entries from `sample-team-fixture.js`.
pub fn screenshot_players() -> BTreeMap<String, ScreenshotPlayer> {
    let mut map = BTreeMap::new();
    let src = || "From your screenshot".to_string();
    let q_inj = || {
        Some(ScreenshotInjury {
            status: "Q".to_string(),
            label: "Questionable".to_string(),
            source: src(),
        })
    };

    map.insert(
        "sl_6804".to_string(),
        ScreenshotPlayer {
            slot: "QB".to_string(),
            actual: Some(27.3),
            host_projection: 20.28,
            game_state: "final".to_string(),
            game_text: "vs MIA 28-7 Final".to_string(),
            stat_line: "215 YDS, 3 TOT TD".to_string(),
            injury: None,
            source: src(),
        },
    );
    map.insert(
        "bijan".to_string(),
        ScreenshotPlayer {
            slot: "RB".to_string(),
            actual: Some(11.5),
            host_projection: 18.87,
            game_state: "final".to_string(),
            game_text: "@WSH 22-21 Final".to_string(),
            stat_line: "68 YDS, FUM".to_string(),
            injury: q_inj(),
            source: src(),
        },
    );
    map.insert(
        "sl_9506".to_string(),
        ScreenshotPlayer {
            slot: "RB".to_string(),
            actual: Some(21.3),
            host_projection: 15.53,
            game_state: "final".to_string(),
            game_text: "vs NO 20-32 Final".to_string(),
            stat_line: "93 YDS, 2 TD".to_string(),
            injury: None,
            source: src(),
        },
    );
    map.insert(
        "sl_8167".to_string(),
        ScreenshotPlayer {
            slot: "WR".to_string(),
            actual: Some(17.6),
            host_projection: 16.62,
            game_state: "final".to_string(),
            game_text: "vs MIA 28-7 Final".to_string(),
            stat_line: "6 REC, 56 YDS, TD".to_string(),
            injury: None,
            source: src(),
        },
    );
    map.insert(
        "sl_11632".to_string(),
        ScreenshotPlayer {
            slot: "WR".to_string(),
            actual: Some(21.4),
            host_projection: 13.67,
            game_state: "final".to_string(),
            game_text: "vs CLE 21-13 Final".to_string(),
            stat_line: "6 REC, 94 YDS, TD".to_string(),
            injury: None,
            source: src(),
        },
    );
    map.insert(
        "bowers".to_string(),
        ScreenshotPlayer {
            slot: "TE".to_string(),
            actual: Some(20.0),
            host_projection: 13.39,
            game_state: "final".to_string(),
            game_text: "vs DEN 30-31 Final".to_string(),
            stat_line: "9 REC, 110 YDS".to_string(),
            injury: None,
            source: src(),
        },
    );
    map.insert(
        "sl_13279".to_string(),
        ScreenshotPlayer {
            slot: "FLEX".to_string(),
            actual: Some(5.1),
            host_projection: 16.84,
            game_state: "final".to_string(),
            game_text: "vs IND 20-14 Final".to_string(),
            stat_line: "3 REC, 21 YDS".to_string(),
            injury: q_inj(),
            source: src(),
        },
    );
    map.insert(
        "fx_def_kc".to_string(),
        ScreenshotPlayer {
            slot: "D/ST".to_string(),
            actual: None,
            host_projection: 8.34,
            game_state: "scheduled".to_string(),
            game_text: "vs NE Mon 8:15 PM".to_string(),
            stat_line: "Not played".to_string(),
            injury: None,
            source: src(),
        },
    );
    map.insert(
        "fx_k_reichard".to_string(),
        ScreenshotPlayer {
            slot: "K".to_string(),
            actual: Some(0.0),
            host_projection: 8.49,
            game_state: "in".to_string(),
            game_text: "DET 6-3, 3:27 1st".to_string(),
            stat_line: "0/0 FG, 0/0 XP".to_string(),
            injury: None,
            source: src(),
        },
    );
    map
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FictionalTeamSpec {
    pub code: &'static str,
    pub name: &'static str,
    pub offense: [&'static str; 7],
}

/// 11 fictional league teams with zero duplicates across all 12 teams and no overlap with `USER_STARTERS`.
pub const FICTIONAL_TEAMS: [FictionalTeamSpec; 11] = [
    FictionalTeamSpec {
        code: "F4F",
        name: "Fourth & Forever",
        offense: [
            "allen",
            "gibbs",
            "sl_8138",
            "jefferson",
            "sl_9493",
            "mcbride",
            "sl_11635",
        ],
    },
    FictionalTeamSpec {
        code: "RZR",
        name: "Red Zone Regulars",
        offense: [
            "jackson", "sl_4866", "sl_8150", "chase", "sl_7569", "sl_4217", "sl_9997",
        ],
    },
    FictionalTeamSpec {
        code: "SSC",
        name: "Sunday Scaries",
        offense: [
            "sl_6904", "sl_8155", "sl_9226", "sl_6786", "sl_5859", "sl_10859", "sl_9488",
        ],
    },
    FictionalTeamSpec {
        code: "TGL",
        name: "The Goal Line",
        offense: [
            "sl_6770", "sl_3198", "sl_6813", "sl_7547", "wilson", "sl_1466", "sl_8144",
        ],
    },
    FictionalTeamSpec {
        code: "BWB",
        name: "Bye Week Bandits",
        offense: [
            "sl_4046", "sl_5850", "sl_8151", "sl_8112", "sl_11631", "sl_5012", "sl_5846",
        ],
    },
    FictionalTeamSpec {
        code: "PKP",
        name: "Pocket Presence",
        offense: [
            "sl_11566", "sl_4035", "sl_12527", "sl_6801", "sl_7525", "sl_4033", "sl_2216",
        ],
    },
    FictionalTeamSpec {
        code: "TWC",
        name: "The Waiver Club",
        offense: [
            "sl_9758", "sl_7594", "sl_11584", "sl_4983", "sl_5927", "sl_8110", "sl_2133",
        ],
    },
    FictionalTeamSpec {
        code: "TMD",
        name: "Two Minute Drill",
        offense: [
            "sl_8183", "sl_5892", "sl_9224", "reed", "sl_8137", "sl_10236", "sl_4039",
        ],
    },
    FictionalTeamSpec {
        code: "NPI",
        name: "No Punt Intended",
        offense: [
            "sl_4892", "sl_4199", "sl_5967", "sl_11628", "sl_11620", "sl_4066", "sl_7543",
        ],
    },
    FictionalTeamSpec {
        code: "EZO",
        name: "End Zone Office",
        offense: [
            "sl_3294", "sl_8136", "sl_6790", "shakir", "downs", "sl_9484", "sl_8205",
        ],
    },
    FictionalTeamSpec {
        code: "GRU",
        name: "Gridiron Union",
        offense: [
            "sl_6797", "sl_7611", "sl_7588", "mooney", "sl_8142", "sl_5022", "sl_12507",
        ],
    },
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SampleLeagueTeam {
    pub id: usize,
    pub team: String,
    pub code: String,
    pub name: String,
    pub fictional: bool,
    pub bench_supplied: bool,
    pub roster: Vec<String>,
    pub starters: Vec<Option<String>>,
    pub points: Option<f64>,
}

pub fn league_teams() -> Vec<SampleLeagueTeam> {
    let mut teams = Vec::with_capacity(12);
    let user_roster: Vec<String> = USER_STARTERS.iter().map(|s| (*s).to_string()).collect();
    let user_starters: Vec<Option<String>> = USER_STARTERS
        .iter()
        .map(|s| Some((*s).to_string()))
        .collect();
    teams.push(SampleLeagueTeam {
        id: 0,
        team: "YOU".to_string(),
        code: "YOU".to_string(),
        name: "Your Team".to_string(),
        fictional: false,
        bench_supplied: false,
        roster: user_roster,
        starters: user_starters,
        points: None,
    });
    for (i, spec) in FICTIONAL_TEAMS.iter().enumerate() {
        let roster: Vec<String> = spec.offense.iter().map(|s| (*s).to_string()).collect();
        let mut starters: Vec<Option<String>> = spec
            .offense
            .iter()
            .map(|s| Some((*s).to_string()))
            .collect();
        starters.push(None);
        starters.push(None);
        teams.push(SampleLeagueTeam {
            id: i + 1,
            team: spec.code.to_string(),
            code: spec.code.to_string(),
            name: spec.name.to_string(),
            fictional: true,
            bench_supplied: false,
            roster,
            starters,
            points: None,
        });
    }
    teams
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SampleLeague {
    pub team: String,
    pub name: String,
    pub league_name: String,
    pub team_name: String,
    pub teams: usize,
    pub scoring: String,
    pub week_not_stated: bool,
    pub roster: Vec<String>,
    pub starters: Vec<String>,
    pub bench_supplied: bool,
    pub opponent: String,
    pub opponent_code: String,
    pub opponent_fictional: bool,
    pub opponent_projection: Option<f64>,
    pub opponent_roster: Vec<String>,
    pub opponent_starters: Vec<Option<String>>,
    pub league_teams: Vec<SampleLeagueTeam>,
    pub screenshot_players: BTreeMap<String, ScreenshotPlayer>,
    pub fixture_version: String,
}

fn make_league_entry(opponent_index: usize, label: &str) -> SampleLeague {
    let all_teams = league_teams();
    let own = &all_teams[0];
    let other = &all_teams[opponent_index];
    SampleLeague {
        team: own.code.clone(),
        name: label.to_string(),
        league_name: "12-Team PPR League".to_string(),
        team_name: own.name.clone(),
        teams: 12,
        scoring: "PPR".to_string(),
        week_not_stated: true,
        roster: own.roster.clone(),
        starters: USER_STARTERS.iter().map(|s| (*s).to_string()).collect(),
        bench_supplied: false,
        opponent: other.name.clone(),
        opponent_code: other.code.clone(),
        opponent_fictional: true,
        opponent_projection: None,
        opponent_roster: other.roster.clone(),
        opponent_starters: other.starters.clone(),
        league_teams: all_teams,
        screenshot_players: screenshot_players(),
        fixture_version: TEAM_FIXTURE_VERSION.to_string(),
    }
}

/// Historical selector keys (`syndicate`, `dynasty`) compatible with the shared navigation shell.
pub fn sample_leagues() -> BTreeMap<String, SampleLeague> {
    let mut map = BTreeMap::new();
    map.insert(
        "syndicate".to_string(),
        make_league_entry(1, "12-Team PPR · Your Team"),
    );
    map.insert(
        "dynasty".to_string(),
        make_league_entry(2, "12-Team PPR · Alt Opponent"),
    );
    map
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SampleLeagueMember {
    pub id: String,
    pub code: String,
    pub name: String,
    pub label: String,
    pub fictional: bool,
    pub is_user: bool,
    pub roster: Vec<String>,
}

/// Single source of truth for active sample-league ownership.
pub fn sample_league_members(
    league: &SampleLeague,
    practice: Option<&SampleWorkspaceState>,
) -> Vec<SampleLeagueMember> {
    let opp_code = practice.map_or(league.opponent_code.as_str(), |p| p.opponent_code.as_str());

    league
        .league_teams
        .iter()
        .map(|t| {
            let roster = if t.id == 0 {
                if let Some(p) = practice {
                    p.roster.clone()
                } else {
                    league.roster.clone()
                }
            } else if t.code == opp_code {
                if let Some(p) = practice {
                    p.other.clone()
                } else {
                    t.roster.clone()
                }
            } else {
                t.roster.clone()
            };
            SampleLeagueMember {
                id: if t.id == 0 {
                    "sample".to_string()
                } else {
                    format!("sample-{}", t.code)
                },
                code: t.code.clone(),
                name: t.name.clone(),
                label: if t.fictional {
                    format!("{} (fictional)", t.name)
                } else {
                    t.name.clone()
                },
                fictional: t.fictional,
                is_user: t.id == 0,
                roster,
            }
        })
        .collect()
}

pub fn sample_player_owner(
    id: &str,
    league: &SampleLeague,
    practice: Option<&SampleWorkspaceState>,
) -> Option<SampleLeagueMember> {
    sample_league_members(league, practice)
        .into_iter()
        .find(|m| m.roster.iter().any(|pid| pid == id))
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SeasonTeamStanding {
    pub id: usize,
    pub code: String,
    pub name: String,
    pub fictional: bool,
    pub wins: u32,
    pub losses: u32,
    pub ties: u32,
    pub pf: f64,
    pub pa: f64,
    pub played: u32,
    pub results: Vec<String>,
    pub faab: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SeasonGame {
    pub a: usize,
    pub b: usize,
    pub home: Option<f64>,
    pub away: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SeasonWeek {
    pub week: u8,
    pub lineup: Vec<String>,
    pub opponent_lineup: Vec<Option<String>>,
    pub points: BTreeMap<String, f64>,
    pub games: Vec<SeasonGame>,
    #[serde(default)]
    pub score: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SampleSeason {
    pub fixture_version: String,
    pub week_not_stated: bool,
    pub scoring: String,
    pub team_code: String,
    pub opponent_code: String,
    pub opponent_fictional: bool,
    pub slots: Vec<String>,
    pub screenshot_players: BTreeMap<String, ScreenshotPlayer>,
    pub teams: Vec<SeasonTeamStanding>,
    pub weeks: Vec<SeasonWeek>,
    pub completed_week: u8,
}

/// Build the 12-team PPR sample season (7 weeks, zero invented scores or records).
pub fn team_season(league: &SampleLeague) -> SampleSeason {
    let teams: Vec<SeasonTeamStanding> = league
        .league_teams
        .iter()
        .map(|t| SeasonTeamStanding {
            id: t.id,
            code: t.code.clone(),
            name: t.name.clone(),
            fictional: t.fictional,
            wins: 0,
            losses: 0,
            ties: 0,
            pf: 0.0,
            pa: 0.0,
            played: 0,
            results: Vec::new(),
            faab: 100,
        })
        .collect();

    let opp_id = league
        .league_teams
        .iter()
        .find(|t| t.code == league.opponent_code)
        .map(|t| t.id)
        .unwrap_or(1);

    let others: Vec<usize> = teams
        .iter()
        .filter(|t| t.id != 0 && t.id != opp_id)
        .map(|t| t.id)
        .collect();

    let mut base_pairs = vec![(0usize, opp_id)];
    for chunk in others.chunks(2) {
        if chunk.len() == 2 {
            base_pairs.push((chunk[0], chunk[1]));
        }
    }

    let weeks = (1u8..=7)
        .map(|week| SeasonWeek {
            week,
            lineup: league.starters.clone(),
            opponent_lineup: league.opponent_starters.clone(),
            points: BTreeMap::new(),
            games: base_pairs
                .iter()
                .map(|&(a, b)| SeasonGame {
                    a,
                    b,
                    home: None,
                    away: None,
                })
                .collect(),
            score: None,
        })
        .collect();

    SampleSeason {
        fixture_version: TEAM_FIXTURE_VERSION.to_string(),
        week_not_stated: true,
        scoring: "PPR".to_string(),
        team_code: league.team.clone(),
        opponent_code: league.opponent_code.clone(),
        opponent_fictional: true,
        slots: LEAGUE_SLOTS.iter().map(|s| (*s).to_string()).collect(),
        screenshot_players: screenshot_players(),
        teams,
        weeks,
        completed_week: 7,
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PracticeSeasonView {
    pub teams: Vec<SeasonTeamStanding>,
    pub standings: Vec<SeasonTeamStanding>,
    pub weeks: Vec<SeasonWeek>,
    pub incomplete: usize,
    pub lineup: Vec<String>,
    pub opponent_lineup: Vec<Option<String>>,
    pub values: Vec<Option<f64>>,
    pub home: Option<f64>,
    pub away: Option<f64>,
    pub opponent: String,
    pub is_final: bool,
    pub week_not_stated: bool,
    pub slots: Vec<String>,
    pub team_code: String,
    pub opponent_code: String,
    pub opponent_fictional: bool,
    pub scoring: String,
}

/// Lineup total to one decimal. Missing unless every slot has a player with a finite value.
fn lineup_total(values: &[Option<f64>], slots: usize) -> Option<f64> {
    let known: Option<Vec<f64>> = values.iter().map(|v| v.filter(|v| v.is_finite())).collect();
    known
        .filter(|v| v.len() == slots)
        .map(|v| js::round1(v.iter().fold(0.0, |sum, v| sum + v)))
}

/// Recalculate only the editable home team; all other supplied fictional scores stay frozen.
pub fn practice_season(
    base: &SampleSeason,
    workspace: &SampleWorkspaceState,
    week: u8,
) -> PracticeSeasonView {
    let expected = base.slots.len();
    let mut teams: Vec<SeasonTeamStanding> = base
        .teams
        .iter()
        .map(|t| SeasonTeamStanding {
            wins: 0,
            losses: 0,
            ties: 0,
            pf: 0.0,
            pa: 0.0,
            played: 0,
            ..t.clone()
        })
        .collect();
    let mut incomplete = 0usize;

    let weeks: Vec<SeasonWeek> = base
        .weeks
        .iter()
        .map(|w| {
            let lineup = workspace
                .weeks
                .get(&w.week)
                .cloned()
                .unwrap_or_else(|| w.lineup.clone());
            let points: Vec<_> = lineup.iter().map(|id| w.points.get(id).copied()).collect();
            let score = lineup_total(&points, expected);
            let games: Vec<SeasonGame> = w
                .games
                .iter()
                .map(|g| {
                    let mut ng = g.clone();
                    if ng.a == 0 {
                        ng.home = score;
                    } else if ng.b == 0 {
                        ng.away = score;
                    }
                    ng
                })
                .collect();

            for g in &games {
                match (g.home, g.away) {
                    (Some(h), Some(a)) if h.is_finite() && a.is_finite() => {
                        for (id, own, opp) in [(g.a, h, a), (g.b, a, h)] {
                            if let Some(t) = teams.get_mut(id) {
                                t.played += 1;
                                t.pf += own;
                                t.pa += opp;
                                if own > opp {
                                    t.wins += 1;
                                } else if own < opp {
                                    t.losses += 1;
                                } else {
                                    t.ties += 1;
                                }
                            }
                        }
                    }
                    _ => {
                        incomplete += 1;
                    }
                }
            }

            SeasonWeek {
                week: w.week,
                lineup,
                opponent_lineup: w.opponent_lineup.clone(),
                points: w.points.clone(),
                games,
                score,
            }
        })
        .collect();

    let mut standings = teams.clone();
    standings.sort_by(|a, b| {
        b.wins
            .cmp(&a.wins)
            .then_with(|| b.pf.partial_cmp(&a.pf).unwrap_or(std::cmp::Ordering::Equal))
    });

    let lineup = workspace
        .weeks
        .get(&week)
        .cloned()
        .unwrap_or_else(|| workspace.lineup.clone());
    let current = weeks.iter().find(|w| w.week == week);
    let has_current = current.is_some();
    let game = current.and_then(|w| w.games.iter().find(|g| g.a == 0 || g.b == 0));

    let opponent_lineup = if !workspace.opponent_starters.is_empty() {
        workspace.opponent_starters.clone()
    } else if let Some(c) = current {
        c.opponent_lineup.clone()
    } else {
        base.weeks
            .last()
            .map(|w| w.opponent_lineup.clone())
            .unwrap_or_default()
    };

    let sample_metric = |id: &str| workspace_players().iter().find(|p| p.id == id)?.projection;
    let values: Vec<Option<f64>> = lineup
        .iter()
        .map(|id| {
            if let Some(c) = current {
                c.points.get(id).copied()
            } else {
                sample_metric(id)
            }
        })
        .collect();

    let home = if let Some(c) = current {
        c.score
    } else {
        lineup_total(&values, expected)
    };
    let away = if let Some(g) = game {
        if g.a == 0 {
            g.away
        } else {
            g.home
        }
    } else {
        {
            let values: Vec<_> = opponent_lineup
                .iter()
                .map(|id| sample_metric(id.as_deref()?))
                .collect();
            lineup_total(&values, expected)
        }
    };

    let opponent_name = if let Some(g) = game {
        let opp_idx = if g.a == 0 { g.b } else { g.a };
        teams
            .get(opp_idx)
            .map(|t| t.name.clone())
            .unwrap_or_else(|| "Opponent".to_string())
    } else {
        teams
            .get(1)
            .map(|t| t.name.clone())
            .unwrap_or_else(|| "Opponent".to_string())
    };

    PracticeSeasonView {
        teams,
        standings,
        weeks,
        incomplete,
        lineup,
        opponent_lineup,
        values,
        home,
        away,
        opponent: opponent_name,
        is_final: has_current,
        week_not_stated: base.week_not_stated,
        slots: base.slots.clone(),
        team_code: base.team_code.clone(),
        opponent_code: base.opponent_code.clone(),
        opponent_fictional: base.opponent_fictional,
        scoring: base.scoring.clone(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SampleClaim {
    pub player: String,
    pub bid: i64,
}

/// A practice trade waiting for confirmation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SampleTrade {
    pub give: String,
    pub take: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LabSort {
    Name,
    #[default]
    Points,
}

/// One league's practice workspace, saved in the browser under [`SAMPLE_KEY`] by league key.
/// The JSON is the one the JavaScript app wrote, so workspaces already in a browser still open.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SampleWorkspaceState {
    pub version: u32,
    pub fixture_version: String,
    pub team: String,
    pub team_name: String,
    /// The league name, editable on the settings page.
    pub name: String,
    pub teams: usize,
    pub week_not_stated: bool,
    pub bench_supplied: bool,
    pub slots: Vec<String>,
    pub roster: Vec<String>,
    /// Starters for the week on screen; `weeks` keeps every edited week.
    pub lineup: Vec<String>,
    #[serde(default)]
    pub weeks: BTreeMap<u8, Vec<String>>,
    /// The opponent's roster and starters.
    pub other: Vec<String>,
    pub opponent_starters: Vec<Option<String>>,
    pub opponent_name: String,
    pub opponent_code: String,
    pub opponent_fictional: bool,
    /// Players on the ten teams that are neither yours nor the opponent's.
    #[serde(default)]
    pub league_other: Vec<String>,
    pub claims: Vec<SampleClaim>,
    pub moves: Vec<String>,
    pub messages: Vec<String>,
    pub queue: Vec<String>,
    pub picks: Vec<String>,
    pub paused: bool,
    pub budget: i64,
    #[serde(default)]
    pub review: Option<SampleTrade>,
    /// Bench player whose removal is waiting for confirmation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drop_review: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub draft_query: String,
    #[serde(default)]
    pub sort: LabSort,
}

fn rostered_by_others(league: &SampleLeague) -> Vec<String> {
    let others = league
        .league_teams
        .iter()
        .filter(|t| t.id != 0 && t.code != league.opponent_code);
    others.flat_map(|t| t.roster.iter().cloned()).collect()
}

impl SampleWorkspaceState {
    pub fn from_league(league: &SampleLeague) -> Self {
        Self {
            version: 1,
            fixture_version: TEAM_FIXTURE_VERSION.into(),
            team: league.team.clone(),
            team_name: league.team_name.clone(),
            name: league.league_name.clone(),
            teams: league.teams,
            week_not_stated: league.week_not_stated,
            bench_supplied: league.bench_supplied,
            slots: LEAGUE_SLOTS.map(String::from).to_vec(),
            roster: league.roster.clone(),
            lineup: league.starters.clone(),
            weeks: BTreeMap::new(),
            other: league.opponent_roster.clone(),
            opponent_starters: league.opponent_starters.clone(),
            opponent_name: league.opponent.clone(),
            opponent_code: league.opponent_code.clone(),
            opponent_fictional: league.opponent_fictional,
            league_other: rostered_by_others(league),
            claims: Vec::new(),
            moves: Vec::new(),
            messages: Vec::new(),
            queue: Vec::new(),
            picks: Vec::new(),
            paused: false,
            budget: 100,
            review: None,
            drop_review: None,
            draft_query: String::new(),
            sort: LabSort::Points,
        }
    }

    /// Opens the saved workspace on `week`, or a new one when nothing usable was saved for this
    /// version of the sample league.
    pub fn open(saved: Option<&serde_json::Value>, league: &SampleLeague, week: u8) -> Self {
        let mut s = saved
            .and_then(|v| Self::deserialize(v).ok())
            .filter(|s| {
                s.fixture_version == TEAM_FIXTURE_VERSION && s.is_playable(&s.lineup, league)
            })
            .unwrap_or_else(|| Self::from_league(league));
        if s.league_other.is_empty() {
            s.league_other = rostered_by_others(league);
        }
        match s.weeks.get(&week).filter(|ids| s.is_playable(ids, league)) {
            Some(ids) => s.lineup = ids.clone(),
            None => s.save_week(week),
        }
        s
    }

    fn is_playable(&self, lineup: &[String], league: &SampleLeague) -> bool {
        lineup.len() == league.starters.len() && lineup.iter().all(|id| self.roster.contains(id))
    }

    /// Stores the current starters as the plan for `week`.
    pub fn save_week(&mut self, week: u8) {
        self.weeks.insert(week, self.lineup.clone());
    }

    pub fn owned_elsewhere(&self) -> BTreeSet<String> {
        self.other
            .iter()
            .chain(&self.league_other)
            .cloned()
            .collect()
    }

    fn starts_in_a_saved_week(&self, id: &str) -> bool {
        self.weeks.values().any(|ids| ids.iter().any(|p| p == id))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SampleMutation {
    Swap { slot: usize },
    SetLineup { ids: Vec<String> },
    Drop { player: String },
    SubmitClaim { player: String, bid: i64 },
    CancelClaim { index: usize },
    ResolveClaims,
    ProposeTrade { give: String, take: String },
    ConfirmTrade,
    CancelTrade,
    Chat { body: String },
    Settings { name: String },
    DraftPick { player: String },
    DraftUndo,
    DraftPause,
    DraftQueue { player: String },
    DraftUnqueue { player: String },
}

pub fn eligible_for_slot(pos: &str, slot: &str) -> bool {
    match slot {
        "FLEX" => matches!(pos, "RB" | "WR" | "TE"),
        "D/ST" | "DEF" | "DST" => matches!(pos, "DEF" | "DST" | "D/ST"),
        _ => pos == slot,
    }
}

const PRACTICE_ROSTER_LIMIT: usize = 16;

/// Applies one edit to the practice workspace. A refused edit returns the message to show; it can
/// still clear a claim or trade review that no longer makes sense.
pub fn apply_sample_mutation(
    s: &mut SampleWorkspaceState,
    mutation: SampleMutation,
    players: &[SampleCatalogPlayer],
) -> Result<(), String> {
    let has = |ids: &[String], id: &str| ids.iter().any(|p| p == id);
    let find = |id: &str| players.iter().find(|p| p.id == id);
    let name = |id: &str| find(id).map_or_else(|| id.to_string(), |p| p.name.clone());
    let fits = |id: &str, slot: &str| find(id).is_some_and(|p| eligible_for_slot(&p.pos, slot));

    match mutation {
        SampleMutation::Swap { slot } => {
            let Some(label) = s.slots.get(slot) else {
                return Err("Choose a valid starting slot.".into());
            };
            let on_bench =
                |p: &&SampleCatalogPlayer| has(&s.roster, &p.id) && !has(&s.lineup, &p.id);
            if let Some(next) = players
                .iter()
                .filter(on_bench)
                .find(|p| eligible_for_slot(&p.pos, label))
            {
                let before = std::mem::replace(&mut s.lineup[slot], next.id.clone());
                s.moves
                    .insert(0, format!("Swapped {} for {}", name(&before), next.name));
            } else {
                let current = s.lineup[slot].clone();
                let trades_places = |j: &usize| {
                    *j != slot && fits(&s.lineup[*j], label) && fits(&current, &s.slots[*j])
                };
                let Some(other) = (0..s.lineup.len()).find(trades_places) else {
                    return Err(if s.bench_supplied {
                        "No eligible bench replacement. Use claims or trade to acquire one."
                    } else {
                        "No eligible replacement on your roster (bench not supplied)."
                    }
                    .into());
                };
                s.moves.insert(
                    0,
                    format!("Swapped {} and {}", name(&current), name(&s.lineup[other])),
                );
                s.lineup.swap(slot, other);
            }
        }
        SampleMutation::SetLineup { ids } => {
            let distinct = ids.iter().collect::<BTreeSet<_>>().len() == s.slots.len();
            let eligible = ids
                .iter()
                .zip(&s.slots)
                .all(|(id, slot)| has(&s.roster, id) && fits(id, slot));
            if ids.len() != s.slots.len() || !distinct || !eligible {
                return Err(format!(
                    "Choose {} distinct eligible roster players.",
                    s.slots.len()
                ));
            }
            s.lineup = ids;
            s.moves.insert(0, "Saved local lineup plan".into());
        }
        SampleMutation::Drop { player } => {
            if !has(&s.roster, &player) {
                return Err("Choose a roster player.".into());
            }
            if s.starts_in_a_saved_week(&player) || has(&s.lineup, &player) {
                return Err("Bench this player in every saved sample week before dropping.".into());
            }
            s.roster.retain(|id| *id != player);
            s.drop_review = None;
            s.moves.insert(0, format!("Dropped {}", name(&player)));
        }
        SampleMutation::SubmitClaim { player, bid } => {
            let target = find(&player).ok_or("Choose a free agent.")?;
            if has(&s.roster, &player) {
                return Err(format!(
                    "{} is already on your practice roster.",
                    target.name
                ));
            }
            if s.owned_elsewhere().contains(&player) {
                return Err(format!(
                    "{} is rostered on a fictional league team (fictional teams stay separate from free-agent claims). Choose an available free agent.",
                    target.name
                ));
            }
            if bid < 0 || bid > s.budget {
                return Err("Bid must fit remaining sample FAAB.".into());
            }
            if s.claims.iter().any(|c| c.player == player) {
                return Err("Cancel the existing claim before resubmitting.".into());
            }
            s.claims.push(SampleClaim { player, bid });
        }
        SampleMutation::CancelClaim { index } => {
            if index < s.claims.len() {
                s.claims.remove(index);
            }
        }
        SampleMutation::ResolveClaims => {
            if s.claims.is_empty() {
                return Err("No pending sample claims to process.".into());
            }
            let owned = s.owned_elsewhere();
            let mut awarded = false;
            for c in &s.claims {
                if c.bid <= s.budget
                    && !has(&s.roster, &c.player)
                    && !owned.contains(&c.player)
                    && s.roster.len() < PRACTICE_ROSTER_LIMIT
                {
                    s.roster.push(c.player.clone());
                    s.budget -= c.bid;
                    s.moves.insert(
                        0,
                        format!("Practice claim awarded: {} ${}", name(&c.player), c.bid),
                    );
                    awarded = true;
                }
            }
            s.claims.retain(|c| !has(&s.roster, &c.player));
            if !awarded {
                return Err("No pending claims could be awarded (check sample FAAB budget or 16-player roster limit).".into());
            }
        }
        SampleMutation::ProposeTrade { give, take } => {
            if !has(&s.roster, &give) || !has(&s.other, &take) {
                return Err("Choose a player from each roster.".into());
            }
            let slot_in = |ids: &[String]| {
                ids.iter()
                    .position(|id| *id == give)
                    .map(|i| s.slots[i].as_str())
            };
            let slot = slot_in(&s.lineup);
            if slot.is_some() || s.starts_in_a_saved_week(&give) {
                let replaces = slot.is_some_and(|slot| fits(&take, slot))
                    && s.weeks
                        .values()
                        .all(|ids| slot_in(ids).is_none_or(|slot| fits(&take, slot)));
                if !replaces {
                    return Err(format!(
                        "Bench {} first, or pick a {}-eligible player (practice only).",
                        find(&give).map_or("the outgoing player", |p| &p.name),
                        slot.unwrap_or("matching")
                    ));
                }
            }
            s.review = Some(SampleTrade { give, take });
        }
        SampleMutation::ConfirmTrade => {
            let SampleTrade { give, take } = s.review.take().ok_or("Review a trade first.")?;
            if !has(&s.roster, &give) || !has(&s.other, &take) {
                return Err("Selected trade players are no longer on those rosters.".into());
            }
            s.roster.retain(|id| *id != give);
            s.roster.push(take.clone());
            s.other.retain(|id| *id != take);
            s.other.push(give.clone());
            for id in s.lineup.iter_mut().chain(s.weeks.values_mut().flatten()) {
                if *id == give {
                    id.clone_from(&take);
                }
            }
            for id in s.opponent_starters.iter_mut().flatten() {
                if *id == take {
                    id.clone_from(&give);
                }
            }
            s.moves.insert(
                0,
                format!(
                    "Practice trade accepted (simulated): {} for {}",
                    name(&give),
                    name(&take)
                ),
            );
        }
        SampleMutation::CancelTrade => s.review = None,
        SampleMutation::Chat { body } => {
            let body = js::trim(&body);
            if body.is_empty() {
                return Err("Write a message.".into());
            }
            s.messages.push(js::truncate(body, 500).into());
        }
        SampleMutation::Settings { name } => {
            let name = js::truncate(js::trim(&name), 80);
            s.name = if name.is_empty() {
                "Sample league".into()
            } else {
                name.into()
            };
        }
        SampleMutation::DraftQueue { player } => {
            if find(&player).is_some() && !has(&s.picks, &player) && !has(&s.queue, &player) {
                s.queue.push(player);
            }
        }
        SampleMutation::DraftUnqueue { player } => s.queue.retain(|id| *id != player),
        SampleMutation::DraftPick { player } => {
            if s.paused {
                return Err("Resume the draft first.".into());
            }
            if find(&player).is_none() || has(&s.picks, &player) {
                return Err("Choose an undrafted player.".into());
            }
            s.queue.retain(|id| *id != player);
            s.picks.push(player);
        }
        SampleMutation::DraftUndo => {
            s.picks.pop();
        }
        SampleMutation::DraftPause => s.paused = !s.paused,
    }
    Ok(())
}

/// Parse a CSV string into rows, handling RFC-4180 quotes, doubled quotes, and CRLF/LF.
fn parse_csv_rows(text: &str) -> Result<Vec<Vec<String>>, String> {
    let chars: Vec<char> = text.chars().collect();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch == '"' {
            if quoted && i + 1 < chars.len() && chars[i + 1] == '"' {
                cell.push('"');
                i += 2;
                continue;
            } else if (!quoted && !cell.is_empty())
                || (quoted && i + 1 < chars.len() && !matches!(chars[i + 1], '\r' | '\n' | ','))
            {
                return Err("Malformed quoted field.".to_string());
            } else {
                quoted = !quoted;
            }
        } else if !quoted && ch == ',' {
            row.push(std::mem::take(&mut cell));
        } else if !quoted && (ch == '\n' || ch == '\r') {
            if ch == '\r' && i + 1 < chars.len() && chars[i + 1] == '\n' {
                i += 1;
            }
            row.push(std::mem::take(&mut cell));
            if row.iter().any(|c| !js::trim(c).is_empty()) {
                rows.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
        } else {
            cell.push(ch);
        }
        i += 1;
    }

    if quoted {
        return Err("Unclosed quoted field.".to_string());
    }
    row.push(cell);
    if row.iter().any(|c| !js::trim(c).is_empty()) {
        rows.push(row);
    }
    Ok(rows)
}

/// Parse user-uploaded predictions CSV (`player_id,projection`).
/// Handles UTF-8 BOM, CRLF, and quoted fields; rejects empty/non-numeric/below -100/above 200/duplicate/unknown/unclosed-quote/wrong-header.
pub fn parse_predictions_csv(
    csv: &str,
    valid_player_ids: &[&str],
) -> Result<BTreeMap<String, f64>, String> {
    let stripped = csv.strip_prefix('\u{FEFF}').unwrap_or(csv);
    let mut rows = parse_csv_rows(stripped)?;
    if rows.is_empty() {
        return Err("CSV needs player_id and projection columns.".to_string());
    }
    let header: Vec<String> = rows
        .remove(0)
        .into_iter()
        .map(|h| js::trim(&h).to_lowercase())
        .collect();
    let id_idx = header.iter().position(|h| h == "player_id");
    let proj_idx = header.iter().position(|h| h == "projection");
    let (Some(id_idx), Some(proj_idx)) = (id_idx, proj_idx) else {
        return Err("CSV needs player_id and projection columns.".to_string());
    };
    if rows.is_empty() {
        return Err("CSV has no prediction rows.".to_string());
    }

    let mut result = BTreeMap::new();
    for (row, number) in rows.iter().zip(2..) {
        let cell = |at: usize| row.get(at).map_or("", |c| js::trim(c));
        let (id, raw) = (cell(id_idx), cell(proj_idx));
        if !valid_player_ids.contains(&id) {
            return Err(format!(
                "Row {number}: unknown player_id. Use the template IDs."
            ));
        }
        let points = js::to_number(raw);
        if raw.is_empty() || !(-100.0..=200.0).contains(&points) {
            return Err(format!(
                "Row {number}: projection must be a number from -100 to 200."
            ));
        }
        if result.insert(id.to_string(), points).is_some() {
            return Err(format!("Row {number}: duplicate player_id {id}."));
        }
    }
    Ok(result)
}

/// Search rank, lower is better: 0 for an empty query, -100 for a prefix, the position of a
/// substring, 200 plus the spread of letters found in order, infinity for no match.
pub fn match_score(query: &str, target: &str) -> f64 {
    let units = |text: &str| text.to_lowercase().encode_utf16().collect::<Vec<u16>>();
    let (query, text) = (units(js::trim(query)), units(target));
    if query.is_empty() {
        return 0.0;
    }
    if text.starts_with(&query) {
        return -100.0;
    }
    if let Some(at) = text.windows(query.len()).position(|w| w == query) {
        return at as f64;
    }
    let mut wanted = query.iter().peekable();
    let found: Vec<usize> = (0..text.len())
        .filter(|&at| wanted.next_if(|c| **c == text[at]).is_some())
        .collect();
    match (wanted.peek(), &found[..]) {
        (None, [first, .., last]) => (200 + last - first) as f64,
        _ => f64::INFINITY,
    }
}

/// Primary, secondary, and ink hex colors for all 32 NFL teams (from `player-card.js`).
pub fn team_palette(team: &str) -> (&'static str, &'static str, &'static str) {
    match team.trim().to_ascii_uppercase().as_str() {
        "ARI" => ("#97233F", "#FFB612", "#FFFFFF"),
        "ATL" => ("#A71930", "#000000", "#FFFFFF"),
        "BAL" => ("#241773", "#9E7C0C", "#FFFFFF"),
        "BUF" => ("#00338D", "#C60C30", "#FFFFFF"),
        "CAR" => ("#0085CA", "#101820", "#FFFFFF"),
        "CHI" => ("#0B162A", "#C83803", "#FFFFFF"),
        "CIN" => ("#FB4F14", "#000000", "#FFFFFF"),
        "CLE" => ("#311D00", "#FF3C00", "#FFFFFF"),
        "DAL" => ("#003594", "#041E42", "#FFFFFF"),
        "DEN" => ("#FB4F14", "#002244", "#FFFFFF"),
        "DET" => ("#0076B6", "#B0B7BC", "#FFFFFF"),
        "GB" => ("#203731", "#FFB612", "#FFFFFF"),
        "HOU" => ("#03202F", "#A71930", "#FFFFFF"),
        "IND" => ("#002C5F", "#A2AAAD", "#FFFFFF"),
        "JAX" => ("#006778", "#D7A22A", "#FFFFFF"),
        "KC" => ("#E31837", "#FFB81C", "#FFFFFF"),
        "LAC" => ("#0080C6", "#FFC20E", "#FFFFFF"),
        "LAR" => ("#003594", "#FFA300", "#FFFFFF"),
        "LV" => ("#000000", "#A5ACAF", "#FFFFFF"),
        "MIA" => ("#008E97", "#FC4C02", "#FFFFFF"),
        "MIN" => ("#4F2683", "#FFC62F", "#FFFFFF"),
        "NE" => ("#002244", "#C60C30", "#FFFFFF"),
        "NO" => ("#D3BC8D", "#101820", "#111827"),
        "NYG" => ("#0B2265", "#A71930", "#FFFFFF"),
        "NYJ" => ("#125740", "#000000", "#FFFFFF"),
        "PHI" => ("#004C54", "#A5ACAF", "#FFFFFF"),
        "PIT" => ("#FFB612", "#101820", "#111827"),
        "SEA" => ("#002244", "#69BE28", "#FFFFFF"),
        "SF" => ("#AA0000", "#B3995D", "#FFFFFF"),
        "TB" => ("#D50A0A", "#0A0A08", "#FFFFFF"),
        "TEN" => ("#0C2340", "#4B92DB", "#FFFFFF"),
        "WAS" => ("#5A1414", "#FFB612", "#FFFFFF"),
        _ => ("#374151", "#9CA3AF", "#FFFFFF"),
    }
}

/// Exact cached local portrait IDs present in `dist/portraits/*.jpg` (from `player-card.js`).
pub const LOCAL_PORTRAITS: [&str; 72] = [
    "allen",
    "bigsby",
    "bijan",
    "bowers",
    "chase",
    "cook",
    "darnold",
    "dell",
    "downs",
    "gibbs",
    "jackson",
    "jefferson",
    "mcbride",
    "mooney",
    "otton",
    "reed",
    "shakir",
    "sl_10212",
    "sl_11157",
    "sl_11370",
    "sl_11581",
    "sl_11583",
    "sl_11600",
    "sl_11626",
    "sl_11646",
    "sl_11648",
    "sl_11806",
    "sl_12113",
    "sl_12473",
    "sl_12482",
    "sl_12501",
    "sl_12504",
    "sl_12526",
    "sl_12531",
    "sl_12797",
    "sl_12829",
    "sl_12884",
    "sl_12939",
    "sl_13013",
    "sl_13074",
    "sl_13179",
    "sl_13210",
    "sl_13353",
    "sl_13415",
    "sl_13770",
    "sl_2505",
    "sl_3239",
    "sl_4144",
    "sl_4274",
    "sl_4490",
    "sl_5850",
    "sl_5957",
    "sl_6175",
    "sl_6540",
    "sl_6804",
    "sl_6828",
    "sl_7531",
    "sl_7559",
    "sl_7594",
    "sl_7618",
    "sl_7694",
    "sl_8116",
    "sl_8147",
    "sl_8160",
    "sl_8167",
    "sl_8168",
    "sl_8204",
    "sl_827",
    "sl_9228",
    "sl_9481",
    "sl_9484",
    "wilson",
];

pub fn has_local_portrait(id: &str) -> bool {
    LOCAL_PORTRAITS.binary_search(&id).is_ok()
}
