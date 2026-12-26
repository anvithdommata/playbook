# Playbook — fantasy football league platform

[![tests](https://github.com/anvithdommata/playbook/actions/workflows/ci.yml/badge.svg)](https://github.com/anvithdommata/playbook/actions/workflows/ci.yml)

A mobile-first fantasy football website with its own league engine, an AI assistant that can analyse
*and* make roster moves (only after you confirm), and live NFL data — built as a full-stack system
with a Node API, Postgres, and a vanilla-JS front end.

![Playbook landing page](docs/screenshots/landing.png)

> Companion project: **NFL Predictions** (private) — the machine-learning side that produces the
> projections this site displays. The two are kept separate on purpose: the website consumes model
> outputs through a documented contract and never owns model logic.

## Highlights

| Area | What's in it |
|---|---|
| **League engine** | Snake drafts with timers and auto-pick, FAAB waivers with contingent drops and priorities, trades with 48-hour expiry, weekly lineup locks, standings, playoffs, season archive/rollover. Every status change (draft, claim, trade, report) goes through an explicit state machine — impossible transitions are rejected with a 409. |
| **AI assistant (analyst + secretary)** | Uses your signed-in local CLI plan (Claude, Codex, or Antigravity), with an optional local-only Gemini backup (disabled in production). Reads loose, misspelled questions ("shud i start jefferosn or gibbs wk 9"), stays fantasy-only, answers from real per-game stats with Bklit visuals (radar stat profile, weekly PPR line, bars), and can prepare lineup moves, waiver claims with FAAB bids and trade offers — shown as a **Confirm this change?** card and sent through the normal, validated league endpoints only when the user taps Confirm. |
| **Cost and abuse controls** | Local CLI plans skip owner-quota limits (minute/daily/token caps and the 700-token output cap) while keeping one in-flight request per user, a separate CLI process cap (default 8), and all safety/on-topic/injection guardrails. Local-only shared Gemini keeps per-user token budgets (1/20 per 5 hours and per week), per-minute/daily caps, and a shared concurrency cap. |
| **Your own AI plan** | People use the Claude, Codex, or Antigravity subscription they already have through their local CLI — no OpenRouter or personal API keys. Shared Gemini is disabled in production. |
| **Live data** | ESPN scoreboard and news, Sleeper projections/stats/trending, with a shared cache that serves the last good data (clearly marked stale) when a provider fails. Missing values are shown as missing — never as zero. |
| **Front end** | Mobile-first UI with a bottom tab bar, bottom-sheet player cards (drag to dismiss), a Duolingo-style league setup, Airbnb-style player search and filters, Bklit charts, light/dark themes, reduced-motion support. |

<p>
  <img src="docs/screenshots/assistant-radar.png" width="260" alt="Assistant radar chart comparing two players">
  <img src="docs/screenshots/assistant-chart.png" width="260" alt="Assistant comparing two players with a chart">
  <img src="docs/screenshots/assistant-confirm.png" width="260" alt="Assistant confirm-this-change card">
  <img src="docs/screenshots/my-team-mobile.png" width="260" alt="My Team on a phone">
</p>

## Architecture

```mermaid
flowchart LR
  B[Browser<br/>vanilla JS modules] -->|same-origin JSON| API[Node HTTP API<br/>server.mjs + backend/]
  API --> DB[(Postgres<br/>pooled, transactions)]
  API --> LE[League engine<br/>explicit lifecycles]
  API --> AS[Assistant]
  AS --> G[Local CLI plan / dev Gemini]
  AS -->|validated proposals| LE
  API --> FEED[Cached sources<br/>ESPN · Sleeper]
  NFL[NFL Predictions repo<br/>model outputs] -.snapshot contract.-> API
```

- **No framework on the server**: plain `node:http`, `node:crypto` and `pg`. Authorization is checked per route; every mutation requires a same-origin JSON request.
- **Postgres, two ways**: a real server through a capped connection pool when `DATABASE_URL` is set, or the same engine embedded in the app (PGlite) for local use, so there is nothing to install. Rules that must hold under competition (waivers, picks, joins) run in a transaction that takes a per-league lock.
- **Explicit state machines everywhere state matters** — server lifecycles in `backend/lifecycles.mjs`, UI flows (onboarding, bottom sheet, assistant, live polling) via `dist/state-machine.js`.
- **The model never writes a request.** It may only suggest a change in plain terms; `backend/assistant-actions.mjs` resolves names to real players, checks ownership, slot eligibility, locks, FAAB and league rules, then builds the exact request. A stale suggestion is rejected by an optimistic-concurrency check.

## Security

- Passwords hashed with scrypt and unique salts; opaque session tokens stored hashed; HttpOnly, SameSite=Strict cookies; Secure cookies behind HTTPS.
- Origin check and JSON content-type required on every mutating request; per-IP request limits.
- Optional TOTP MFA; admin routes require ADMIN role (and MFA in production).
- The assistant's system prompt, model rules, CLI sandbox/tool lockdown, and limits are server-controlled and cannot be overridden by the browser.
- No secrets, databases or user data are committed — see `.gitignore` and `prototype/.env.example`.

## Run it locally

```bash
cd prototype
npm ci
cp .env.example .env.local      # optional: add GOOGLE_API_KEY for local-only Gemini backup
node server.mjs                 # http://127.0.0.1:4173
```

The sample league works with no keys. Create an account in the app; for local testing, verify it with
`node scripts/manage-account.mjs verify-local you@example.com`.

## Tests

```bash
npm run check          # syntax + static checks
npm run check:api      # API, auth gates, trending, cached sources
npm run check:engine   # drafts, waivers, trades, lifecycles
npm run check:assistant
npm run check:ui
npm run check:postgres # two app servers racing on a real Postgres (needs TEST_DATABASE_URL)
```

39 test files cover the API, league engine, identity/MFA, backups, assistant (with fake models — no
provider calls), UI rendering and state machines. Browser tests (`*.browser.test.mjs`) need Chrome.

## Repository layout

```
prototype/
  server.mjs          HTTP server + static files
  backend/            API, league engine, lifecycles, assistant, identity, data sources
  dist/               the web app (ES modules, CSS, fonts)
  src/                chart components (Bklit) built into dist/charts.js
  scripts/            account management, backups, browser checks
  infra/              Docker/Compose/Kubernetes scaffolds (staging only)
research/             product and design notes
docs/screenshots/     images used in this README
```

## Status

A working prototype, not a production deployment. Projections shown in the app are dated, archived
model snapshots, labelled as such. Player images and third-party data need licence review before any
public release.
