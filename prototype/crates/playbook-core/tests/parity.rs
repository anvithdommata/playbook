//! Replays the answers saved from the real JavaScript by `node scripts/export-rust-fixtures.mjs`.

use playbook_core::league::*;
use playbook_core::live::*;
use playbook_core::scoring::*;
use playbook_core::*;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::str::FromStr;

mod common;
use common::*;

#[test]
fn js_numbers_and_text() {
    let f = fixture("js");
    check(&f, "numbers", |c| {
        let v = if c["v"] == "-0" { -0.0 } else { num(&c["v"]) };
        json!({
            "v": c["v"],
            "round": show(js::round(v)),
            "fixed": (0..4).map(|d| js::to_fixed(v, d)).collect::<Vec<_>>(),
            "text": js::number_to_string(v),
        })
    });
    check(
        &f,
        "parse",
        |c| json!({ "text": c["text"], "number": show(js::to_number(text(&c["text"]))) }),
    );
    check(&f, "compare", |c| {
        let order = js::locale_compare(text(&c["a"]), text(&c["b"])) as i8;
        json!({ "a": c["a"], "b": c["b"], "order": order })
    });
    check(
        &f,
        "fold",
        |c| json!({ "text": c["text"], "folded": js::fold(text(&c["text"])) }),
    );
    check(&f, "dates", |c| {
        let ms = js::parse_date(text(&c["text"])).map_or(json!("NaN"), |ms| json!(ms));
        json!({ "text": c["text"], "ms": ms })
    });
}

#[test]
fn scoring_and_rosters() {
    let f = fixture("scoring");
    check_field(&f, "stats", "result", |c| {
        outcome(score_stats_json(&c["stats"], text(&c["position"])))
    });
    check(&f, "formats", |c| {
        let config: LeagueFormatConfig = parse(&c["config"]);
        let slots = roster_slots(&config);
        let limits = LeagueLimits::compute(10, &config, true);
        json!({
            "config": config,
            "slots": slots.iter().map(|s| (s.name.clone(), json!(s.eligible))).collect::<serde_json::Map<_, _>>(),
            "reserve": slots.iter().filter(|s| s.is_reserve).map(|s| &s.name).collect::<Vec<_>>(),
            "order": starting_slots(&config),
            "limits": { "maxTeams": limits.max_teams, "rosterSize": limits.roster_size },
        })
    });
    let catalog: HashMap<String, String> = parse(&f["catalog"]);
    check_field(&f, "moves", "result", |c| {
        let lineup: Vec<LineupEntry> = parse(&c["lineup"]);
        let config = parse(&c["config"]);
        outcome(plan_roster_move(
            &lineup,
            text(&c["player"]),
            text(&c["destination"]),
            &catalog,
            &config,
        ))
    });
    check_field(&f, "teams", "total", |c| {
        json!(score_team_lineup(
            &strings(&c["lineup"]),
            &parse(&c["points"])
        ))
    });
}

fn rows(c: &Value, key: &str) -> Vec<StandingRow> {
    strings(&c[key])
        .into_iter()
        .map(|owner| StandingRow {
            owner,
            wins: 0,
            losses: 0,
            ties: 0,
            points_for: 0.0,
            points_against: 0.0,
        })
        .collect()
}

