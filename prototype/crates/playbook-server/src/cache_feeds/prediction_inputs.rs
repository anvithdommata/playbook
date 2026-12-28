//! Read-only pack of what the website knows about each player before a cutoff. Building model
//! features stays in NFL Predictions. Never fetches, and never admits results or news as inputs.

use std::collections::{HashMap, HashSet};

use playbook_core::js::parse_date;
use playbook_db::{Db, DbError};
use serde_json::{json, Value};

use super::{js, list, or_null, team};

pub const INPUT_SCHEMA: &str = "playbook.prediction-inputs.v1";
pub const REFERENCE_SCORING: &str = "sleeper:pts_ppr";

/// Every catalog player with provider IDs and where the row came from.
pub async fn read_prediction_catalog(db: &Db) -> Result<Vec<Value>, DbError> {
    let rows = db
        .query_all(
            r#"SELECT c.id,c.name,c.position,c.team,i.sleeper AS "sleeperId",i.gsis AS "gsisId",i.espn AS "espnId",i.status,i.injury,i.as_of AS "rosterAsOf",v.provider,v.version,v.as_of AS "sourceAsOf" FROM player_catalog c LEFT JOIN player_identity i ON i.player=c.id LEFT JOIN catalog_versions v ON v.id=c.source ORDER BY c.id"#,
            &[],
        )
        .await?;
    Ok(rows.iter().map(|row| row.to_json()).collect())
}

/// A time with an explicit zone.
fn time(value: &Value) -> Option<i64> {
    let text = value.as_str()?;
    let tail = text.as_bytes();
    let offset = tail.len() > 6 && {
        let end = &tail[tail.len() - 6..];
        matches!(end[0], b'+' | b'-')
            && end[3] == b':'
            && [1, 2, 4, 5].iter().all(|&i| end[i].is_ascii_digit())
    };
    if text.ends_with('Z') || offset { parse_date(text) } else { None }
}

fn missing(reason: &str) -> Value {
    json!({"value": null, "reason": reason})
}

pub fn build_prediction_inputs(
    catalog: &[Value],
    feed: Option<&Value>,
    season: i64,
    week: i64,
    as_of: &str,
    cutoff: &str,
) -> Result<Value, String> {
    if !(2000..=2100).contains(&season) || !(1..=18).contains(&week) {
        return Err("Regular-season year/week required".into());
    }
    let limit = match (time(&json!(as_of)), time(&json!(cutoff))) {
        (Some(as_of), Some(cutoff)) if cutoff <= as_of => cutoff,
        _ => return Err("Explicit UTC/offset asOf and cutoff <= asOf required".into()),
    };
    let mut ids = HashSet::new();
    if !catalog.iter().all(|p| js::truthy(&p["id"]) && ids.insert(js::string(&p["id"]))) {
        return Err("Duplicate/missing catalog ID".into());
    }
    let mut uses: HashMap<(&str, String), usize> = HashMap::new();
    const PROVIDER_IDS: [&str; 3] = ["sleeperId", "gsisId", "espnId"];
    for p in catalog {
        for key in PROVIDER_IDS.into_iter().filter(|key| js::truthy(&p[*key])) {
            *uses.entry((key, js::string(&p[key]))).or_default() += 1;
        }
    }
    let same_slate = |row: &Value| {
        js::number(&row["season"]) == season as f64 && js::number(&row["week"]) == week as f64
    };
    let feed_reason = match feed {
        None => Some("FEED_UNAVAILABLE"),
        Some(feed) if !same_slate(feed) => Some("FEED_SEASON_WEEK_MISMATCH"),
        Some(feed) if js::truthy(&feed["stale"]) => Some("FEED_STALE"),
        Some(feed) if time(&feed["retrievedAt"]).is_none_or(|at| at > limit) => {
            Some("FEED_NOT_AVAILABLE_AT_CUTOFF")
        }
        Some(_) => None,
    };
    let feed = feed.unwrap_or(&Value::Null);

    let mut players = Vec::with_capacity(catalog.len());
    let mut reference_ready = 0;
    for p in catalog {
        let mut reasons: Vec<&str> = Vec::new();
        let roster_reason = match time(&p["rosterAsOf"]) {
            None => Some("ROSTER_TIMESTAMP_UNKNOWN"),
            Some(at) if at > limit => Some("ROSTER_AFTER_CUTOFF"),
            Some(_) => None,
        };
        reasons.extend(roster_reason);
        let conflict = PROVIDER_IDS
            .into_iter()
            .any(|key| uses.get(&(key, js::string(&p[key]))).is_some_and(|&n| n > 1));
        if conflict {
            reasons.push("IDENTITY_AMBIGUOUS");
        }
        if !js::truthy(&p["gsisId"]) {
            reasons.push("GSIS_MISSING");
        }
        let own_team = team(&p["team"]);
        let game = match feed_reason.or(roster_reason) {
            Some(reason) => Err(reason),
            None => next_game(feed, &own_team, limit),
        };
        reasons.extend(game.as_ref().err());

        let reference = match &game {
            Err(reason) => Err(*reason),
            Ok(_) if conflict => Err("IDENTITY_AMBIGUOUS"),
            Ok(_) if !js::truthy(&p["sleeperId"]) => Err("PROVIDER_PROJECTION_MISSING"),
            Ok(game) => provider_points(feed, p, &own_team, game, limit, &same_slate),
        };
        reasons.extend(reference.as_ref().err());
        reasons.extend([
            "MODEL_FEATURES_NOT_CONNECTED",
            "GAME_ACTIVE_UNVERIFIED",
            "COLD_START_TRANSFER_STRATEGY_UNVERIFIED",
        ]);
        let mut seen = HashSet::new();
        reasons.retain(|reason| seen.insert(*reason));

        let roster = |key: &str| if roster_reason.is_some() { Value::Null } else { or_null(&p[key]) };
        let ready = reference.is_ok();
        reference_ready += usize::from(ready);
        players.push(json!({
            "id": p["id"], "name": p["name"], "position": p["position"], "team": p["team"],
            "identity": {"sleeper": or_null(&p["sleeperId"]), "gsis": or_null(&p["gsisId"]),
                "espn": or_null(&p["espnId"])},
            "roster": {"status": roster("status"), "injury": roster("injury"),
                "asOf": or_null(&p["rosterAsOf"]), "reason": roster_reason,
                "provider": or_null(&p["provider"]), "version": or_null(&p["version"]),
                "contractVerified": false, "gameActive": null},
            "game": game.map_or_else(missing, |game| json!({"value": game, "reason": null})),
            "referenceProjection": reference.unwrap_or_else(missing),
            "playbookProjection": missing("CURRENT_MODEL_OUTPUT_NOT_CONNECTED"),
            "metrics": {"historicalFeatures": missing("MODEL_FEATURES_NOT_CONNECTED"),
                "rawProviderStats": missing("NORMALIZED_FEED_OMITS_RAW_STATS")},
            "readiness": {"modelReady": false, "referenceReady": ready, "reasons": reasons},
        }));
    }
    Ok(json!({
        "schema": INPUT_SCHEMA, "season": season, "week": week, "seasonType": "REG", "asOf": as_of,
        "cutoff": cutoff, "scoring": REFERENCE_SCORING, "scoringEquivalenceVerified": false,
        "catalogScope": "Team-assigned offensive directory; includes inactive/IR/practice squad; independent signed-contract verification unavailable",
        "summary": {"catalogRows": players.len(), "referenceReady": reference_ready, "modelReady": 0},
        "players": players,
    }))
}

