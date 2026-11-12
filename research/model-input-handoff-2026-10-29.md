# Week 8 website/model input handoff — 2026-10-29

## Delivered scope

New files only: `prototype/backend/prediction-inputs.mjs`, `prototype/scripts/export-prediction-inputs.mjs`, `prototype/scripts/check-prediction-inputs.mjs`, and this report. No database writes, sibling edits, source refresh, training, pointer changes, server restart, commit or deployment. API integration is proposed below, not installed. Main mobile UI work remains with its owner.

The pack retains every catalog row and its real app roster/ownership key, plus Sleeper/GSIS/ESPN identities. It does not export private league ownership. Identity matching uses IDs only; ambiguous identities fail closed. Existing sample aliases remain valid app IDs. FB was normalized to RB by the import; the database does not preserve original FB separately. Directory team assignment does not independently verify a signed contract or game-day activation.

## Read-only catalog audit

Observed 2026-10-29, SQLite `prototype/data/playbook.sqlite`: 840 rows; QB 118, RB 201 (190 original RB + 11 mapped FB), WR 322, TE 199. Statuses Active 733, Inactive 106, Practice Squad 1. Sleeper IDs 840/840; GSIS 165/840 (675 missing); ESPN 211/840 (629 missing). No duplicate non-null Sleeper, GSIS or ESPN identity. Cached eligible directory cohort has no normalized-name + normalized-position collisions. This does not establish absence of same-name people across positions, so runtime performs no name fallback. Import version `sleeper-rosters-1793287906442`, provider Sleeper NFL player directory, as-of `2026-10-29T15:31:46.442Z`. Roster injury null means unknown, not healthy. Identity gaps require dated authoritative crosswalk work in the model project, not fabricated IDs.

## Contract and operation

`buildPredictionInputs({catalog,feed,season,week,asOf,cutoff,scoring})` accepts normalized `/api/football` data without fetching. `readPredictionCatalog(db)` performs only SELECTs. Schema is `playbook.prediction-inputs.v1`, regular season weeks 1–18, explicit offset/UTC timestamps and cutoff <= asOf. Output includes per-player game/opponent/kickoff or a missing reason, timestamped roster evidence, reference points and missing Playbook output, unavailable historical/raw metric families and explicit readiness reasons. Provider references use `sleeper:pts_ppr`; exact league/model scoring equivalence remains false. Other scoring is rejected rather than silently converted.

Reference admission requires matching year/week, exact Sleeper identity, team/position/opponent, known provider update <= cutoff, feed retrieval <= cutoff, pregame kickoff > cutoff, and roster evidence <= cutoff. Stale feeds, duplicate rows, unknown timestamps, completed/live games and missing values fail closed. ESPN aliases WSH/WAS, JAC/JAX and LA/LAR normalize for team joins. Feed articles, actuals and game scores never enter features. No game does not establish a bye. Current feed has no projection game ID: match uses the unique team game plus opponent. Provider update timestamps may be absent or non-ISO; these remain unavailable, not invented from retrieval time. No assertion of historical snapshot availability is made from a current retrieval.

No model feature ingestion or inference is implemented here. `modelReady` remains false even if reference points exist; per-player model output is null. `historicalFeatures` is unavailable in this integration, not absent globally. `rawProviderStats` is unavailable because `normalizeFootball` omits raw stats. Metrics must come from a model-owned ordered feature manifest with per-feature missingness, source versions and availability gates before readiness can change.

Operator CLI, from `prototype/`:

```powershell
node scripts/export-prediction-inputs.mjs 2026 8 2026-10-29T15:45:00Z
# Optional final argument: trusted local JSON saved from normalized football feed.
# JSON goes to stdout; redirect to a new ignored artifact only when desired.
node --test scripts/check-prediction-inputs.mjs
```

The CLI opens the fixed app SQLite file read-only and makes no network request. Its optional local file argument is operator-only, never a browser parameter. Without a supplied feed it preserves all rows with FEED_UNAVAILABLE. No pack file was persisted in this task.

## Exact parent API integration proposal (not applied)

Add import in `prototype/backend/api.mjs`:

```js
import {buildPredictionInputs,readPredictionCatalog} from './prediction-inputs.mjs';
```

Insert inside the authenticated handler, after existing ADMIN authorization checks. This bounded route is for the owner export, not ordinary roster display. Year/week are fixed to the requested slate until server-owned configuration is supplied; never infer requested slate from whatever scoreboard happens to be returned.

```js
if(route==='/api/admin/prediction-inputs' && method==='GET') {
 const feed=await football.get().catch(()=>null);
 const asOf=new Date().toISOString();
 return send(200,buildPredictionInputs({catalog:readPredictionCatalog(db),
  feed,season:2026,week:8,asOf,cutoff:asOf}));
}
```

No browser-selected filesystem paths, URLs or arbitrary provider calls. A failed feed still returns an honest incomplete pack. This route has not been wired or tested end to end; parent owns api.mjs and must integrate under existing authentication/ADMIN controls.

## Actual sibling artifacts and model action required