#[test]
fn schedules_standings_and_playoffs() {
    let f = fixture("league");
    let place = |m: &ScheduledMatchup| json!({ "week": m.week, "home": m.home, "away": m.away, "stage": m.stage });
    check_field(&f, "schedules", "games", |c| {
        round_robin(&strings(&c["teams"]), c["weeks"].as_u64().unwrap() as usize)
            .iter()
            .map(|m| json!({ "week": m.week, "home": m.home, "away": m.away }))
            .collect()
    });
    let table = |c: &Value| {
        let games: Vec<CompletedMatchup> = parse(&c["matchups"]);
        (compute_standings(&strings(&c["teams"]), &games), games)
    };
    check_field(&f, "seasons", "table", |c| json!(table(c).0));
    check_field(&f, "seasons", "champion", |c| {
        let (table, games) = table(c);
        json!(playoff_champion(
            &table,
            &games,
            c["playoffs"].as_i64().unwrap_or(0)
        ))
    });
    let placed = |r: Result<Vec<ScheduledMatchup>, String>, status| match r {
        Ok(games) => json!({ "ok": games.iter().map(place).collect::<Vec<_>>() }),
        Err(e) => json!({ "error": e, "status": status }),
    };
    check_field(&f, "seeding", "result", |c| {
        let teams = c["teams"].as_u64().unwrap() as usize;
        placed(
            seed_playoffs(&rows(c, "order"), teams, c["weeks"].as_i64().unwrap()),
            400,
        )
    });
    check_field(&f, "advancing", "result", |c| {
        let semis: Vec<CompletedMatchup> = parse(&c["semis"]);
        placed(
            advance_playoffs(&rows(c, "order"), &semis, 14).map(|g| vec![g]),
            409,
        )
    });
}

#[test]
fn waiver_settlement() {
    check(&fixture("league"), "waivers", |c| {
        let claims: Vec<PendingClaim> = parse(&c["claims"]);
        let locked: HashSet<String> = parse(&c["locked"]);
        let settled = resolve_waiver_claims(
            &claims,
            &parse(&c["ownership"]),
            &parse(&c["budgets"]),
            &locked,
            c["rosterSize"].as_u64().unwrap() as usize,
        );
        let mut out = c.clone();
        out["results"] = settled
            .results
            .iter()
            .map(|r| json!([r.claim.id, r.status]))
            .collect();
        out["after"] = json!(settled.ownership_after);
        out["spent"] = json!(settled.spent_by_user);
        out["won"] = json!(settled.won_count);
        out
    });
}

#[test]
fn lineup_alerts() {
    check_field(&fixture("league"), "lineups", "alerts", |c| {
        let starters: Vec<LineupCheckSlot> = c["starters"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| LineupCheckSlot {
                slot: text(&s["slot"]).into(),
                player_name: s["player"]["name"].as_str().map(Into::into),
                bye_week: s["player"]["bye"].as_u64().map(|b| b as u8),
                out_for_game: s["outForGame"] == true,
                injury_status: s["injury"]["status"].as_str().map(Into::into),
                injury_source: s["injury"]["source"].as_str().map(Into::into),
            })
            .collect();
        check_lineup(&starters, c["week"].as_u64().unwrap() as u8)
            .into_iter()
            .map(|a| {
                let mut alert = json!({ "level": a.severity, "slot": a.slot, "text": a.message });
                if let Some(source) = a.source {
                    alert["source"] = json!(source);
                }
                alert
            })
            .collect()
    });
}

#[test]
fn live_games() {
    let f = fixture("live");
    check_field(&f, "estimates", "result", |c| {
        let clock = GameClock::from_json(&c["game"]);
        let e = estimate_from_clock(
            c["actual"].as_f64(),
            c["baseline"].as_f64(),
            &clock,
            c["out"] == true,
        );
        json!({ "value": e.value, "fraction": e.fraction_remaining })
    });
    check_field(&f, "windows", "open", |c| {
        let events: Vec<GameEventRef> = c["events"]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| GameEventRef {
                kickoff_ms: js::parse_date(text(&e["date"])).unwrap(),
                state: text(&e["status"]["type"]["state"]).into(),
                completed: e["status"]["type"]["completed"] == true,
                canceled_or_postponed: ["STATUS_POSTPONED", "STATUS_CANCELED", "STATUS_CANCELLED"]
                    .contains(&text(&e["status"]["type"]["name"])),
            })
            .collect();
        json!(game_day_is_open(&events, c["now"].as_i64().unwrap()) == GameDayWindowState::Open)
    });
    check_field(&f, "health", "healthy", |c| {
        let at = |key: &str| js::parse_date(text(&c[key])).unwrap();
        json!(primary_healthy(
            LiveHeartbeatStatus::from_str(text(&c["status"])).unwrap(),
            c["complete"] == true,
            at("heartbeatAt"),
            at("collectedAt"),
            c["now"].as_i64().unwrap(),
        ))
    });
    check_field(&f, "baselines", "result", |c| {
        let mut baselines = c["previous"].as_object().unwrap().clone();
        freeze_baselines(&c["feed"], &mut baselines);
        Value::Object(baselines)
    });
    check_field(&f, "outs", "out", |c| {
        let feed = &c["feed"];
        json!(player_out_for_game(
            &c["player"],
            feed,
            &feed["games"][0],
            num(&c["week"])
        ))
    });
}

