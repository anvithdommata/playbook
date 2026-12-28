//! What the assistant works out before it asks a model: the ranked forecast rows, season stats,
//! lineup comparison and charts. Pure functions over JSON, so every number can be tested.

use std::cmp::Ordering;
use std::collections::HashSet;

use playbook_core::assistant::{single_swap_previews, SnapshotPlayer};
use playbook_core::js as core_js;
use serde_json::{json, Map, Value};

use crate::cache_feeds::{iso_ms, num};

fn finite(value: &Value) -> Option<f64> {
    value.as_f64().filter(|n| n.is_finite())
}

fn number(value: Option<f64>) -> Value {
    value.map_or(Value::Null, num)
}

fn text<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map_or(&[], Vec::as_slice)
}

/// "Bijan Robinson" becomes "Robinson", so chart labels do not overlap in the drawer.
pub(super) fn short_name(name: &str) -> String {
    let words: Vec<&str> = name.split_whitespace().collect();
    let suffix = words.len() > 1
        && matches!(
            words[words.len() - 1].to_ascii_lowercase().as_str(),
            "jr" | "jr." | "sr" | "sr." | "ii" | "iii" | "iv" | "v"
        );
    let words = &words[..words.len() - usize::from(suffix)];
    match words {
        [] => "Player".into(),
        [only] => (*only).to_string(),
        [_, rest @ ..] => rest.join(" "),
    }
}

/// The ten forecast rows that fit the question best: named players, then words of the question,
/// then projected points.
pub(super) fn forecast_rows(
    snapshot: &Value,
    named: &HashSet<&str>,
    question: &str,
    source: &str,
) -> Vec<Value> {
    let plain = |s: &str| -> String {
        core_js::fold(s)
            .chars()
            .filter(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || *c == ' ')
            .collect()
    };
    let question = plain(question);
    let terms: Vec<&str> = question.split_whitespace().filter(|t| t.len() > 2).collect();
    let mut rows: Vec<(usize, f64, &Value)> = list(&snapshot["players"])
        .iter()
        .map(|p| {
            let name = plain(text(p, "name"));
            let words: Vec<&str> = name.split(' ').collect();
            let matched = terms.iter().filter(|t| words.contains(t)).count();
            let named = if named.contains(text(p, "id")) { 5 } else { 0 };
            (named + matched, finite(&p[source]).unwrap_or(-999.0), p)
        })
        .collect();
    rows.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.partial_cmp(&a.1).unwrap_or(Ordering::Equal)));
    rows.into_iter()
        .take(10)
        .map(|(_, _, p)| {
            let mut row = json!({ "id": p["id"], "name": p["name"], "pos": p["position"], "team": p["team"] });
            for key in ["playbook", "sleeper", "pointsBasis", "sleeperScoring"] {
                if let Some(value) = p.get(key) {
                    row[key] = value.clone();
                }
            }
            row
        })
        .collect()
}

/// Saved starters against eligible bench players, only when the forecast is for this league week.
pub(super) fn lineup_comparison(
    league: &Value,
    matching: bool,
    source: &str,
    source_meta: &Value,
    players: &[SnapshotPlayer],
) -> Value {
    if !matching {
        return json!({
            "available": false,
            "reason": "Forecast season/week does not match this league week.",
            "source": source_meta,
            "contextWeek": league["week"],
        });
    }
    let column = |rows: &Value, key: &str| -> Vec<String> {
        list(rows).iter().map(|p| text(p, key).to_string()).collect()
    };
    let roster = column(&league["roster"], "id");
    let missing: Vec<&String> = roster
        .iter()
        .filter(|id| !players.iter().any(|p| p.id == **id && p.value_for(source).is_some()))
        .collect();
    let find = |rows: &Value, id: &str| -> Value {
        list(rows).iter().find(|p| p["id"] == id).cloned().unwrap_or(Value::Null)
    };
    let swaps: Vec<Value> = single_swap_previews(
        &roster,
        &column(&league["lineup"], "id"),
        &column(&league["reserves"], "id"),
        &column(&league["lineup"], "slot"),
        source,
        players,
    )
    .into_iter()
    .map(|s| {
        json!({
            "slot": s.slot,
            "out": find(&league["lineup"], &s.out_id),
            "in": find(&league["roster"], &s.in_id),
            "current": num(s.current),
            "proposed": num(s.proposed),
            "delta": num(s.delta),
        })
    })
    .collect();
    json!({
        "available": true,
        "source": source_meta,
        "missingPlayerIds": missing,
        "swaps": swaps,
        "lockState": league["lockState"],
        "note": "Hypothetical single swaps, not a global optimum. No current injury availability. No lineup changes submitted.",
    })
}

