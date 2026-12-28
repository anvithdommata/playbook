# Playbook

Read [shared-stack and session instructions](../AGENTS.md) first. Fantasy App is
the main website workspace; the sibling `NFL Predictions` folder owns the models
and research. The user will use that separate session for model fixes. The website
consumes and presents model outputs; saved forecasts are not a live model service.

Desktop-first fantasy football platform in local development. Users choose the owner's Playbook model or Sleeper projections. USER accounts cover participants and league managers; ADMIN is the platform owner.

## Run

Requires Rust (`cargo` + `wasm32-unknown-unknown` target + `wasm-bindgen-cli` for frontend rebuilds) and Node 22+ only for rebuilding the TS motion/Bklit chart static bundle. From this directory run `cargo run -p playbook-server`, then open http://127.0.0.1:4173. The compiled WASM and TS motion/chart bundles are checked in under `dist/`. To rebuild the frontend (`playbook-web` WASM + `motion.js` + lazy Bklit `charts.js`), run `npm run build`.

Workspace crates:
- `crates/playbook-core`: shared pure-Rust domain logic, scoring, league rules, explicit enum state machines, sample fixtures, and assistant routing/calculators (compiles to both native and `wasm32-unknown-unknown`).
- `crates/playbook-db`: dual SQLite (zero-install local/tests) and PostgreSQL (`DATABASE_URL`) storage engine, migrations, keyed transaction locking, and catalog index.
- `crates/playbook-server`: Axum HTTP/WebSocket server, auth/MFA, league engine/workspace, live drafts WS, assistant CLI/helper relay, cached feeds, background worker, and Prometheus metrics.
- `crates/playbook-helper`: native CLI for helper pairing/relay (`helper`), local verification/admin promotion (`verify-local`, `promote-admin`), schema migrations (`migrate`), and database backup/restore.
- `crates/playbook-web`: Rust/WASM client SPA (`dist/playbook_web_bg.wasm`), paired with the compiled TS motion and lazy Bklit chart static bundles (`src/motion.ts`, `src/workspace-motion.ts`, `src/charts.tsx` -> `dist/motion.js`, `dist/charts.js`).

## Working local slice

- Homepage particle football, monochrome light/dark mode, Motion animations, accessible data graphics and local player portraits.
- Sample Overview, My Team and Players pages: sample Week 8–10 lineups, research, watchlists, comparisons and CLI assistant. These sample leagues are separate from persisted accounts/leagues.
- Email/password registration, optional delivery-bridge verification/recovery, password changes, configurable authenticator MFA, persistent sessions, server-enforced USER/ADMIN permissions, and local owner promotion. No owner password/account was created automatically.
- Projections page: saved 2026 Week 7 experimental Playbook forecasts and captured Sleeper scoring approximations, with explicit source dates and missing values. Both are archived, not a current live feed. Private data stays in ignored `data/` and is served only after sign-in.
- Persisted league creation/joining, manager-scoped FAAB settlement, private bids, transactional award/budget updates, and account-saved ordered cheat-sheet boards with CSV export.
- Saved account league workspace: week-specific eligible lineups with manager-set whole-week locks, roster drops, atomic multi-player trades, editable/cancellable FAAB bids, account watchlists and member-only text messaging. See [native engine handoff](LOCAL-LEAGUE-ENGINE.md) for current features and limits.
- Shared account-league snake drafts with clocks, private queues, timeout picks, pause/resume/undo and roster population; the separate local six-team practice draft remains available.
- Native round-robin seasons, fixed-PPR scoring from attributed/versioned manager stat imports, source rollback, standings, two/four-team playoffs, archives/export and season rollover.
- Deadline-driven contingent FAAB claims, in-app notifications, message reporting/hiding, audited commissioner roster corrections, private tiers/notes and printable workspace.
- ADMIN catalog imports and checked backup/restore-to-new-folder tooling. No current catalog/feed or email service was provisioned.
- ADMIN configuration drafts, sandbox league records and audit trail. These do not fine-tune or publish models yet.

Read [LOCAL-LEAGUE-ENGINE.md](LOCAL-LEAGUE-ENGINE.md) for native engine workflows, supported formats, service contracts and known gaps. Read [LOCAL-PLATFORM.md](LOCAL-PLATFORM.md) for account setup, security boundaries and infrastructure. Read [platform-direction.md](../research/platform-direction.md) for the full remaining product plan.

## Verification