fn moves<S: Copy + FromStr<Err = TransitionError>, E: Copy + 'static>(
    c: &Value,
    events: &[E],
    name: fn(E) -> &'static str,
    can: fn(S, E) -> bool,
    go: fn(S, E) -> Result<S, TransitionError>,
    show: fn(S) -> &'static str,
) -> Value {
    let from = S::from_str(text(&c["from"])).unwrap();
    let event = *events
        .iter()
        .find(|e| name(**e) == text(&c["event"]))
        .expect("event exists");
    let result = match go(from, event) {
        Ok(to) => json!({ "ok": show(to) }),
        Err(e) => json!({ "error": e.message, "status": e.status }),
    };
    json!({ "machine": c["machine"], "from": c["from"], "event": c["event"], "can": can(from, event), "result": result })
}

macro_rules! machine {
    ($c:expr, $state:ident, $event:ident) => {
        moves(
            $c,
            $event::ALL,
            $event::as_str,
            $state::can,
            $state::transition,
            $state::as_str,
        )
    };
}

#[test]
fn saved_lifecycles_allow_exactly_the_javascript_moves() {
    let f = fixture("lifecycles");
    let mut seen: HashMap<String, HashSet<(String, String)>> = HashMap::new();
    check(&f, "transitions", |c| {
        seen.entry(text(&c["machine"]).into())
            .or_default()
            .insert((text(&c["from"]).into(), text(&c["event"]).into()));
        match text(&c["machine"]) {
            "DRAFT" => machine!(c, DraftStatus, DraftEvent),
            "CLAIM" => machine!(c, ClaimStatus, ClaimEvent),
            "TRADE" => machine!(c, TradeStatus, TradeEvent),
            "REPORT" => machine!(c, ReportStatus, ReportEvent),
            "SEASON" => machine!(c, SeasonPhase, SeasonEvent),
            "MFA" => machine!(c, MfaState, MfaEvent),
            other => panic!("unknown machine {other}"),
        }
    });
    // The fixture covers every state and event Rust knows, so Rust allows nothing extra.
    for (machine, states, events) in [
        ("DRAFT", DraftStatus::ALL.len(), DraftEvent::ALL.len()),
        ("CLAIM", ClaimStatus::ALL.len(), ClaimEvent::ALL.len()),
        ("TRADE", TradeStatus::ALL.len(), TradeEvent::ALL.len()),
        ("REPORT", ReportStatus::ALL.len(), ReportEvent::ALL.len()),
        ("SEASON", SeasonPhase::ALL.len(), SeasonEvent::ALL.len()),
        ("MFA", MfaState::ALL.len(), MfaEvent::ALL.len()),
    ] {
        assert_eq!(seen[machine].len(), states * events, "{machine}");
    }
}