/// One bar per player, or two when `baseline` names a second series. Players without every value
/// are left out and listed.
pub(super) fn bar_chart(
    rows: &[(String, Option<f64>, Option<f64>)],
    title: &str,
    model: &str,
    baseline: &str,
    context: &str,
) -> Option<Value> {
    let single = baseline.is_empty();
    let mut points = Vec::new();
    let mut missing = Vec::new();
    for (label, a, b) in rows {
        let b = if single { Some(0.0) } else { *b };
        match (a.filter(|v| v.is_finite()), b.filter(|v| v.is_finite())) {
            (Some(a), Some(b)) => points.push(json!({
                "label": label, "model": num(core_js::round1(a)), "baseline": num(core_js::round1(b)),
            })),
            _ => missing.push(label),
        }
    }
    (!points.is_empty()).then(|| {
        json!({
            "type": "bars",
            "title": title,
            "points": points,
            "labels": { "model": model, "baseline": baseline, "context": context },
            "missing": missing,
        })
    })
}

/// Season-to-date rates from completed games with a recorded score. A rate with nothing to divide
/// by stays null, never zero.
pub(super) fn summarize_research(pack: &Value) -> Option<Value> {
    let player = pack.get("player").filter(|p| p.is_object())?;
    let games: Vec<&Value> = list(&pack["history"])
        .iter()
        .filter(|h| h["completed"] != false && h["stats"].is_object() && finite(&h["points"]).is_some())
        .collect();
    let count = games.len() as f64;
    let sum = |key: &str| -> f64 { games.iter().filter_map(|h| finite(&h["stats"][key])).sum() };
    let has = |key: &str| games.iter().any(|h| finite(&h["stats"][key]).is_some());
    let round = |v: f64, digits: i32| core_js::round(v * 10f64.powi(digits)) / 10f64.powi(digits);
    let per = |key: &str| number(has(key).then(|| round(sum(key) / count, 1)));
    let ratio = |a: &str, b: &str, scale: f64, digits: i32| {
        number((has(a) && has(b) && sum(b) > 0.0).then(|| round(sum(a) / sum(b) * scale, digits)))
    };
    let points: Vec<f64> = games.iter().filter_map(|h| finite(&h["points"])).collect();
    let average = |v: &[f64]| (!v.is_empty()).then(|| round(v.iter().sum::<f64>() / v.len() as f64, 1));
    let weekly: Vec<Value> = games
        .iter()
        .map(|h| {
            json!({ "week": h["week"], "points": number(finite(&h["points"]).map(|p| round(p, 1))), "kickoff": h["kickoff"] })
        })
        .collect();
    let touches = has("rushAttempts") || has("receptions");
    let mut out = json!({
        "name": player["name"],
        "pos": player["pos"],
        "team": player["team"],
        "season": pack["season"],
        "gamesWithStats": games.len(),
        "pprPerGame": number(average(&points)),
        "last3PprPerGame": number(average(&points[points.len().saturating_sub(3)..])),
        "bestGame": number(points.iter().copied().reduce(f64::max).map(|v| round(v, 1))),
        "worstGame": number(points.iter().copied().reduce(f64::min).map(|v| round(v, 1))),
        "positionRank": pack["metrics"]["positionRank"],
        "carriesPerGame": per("rushAttempts"),
        "rushYardsPerGame": per("rushYards"),
        "yardsPerCarry": ratio("rushYards", "rushAttempts", 1.0, 1),
        "targetsPerGame": per("targets"),
        "receptionsPerGame": per("receptions"),
        "catchRate": ratio("receptions", "targets", 100.0, 0),
        "receivingYardsPerGame": per("receiveYards"),
        "yardsPerTarget": ratio("receiveYards", "targets", 1.0, 1),
        "touchesPerGame": number(touches.then(|| round((sum("rushAttempts") + sum("receptions")) / count, 1))),
        "totalTouchdowns": number((!games.is_empty()).then(|| sum("rushTD") + sum("receiveTD") + sum("passTD"))),
        "offensiveSnapsPerGame": per("offensiveSnaps"),
        "pprPerSnap": number((sum("offensiveSnaps") > 0.0)
            .then(|| round(points.iter().sum::<f64>() / sum("offensiveSnaps"), 2))),
        "weekly": weekly,
        "injury": player["injury"],
        "bye": player["bye"],
        "source": "Sleeper weekly stats via Playbook player research",
        "asOf": pack["asOf"],
    });
    if sum("passAttempts") > 0.0 {
        out["passYardsPerGame"] = per("passYards");
        out["passTouchdowns"] = num(sum("passTD"));
        out["interceptions"] = num(sum("interceptions"));
        out["completionPct"] = ratio("passCompletions", "passAttempts", 100.0, 1);
        out["yardsPerAttempt"] = ratio("passYards", "passAttempts", 1.0, 1);
    }
    Some(out)
}