/// The team's one game that has not started, or why there is none.
fn next_game(feed: &Value, own_team: &Value, limit: i64) -> Result<Value, &'static str> {
    let plays = |g: &&Value| list(&g["teams"]).iter().any(|t| team(&t["team"]) == *own_team);
    let games: Vec<&Value> = list(&feed["games"]).iter().filter(plays).collect();
    let game = match games[..] {
        [] => return Err("NO_GAME_OR_BYE_UNVERIFIED"),
        [game] => game,
        [..] => return Err("GAME_AMBIGUOUS"),
    };
    if time(&game["kickoff"]).is_none_or(|at| at <= limit)
        || js::truthy(&game["completed"])
        || game["state"] != "pre"
    {
        return Err("GAME_NOT_PREGAME_AT_CUTOFF");
    }
    let others: Vec<Value> = list(&game["teams"])
        .iter()
        .map(|t| team(&t["team"]))
        .filter(|name| name != own_team)
        .collect();
    match &others[..] {
        [opponent] => Ok(json!({"id": game["id"], "kickoff": game["kickoff"], "opponent": opponent})),
        [] | [..] => Err("OPPONENT_AMBIGUOUS"),
    }
}

fn provider_points(
    feed: &Value,
    player: &Value,
    own_team: &Value,
    game: &Value,
    limit: i64,
    same_slate: &dyn Fn(&Value) -> bool,
) -> Result<Value, &'static str> {
    let id = js::string(&player["sleeperId"]);
    let rows: Vec<&Value> =
        list(&feed["projections"]).iter().filter(|r| js::string(&r["id"]) == id).collect();
    let row = match rows[..] {
        [] => return Err("PROVIDER_PROJECTION_MISSING"),
        [row] => row,
        [..] => return Err("PROVIDER_ID_AMBIGUOUS"),
    };
    let position = if player["position"] == "FB" { json!("RB") } else { player["position"].clone() };
    if !same_slate(row) {
        return Err("PROVIDER_SEASON_WEEK_MISMATCH");
    }
    if team(&row["team"]) != *own_team
        || team(&row["opponent"]) != game["opponent"]
        || row["position"] != position
    {
        return Err("PROVIDER_CONTEXT_CONFLICT");
    }
    match time(&row["updatedAt"]) {
        None => return Err("PROVIDER_TIMESTAMP_UNKNOWN"),
        Some(at) if at > limit => return Err("PROVIDER_AFTER_CUTOFF"),
        Some(_) => {}
    }
    if !row["points"].is_number() {
        return Err("PROVIDER_POINTS_MISSING");
    }
    Ok(json!({
        "value": row["points"], "reason": null, "provider": "Sleeper reference",
        "version": "normalized-football-feed:pts_ppr", "scoring": REFERENCE_SCORING,
        "issuedAt": row["updatedAt"], "retrievedAt": feed["retrievedAt"],
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    const AT: &str = "2026-10-29T12:00:00Z";
    const CUTOFF: &str = "2026-10-29T11:00:00Z";

    fn catalog() -> Vec<Value> {
        vec![
            json!({"id": "a", "name": "A", "position": "FB", "team": "WAS", "sleeperId": "1", "gsisId": "g1",
                "status": "Active", "rosterAsOf": "2026-10-28T00:00:00Z"}),
            json!({"id": "b", "name": "B", "position": "QB", "team": "NYJ", "sleeperId": "2",
                "rosterAsOf": "2026-10-28T00:00:00Z"}),
            json!({"id": "c", "name": "C", "position": "QB", "team": "DAL"}),
        ]
    }

    fn feed() -> Value {
        json!({"season": 2026, "week": 8, "retrievedAt": "2026-10-29T10:00:00Z", "stale": false,
            "games": [{"id": "g", "state": "pre", "completed": false, "kickoff": "2026-11-01T18:00Z",
                "teams": [{"team": "WSH"}, {"team": "DAL"}]}],
            "projections": [{"id": "1", "season": 2026, "week": 8, "team": "WSH", "opponent": "DAL",
                "position": "RB", "points": 0, "updatedAt": "2026-10-29T09:00:00Z"}]})
    }

    #[test]
    fn exports_an_honest_incomplete_pack() {
        let pack = build_prediction_inputs(&catalog(), None, 2026, 8, AT, AT).unwrap();
        assert_eq!(pack["schema"], INPUT_SCHEMA);
        assert_eq!(pack["summary"], json!({"catalogRows": 3, "referenceReady": 0, "modelReady": 0}));
        assert_eq!(pack["players"][0]["game"]["reason"], "FEED_UNAVAILABLE");
    }

    #[test]
    fn uses_only_what_was_known_at_the_cutoff() {
        let build = |feed: &Value| {
            build_prediction_inputs(&catalog(), Some(feed), 2026, 8, AT, CUTOFF).unwrap()
        };
        let pack = build(&feed());
        let first = &pack["players"][0];
        assert_eq!(first["game"]["value"]["opponent"], "DAL");
        assert_eq!(first["referenceProjection"]["value"], 0, "a zero projection is a value");
        assert_eq!(first["readiness"]["referenceReady"], true);
        assert_eq!(pack["players"][1]["game"]["reason"], "NO_GAME_OR_BYE_UNVERIFIED");
        assert_eq!(pack["players"][2]["readiness"]["reasons"][0], "ROSTER_TIMESTAMP_UNKNOWN");

        for (path, value, reason) in [
            ("/stale", json!(true), "FEED_STALE"),
            ("/week", json!(9), "FEED_SEASON_WEEK_MISMATCH"),
            ("/retrievedAt", json!("2026-10-29T11:30:00Z"), "FEED_NOT_AVAILABLE_AT_CUTOFF"),
            ("/games/0/state", json!("in"), "GAME_NOT_PREGAME_AT_CUTOFF"),
            ("/projections/0/week", json!(7), "PROVIDER_SEASON_WEEK_MISMATCH"),
            ("/projections/0/team", json!("NYJ"), "PROVIDER_CONTEXT_CONFLICT"),
            ("/projections/0/updatedAt", json!("2026-10-29T11:30:00Z"), "PROVIDER_AFTER_CUTOFF"),
            ("/projections/0/updatedAt", json!("2026-10-29T09:00:00"), "PROVIDER_TIMESTAMP_UNKNOWN"),
            ("/projections/0/points", Value::Null, "PROVIDER_POINTS_MISSING"),
        ] {
            let mut changed = feed();
            *changed.pointer_mut(path).unwrap() = value;
            assert_eq!(build(&changed)["players"][0]["referenceProjection"], missing(reason), "{path}");
        }
        let mut same = catalog();
        same[1]["sleeperId"] = json!("1");
        let pack = build_prediction_inputs(&same, Some(&feed()), 2026, 8, AT, CUTOFF).unwrap();
        assert_eq!(pack["players"][0]["referenceProjection"]["reason"], "IDENTITY_AMBIGUOUS");
    }

    #[test]
    fn refuses_unclear_requests() {
        let mut twice = catalog();
        twice[1]["id"] = json!("a");
        assert!(build_prediction_inputs(&twice, None, 2026, 8, AT, AT).is_err());
        assert!(build_prediction_inputs(&catalog(), None, 2026, 19, AT, AT).is_err());
        assert!(build_prediction_inputs(&catalog(), None, 2026, 8, CUTOFF, AT).is_err());
        assert!(build_prediction_inputs(&catalog(), None, 2026, 8, "2026-10-29", AT).is_err());
    }
}