#[test]
fn derived_phases_and_snake_order() {
    let f = fixture("lifecycles");
    check(&f, "drafts", |c| {
        let d = &c["draft"];
        // A saved draft with no deadline never times out, as in the JavaScript.
        let deadline = d["deadline"].as_i64().unwrap_or(i64::MAX);
        let record = DraftRecord {
            state: match DraftStatus::from_str(text(&d["status"])).unwrap() {
                DraftStatus::Active => DraftState::Active { deadline },
                DraftStatus::Paused => DraftState::Paused { remaining_ms: 1 },
                DraftStatus::Stalled => DraftState::Stalled,
                DraftStatus::Complete => DraftState::Complete,
            },
            teams: strings(&d["teams"]),
            rounds: d["rounds"].as_u64().unwrap() as usize,
            clock_seconds: 90,
            picks: d["picks"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| DraftPick {
                    player: text(&p["player"]).into(),
                    owner: "o".into(),
                    automatic: false,
                })
                .collect(),
            revision: 1,
            legacy_stalled: d["stalled"] == true,
        };
        json!({ "draft": d, "now": 1000, "phase": draft_phase(Some(&record), 1000), "onClock": on_clock(&record) })
    });
    assert_eq!(draft_phase(None, 0), DraftPhase::None);
    check_field(&f, "seasons", "phase", |c| {
        let s = &c["season"];
        json!(derive_season_phase(
            !s.is_null(),
            s["playoffs"].as_i64().unwrap_or(0),
            !s["archived"].is_null(),
            c["hasFinal"] == true,
            c["rolledOver"] == true,
        ))
    });
    check_field(&f, "mfa", "state", |c| {
        let enabled = &c["row"]["enabled"];
        json!(derive_mfa_state(
            !c["row"].is_null(),
            *enabled == true || *enabled == 1
        ))
    });
    check_field(&f, "trades", "shown", |c| {
        let at = |key: &str| c[key].as_i64().unwrap();
        json!(effective_trade_status(
            parse(&c["status"]),
            at("expires"),
            at("now")
        ))
    });
}

mod assistant {
    use super::*;
    use playbook_core::assistant::*;
    use playbook_core::sample::sample_leagues;
    use std::collections::BTreeMap;

    #[test]
    fn question_routing() {
        let f = fixture("assistant");
        check(&f, "distances", |c| {
            let distance = damerau_levenshtein(text(&c["a"]), text(&c["b"]));
            json!({ "a": c["a"], "b": c["b"], "distance": distance })
        });
        let board: Vec<AssistantPlayerRef> = parse(&f["board"]);
        check_field(&f, "questions", "read", |c| {
            let r = route_question(text(&c["question"]), c["task"].as_str(), &board);
            json!({
                "task": r.task,
                "scope": match r.scope {
                    QuestionScope::Allowed => "fantasy",
                    QuestionScope::Blocked => "blocked",
                    QuestionScope::Unclear => "unclear",
                },
                "reason": r.reason,
                "players": r.players.iter().map(|p| &p.id).collect::<Vec<_>>(),
                "normalized": r.normalized,
                "wantsAction": r.wants_action,
            })
        });
    }

    #[test]
    fn trades_comparisons_and_swaps() {
        let f = fixture("assistant");
        let board: Vec<SnapshotPlayer> = parse(&f["board"]);
        check_field(&f, "trades", "result", |c| {
            let (give, receive) = (strings(&c["give"]), strings(&c["receive"]));
            outcome(calculate_trade(
                &give,
                &receive,
                text(&c["provider"]),
                &board,
            ))
        });
        check_field(&f, "comparisons", "card", |c| {
            json!(comparison_card(
                &strings(&c["ids"]),
                text(&c["provider"]),
                &board
            ))
        });
        check(&f, "swaps", |c| {
            let mut out = c.clone();
            out["result"]["swaps"] = json!(single_swap_previews(
                &strings(&c["roster"]),
                &strings(&c["starters"]),
                &strings(&c["reserves"]),
                &strings(&c["result"]["slots"]),
                text(&c["provider"]),
                &board,
            ));
            out
        });
    }

    #[test]
    fn replies_models_paths_and_prompt() {
        let f = fixture("assistant");
        check_field(&f, "replies", "reply", |c| {
            json!(parse_llm_reply(text(&c["text"])))
        });
        check_field(&f, "models", "valid", |c| {
            json!(validate_model_name(text(&c["provider"]), text(&c["model"])))
        });
        check_field(&f, "paths", "valid", |c| {
            json!(validate_action_path(text(&c["path"])))
        });
        assert_eq!(f["prompt"]["system"], SYSTEM_PROMPT);
        assert_eq!(f["prompt"]["classify"], CLASSIFY_NOTE);
        assert_eq!(f["prompt"]["version"], PROMPT_VERSION);
        assert_eq!(f["prompt"]["refusal"], SCOPE_REFUSAL);
    }