/// Radar, weekly and head-to-head charts for two or three players with stats.
pub(super) fn research_charts(players: &[Value]) -> Vec<Value> {
    let [first, second, ..] = players else {
        return Vec::new();
    };
    [
        radar_chart(&players[..players.len().min(3)]),
        weekly_chart(first, second),
        stats_chart(first, second),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// Each metric is scaled 0–100 against the best value shown, so different units share one shape.
fn radar_chart(players: &[Value]) -> Option<Value> {
    const METRICS: [(&str, &str); 8] = [
        ("pprPerGame", "PPR/gm"),
        ("last3PprPerGame", "Last 3"),
        ("touchesPerGame", "Touches"),
        ("targetsPerGame", "Targets"),
        ("catchRate", "Catch %"),
        ("yardsPerCarry", "Yds/carry"),
        ("yardsPerTarget", "Yds/tgt"),
        ("totalTouchdowns", "TDs"),
    ];
    let (usable, missing): (Vec<_>, Vec<_>) =
        METRICS.iter().partition(|(key, _)| players.iter().all(|p| finite(&p[*key]).is_some()));
    let best = |key: &str| players.iter().filter_map(|p| finite(&p[key])).fold(f64::MIN, f64::max);
    let metrics: Vec<(&str, &str)> = usable.into_iter().copied().filter(|(key, _)| best(key) > 0.0).collect();
    if metrics.len() < 3 {
        return None;
    }
    let series: Vec<Value> = players
        .iter()
        .map(|p| {
            let (mut values, mut raw) = (Map::new(), Map::new());
            for (key, _) in &metrics {
                let value = finite(&p[*key]).unwrap_or(0.0);
                let unit = if *key == "catchRate" { "%" } else { "" };
                values.insert((*key).into(), num(core_js::round(value / best(key) * 100.0)));
                raw.insert((*key).into(), json!(core_js::number_to_string(value) + unit));
            }
            json!({ "label": p["name"], "values": values, "raw": raw })
        })
        .collect();
    let names: Vec<String> = players.iter().map(|p| short_name(text(p, "name"))).collect();
    Some(json!({
        "type": "radar",
        "title": format!("{} · stat profile", names.join(" vs ")),
        "values": {
            "metrics": metrics.iter().map(|(key, label)| json!({ "key": key, "label": label })).collect::<Vec<_>>(),
            "series": series,
            "context": "Each spoke is scaled to the best value shown (100 = best). Sleeper weekly stats, completed games only.",
        },
        "missing": missing.iter().map(|(_, label)| label).collect::<Vec<_>>(),
    }))
}

/// Points per week, over the weeks both players played.
fn weekly_chart(a: &Value, b: &Value) -> Option<Value> {
    const WEEK_MS: i64 = 7 * 86_400_000;
    let opening = a["season"]
        .as_i64()
        .and_then(|year| chrono::NaiveDate::from_ymd_opt(year as i32, 9, 1))
        .map(|day| day.and_time(chrono::NaiveTime::MIN).and_utc().timestamp_millis());
    let points: Vec<Value> = list(&a["weekly"])
        .iter()
        .filter_map(|mine| {
            let other = list(&b["weekly"]).iter().find(|w| w["week"] == mine["week"])?;
            let week = mine["week"].as_i64()?;
            let mut point = json!({
                "label": format!("Wk {week}"),
                "model": num(finite(&mine["points"])?),
                "baseline": num(finite(&other["points"])?),
            });
            if let Some(date) = opening.and_then(|at| iso_ms(at + WEEK_MS * (week - 1))) {
                point["date"] = json!(date);
            }
            Some(point)
        })
        .collect();
    (points.len() >= 2).then(|| {
        json!({
            "type": "line",
            "title": "PPR by week",
            "points": points,
            "labels": {
                "model": a["name"],
                "baseline": b["name"],
                "context": "Full-PPR points per game, weeks both players played · Sleeper weekly stats",
            },
            "missing": [],
        })
    })
}

/// Rates on a similar scale side by side; yards would dwarf everything else.
fn stats_chart(a: &Value, b: &Value) -> Option<Value> {
    const ROWS: [(&str, &str); 5] = [
        ("PPR/gm", "pprPerGame"),
        ("Last 3", "last3PprPerGame"),
        ("Touches", "touchesPerGame"),
        ("Targets", "targetsPerGame"),
        ("TDs", "totalTouchdowns"),
    ];
    let mut points = Vec::new();
    let mut missing = Vec::new();
    for (label, key) in ROWS {
        match (finite(&a[key]), finite(&b[key])) {
            (Some(x), Some(y)) => points.push(json!({ "label": label, "model": num(x), "baseline": num(y) })),
            _ => missing.push(label),
        }
    }
    (!points.is_empty()).then(|| {
        json!({
            "type": "bars",
            "title": format!("{} vs {} · {} per game", text(a, "name"), text(b, "name"), a["season"]),
            "points": points,
            "labels": {
                "model": a["name"],
                "baseline": b["name"],
                "context": "Per game unless noted · Last 3 = PPR per game over the last 3 games · TDs = season total · Sleeper weekly stats, completed games only",
            },
            "missing": missing,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn back(name: &str, points: [f64; 4]) -> Value {
        let game = |week: usize, points: f64| {
            json!({
                "week": week, "points": points, "completed": true, "kickoff": null,
                "stats": { "rushAttempts": 10, "rushYards": 45, "targets": 4, "receptions": 3,
                    "receiveYards": 20, "rushTD": 1, "receiveTD": 0, "passTD": null, "offensiveSnaps": 50 },
            })
        };
        let mut history: Vec<Value> = points.iter().enumerate().map(|(i, p)| game(i + 1, *p)).collect();
        history.push(json!({ "week": 5, "points": 99, "completed": false, "stats": { "rushAttempts": 99 } }));
        history.push(json!({ "week": 6, "points": 99, "completed": true, "stats": null }));
        json!({ "season": 2025, "asOf": "2025-10-01T00:00:00Z", "history": history, "metrics": { "positionRank": 4 },
            "player": { "name": name, "pos": "RB", "team": "BUF", "injury": null, "bye": 7 } })
    }

    #[test]
    fn season_stats_cover_every_rate_the_prompt_promises() {
        let s = summarize_research(&back("James Cook", [10.0, 20.0, 12.5, 14.0])).unwrap();
        for (key, expected) in [
            ("gamesWithStats", json!(4)), ("pprPerGame", json!(14.1)), ("last3PprPerGame", json!(15.5)),
            ("bestGame", json!(20)), ("worstGame", json!(10)), ("carriesPerGame", json!(10)),
            ("yardsPerCarry", json!(4.5)), ("targetsPerGame", json!(4)), ("catchRate", json!(75)),
            ("yardsPerTarget", json!(5)), ("touchesPerGame", json!(13)), ("totalTouchdowns", json!(4)),
            ("offensiveSnapsPerGame", json!(50)), ("pprPerSnap", json!(0.28)), ("positionRank", json!(4)),
        ] {
            assert_eq!(s[key], expected, "{key}");
        }
        assert!(s.get("completionPct").is_none(), "no passing numbers for a running back");
        let idle = summarize_research(&json!({ "player": { "name": "A" }, "history": [] })).unwrap();
        assert_eq!((&idle["pprPerGame"], &idle["totalTouchdowns"]), (&Value::Null, &Value::Null));
        assert!(summarize_research(&json!({ "history": [] })).is_none());
    }

    #[test]
    fn charts_compare_players_and_name_what_is_missing() {
        let a = summarize_research(&back("James Cook", [10.0, 20.0, 12.5, 14.0])).unwrap();
        let mut b = summarize_research(&back("Brian Robinson Jr.", [5.0, 6.0, 7.0, 8.0])).unwrap();
        b["yardsPerTarget"] = Value::Null;
        let charts = research_charts(&[a.clone(), b]);
        let kinds: Vec<&str> = charts.iter().map(|c| text(c, "type")).collect();
        assert_eq!(kinds, ["radar", "line", "bars"]);
        assert_eq!(charts[0]["title"], "Cook vs Robinson · stat profile");
        assert_eq!(charts[0]["missing"], json!(["Yds/tgt"]));
        assert_eq!(charts[0]["values"]["series"][0]["raw"]["catchRate"], "75%");
        assert_eq!(charts[1]["points"][1]["date"], "2025-09-08T00:00:00.000Z");
        assert_eq!(charts[2]["points"].as_array().unwrap().len(), 5);
        assert!(research_charts(&[a]).is_empty());
    }

    #[test]
    fn rows_put_named_players_first_then_words_of_the_question() {
        let snapshot = json!({ "players": [
            { "id": "1", "name": "Best Player", "position": "QB", "team": "A", "playbook": 30, "sleeper": null },
            { "id": "2", "name": "Josh Allen", "position": "QB", "team": "B", "playbook": 20, "pointsBasis": "if active" },
            { "id": "3", "name": "Named One", "position": "QB", "team": "C", "playbook": 1 },
        ] });
        let rows = forecast_rows(&snapshot, &HashSet::from(["3"]), "Should I start ALLEN?", "playbook");
        let ids: Vec<&str> = rows.iter().map(|r| text(r, "id")).collect();
        assert_eq!(ids, ["3", "2", "1"]);
        assert_eq!(rows[1]["pointsBasis"], "if active");
    }

    #[test]
    fn lineups_are_only_compared_for_the_forecast_week() {
        let player = |id: &str, points: f64| SnapshotPlayer {
            id: id.into(), name: id.into(), pos: Some("RB".into()), team: None, playbook: Some(points), sleeper: None,
        };
        let league = json!({ "week": 2, "lockState": "open",
            "roster": [{ "id": "a", "team": "X" }, { "id": "b", "team": "Y" }, { "id": "c" }],
            "lineup": [{ "id": "a", "slot": "RB1" }], "reserves": [] });
        let players = [player("a", 10.0), player("b", 12.25)];
        let found = lineup_comparison(&league, true, "playbook", &json!({}), &players);
        assert_eq!(found["swaps"][0]["delta"], 2.25);
        assert_eq!(found["swaps"][0]["in"]["team"], "Y");
        assert_eq!(found["missingPlayerIds"], json!(["c"]));
        let other = lineup_comparison(&league, false, "playbook", &json!({}), &players);
        assert_eq!((&other["available"], &other["contextWeek"]), (&json!(false), &json!(2)));
        assert_eq!(other["reason"], "Forecast season/week does not match this league week.");
    }

    #[test]
    fn short_names_drop_first_name_and_suffix() {
        for (name, short) in [("Bijan Robinson", "Robinson"), ("Kenneth Walker III", "Walker"),
            ("Marvin Harrison Jr.", "Harrison"), ("Amon-Ra St. Brown", "St. Brown"), ("Allen", "Allen"), ("", "Player")] {
            assert_eq!(short_name(name), short);
        }
    }
}
