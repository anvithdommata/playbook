# Optional league formats: backend foundation

Implemented in prototype/backend/{league-format,league-workspace,league-engine,player-catalog}.mjs. Isolated regression: prototype/league-format.test.mjs. No actual league/catalog/stat data imported; no forecast/model files touched.

## Exact integration contract

Existing authenticated workspace handler owns the new routes; no API dispatch changes required:

- POST /api/leagues/:id/roster-format with exactly {"kicker":true,"defense":true,"irSlots":2}. All three required; booleans and integer 0–4, no extra fields. Manager only, transactionally rejected if ANY ownership, claims (including resolved), draft, season, lineup, lock, stat import or trade exists. Configure before drafting or any league activity. Repeated configuration while pristine is allowed. Existing leagues without configuration remain seven-slot leagues. No historical migration.
- POST /api/leagues/:id/reserve-authorize with {"week":1,"player":"stable_id","reason":"Manager authorizes reserve placement"}. Manager only; configured IR required, owned catalog player, explicit future whole-week lock, reason 10–500 characters. Upserts an authorization for that player/week, with actor/time and audit entry reserve.manager-authorized, officialInjuryValidation:false. This is manager permission, NOT an assertion of injury or official feed validation. It cannot be changed after lock. No revocation endpoint; remove player from IR via lineup before locking if permission was mistaken. Authorization follows the player for that week if ownership changes.
- Existing POST /api/leagues/:id/lineup uses {week,lineup:[{player,slot}],expected?:[{player,slot}]}. Use expected from workspace ordered by player for stale-write protection. Configured K/DEF are starters; IR1…IR4 are reserves. A player can appear only once. IR requires authorization for the exact week. Existing transaction, ownership, week locks, duplicate and eligibility guards apply.

GET /api/leagues/:id/workspace retains old fields and adds:

- config: {kicker:boolean,defense:boolean,irSlots:number}
- startingSlots: map slot name to eligible positions; legacy QB/RB1/RB2/WR1/WR2/TE/FLEX plus optional K:["K"], DEF:["DEF"].
- reserveSlots: map IR1…IRn to ["QB","RB","WR","TE","K","DEF"].
- slots: merged startingSlots and reserveSlots (frontend must distinguish them).
- rosterLimit:16, reserveCountsTowardRosterLimit:true. IR does not create extra ownership capacity. All claims, draft picks, trades and commissioner adjustments retain the same 16-player cap. Trade/claim/drop/correction requires benching players in every open week, including IR; locked historical rows remain intact after transfers.
- reserveEligibility: explicit explanatory string.
- reserveAuthorizations: [{week,player,reason,actor,created,officialInjuryValidation:false}] for selected week. Manager identity/reason is visible to league members.
- scoringConfig:{offense:"fixed-ppr-v1",kicker:null|weights,defense:null|weightsAndPointsAllowedBands}.

GET season and season-export add format with these same format fields. Export also includes reserveAuthorizations; existing frozen lineup rows retain IR slot IDs. Rollover copies format but does not copy authorizations or rosters.

Catalog import /api/admin/catalog accepts K and DEF with the existing attributed ID/name/position/team schema; DEF is a team-defense entity, not an individual defensive player. No new sample players or current statuses created. IDs and positions cannot change underneath historical records.

## Deterministic completed-stat schemas

Existing stat-import route/provider/version/asOf envelope unchanged. Offense fixed PPR and validation unchanged. K rows require exactly fg0to39, fg40to49, fg50plus, extraPoints, missedFieldGoals, missedExtraPoints; points respectively 3,4,5,1,-1,-1 times count. Bands are made field goals; no distance approximation.

DEF rows require exactly sacks, interceptions, fumbleRecoveries, touchdowns, safeties, blockedKicks, pointsAllowed. Weights 1,2,2,6,2,2. Points allowed inclusive bands 0:10,1–6:7,7–13:4,14–20:1,21–27:0,28–34:-1,35+: -4. Manager source must supply pointsAllowed according to this league's intended team-defense attribution; no provider semantics conversion is performed. All special fields are finite integer numbers 0–1000, explicit zeroes required; strings/null/missing/negative/fractional/extra keys rejected. IR lineup rows are removed BEFORE missing-stat checks and scoring; no IR stat row required. Player-level individual scores still show scored stat rows independently of lineup assignment.

## Parent integration still required

This is a tested backend foundation, not finished mobile functionality. Parent owns frontend, assistant/API and screenshot checks. In particular backend/assistant-tools.mjs imports global legacy slots and includes all saved lineup rows in its context. Update it to use league format, separate starters/reserves, exclude reserve points from comparisons/decision cards, and report missing K/DEF forecasts without fabrication BEFORE exposing optional formats in assistant experiences. The global slots export intentionally remains legacy for compatibility. Other sample pages are not format-aware. No fictional forecast/status was supplied.

No actual injury validation, sourced eligibility importer, authorization revocation, per-game locks, extra IR ownership capacity, custom scoring, auction/keeper/dynasty or automatic real catalog/feed is included. Configured formats do not restrict acquiring a K/DEF on a legacy bench; only starter eligibility/scoring slots are configured. Use unique catalog IDs; the existing process-global catalog registry remains shared across in-process database instances.

## Actual checks

Passed: node prototype/league-format.test.mjs, node prototype/workspace.test.mjs, node prototype/engine.test.mjs, node prototype/backend.test.mjs. In-memory DBs and ephemeral loopback test servers only; no external provider calls. New tests exercise default seven slots, manager-only config/authorization, strict config, ownership/history rejection, reserve eligibility, K/DEF zero/missing/invalid stats and scoring bands, invalid FLEX, stale expected state, blocked drops, IR-only locked zero score without an IR stat row, immutable locked lineup and authorization. Existing suites cover simultaneous trade accepts, claims/FAAB settlement, roster limits and frozen histories. Optional-format-specific simultaneous races, restart durability with an on-disk fixture and browser rendering are not independently tested.

## Parent assistant/frontend integration

Applied optional-format manager configuration and weekly reserve authorization forms in league management. Roster view separates starters, reserves and bench; Quick Lineup/fill/swap filters require an actual weekly authorization for IR. K/DEF filters added, matchup starter slots exclude reserves. Assistant context now reads configured starter slots, reports reserve rows separately, excludes reserves from swap suggestions, and calculates filled-slot counts dynamically.

Passed dedicated assistant-format checks, assistant suite, UI suite, format suite, workspace suite and the expanded isolated Chromium journey. The browser configures a pristine league with K/DEF/IR through the actual manager form and persists an authorized IR placement through the roster picker; real user leagues remain untouched. Legacy individual/team flows and real pointer X checks still pass. Configuration is deliberately unavailable once any league activity exists; no historical migration or official injury-feed validation is claimed. Imported offensive catalog has 840 rows; K/DEF current entities still need an attributed import rather than fabricated players.
