# Assistant controls

LangChain and Gemini are already connected. Shared owner-maintained system rules
live in `backend/assistant-system.mjs`, version `playbook-fantasy-v3` (analyst and secretary). Browser
payloads cannot select or replace system prompts, models, reasoning, or quotas.
The fantasy-only task router and deterministic no-model operations remain in
`backend/assistant-policy.mjs`.

Configure the following in ignored `.env.local` (environment values take priority):

| Setting | Default | Allowed |
|---|---|---|
| PLAYBOOK_GEMINI_MODEL | gemini-3.1-flash-lite | gemini-3.1-flash-lite, gemini-3.5-flash-lite, gemini-3.8-flash |
| PLAYBOOK_ASSISTANT_THINKING | low | low, medium, high |
| PLAYBOOK_ASSISTANT_MAX_OUTPUT_TOKENS | 700 | 1–4096 |
| PLAYBOOK_ASSISTANT_DAILY_LIMIT | 25 | 1–1000 per user |
| PLAYBOOK_ASSISTANT_MINUTE_LIMIT | 5 | 1–100 per user |
| PLAYBOOK_ASSISTANT_GLOBAL_DAILY_LIMIT | 100 | 1–10000 across users |
| PLAYBOOK_ASSISTANT_CONCURRENT_LIMIT | 2 | 1–8 across users (local shared Gemini only) |
| PLAYBOOK_ASSISTANT_CLI_CONCURRENT_LIMIT | 8 | 1–32 across users (local CLI processes) |
| PLAYBOOK_ASSISTANT_OWNER_TOKENS_5H | 1,000,000 | owner budget per rolling 5 hours (local shared Gemini only) |
| PLAYBOOK_ASSISTANT_OWNER_TOKENS_WEEK | 10,000,000 | owner budget per rolling 7 days (local shared Gemini only) |
| PLAYBOOK_ASSISTANT_USER_SHARE | 20 | each user may use 1/share of each window |

One in-flight request per user remains mandatory. Daily windows use UTC; minute
windows use fixed clock minutes. Postgres reserves all request quotas in one
transaction before provider invocation. Rejected reservations spend no requests;
provider failures consume their reservation to prevent retry storms. Daily and
minute usage survives server restarts. Concurrency limits are process-local:
the app supports one API instance. HTTP 429 explains the exhausted limit.

Deterministic calculations, scope refusals and local capability answers use no
Gemini request quota; existing API request limits still apply. Output token caps,
45-second provider timeout, no automatic retries/fallback, disabled tracing and
authorized bounded evidence remain in effect. App request limits are not a
provider billing cap. No new external model call was made to test these changes.

Configuration reloads per request. The server must restart after changing code
or the shared system prompt. The assistant drawer reads limits and effort from
server status. No key or full system prompt is returned by that endpoint.

## Reading questions

`backend/assistant-language.mjs` reads loose English before any model call: chat shorthand
("shud", "wk", "ww", "ros"), common misspellings, fantasy nicknames ("cmc", "jsn") and
typo-tolerant player names (one typo for short names, two for longer ones). It blocks prompt
injection and clearly off-topic requests for free, picks a task, and tells commands ("put
bijan in my flex") from advice ("should I start bijan"). Questions with no fantasy wording are
sent to the model with a tiny context and refused there when they are not fantasy.

## Token budget per user

Each user may spend 1/PLAYBOOK_ASSISTANT_USER_SHARE (default 1/20) of the owner's budget in any
rolling 5-hour window and any rolling 7-day window (`backend/assistant-budget.mjs`) when using the
local-only shared Gemini backup. Shared Gemini is disabled in production (`NODE_ENV=production`).
Calls made through a local CLI plan (`claude`, `codex`, `agy`) skip the owner token budget, daily
and per-minute assistant request limits, the 700-token output cap, and the 150-word prompt cap;
they keep one in-flight request per user, the separate `PLAYBOOK_ASSISTANT_CLI_CONCURRENT_LIMIT`
process cap, and every safety/sandbox/privacy/confirmation guardrail.

## Secretary actions

The model may suggest lineup moves, waiver claims with FAAB bids and trade offers in its JSON reply.
`backend/assistant-actions.mjs` matches names to real players, checks ownership, slot eligibility,
week locks, FAAB, roster size and the bench-before-trade rule, then builds the exact request for
the normal league endpoint (`/lineup`, `/claims`, `/trades`). The drawer shows a "Confirm this
change?" card; only a tap sends it, from the user's own session, with the normal checks. Lineup
proposals carry the current lineup as `expected`, so a stale proposal is refused. Proposals expire
after 10 minutes. The assistant cannot accept or reject trades, change settings or act for others.

## Local CLI plans

Users run the Claude Code, Codex CLI, or Antigravity plan they already have on their own computer
via `backend/assistant-cli-providers.mjs` (sandboxed, read-only, no external tools or MCP servers,
45-second timeout, bounded stdout/stderr). OpenRouter and personal API key storage are not offered.
In production (`NODE_ENV=production`), shared Gemini is always unavailable (`available: false`,
`configured: false`) and local CLI providers stay off unless `PLAYBOOK_LOCAL_CLI_PROVIDERS=true`.

## Connect your own computer

Set `ASSISTANT_HELPER=true` on each server to replace same-PC execution and disable shared Gemini. It defaults to off. Enabling it disables automatic preview sign-in so each person must use a personal account. `ASSISTANT_HELPER_PROVIDERS` is a comma-separated list, defaulting to `claude,codex,agy`. Use `agy` alone until you have written confirmation from Anthropic and OpenAI before offering their CLIs on a public site. Each person uses only their own login on their own computer. Accounts are never shared.

On your computer install Node 22 and run `npm ci --ignore-scripts` in `prototype`. Sign in to your CLI. In Account, open Your AI model and choose Connect a computer. Run the displayed command, enter the private five-minute code, then choose Re-check CLIs. Run the same command to reconnect. Remove a computer to revoke access. The helper stores a site-specific token under `~/.playbook`. Only connect to a site you trust to use your plan. Route WebSocket upgrades for `/helper` over HTTPS and set `REDIS_URL` on every server for multi-server use.

## Charts

Comparison, projection, lineup and trade-calculator answers include a Bklit bar chart spec
(`chart`), rendered in the drawer with the same components as the player card. Players with a
missing value are left out of the chart and listed, never drawn as zero.

[LangSmith diagnostics](LANGSMITH-SETUP.md): the CLI OAuth account is connected. Optional explicit metadata-only tracing is enabled locally; automatic/full-payload tracing stays disabled. No raw questions, league data, credentials or answers are sent to LangSmith.