    #[test]
    fn sample_answers() {
        let leagues = sample_leagues();
        check_field(&fixture("assistant"), "answers", "answer", |c| {
            let imported: Option<BTreeMap<String, f64>> = parse(&c["imported"]);
            json!(sample_assistant_answer(
                text(&c["question"]),
                &SampleAnswerContext {
                    week: num(&c["week"]) as i32,
                    league: &leagues[text(&c["league"])],
                    practice: None,
                    imported: imported.as_ref(),
                },
            ))
        });
    }
}

mod sample {
    use super::*;
    use playbook_core::sample::*;
    use serde::Serialize;
    use std::collections::BTreeMap;

    /// The JavaScript names of a Rust value's fields.
    fn camel(v: impl Serialize) -> Value {
        fn rename(v: Value) -> Value {
            match v {
                Value::Array(list) => list.into_iter().map(rename).collect(),
                Value::Object(map) => map.into_iter().map(|(k, v)| (key(&k), rename(v))).collect(),
                other => other,
            }
        }
        fn key(k: &str) -> String {
            let mut parts = k.split('_').filter(|p| !p.is_empty());
            let first = parts.next().unwrap_or(k).to_string();
            if !k.contains('_') || k.starts_with("sl_") || k.starts_with("fx_") {
                return k.to_string();
            }
            first
                + &parts
                    .map(|p| p[..1].to_uppercase() + &p[1..])
                    .collect::<String>()
        }
        rename(serde_json::to_value(v).unwrap())
    }

    /// `sort` is only saved by JavaScript once a heading was clicked.
    fn held(s: &SampleWorkspaceState) -> Value {
        let mut v = serde_json::to_value(s).unwrap();
        v.as_object_mut().unwrap().remove("sort");
        v
    }

    #[test]
    fn fixture_data() {
        let f = &fixture("sample");
        let c = &f["constants"];
        assert_eq!(c["key"], SAMPLE_KEY);
        assert_eq!(c["version"], TEAM_FIXTURE_VERSION);
        assert_eq!(c["slots"], json!(LEAGUE_SLOTS));
        assert_eq!(c["starters"], json!(USER_STARTERS));
        assert_eq!(c["portraits"], json!(LOCAL_PORTRAITS.as_slice()));
        assert!(same(&c["screenshots"], &json!(screenshot_players())));
        assert!(same(&c["leagueTeams"], &camel(league_teams())));
        let players: Vec<Value> = workspace_players()
            .iter()
            .map(|p| {
                let mut v = json!({ "id": p.id, "name": p.name, "pos": p.pos, "team": p.team });
                if let Some(points) = p.projection {
                    v["projection"] = json!(points);
                }
                v
            })
            .collect();
        assert_eq!(c["players"], json!(players));
        let leagues = sample_leagues();
        let mut season = c["season"].clone();
        season.as_object_mut().unwrap().remove("transactions");
        // JavaScript keeps a slot table here and reads only its size; Rust keeps the slot labels.
        assert_eq!(
            season["slots"].as_object().unwrap().len(),
            LEAGUE_SLOTS.len()
        );
        season["slots"] = json!(LEAGUE_SLOTS);
        let mut rust = camel(team_season(&leagues["dynasty"]));
        for week in rust["weeks"].as_array_mut().unwrap() {
            week.as_object_mut().unwrap().remove("score");
        }
        assert!(same(&season, &rust), "js {season}\nrust {rust}");
        check_field(f, "leagues", "league", |c| {
            let mut v = camel(&leagues[text(&c["key"])]);
            for key in ["leagueTeams", "screenshotPlayers"] {
                v.as_object_mut().unwrap().remove(key);
            }
            v
        });
        check_field(f, "palettes", "colors", |c| {
            json!(team_palette(text(&c["team"])))
        });
    }

