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
| PLAYBOOK_ASSISTANT_CONCURRENT_LIMIT | 2 | 1–8 across users |
| PLAYBOOK_ASSISTANT_OWNER_TOKENS_5H | 1,000,000 | owner budget per rolling 5 hours |
| PLAYBOOK_ASSISTANT_OWNER_TOKENS_WEEK | 10,000,000 | owner budget per rolling 7 days |
| PLAYBOOK_ASSISTANT_USER_SHARE | 20 | each user may use 1/share of each window |
| PLAYBOOK_CREDENTIAL_KEY | none | 64 hex chars; encrypts user-connected model keys |

One in-flight request per user remains mandatory. Daily windows use UTC; minute
windows use fixed clock minutes. SQLite reserves all request quotas in one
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
rolling 5-hour window and any rolling 7-day window (`backend/assistant-budget.mjs`). A call
reserves an estimate inside the same SQLite transaction as the request limits, then the
reservation is replaced by the provider's reported usage. The drawer and Account page show what
is left. Calls made with a user's own model are recorded but never count against the owner budget,
and skip the daily request limits; the per-minute limit still applies.

## Secretary actions

The model may suggest lineup moves, waiver claims with FAAB bids and trade offers in its JSON reply.
`backend/assistant-actions.mjs` matches names to real players, checks ownership, slot eligibility,
week locks, FAAB, roster size and the bench-before-trade rule, then builds the exact request for
the normal league endpoint (`/lineup`, `/claims`, `/trades`). The drawer shows a "Confirm this
change?" card; only a tap sends it, from the user's own session, with the normal checks. Lineup
proposals carry the current lineup as `expected`, so a stale proposal is refused. Proposals expire
after 10 minutes. The assistant cannot accept or reject trades, change settings or act for others.

## User-connected models

Account → Your AI model. Users can save an API key for Gemini, OpenAI, Anthropic or OpenRouter, or
sign in with OpenRouter (OAuth PKCE; `dist/openrouter-callback.html` finishes the exchange with a
same-origin POST because the session cookie is SameSite=Strict). Keys are encrypted with
AES-256-GCM using PLAYBOOK_CREDENTIAL_KEY, shown only as the last four characters, and used only
for server-side calls to the fixed provider endpoints in `backend/assistant-providers.mjs`. The
shared system prompt, output cap and timeout always apply. Consumer chat subscriptions (ChatGPT
Plus, Claude Pro, the Gemini app) are not offered: those providers have no supported sign-in for
third-party apps. Changing PLAYBOOK_CREDENTIAL_KEY makes saved keys unreadable; users must reconnect.

## Charts

Comparison, projection, lineup and trade-calculator answers include a Bklit bar chart spec
(`chart`), rendered in the drawer with the same components as the player card. Players with a
missing value are left out of the chart and listed, never drawn as zero.

[LangSmith diagnostics](LANGSMITH-SETUP.md): the CLI OAuth account is connected. Optional explicit metadata-only tracing is enabled locally; automatic/full-payload tracing stays disabled. No raw questions, league data, credentials or answers are sent to LangSmith.
