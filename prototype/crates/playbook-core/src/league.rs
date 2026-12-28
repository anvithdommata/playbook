use crate::js::locale_compare;
use crate::state_machines::{ClaimEvent, ClaimStatus};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::cmp::{Ordering, Reverse};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScheduledMatchup {
    pub week: i64,
    pub home: String,
    pub away: String,
    pub stage: String,
}

/// Circle-method round-robin schedule matching `league-engine.mjs`.
pub fn round_robin(teams: &[String], weeks: usize) -> Vec<ScheduledMatchup> {
    if teams.len() < 2 || weeks == 0 {
        return Vec::new();
    }
    let mut ring: Vec<Option<String>> = teams.iter().cloned().map(Some).collect();
    if ring.len() % 2 == 1 {
        ring.push(None);
    }
    let n = ring.len();
    let mut rounds: Vec<Vec<(String, String)>> = Vec::with_capacity(n - 1);
    for _ in 0..(n - 1) {
        let mut pairs = Vec::with_capacity(n / 2);
        for i in 0..(n / 2) {
            if let (Some(a), Some(b)) = (&ring[i], &ring[n - 1 - i]) {
                pairs.push((a.clone(), b.clone()));
            }
        }
        rounds.push(pairs);
        let last = ring.pop().expect("ring is non-empty");
        ring.insert(1, last);
    }
    let mut out = Vec::new();
    for i in 0..weeks {
        for (a, b) in &rounds[i % rounds.len()] {
            let (home, away) = if i % 2 == 1 {
                (a.clone(), b.clone())
            } else {
                (b.clone(), a.clone())
            };
            out.push(ScheduledMatchup {
                week: (i + 1) as i64,
                home,
                away,
                stage: "REGULAR".to_string(),
            });
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletedMatchup {
    pub week: i64,
    pub home: String,
    pub away: String,
    pub stage: String,
    pub home_score: Option<f64>,
    pub away_score: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StandingRow {
    pub owner: String,
    pub wins: u32,
    pub losses: u32,
    pub ties: u32,
    pub points_for: f64,
    pub points_against: f64,
}

/// Computes standings from completed `REGULAR` matchups with exact tiebreakers:
/// 1. `wins + ties / 2.0` DESC
/// 2. `points_for` DESC
/// 3. `points_against` ASC
/// 4. `owner` in `localeCompare` order
pub fn compute_standings(teams: &[String], matchups: &[CompletedMatchup]) -> Vec<StandingRow> {
    let mut by_owner: HashMap<&str, usize> = HashMap::with_capacity(teams.len());
    let mut table: Vec<StandingRow> = Vec::with_capacity(teams.len());
    for (idx, owner) in teams.iter().enumerate() {
        by_owner.insert(owner.as_str(), idx);
        table.push(StandingRow {
            owner: owner.clone(),
            wins: 0,
            losses: 0,
            ties: 0,
            points_for: 0.0,
            points_against: 0.0,
        });
    }

    for g in matchups {
        if g.stage != "REGULAR" {
            continue;
        }
        let (Some(hs), Some(as_)) = (g.home_score, g.away_score) else {
            continue;
        };
        let (Some(&hi), Some(&ai)) = (by_owner.get(g.home.as_str()), by_owner.get(g.away.as_str()))
        else {
            continue;
        };
        table[hi].points_for += hs;
        table[hi].points_against += as_;
        table[ai].points_for += as_;
        table[ai].points_against += hs;
        if hs == as_ {
            table[hi].ties += 1;
            table[ai].ties += 1;
        } else if hs > as_ {
            table[hi].wins += 1;
            table[ai].losses += 1;
        } else {
            table[ai].wins += 1;
            table[hi].losses += 1;
        }
    }

    let descending = |a: f64, b: f64| b.partial_cmp(&a).unwrap_or(Ordering::Equal);
    table.sort_by(|a, b| {
        let record = |row: &StandingRow| f64::from(row.wins) + f64::from(row.ties) / 2.0;
        descending(record(a), record(b))
            .then_with(|| descending(a.points_for, b.points_for))
            .then_with(|| descending(b.points_against, a.points_against))
            .then_with(|| locale_compare(&a.owner, &b.owner))
    });
    table
}

/// Seeds 2-team or 4-team playoffs from final regular-season standings.
pub fn seed_playoffs(
    standings: &[StandingRow],
    count: usize,
    regular_weeks: i64,
) -> Result<Vec<ScheduledMatchup>, String> {
    let playoff_weeks = match count {
        2 => 1,
        4 => 2,
        _ => return Err("Use two or four playoff teams within 18 weeks".to_string()),
    };
    if count > standings.len() || regular_weeks + playoff_weeks > 18 {
        return Err("Use two or four playoff teams within 18 weeks".to_string());
    }
    let mut matchups = Vec::with_capacity(count / 2);
    for i in 0..(count / 2) {
        matchups.push(ScheduledMatchup {
            week: regular_weeks + 1,
            home: standings[i].owner.clone(),
            away: standings[count - 1 - i].owner.clone(),
            stage: "PLAYOFF".to_string(),
        });
    }
    Ok(matchups)
}

fn playoff_winner<'a>(standings: &[StandingRow], game: &'a CompletedMatchup) -> Option<&'a str> {
    let (hs, as_) = (game.home_score?, game.away_score?);
    if hs > as_ {
        return Some(game.home.as_str());
    }
    if as_ > hs {
        return Some(game.away.as_str());
    }
    let seed = |owner: &str| standings.iter().position(|s| s.owner == owner);
    // `None` (not in the standings) sorts before every seed, as `indexOf` returning -1 does.
    Some(if seed(&game.home) < seed(&game.away) {
        &game.home
    } else {
        &game.away
    })
}

/// Advances a completed 4-team semifinal round into the championship `FINAL` matchup.
/// Ties are broken by higher regular-season seed (earlier index in `standings`).
pub fn advance_playoffs(
    standings: &[StandingRow],
    semis: &[CompletedMatchup],
    regular_weeks: i64,
) -> Result<ScheduledMatchup, String> {
    let semi_games: Vec<&CompletedMatchup> = semis
        .iter()
        .filter(|g| g.stage == "PLAYOFF" && g.week == regular_weeks + 1)
        .collect();
    if semi_games.len() != 2 {
        return Err("Complete semifinals first; final may already exist".to_string());
    }
    let Some(w0) = playoff_winner(standings, semi_games[0]) else {
        return Err("Complete semifinals first; final may already exist".to_string());
    };
    let Some(w1) = playoff_winner(standings, semi_games[1]) else {
        return Err("Complete semifinals first; final may already exist".to_string());
    };
    Ok(ScheduledMatchup {
        week: regular_weeks + 2,
        home: w0.to_string(),
        away: w1.to_string(),
        stage: "FINAL".to_string(),
    })
}

/// Derives the season champion from the completed final matchup, if any.
pub fn playoff_champion(
    standings: &[StandingRow],
    matchups: &[CompletedMatchup],
    playoff_teams: i64,
) -> Option<String> {
    let final_game = matchups
        .iter()
        .find(|g| g.stage == "FINAL" || (playoff_teams == 2 && g.stage == "PLAYOFF"))?;
    playoff_winner(standings, final_game).map(str::to_string)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingClaim {
    pub id: String,
    pub user_id: String,
    pub player: String,
    pub bid: i64,
    pub priority: i64,
    pub created: i64,
    pub drop_player: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SettledClaim {
    pub claim: PendingClaim,
    pub status: ClaimStatus,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WaiverSettlement {
    pub results: Vec<SettledClaim>,
    pub ownership_after: HashMap<String, String>,
    pub spent_by_user: HashMap<String, i64>,
    pub won_count: usize,
}

/// Deterministic FAAB waiver priority solver matching `league-engine.mjs`:
/// - Inter-team competition is ordered by `bid DESC, created ASC, id ASC`.
/// - Within any single team, an earlier `(priority, created, id)` claim always resolves first.
/// - Contingent drops must still be owned by the claimant and not locked in an open-week lineup.
pub fn resolve_waiver_claims(
    claims: &[PendingClaim],
    ownership: &HashMap<String, String>,
    budgets: &HashMap<String, i64>,
    locked_starters: &HashSet<String>,
    roster_size: usize,
) -> WaiverSettlement {
    let mut remaining: Vec<PendingClaim> = claims.to_vec();
    remaining.sort_by(|a, b| {
        Reverse(a.bid)
            .cmp(&Reverse(b.bid))
            .then_with(|| a.created.cmp(&b.created))
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut after = ownership.clone();
    let mut size: HashMap<String, usize> = HashMap::new();
    for owner in ownership.values() {
        *size.entry(owner.clone()).or_insert(0) += 1;
    }
    let mut spent: HashMap<String, i64> = HashMap::new();
    let mut results: Vec<SettledClaim> = Vec::with_capacity(remaining.len());
    let mut won_count = 0usize;

    while !remaining.is_empty() {
        let next_idx = remaining
            .iter()
            .position(|c| {
                !remaining.iter().any(|p| {
                    p.user_id == c.user_id
                        && (p.priority, p.created, p.id.as_str())
                            < (c.priority, c.created, c.id.as_str())
                })
            })
            .expect("non-empty remaining has a minimal-priority claim per user");
        let c = remaining.remove(next_idx);
        let held = *size.get(&c.user_id).unwrap_or(&0);
        let remaining_budget = budgets.get(&c.user_id).copied().unwrap_or(0)
            - spent.get(&c.user_id).copied().unwrap_or(0);
        let drop_ok = match &c.drop_player {
            Some(drop) => {
                after.get(drop).map(String::as_str) == Some(c.user_id.as_str())
                    && !locked_starters.contains(drop)
            }
            None => held < roster_size,
        };
        let win = !after.contains_key(&c.player) && remaining_budget >= c.bid && drop_ok;
        if win {
            if let Some(drop) = &c.drop_player {
                after.remove(drop);
            }
            after.insert(c.player.clone(), c.user_id.clone());
            size.insert(
                c.user_id.clone(),
                held + if c.drop_player.is_some() { 0 } else { 1 },
            );
            *spent.entry(c.user_id.clone()).or_insert(0) += c.bid;
            won_count += 1;
        }
        let status = ClaimStatus::Pending
            .transition(if win {
                ClaimEvent::Win
            } else {
                ClaimEvent::Lose
            })
            .expect("PENDING transitions to WON or LOST");
        results.push(SettledClaim { claim: c, status });
    }

    WaiverSettlement {
        results,
        ownership_after: after,
        spent_by_user: spent,
        won_count,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LineupCheckSeverity {
    Bad,
    Warn,
    Info,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LineupCheckSlot {
    pub slot: String,
    pub player_name: Option<String>,
    pub bye_week: Option<u8>,
    pub out_for_game: bool,
    pub injury_status: Option<String>,
    pub injury_source: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct LineupCheckIssue {
    pub severity: LineupCheckSeverity,
    pub slot: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
}

fn severe_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)^(out|o|ir|injured reserve|pup|suspended|sus|nfi|cov)").unwrap()
    })
}

fn doubtful_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^(doubtful|d)$").unwrap())
}

fn questionable_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^(questionable|q)$").unwrap())
}

/// Checks starters for empty slots, bye weeks, live out-for-game flags, and injury designations.
pub fn check_lineup(starters: &[LineupCheckSlot], week: u8) -> Vec<LineupCheckIssue> {
    let mut alerts = Vec::new();
    for entry in starters {
        let Some(name) = entry.player_name.as_deref() else {
            alerts.push(LineupCheckIssue {
                severity: LineupCheckSeverity::Bad,
                slot: entry.slot.clone(),
                message: format!("{} slot is empty", entry.slot),
                source: None,
            });
            continue;
        };
        if entry.bye_week == Some(week) {
            alerts.push(LineupCheckIssue {
                severity: LineupCheckSeverity::Bad,
                slot: entry.slot.clone(),
                message: format!("{name} is on bye in week {week}"),
                source: None,
            });
            continue;
        }
        if entry.out_for_game {
            alerts.push(LineupCheckIssue {
                severity: LineupCheckSeverity::Bad,
                slot: entry.slot.clone(),
                message: format!("{name} is out for this game (live source)"),
                source: None,
            });
            continue;
        }
        let Some(status) = entry.injury_status.as_deref().filter(|s| !s.is_empty()) else {
            continue;
        };
        let source = Some(
            entry
                .injury_source
                .clone()
                .unwrap_or_else(|| "Sleeper".to_string()),
        );
        if severe_re().is_match(status) {
            alerts.push(LineupCheckIssue {
                severity: LineupCheckSeverity::Bad,
                slot: entry.slot.clone(),
                message: format!("{name} is listed {status}"),
                source,
            });
        } else if doubtful_re().is_match(status) {
            alerts.push(LineupCheckIssue {
                severity: LineupCheckSeverity::Warn,
                slot: entry.slot.clone(),
                message: format!("{name} is listed doubtful"),
                source,
            });
        } else if questionable_re().is_match(status) {
            alerts.push(LineupCheckIssue {
                severity: LineupCheckSeverity::Info,
                slot: entry.slot.clone(),
                message: format!("{name} is listed questionable"),
                source,
            });
        } else {
            alerts.push(LineupCheckIssue {
                severity: LineupCheckSeverity::Info,
                slot: entry.slot.clone(),
                message: format!("{name}: {status}"),
                source,
            });
        }
    }
    alerts.sort_by_key(|a| a.severity);
    alerts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_robin_even_and_odd_teams() {
        let teams: Vec<String> = ["a", "b", "c", "d"].iter().map(|s| s.to_string()).collect();
        let sched = round_robin(&teams, 3);
        assert_eq!(sched.len(), 6);
        // Week 1 has 2 games with all 4 teams
        let w1: Vec<&ScheduledMatchup> = sched.iter().filter(|m| m.week == 1).collect();
        assert_eq!(w1.len(), 2);

        let odd: Vec<String> = ["a", "b", "c"].iter().map(|s| s.to_string()).collect();
        let odd_sched = round_robin(&odd, 3);
        assert_eq!(odd_sched.len(), 3);
    }

    #[test]
    fn standings_tiebreakers_and_playoff_advancement() {
        let teams: Vec<String> = ["t1", "t2", "t3", "t4"]
            .iter()
            .map(|s| s.to_string())
            .collect();
        let games = vec![
            CompletedMatchup {
                week: 1,
                home: "t1".into(),
                away: "t2".into(),
                stage: "REGULAR".into(),
                home_score: Some(120.0),
                away_score: Some(100.0),
            },
            CompletedMatchup {
                week: 1,
                home: "t3".into(),
                away: "t4".into(),
                stage: "REGULAR".into(),
                home_score: Some(110.0),
                away_score: Some(90.0),
            },
        ];
        let standings = compute_standings(&teams, &games);
        assert_eq!(
            standings
                .iter()
                .map(|s| s.owner.as_str())
                .collect::<Vec<_>>(),
            vec!["t1", "t3", "t2", "t4"]
        );

        let semis = seed_playoffs(&standings, 4, 14).unwrap();
        assert_eq!(semis.len(), 2);
        assert_eq!(
            (semis[0].home.as_str(), semis[0].away.as_str()),
            ("t1", "t4")
        );
        assert_eq!(
            (semis[1].home.as_str(), semis[1].away.as_str()),
            ("t3", "t2")
        );

        // Tie in semi 0 goes to higher seed (t1); outright win in semi 1 goes to t2
        let completed_semis = vec![
            CompletedMatchup {
                week: 15,
                home: "t1".into(),
                away: "t4".into(),
                stage: "PLAYOFF".into(),
                home_score: Some(105.0),
                away_score: Some(105.0),
            },
            CompletedMatchup {
                week: 15,
                home: "t3".into(),
                away: "t2".into(),
                stage: "PLAYOFF".into(),
                home_score: Some(99.0),
                away_score: Some(101.0),
            },
        ];
        let final_game = advance_playoffs(&standings, &completed_semis, 14).unwrap();
        assert_eq!(final_game.week, 16);
        assert_eq!(final_game.stage, "FINAL");
        assert_eq!(
            (final_game.home.as_str(), final_game.away.as_str()),
            ("t1", "t2")
        );
    }

    #[test]
    fn faab_waiver_priority_and_contingent_drop() {
        // Team A has priority 1 on p_target ($10) and priority 2 on p_alt ($20).
        // Team B bids $15 on p_target.
        // Team B's $15 > Team A's $10, so B wins p_target first, then A's priority 1 loses,
        // freeing A's priority 2 ($20 on p_alt) to win!
        let claims = vec![
            PendingClaim {
                id: "c1".into(),
                user_id: "A".into(),
                player: "p_target".into(),
                bid: 10,
                priority: 1,
                created: 100,
                drop_player: Some("a_drop".into()),
            },
            PendingClaim {
                id: "c2".into(),
                user_id: "A".into(),
                player: "p_alt".into(),
                bid: 20,
                priority: 2,
                created: 101,
                drop_player: Some("a_drop".into()),
            },
            PendingClaim {
                id: "c3".into(),
                user_id: "B".into(),
                player: "p_target".into(),
                bid: 15,
                priority: 1,
                created: 102,
                drop_player: None,
            },
        ];
        let ownership = HashMap::from([("a_drop".into(), "A".into())]);
        let budgets = HashMap::from([("A".into(), 50), ("B".into(), 50)]);
        let locked = HashSet::new();

        let settled = resolve_waiver_claims(&claims, &ownership, &budgets, &locked, 16);
        assert_eq!(settled.won_count, 2);
        assert_eq!(
            settled.ownership_after.get("p_target").map(String::as_str),
            Some("B")
        );
        assert_eq!(
            settled.ownership_after.get("p_alt").map(String::as_str),
            Some("A")
        );
        assert!(!settled.ownership_after.contains_key("a_drop"));
        assert_eq!(settled.spent_by_user.get("A"), Some(&20));
        assert_eq!(settled.spent_by_user.get("B"), Some(&15));
    }

    #[test]
    fn lineup_check_matches_severity_ordering_and_facts() {
        let starters = vec![
            LineupCheckSlot {
                slot: "QB".into(),
                player_name: Some("Q One".into()),
                bye_week: None,
                out_for_game: false,
                injury_status: Some("Questionable".into()),
                injury_source: None,
            },
            LineupCheckSlot {
                slot: "RB".into(),
                player_name: None,
                bye_week: None,
                out_for_game: false,
                injury_status: None,
                injury_source: None,
            },
            LineupCheckSlot {
                slot: "WR".into(),
                player_name: Some("Bye Guy".into()),
                bye_week: Some(9),
                out_for_game: false,
                injury_status: None,
                injury_source: None,
            },
            LineupCheckSlot {
                slot: "TE".into(),
                player_name: Some("Out Live".into()),
                bye_week: None,
                out_for_game: true,
                injury_status: None,
                injury_source: None,
            },
            LineupCheckSlot {
                slot: "FLEX".into(),
                player_name: Some("Healthy".into()),
                bye_week: None,
                out_for_game: false,
                injury_status: None,
                injury_source: None,
            },
            LineupCheckSlot {
                slot: "WR".into(),
                player_name: Some("IR Guy".into()),
                bye_week: None,
                out_for_game: false,
                injury_status: Some("IR".into()),
                injury_source: None,
            },
        ];
        let issues = check_lineup(&starters, 9);
        assert_eq!(
            issues.iter().map(|i| i.severity).collect::<Vec<_>>(),
            vec![
                LineupCheckSeverity::Bad,
                LineupCheckSeverity::Bad,
                LineupCheckSeverity::Bad,
                LineupCheckSeverity::Bad,
                LineupCheckSeverity::Info,
            ]
        );
        assert!(issues.iter().any(|i| i.message == "RB slot is empty"));
        assert!(issues
            .iter()
            .any(|i| i.message == "Bye Guy is on bye in week 9"));
        assert!(!issues.iter().any(|i| i.message.contains("Healthy")));
    }
}

/// Recheck both owners and both roster limits at acceptance time, before moving any players.
pub fn validate_trade_rosters(
    sender: &[String],
    recipient: &[String],
    give: &[String],
    take: &[String],
    limit: usize,
) -> Result<(), crate::TransitionError> {
    if give.iter().any(|p| !sender.contains(p))
        || take.iter().any(|p| !recipient.contains(p))
        || sender.len() + take.len() > limit + give.len()
        || recipient.len() + give.len() > limit + take.len()
    {
        return Err(crate::TransitionError::conflict(
            "Ownership or roster limits changed",
        ));
    }
    Ok(())
}
