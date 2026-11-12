# Forecast UI integration — 2026-10-29

Implemented only frontend reference display; model ownership remains in NFL Predictions. Existing layout, colors, card close, lineup planning/mutation and authorization routes retained. No model jobs, data refreshes, pointer changes, deployment or commits.

## Actual wiring

`GET /api/catalog` exposes canonical `id`, `sleeperId`, `gsisId`, `espnId`, position/team through player-catalog.mjs's player_identity join. Only explicit unique sleeperId joins `/api/football` rows' `id` (normalized from Sleeper player_id). Name is never an identity key. Same-name rows and duplicate catalog/provider IDs fail closed. Position/team must also agree exactly; no alias inference. Unknown IDs remain unavailable.

`GET /api/football`, behind the existing API sign-in gate, uses ESPN scoreboard/news and Sleeper regular-season projections/stats. football-feed.mjs normalizes `stats.pts_ppr` into numeric `points` or null; season/week/team/position and optional updatedAt survive. Its fixed combined provider label is admitted as the known route contract, not parsed to infer an ESPN fantasy source. Stale feeds, mismatched feed/row season/week and unsupported source/scoring are rejected. Retrieval timestamp and unknown provider update timestamp are displayed separately. Partial feed results can supply valid individual rows; missing rows retain reasons. Provider actuals remain separate from imported league actual scores.

Saved roster projection selector and matchup cells now use this adapter; player-card Projections uses the identical adapter for projections and separately labeled provider actuals. Source/update/retrieval is visible per matched player. Starters use startingSlots (including configured K/DEF), never reserveSlots or bench. Coverage includes empty starter slots. Complete totals/comparisons require every starting slot; partial subtotal, covered/required and missing count remain explicit. A sourced zero is 0.0, including complete zero totals. Source errors do not prevent workspace rendering. Existing request generation guard also covers the added read, preventing late week responses replacing a later selection.

These are **Sleeper pts_ppr references**, not verified league-scoring projections: the backend prediction-input contract explicitly sets scoringEquivalenceVerified=false. No conversion or equivalence is inferred. Existing fixed-PPR matchup chrome describes the native league; the selector, source notice and player context identify the reference separately. Full league forecasts remain blocked pending exact scoring evidence.

`GET /api/projections` serves the saved Week 7 snapshot, explicitly archived, using component scoring approximation. This pass does not consume that archive in current roster/card/matchup cells: it cannot fill Week 8. Existing saved forecast navigation remains. ADMIN prediction-input export is not called by participant UI. No new endpoint was added.

## Focused model-owned ESPN handoff

There is no ESPN fantasy forecast adapter or verified ESPN projection payload in the inspected route. ESPN's actual fields available here are scoreboard season.year/week.number, event id/name/date/status and competitor abbreviation/score/homeAway, plus news headline/link/published. They contain no fantasy projection points, scoring weights or forecast issuance. Catalog espnId is available but cannot create absent forecast rows. Do not derive fantasy values from scores or Sleeper rows and label them ESPN/Playbook.

In NFL Predictions, first verify an authorized ESPN fantasy source and retain a small actual payload/schema with its documented field mapping, provider version, observation time, issuance availability and scoring definition. Reuse catalog espnId where uniquely verified; identify unresolved mappings. This is a bounded reference adapter investigation, not authorization for collection/training. Expected acceptance: explicit source and scoring provenance, matching 2026/week/game/position identity, zero/null distinctions, duplicate rejection, frozen snapshot preservation, and exclusion reasons when issue time or scoring is unknown. Current ESPN fantasy source version, issuance and scoring remain unknown. No hypothetical endpoint or projected stat key names are proposed here.

For Playbook current outputs, the existing handoff identifies issue_week7.py and outputs/week7_own_model/20261025_issue01/report.json as archived references. Current Week 8 artifact/mapping/scoring is not established by this UI change. The model session must verify current checkpoint/pointers before any separately authorized work; no Week 7 reissue was run.

## Files and checks

Changed: prototype/dist/saved-fantasy.js, prototype/dist/player-card.js. Added: prototype/dist/forecast-identity.js, prototype/forecast-ui.test.mjs, prototype/scripts/check-forecast-browser.mjs, this report. No other builders' files edited.

Passed `node prototype/forecast-ui.test.mjs`: same-name separation, canonical/provider ambiguity, wrong source/season/week/scoring, stale/missing/zero, partial subtotal and IR exclusion; invokes actual saved matchup renderer.

Passed `node prototype/saved-fantasy.test.mjs`: existing lineup swap/displacement, immutable planning and research filtering checks. Passed player-card syntax check.

Passed `node prototype/scripts/check-forecast-browser.mjs`: disposable fixture-only browser at 390px, actual saved roster selector renders complete zero total and coverage, actual player-card Projections tab renders zero/update-unknown and close button closes dialog. Uses isolated ephemeral static fixture server; existing app server not restarted, no real accounts or provider/API writes. Browser closed. This is interaction verification, not a full visual/accessibility audit or live-source health test. No live-source request was made by these tests.

Remaining: forecast/game identity and exact scoring equivalence are absent from normalized provider rows; no validated Playbook/ESPN current forecast, no verified ESPN fantasy endpoint, and no forecast win probability. Unknown timestamps remain unknown. News substring filtering is still a clearly limited headline search, not a forecast identity join; stable player-linked news remains a source-contract gap.
