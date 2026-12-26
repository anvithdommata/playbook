# Assistant controls

Playbook uses each manager’s signed-in Claude Code, Codex CLI or Antigravity plan.
The server supplies the rules in `backend/assistant-system.mjs` and validates model
and effort selections. Questions cannot override those rules or selections.
When a saved provider is retired, choose a provider in Account or the assistant drawer.

One request per user can run at a time. Set `PLAYBOOK_ASSISTANT_CLI_CONCURRENT_LIMIT`
in the environment or local configuration to allow 1–32 CLI calls per process
(default 8). HTTP rate limits still apply. Calls time out after 45 seconds and
never retry or switch providers automatically. Playbook records token counts
when available and estimates prompt size otherwise.

## Reading questions

`backend/assistant-language.mjs` reads loose English before any model call: chat shorthand
("shud", "wk", "ww", "ros"), common misspellings, fantasy nicknames ("cmc", "jsn") and
typo-tolerant player names (one typo for short names, two for longer ones). It blocks prompt
injection and clearly off-topic requests for free, picks a task, and tells commands ("put
bijan in my flex") from advice ("should I start bijan"). Questions with no fantasy wording are
sent to the model with a tiny context and refused there when they are not fantasy.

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
In production, same-computer execution requires `PLAYBOOK_LOCAL_CLI_PROVIDERS=true`.

## Connect your own computer

Set `ASSISTANT_HELPER=true` on each server to replace same-PC execution. It defaults to off. Enabling it disables automatic preview sign-in so each person must use a personal account. `ASSISTANT_HELPER_PROVIDERS` is a comma-separated list, defaulting to `claude,codex,agy`. Use `agy` alone until you have written confirmation from Anthropic and OpenAI before offering their CLIs on a public site. Each person uses only their own login on their own computer. Accounts are never shared.

On your computer install Node 22 and run `npm ci --ignore-scripts` in `prototype`. Sign in to your CLI. In Account, open Your AI model and choose Connect a computer. Run the displayed command, enter the private five-minute code, then choose Re-check CLIs. Run the same command to reconnect. Remove a computer to revoke access. The helper stores a site-specific token under `~/.playbook`. Only connect to a site you trust to use your plan. Route WebSocket upgrades for `/helper` over HTTPS and set `REDIS_URL` on every server for multi-server use.

## Charts

Comparison, projection, lineup and trade-calculator answers include a Bklit bar chart spec
(`chart`), rendered in the drawer with the same components as the player card. Players with a
missing value are left out of the chart and listed, never drawn as zero.

[LangSmith diagnostics](LANGSMITH-SETUP.md): the CLI OAuth account is connected. Optional explicit metadata-only tracing is enabled locally; automatic/full-payload tracing stays disabled. No raw questions, league data, credentials or answers are sent to LangSmith.