- `cargo test -p playbook-core -p playbook-db -p playbook-server -p playbook-helper`: runs all domain, explicit state-machine, parity, database contract, league/worker, offline NFL, assistant, and CLI admin/helper tests.
- `TEST_DATABASE_URL=postgres://... cargo test -p playbook-db --test postgres -- --ignored`: concurrent migrations, locks, connection cap and recovery on a throwaway Postgres server. Skipped otherwise.
- `npm run lint`: Clippy on every crate, WebAssembly frontend included. Warnings fail.
- `npm run test:browser`: runs the TS motion layer in Chrome (mount/unmount cleanup, particles, signal, table and spotlight motion). There is no TypeScript type check: TypeScript is not a dependency.
- `npm run check`: the Rust tests, Clippy and browser tests together.
- `npm run build`: rebuilds the TS motion/Bklit chart bundles (`dist/motion.js`, `dist/charts.js`) and release Rust/WASM frontend (`dist/playbook_web_bg.wasm`).
- `load/`: load tests and their results.
- `node infra/k8s/smoke.mjs`: rolling restart, replaced pod and autoscaler checks on Docker Desktop's Kubernetes.

## Boundaries

Live football/news/injury/kickoff feeds, exact Sleeper projections, configured email delivery/MFA keys, push delivery, production security/browser/load validation, and full-format support remain pending. Native scoring currently uses explicit manager imports and immutable whole-week locks. IR, kickers/defenses, auction/keeper/dynasty formats, pick trades and advanced waiver/review policies are not implemented. Model training/lifecycle remains in NFL Predictions. Several servers, workers and a load balancer have been tested on one PC only. That is evidence about the design, not a production deployment.

Local-only. No source uploaded or site deployed. No phone or Swift work is in scope. Local preview is left running when requested.

Player portraits were fetched from Sleeper's public CDN using matched player IDs; source manifest is `dist/portraits/sources.json`. Confirm asset and commercial data licensing before release. Bklit vendor components retain their MIT license in `dist/BKLIT-LICENSE.txt`.

## Assistant setup

Each person uses their signed-in Claude Code, Codex CLI or Antigravity plan. Production disables same-computer CLIs by default. Set `ASSISTANT_HELPER=true` for users connecting their own computers or `PLAYBOOK_LOCAL_CLI_PROVIDERS=true` for a private same-computer installation.

Playbook allows one in-flight request per user and up to eight CLI calls per process by default (`PLAYBOOK_ASSISTANT_CLI_CONCURRENT_LIMIT`). Calls time out after 45 seconds. The assistant tests in `playbook-core`, `playbook-server` and `playbook-helper` use saved fixtures and fake CLIs, never a provider.

## Fantasy-only assistant policy

Supported tasks are projections, player comparison, hypothetical trade calculations, trade ideas, waiver/FAAB research, roster planning, predraft preparation, Sleeper trending and Playbook feature help. A server-side lexical task router rejects clear off-topic and injection requests before calling a CLI, backed by a restrictive model instruction; this heuristic is not a guarantee against every semantic prompt-injection variant. The model has no external tools or write capabilities. Trade math is deterministic using covered archived values, never a fairness/season-long valuation. Missing values and duplicate players are rejected. Trend lists use the documented Sleeper add/drop feed, attributed/timestamped with 24-hour window, 5-minute in-process cache and daily cached player catalog, never interpreted as injuries or league-specific availability. Trends, calculations, capabilities and refusals run without a model.

Personalized roster/waiver/trade recommendations currently return a missing-data explanation because complete rosters, free agents, replacement slots and season-long valuation are not connected. Predraft supports general strategy, not invented ADP or draft ranks from single-week points. The UI exposes task selection and exact-name trade sides. Tests cover scope refusal without model calls, arithmetic, missing data, predraft guardrails and feed failure behavior.

See [Assistant controls](ASSISTANT-CONTROLS.md) for the current server-side system prompt and local CLI provider controls.

Current integration: [Read-only assistant tools](ASSISTANT-TOOLS.md) supersedes the earlier partial-roster description. Native full rosters, saved starters, scoring, locks and matchup connect to bounded, server-selected read-only tools; current news/game feeds remain pending. Comparisons and eligible single-swap previews use dated matching forecasts and deterministic decision cards.

[LangSmith diagnostics](LANGSMITH-SETUP.md): optional metadata-only tracing, off unless `PLAYBOOK_LANGSMITH_TRACING=true`. It signs in with `LANGSMITH_API_KEY`, or else the LangSmith CLI's saved sign-in. No raw questions, league data, credentials or answers are sent to LangSmith.

## Saved workspace UI update (2026-10-29)

Saved leagues now drive the main fantasy pages; Sample demo is a separate workspace selection. Player details include team-color headers, imported-stat charts/game logs/stat categories, comparison, watchlists and roster actions. News/current forecasts explicitly remain unavailable. See [implementation and validation report](../research/saved-workspace-ui-2026-10-29.md) for changed files, actual checks and limitations.