    #[test]
    fn workspace_edits() {
        let f = fixture("sample");
        let leagues = sample_leagues();
        check_field(&f, "opens", "after", |c| {
            let week = num(&c["week"]) as u8;
            held(&SampleWorkspaceState::open(
                Some(&c["before"]),
                &leagues["syndicate"],
                week,
            ))
        });
        let mut edits = 0;
        for run in f["runs"].as_array().unwrap() {
            let league = &leagues[text(&run["league"])];
            let mut s = SampleWorkspaceState::open(None, league, 8);
            let mut expected = run["begin"].clone();
            assert!(same(&held(&s), &expected));
            for step in run["steps"].as_array().unwrap() {
                let (week, b) = (num(&step["week"]) as u8, &step["body"]);
                let id = |key: &str| b[key].as_str().unwrap_or("undefined").to_string();
                let mutation = match text(&step["action"]) {
                    "swap" => SampleMutation::Swap {
                        slot: num(&b["slot"]) as usize,
                    },
                    "lineup" => SampleMutation::SetLineup {
                        ids: (0..9).map(|i| id(&format!("slot{i}"))).collect(),
                    },
                    "drop" => SampleMutation::Drop {
                        player: id("player"),
                    },
                    "claim" => SampleMutation::SubmitClaim {
                        player: id("player"),
                        bid: num(&b["bid"]) as i64,
                    },
                    "cancel" => SampleMutation::CancelClaim {
                        index: num(&b["index"]) as usize,
                    },
                    "resolve" => SampleMutation::ResolveClaims,
                    "trade-review" => SampleMutation::ProposeTrade {
                        give: id("give"),
                        take: id("take"),
                    },
                    "trade-confirm" => SampleMutation::ConfirmTrade,
                    "trade-cancel" => SampleMutation::CancelTrade,
                    "chat" => SampleMutation::Chat { body: id("body") },
                    "settings" => SampleMutation::Settings { name: id("name") },
                    "queue" => SampleMutation::DraftQueue {
                        player: id("player"),
                    },
                    "unqueue" => SampleMutation::DraftUnqueue {
                        player: id("player"),
                    },
                    "pick" => SampleMutation::DraftPick {
                        player: id("player"),
                    },
                    "undo-pick" => SampleMutation::DraftUndo,
                    "pause" => SampleMutation::DraftPause,
                    other => panic!("{other}"),
                };
                // Round-trip through JSON, as the browser does between edits.
                s = SampleWorkspaceState::open(Some(&json!(s)), league, week);
                let result = apply_sample_mutation(&mut s, mutation, workspace_players());
                if result.is_ok() {
                    s.save_week(week);
                }
                assert_eq!(json!(result.err()), step["error"], "{step}");
                for (field, value) in step["changed"].as_object().unwrap() {
                    expected[field] = value.clone();
                }
                assert!(same(&held(&s), &expected), "rust {}\n{step}", held(&s));
                edits += 1;
            }
        }
        assert_eq!(edits, 2400);
    }

    #[test]
    fn practice_scores_and_owners() {
        let f = fixture("sample");
        let leagues = sample_leagues();
        check_field(&f, "practice", "view", |c| {
            let mut base = team_season(&leagues[text(&c["league"])]);
            for (week, js) in base.weeks.iter_mut().zip(c["base"].as_array().unwrap()) {
                week.points = parse(&js["points"]);
                week.games = parse(&js["games"]);
            }
            let v = practice_season(&base, &parse(&c["workspace"]), num(&c["week"]) as u8);
            json!({
                "teams": camel(&v.teams),
                "weeks": v.weeks.iter().map(|w| json!({ "week": w.week, "lineup": w.lineup, "games": w.games, "score": w.score })).collect::<Vec<_>>(),
                "incomplete": v.incomplete,
                "opponentLineup": v.opponent_lineup,
                "standings": v.standings.iter().map(|t| t.id).collect::<Vec<_>>(),
                "lineup": v.lineup,
                "values": v.values,
                "home": v.home,
                "away": v.away,
                "opponent": v.opponent,
                "final": v.is_final,
            })
        });
        check_field(&f, "members", "members", |c| {
            let workspace: Option<SampleWorkspaceState> = parse(&c["workspace"]);
            camel(sample_league_members(
                &leagues[text(&c["league"])],
                workspace.as_ref(),
            ))
        });
    }

