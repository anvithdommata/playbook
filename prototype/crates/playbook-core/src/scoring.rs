use crate::js::round2;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fmt;

pub const DEFAULT_ROSTER_LIMIT: usize = 16;
pub const MAX_IR_SLOTS: u8 = 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Position {
    QB,
    RB,
    WR,
    TE,
    K,
    DEF,
}

impl Position {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::QB => "QB",
            Self::RB => "RB",
            Self::WR => "WR",
            Self::TE => "TE",
            Self::K => "K",
            Self::DEF => "DEF",
        }
    }

    /// Reads the exact position codes used by the player catalog.
    pub fn from_code(code: &str) -> Option<Self> {
        match code {
            "QB" => Some(Self::QB),
            "RB" => Some(Self::RB),
            "WR" => Some(Self::WR),
            "TE" => Some(Self::TE),
            "K" => Some(Self::K),
            "DEF" => Some(Self::DEF),
            _ => None,
        }
    }
}

impl fmt::Display for Position {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeagueFormatConfig {
    #[serde(default)]
    pub kicker: bool,
    #[serde(default)]
    pub defense: bool,
    #[serde(default)]
    pub ir_slots: u8,
}

impl LeagueFormatConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.ir_slots > MAX_IR_SLOTS {
            return Err("Provide kicker/defense booleans and irSlots integer 0-4".to_string());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeagueLimits {
    pub max_teams: u32,
    pub roster_limit: usize,
    pub roster_size: usize,
    pub reserve_counts_toward_roster_limit: bool,
}

impl LeagueLimits {
    pub fn compute(
        max_teams: u32,
        config: &LeagueFormatConfig,
        reserve_counts_toward_roster_limit: bool,
    ) -> Self {
        let roster_limit = DEFAULT_ROSTER_LIMIT;
        let extra = if reserve_counts_toward_roster_limit {
            0
        } else {
            usize::from(config.ir_slots)
        };
        Self {
            max_teams,
            roster_limit,
            roster_size: roster_limit + extra,
            reserve_counts_toward_roster_limit,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RosterSlot {
    pub name: String,
    pub eligible: Vec<Position>,
    pub is_reserve: bool,
}

const BASE_SLOTS: [(&str, &[Position]); 7] = [
    ("QB", &[Position::QB]),
    ("RB1", &[Position::RB]),
    ("RB2", &[Position::RB]),
    ("WR1", &[Position::WR]),
    ("WR2", &[Position::WR]),
    ("TE", &[Position::TE]),
    ("FLEX", &[Position::RB, Position::WR, Position::TE]),
];
const RESERVE_POSITIONS: [Position; 6] = [
    Position::QB,
    Position::RB,
    Position::WR,
    Position::TE,
    Position::K,
    Position::DEF,
];

/// Every lineup slot of a league format in order, reserve (`IR1`..) slots last.
pub fn roster_slots(config: &LeagueFormatConfig) -> Vec<RosterSlot> {
    let slot = |name: String, eligible: &[Position], is_reserve| RosterSlot {
        name,
        eligible: eligible.to_vec(),
        is_reserve,
    };
    let mut out: Vec<RosterSlot> = BASE_SLOTS
        .iter()
        .map(|(name, eligible)| slot(name.to_string(), eligible, false))
        .collect();
    if config.kicker {
        out.push(slot("K".into(), &[Position::K], false));
    }
    if config.defense {
        out.push(slot("DEF".into(), &[Position::DEF], false));
    }
    out.extend((1..=config.ir_slots).map(|i| slot(format!("IR{i}"), &RESERVE_POSITIONS, true)));
    out
}

/// Names of every lineup slot of a league format, reserve slots included.
pub fn starting_slots(config: &LeagueFormatConfig) -> Vec<String> {
    roster_slots(config).into_iter().map(|s| s.name).collect()
}

/// True when position `pos` may fill `slot` in a league format that has every slot.
pub fn slot_matches(pos: &str, slot: &str) -> bool {
    let every_slot = LeagueFormatConfig {
        kicker: true,
        defense: true,
        ir_slots: MAX_IR_SLOTS,
    };
    Position::from_code(pos).is_some_and(|pos| {
        roster_slots(&every_slot)
            .iter()
            .any(|s| s.name == slot && s.eligible.contains(&pos))
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LineupEntry {
    pub player: String,
    pub slot: String,
}

/// Plans a roster move to `destination` (`"BENCH"` or a valid format slot).
/// Auto-swaps any displaced starter into the moved player's previous slot if eligible, else benches them.
pub fn plan_roster_move(
    lineup: &[LineupEntry],
    player: &str,
    destination: &str,
    catalog: &HashMap<String, String>,
    config: &LeagueFormatConfig,
) -> Result<Vec<LineupEntry>, String> {
    if destination == "BENCH" {
        return Ok(lineup
            .iter()
            .filter(|r| r.player != player)
            .cloned()
            .collect());
    }
    let format_slots = starting_slots(config);
    let accepts = |slot: &str, id: &str| {
        format_slots.iter().any(|s| s == slot)
            && catalog.get(id).is_some_and(|pos| slot_matches(pos, slot))
    };
    if !accepts(destination, player) {
        return Err("This player is not eligible for that slot.".to_string());
    }
    let from = lineup.iter().find(|r| r.player == player);
    if from.is_some_and(|f| f.slot == destination) {
        return Ok(lineup.to_vec());
    }
    let displaced = lineup.iter().find(|r| r.slot == destination);
    let mut result: Vec<LineupEntry> = lineup
        .iter()
        .filter(|r| r.player != player && r.slot != destination)
        .cloned()
        .collect();
    if let (Some(disp), Some(src)) = (displaced, from) {
        if accepts(&src.slot, &disp.player) {
            result.push(LineupEntry {
                player: disp.player.clone(),
                slot: src.slot.clone(),
            });
        }
    }
    result.push(LineupEntry {
        player: player.to_string(),
        slot: destination.to_string(),
    });
    Ok(result)
}

const OFFENSE_STAT_ERR: &str = "Provide every supported numeric stat, including explicit zeroes";
const SPECIAL_STAT_ERR: &str =
    "Provide every position-specific numeric stat as a nonnegative integer, including explicit zeroes";

/// PPR points per unit, summed in this order.
const OFFENSE_WEIGHTS: [(&str, f64); 10] = [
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
const KICKER_WEIGHTS: [(&str, f64); 6] = [
    ("fg0to39", 3.0),
    ("fg40to49", 4.0),
    ("fg50plus", 5.0),
    ("extraPoints", 1.0),
    ("missedFieldGoals", -1.0),
    ("missedExtraPoints", -1.0),
];
/// Points allowed is scored in bands, so it carries no weight here.
const DEFENSE_WEIGHTS: [(&str, f64); 7] = [
    ("sacks", 1.0),
    ("interceptions", 2.0),
    ("fumbleRecoveries", 2.0),
    ("touchdowns", 6.0),
    ("safeties", 2.0),
    ("blockedKicks", 2.0),
    ("pointsAllowed", 0.0),
];

fn points_allowed_bonus(points: f64) -> f64 {
    match points as i64 {
        0 => 10.0,
        1..=6 => 7.0,
        7..=13 => 4.0,
        14..=20 => 1.0,
        21..=27 => 0.0,
        28..=34 => -1.0,
        _ => -4.0,
    }
}

/// Sums weighted stats. The line must have exactly the listed keys, each accepted by `valid`.
fn weighted_sum(
    stats: &serde_json::Value,
    weights: &[(&str, f64)],
    valid: impl Fn(&str, f64) -> bool,
) -> Option<f64> {
    let map = stats.as_object().filter(|m| m.len() == weights.len())?;
    weights.iter().try_fold(0.0, |sum, (key, weight)| {
        let value = map.get(*key)?.as_f64().filter(|v| valid(key, *v))?;
        Some(sum + value * weight)
    })
}

/// Validates and scores a JSON stat line. `K` and `DEF` have their own stats; every other
/// position uses PPR offense.
pub fn score_stats_json(stats: &serde_json::Value, position: &str) -> Result<f64, String> {
    let count = |max: f64| move |v: f64| v.fract() == 0.0 && (0.0..=max).contains(&v);
    let special = |weights: &[(&str, f64)]| {
        weighted_sum(stats, weights, |_, v| count(1000.0)(v))
            .ok_or_else(|| SPECIAL_STAT_ERR.to_string())
    };
    match position {
        "K" => special(&KICKER_WEIGHTS),
        "DEF" => {
            let sum = special(&DEFENSE_WEIGHTS)?;
            let allowed = stats["pointsAllowed"].as_f64().unwrap_or_default();
            Ok(sum + points_allowed_bonus(allowed))
        }
        _ => weighted_sum(stats, &OFFENSE_WEIGHTS, |key, v| {
            if key.ends_with("Yards") {
                v.abs() <= 10_000.0
            } else {
                count(100.0)(v)
            }
        })
        .map(round2)
        .ok_or_else(|| OFFENSE_STAT_ERR.to_string()),
    }
}

/// Scores a team's starting lineup. Empty starters score `Some(0.0)`; ANY missing starter returns `None`.
pub fn score_team_lineup(starters: &[String], player_scores: &HashMap<String, f64>) -> Option<f64> {
    if starters.is_empty() {
        return Some(0.0);
    }
    let mut total = 0.0;
    for player in starters {
        let pts = *player_scores.get(player)?;
        if !pts.is_finite() {
            return None;
        }
        total += pts;
    }
    Some(round2(total))
}