Read-only inspection covered sibling AGENTS.md, README, docs/football-logic.md, docs/overnight-checkpoint.md, docs/position-models.md, docs/context-features.md and `issue_week7.py`. Checkpoint historical jobs were not resumed. Actual pointers inspected:

- `../NFL Predictions/data/processed/positions/latest.json` -> `20261017T140502Z`: existing observations.csv, team_games.csv, features.csv, feature_definitions.json, appearance audit and game coverage.
- `data/processed/position_models/latest.json` -> `20261017T140552Z`; report as_of 2026-10-17, feature_source above, explicit scoring and fitted position bundles.
- `data/processed/context_2026/latest.json` -> `2026-10-17_20261017T131235Z`: expanded RB research; docs distinguish 480 inputs, proxies and blocked signals.
- More recent saved research includes `data/processed/strong_market_alert/20261019T040738Z/report.json`; conditional/unverified market experiments do not automatically replace defaults.
- The concrete newer issuance is `outputs/week7_own_model/20261025_issue01/report.json`: issued `2026-10-25T07:00:32.971449+00:00`, season 2026/week 7, history through week 6, statistical cutoff 2026-10-22, 450 candidates/358 eligible, 120 top rows. It is an archived Week 7 forecast, not a Week 8 service.
- `data/raw/week7_own_model/20261025T065552Z` actually contains 2025/2026 PBP, weekly stats, snaps, players, weekly rosters, schedule, injuries and a manifest. Therefore historical inputs are not globally absent. Their latest game/week completeness and exact historical publication versions for Week 8 have not been established here.

Reproduction: read `issue_week7.py` constants RAW/OUT/AS_OF/HISTORY_CUTOFF; inspect hardcoded season=2026/week=7 roster filters, `.week.eq(7)`, minimum_prior_appearances, RB prior_observed_games==3 and observed-team upcoming_candidates. Do NOT run it for Week 8: it includes an RB fit and is deliberately tied to frozen paths. Candidate generation starts from observed history and can omit rookies/transfers before roster validation; joining a larger catalog afterward cannot repair missing forecast candidates.

Model-session bounded task: accept all 840 app IDs as the audit universe, resolve dated identities/team/position (FB mapping explicit), and retain every row with forecast or a specific exclusion/missing reason. Independently verify contracts/roster/game eligibility; Active directory status is insufficient. Implement an explicit validated rookie/transfer/no-history strategy in sibling ownership; do not assign zero opportunity or copy reference points as Playbook output. Parameterize new Week 8 issuance without changing frozen Week 7 artifacts/default pointers. Preserve model version/hash, ordered features, training and statistical cutoffs, issue time, exact season/week/game IDs, scoring dictionary and source manifests.

Exact outstanding inputs: verified 2026 Week 8 slate/kickoffs and regular-season context; missing GSIS/ESPN crosswalks; dated roster and game-day inactive/start evidence; model-owned lagged player/team/opponent feature rows through permitted completed Week 7 games with actual source availability <= each game cutoff; full ordered per-position feature manifest/missing policies; frozen chosen model/version and scoring equivalence; explicit eligibility and cold-start/transfer policy. Historical route coverage, verified timestamped markets/weather, approved semantic injury/coaching events and current advanced-stat coverage cannot be assumed. Fetch/refresh decisions belong to the sibling session, after checking existing snapshots, not this adapter.

Acceptance: one output/audit row per catalog ID; no ambiguous identity or position joins; missing histories retained; verified game/cutoff/scoring/version; no Week 8 outcomes or post-cutoff evidence in pregame features; Week 7 frozen forecasts and default pointers unchanged; reference outputs clearly separate; every exclusion explained; reload/replay using source hashes; coverage by position/rookie/transfer/inactive cohort. No claim of all metrics ready or validated predictive edge until those checks pass.

## Actual validation and remaining limits

`node --test prototype/scripts/check-prediction-inputs.mjs`: 4 tests passed, covering IDs/duplicates/no-name fallback, year/week/scoring/context gates, unknown/future timestamps, live/completed games, retained missing/inactive rows, zero vs null and no actuals substitution. Full read-only CLI export parsed successfully with an 8 MiB harness buffer: 840 catalog rows, 0 reference-ready without a feed, 0 model-ready. Initial smoke wrapper hit its default 1 MiB child-output buffer; increased harness buffer resolved it without exporter changes. No live source/API call was made and no current Week 8 provider readiness count is claimed. Node reports its normal experimental SQLite warning.


## Parent integration

Applied authenticated ADMIN-only GET `/api/admin/prediction-inputs?season=2026&week=8` in `prototype/backend/api.mjs`. Slate parameters are validated before calling providers; no browser-selected filesystem paths or provider URLs. A provider failure returns a missing-data pack rather than inventing inputs. Four contract tests, the new `prototype/prediction-inputs-api.test.mjs` authorization/slate test, and the existing API regression suite passed. Integration is in source; the parent will restart the local server after concurrent builders finish so shared work is not interrupted. This does not make the model ready or issue Week 8 forecasts.