    #[test]
    fn projections_imports_and_search() {
        let f = fixture("sample");
        check(&f, "projections", |c| {
            let (id, week) = (text(&c["id"]), num(&c["week"]) as i32);
            let model = sample_week_projection(id, week, None);
            json!({ "id": id, "week": week, "model": model, "host": sample_week_host_projection(id, week) })
        });
        let ids: Vec<&str> = SAMPLE_PLAYERS.iter().map(|p| p.id).collect();
        check_field(&f, "predictions", "result", |c| -> Value {
            let parsed: Result<BTreeMap<String, f64>, String> =
                parse_predictions_csv(text(&c["csv"]), &ids);
            outcome(parsed)
        });
        check_field(&f, "searches", "score", |c| {
            show(match_score(text(&c["query"]), text(&c["target"])))
        });
    }
}

mod charts {
    use super::*;
    use playbook_core::charts::*;

    fn render(c: &Value) -> String {
        let points: Vec<ChartPoint> = parse(&c["points"]);
        let labels = parse(&c["labels"]);
        let draw = if c["type"] == "bars" {
            render_bars_html
        } else {
            render_line_html
        };
        draw(&points, &labels, num(&c["width"]), "fixture")
    }

    fn attr<'a>(tag: &'a str, name: &str) -> &'a str {
        tag.split_once(&format!(" {name}=\""))
            .unwrap()
            .1
            .split_once('"')
            .unwrap()
            .0
    }

    fn tags<'a>(html: &'a str, prefix: &str) -> Vec<&'a str> {
        html.match_indices(prefix)
            .map(|(i, _)| html[i..].split_once('>').unwrap().0)
            .collect()
    }

    fn geometry(html: &str, prefix: &str, fields: &[&str], expected: &Value) {
        let actual = tags(html, prefix);
        let rows = expected.as_array().unwrap();
        assert_eq!(actual.len(), rows.len(), "{prefix}");
        for (tag, row) in actual.iter().zip(rows) {
            for (i, name) in fields.iter().enumerate() {
                let v = attr(tag, name);
                if let Some(n) = row[i].as_f64() {
                    let value = v.parse::<f64>().unwrap();
                    let value = if fields == ["x2", "y2"] {
                        js::round(value * 1000.) / 1000.
                    } else {
                        value
                    };
                    assert!((value - n).abs() < 1e-9, "{tag} {name} wanted {n}");
                } else {
                    assert_eq!(v, text(&row[i]));
                }
            }
        }
    }

    #[test]
    fn bars_lines_and_accessible_tables() {
        let f = fixture("charts");
        for (i, c) in f["charts"].as_array().unwrap().iter().enumerate() {
            let html = render(c);
            assert!(html.contains(text(&c["table"])), "table {i}");
            if let Some(empty) = c["empty"].as_str() {
                assert!(html.contains(empty));
            }
            geometry(&html, "<line ", &["y1", "x2"], &c["grid"]);
            geometry(
                &html,
                "<rect class=\"chart-bar\"",
                &["fill", "x", "y", "width", "height", "rx"],
                &c["bars"],
            );
            geometry(
                &html,
                "<path class=\"visx-linepath\"",
                &["d", "stroke-width"],
                &c["lines"],
            );
            let labels = tags(&html, "<div class=\"absolute chart-axis-label\"");
            let expected = c["axis"].as_array().unwrap();
            assert_eq!(labels.len(), expected.len(), "axis {i}");
            for (tag, entry) in labels.iter().zip(expected) {
                // Chrome rounds serialized CSS pixel positions to six significant digits.
                assert!(
                    (attr(tag, "data-x").parse::<f64>().unwrap() - num(&entry[1])).abs() < 0.001,
                    "axis {i}"
                );
                assert!(html.contains(&format!(
                    "{tag}><span class=\"whitespace-nowrap text-chart-label text-xs\">{}</span>",
                    escape_html(text(&entry[0]))
                )));
            }
            let values = tags(&html, "<text class=\"chart-bar\"");
            assert_eq!(values.len(), c["values"].as_array().unwrap().len());
            for (tag, row) in values.iter().zip(c["values"].as_array().unwrap()) {
                assert!(html.contains(&format!("{tag}>{}</text>", text(&row[0]))));
                geometry(
                    &format!("{tag}>"),
                    "<text",
                    &["x", "y"],
                    &json!([[row[1], row[2]]]),
                );
            }
        }
    }

    #[test]
    fn hover_targets() {
        let f = fixture("charts");
        for h in f["hovers"].as_array().unwrap() {
            let i = h["chart"].as_u64().unwrap() as usize;
            let html = render(&f["charts"][i]);
            // Chromium sends integer clientX coordinates to the hover handler.
            let x = num(&h["x"]).floor();
            let hit = tags(&html, "<rect class=\"chart-hit\"")
                .into_iter()
                .find(|tag| {
                    let left = attr(tag, "x").parse::<f64>().unwrap();
                    x >= left && x < left + attr(tag, "width").parse::<f64>().unwrap()
                })
                .unwrap();
            assert!(
                attr(hit, "data-tooltip").starts_with(&escape_html(text(&h["tooltip"]))),
                "hover {i} {x}: {hit}"
            );
            let group = html
                .split_once(&format!(
                    "<g class=\"chart-hover\" data-index=\"{}\"",
                    attr(hit, "data-index")
                ))
                .unwrap()
                .1
                .split_once("</g>")
                .unwrap()
                .0;
            geometry(
                group,
                "<rect class=\"chart-ring\"",
                &["stroke", "x", "y", "width", "rx"],
                &h["rings"],
            );
        }
    }

    #[test]
    fn radar_and_sparks() {
        let f = fixture("charts");
        check_field(&f, "sparks", "svg", |c| {
            json!(render_sparkline_svg(&parse::<Vec<f64>>(&c["values"])))
        });
        check_field(&f, "statSparks", "svg", |c| {
            json!(render_stat_sparkline_svg(
                &parse::<Vec<Option<f64>>>(&c["values"]),
                text(&c["label"])
            ))
        });
        for c in f["radars"].as_array().unwrap() {
            let html = render_radar_html(&parse(&c["spec"]));
            assert!(html.contains(text(&c["table"])));
            for ring in c["rings"].as_array().unwrap() {
                assert!(html.contains(text(ring)));
            }
            geometry(&html, "<circle ", &["fill", "cx", "cy", "r"], &c["dots"]);
            geometry(&html, "<line ", &["x2", "y2"], &c["spokes"]);
        }
    }
}

#[test]
fn trade_and_deadline_guards_and_assistant_claims() {
    let f = fixture("guards");
    check_field(&f, "gates", "result", |c| {
        let time = c["time"].as_i64();
        let result = if c["kind"] == "week" {
            WeekLockState::derive(time, 1000).ensure_open()
        } else {
            WaiverWindow::derive(time, 1000).ensure_submissions_open()
        };
        json!(result.err())
    });
    check_field(&f, "trades", "result", |c| {
        json!(validate_trade_rosters(
            &strings(&c["sender"]),
            &strings(&c["recipient"]),
            &strings(&c["give"]),
            &strings(&c["take"]),
            c["limit"].as_u64().unwrap() as usize
        )
        .err())
    });
    check_field(&f, "bids", "result", |c| {
        outcome(playbook_core::assistant::validate_action_bid(
            c.get("bid"),
            c["remaining"].as_i64().unwrap(),
        ))
    });
}
