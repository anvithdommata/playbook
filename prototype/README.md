# Playbook

Read [shared-stack and session instructions](../AGENTS.md) first. Fantasy App is
the main website workspace; the sibling `NFL Predictions` folder owns the models
and research. The user will use that separate session for model fixes. The website
consumes and presents model outputs; saved forecasts are not a live model service.

Desktop-first fantasy football platform in local development. Users choose the owner's Playbook model or Sleeper projections. USER accounts cover participants and league managers; ADMIN is the platform owner.

## Run

Requires Node 22.13+ with `node:sqlite`. From this directory run `npm start`, then open http://127.0.0.1:4173. The compiled frontend is checked in; no install is needed to preview it. To rebuild Bklit/Motion, use `npm ci` then `npm run build`.

## Working local slice

- Homepage particle football, monochrome light/dark mode, Motion animations, accessible data graphics and local player portraits.
- Sample Overview, My Team and Players pages: sample Week 8–10 lineups, research, watchlists, comparisons and server-side LangChain/Gemini assistant. These sample leagues are separate from persisted accounts/leagues.
- Email/password registration, optional delivery-bridge verification/recovery, password changes, configurable authenticator MFA, persistent sessions, server-enforced USER/ADMIN permissions, and local owner promotion. No owner password/account was created automatically.
- Projections page: saved 2026 Week 7 experimental Playbook forecasts and captured Sleeper scoring approximations, with explicit source dates and missing values. Both are archived, not a current live feed. Private data stays in ignored `data/` and is served only after sign-in.
- Persisted league creation/joining, manager-scoped FAAB settlement, private bids, transactional award/budget updates, and account-saved ordered cheat-sheet boards with CSV export.
- Saved account league workspace: week-specific eligible lineups with manager-set whole-week locks, roster drops, atomic multi-player trades, editable/cancellable FAAB bids, account watchlists and member-only text messaging. See [native engine handoff](LOCAL-LEAGUE-ENGINE.md) for current features and limits.
- Shared account-league snake drafts with clocks, private queues, timeout picks, pause/resume/undo and roster population; the separate local six-team practice draft remains available.
- Native round-robin seasons, fixed-PPR scoring from attributed/versioned manager stat imports, source rollback, standings, two/four-team playoffs, archives/export and season rollover.
- Deadline-driven contingent FAAB claims, in-app notifications, message reporting/hiding, audited commissioner roster corrections, private tiers/notes and printable workspace.
- ADMIN catalog imports and consistent SQLite backup/restore-to-new-file tooling. No current catalog/feed or email service was provisioned.
- ADMIN configuration drafts, sandbox league records and audit trail. These do not fine-tune or publish models yet.

Read [LOCAL-LEAGUE-ENGINE.md](LOCAL-LEAGUE-ENGINE.md) for native engine workflows, supported formats, service contracts and known gaps. Read [LOCAL-PLATFORM.md](LOCAL-PLATFORM.md) for account setup, security boundaries and infrastructure. Read [platform-direction.md](../research/platform-direction.md) for the full remaining product plan.

## Verification

- `npm run check`: frontend/data validation.
- `npm run check:workspace`: native roster/lineup, trade, messaging, claim and watchlist authorization checks.
- `npm run check:api`: isolated auth, permissions, FAAB concurrency and data isolation checks.
- `npm run check:engine`: drafts, schedules/scoring/playoffs/archives, waivers, catalog and moderation.
- `npm run check:identity`: verification/recovery, session revocation and MFA test vectors/replay.
- `npm run check:backup`: isolated snapshot/restore and overwrite refusal.
- `npm run check:ui`: real renderer branches/escaping without a browser.
- `node scripts/simulate-users.mjs 12`: disposable concurrent participant journeys in an in-memory database on port 4318. Not a production capacity benchmark.
- `docker compose config --quiet`: Compose validation. Docker engine was unavailable, so image/runtime checks remain unverified. Kubernetes scaffold has not been deployed or cluster-tested.

## Boundaries

