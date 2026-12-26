# Read-only assistant tools

The existing Gemini 3.8 Flash / low configuration and request/token caps remain.
The application runs a bounded, server-selected LangChain tool pipeline rather
than an autonomous agent loop. A question uses at most one model invocation;
there are no model-initiated arbitrary URLs, external shell commands or writes.

## Implemented

- `get_league_context`: authenticated member's saved native roster, saved
  week-specific starters, PPR weights, FAAB, lock state, season and scheduled
  matchup. Membership is checked using the authenticated server user; browser
  role/owner overrides are ignored. Other users' bids, email/passwords, invite
  codes and private notes are not included.
- `get_player_projections`: bounded dated saved forecast records, preserving
  missing values and source. Comparisons produce deterministic decision cards;
  Gemini explains, rather than calculating or inventing grades.
- `compare_eligible_lineups`: up to five single bench/starter swaps, using the
  existing position eligibility rules. Both season and week must match the
  snapshot. Missing projections are excluded, not treated as zero. Lock status
  and absent injury availability remain visible. This is not a global optimizer
  or a claim that a bench player is healthy; no lineup is saved.
- `get_available_players`: native ownership availability from the limited loaded
  catalog. Available as a read-only tool, but automated waiver recommendations
  remain gated until their additional valuation/availability inputs exist.

The assistant drawer has an explicit week field. Opening it from the saved
workspace carries that league/week; changing its selector can remove or replace
the league context. Native roster pages offer contextual assistant buttons.
Decision cards display source dates, saved values, factual roster checks and
missing-data explanations. Card HTML escapes all response fields.

Forecast evidence is capped at ten relevant player records and 18,000 characters
overall; oversized context is rejected before provider usage. Saved native
rosters are current application state; forecast snapshots remain archived. The
selected week is explicit, not inferred from the sample sidebar or clock.

## Pending

Live news/game-status retrieval, Yahoo collection, injury-aware start/sit advice,
full lineup optimization, season-long trade values, autonomous transactions,
external model adapters and cloud hosting are not connected by this change.
Agent Reach remains a separately installed local tool with the previously
reported news-read test results and pending X authentication test. No automatic
news scraping or LLM loop was started.

## Checks

`npm run check:assistant` includes `assistant-tools.test.mjs`: real LangChain tool
execution against an isolated in-memory database, member isolation, private-data
exclusion, eligible-swap arithmetic, year/week mismatch handling, missing values,
card escaping and unchanged roster data. Provider invocation is a test double;
these checks incur no model fees and do not establish real Gemini answer quality.

Relevant files: backend/assistant.mjs, backend/assistant-system.mjs,
backend/assistant-tools.mjs, dist/assistant-cards.js, dist/app.js,
dist/league-workspace.js, dist/workspace.css and assistant-tools.test.mjs.