Live football/news/injury/kickoff feeds, exact Sleeper projections, configured email delivery/MFA keys, push delivery, production security/browser/load validation, and full-format support remain pending. Native scoring currently uses explicit manager imports and immutable whole-week locks. IR, kickers/defenses, auction/keeper/dynasty formats, pick trades and advanced waiver/review policies are not implemented. Model training/lifecycle remains in NFL Predictions. SQLite supports one API instance; PostgreSQL/shared rate limits are prerequisites for horizontal scaling. NGINX/Compose and Kubernetes files are local/staging scaffolds, not evidence of production readiness.

Local-only. No source uploaded or site deployed. No phone or Swift work is in scope. Local preview is left running when requested.

Player portraits were fetched from Sleeper's public CDN using matched player IDs; source manifest is `dist/portraits/sources.json`. Confirm asset and commercial data licensing before release. Bklit vendor components retain their MIT license in `dist/BKLIT-LICENSE.txt`.

## Gemini assistant

The drawer now calls an authenticated server-side LangChain + ChatGoogle pipeline, defaulting to gemini-3.1-flash-lite with explicit low thinking. `.env.local` supplies GOOGLE_API_KEY and is ignored by Git and Docker. Do not paste the key into chat or client code. Config is reloaded on each request. The assistant sends the question plus up to ten relevant archived player records and, optionally, an authorized league's own balance/waiver-owned IDs to Google. It never sends account email/passwords or other users' bids. No chat history is replayed. Outputs are capped at 700 tokens (including provider reasoning); per-user quota is 25 requests per UTC day, with one in flight and two globally. There is no automatic retry or expensive-model fallback. Tracing is disabled. Errors remain errors; no synthetic answer is substituted.

A neutral provider smoke test returned “Playbook connected” using 11 input tokens and 111 output tokens (108 reasoning). This confirms the key/model/low setting; it does not validate football answer quality. `npm run check:assistant` covers context bounds, authorization, quotas, missing keys, concurrency and token usage with no external requests.

## Fantasy-only assistant policy

Supported tasks are projections, player comparison, hypothetical trade calculations, trade ideas, waiver/FAAB research, roster planning, predraft preparation, Sleeper trending and Playbook feature help. A server-side lexical task router rejects clear off-topic and injection requests before Gemini usage, backed by a restrictive model instruction; this heuristic is not a guarantee against every semantic prompt-injection variant. The model has no external tools or write capabilities. Trade math is deterministic using covered archived values, never a fairness/season-long valuation. Missing values and duplicate players are rejected. Trend lists use the documented Sleeper add/drop feed, attributed/timestamped with 24-hour window, 5-minute in-process cache and daily cached player catalog, never interpreted as injuries or league-specific availability. Trends, calculations, capabilities and refusals use zero Gemini tokens.

Personalized roster/waiver/trade recommendations currently return a missing-data explanation because complete rosters, free agents, replacement slots and season-long valuation are not connected. Predraft supports general strategy, not invented ADP or draft ranks from single-week points. The UI exposes task selection and exact-name trade sides. Tests cover scope refusal without model calls, arithmetic, missing data, predraft guardrails and feed failure behavior.

See [Assistant controls](ASSISTANT-CONTROLS.md) for the current server-side system prompt, configurable Gemini model/thinking/output cap, persistent per-user minute/day quotas and app-wide daily budget. Earlier fixed limits above describe the defaults; configuration now controls them. Bring-your-own-model support is planned for later.

Current integration: [Read-only assistant tools](ASSISTANT-TOOLS.md) supersedes the earlier partial-roster description. Native full rosters, saved starters, scoring, locks and matchup now connect to bounded LangChain tools; current news/game feeds remain pending. Comparisons and eligible single-swap previews use dated matching forecasts and deterministic decision cards.

[LangSmith diagnostics](LANGSMITH-SETUP.md): the CLI OAuth account is connected. Optional explicit metadata-only tracing is enabled locally; automatic/full-payload tracing stays disabled. No raw questions, league data, credentials or answers are sent to LangSmith.

## Saved workspace UI update (2026-10-29)

Saved leagues now drive the main fantasy pages; Sample demo is a separate workspace selection. Player details include team-color headers, imported-stat charts/game logs/stat categories, comparison, watchlists and roster actions. News/current forecasts explicitly remain unavailable. See [implementation and validation report](../research/saved-workspace-ui-2026-10-29.md) for changed files, actual checks and limitations.
