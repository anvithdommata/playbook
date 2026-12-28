# Playbook — fantasy football league platform

[![tests](https://github.com/anvithdommata/playbook/actions/workflows/ci.yml/badge.svg)](https://github.com/anvithdommata/playbook/actions/workflows/ci.yml)

A mobile-first fantasy football website with its own league engine, an AI assistant that can analyse
*and* make roster moves (only after you confirm), and live NFL data — built as a full-stack system
with a Node API, Postgres, and a vanilla-JS front end.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/landing-dark.png">
  <img src="docs/screenshots/landing-light.png" alt="Playbook landing page with mobile My Team preview">
</picture>

> Companion project: **NFL Predictions** (private) — the machine-learning side that produces the
> projections this site displays. The two are kept separate on purpose: the website consumes model
> outputs through a documented contract and never owns model logic.

## Highlights

| Area | What's in it |
|---|---|
| **League engine** | Snake drafts with timers and auto-pick, FAAB waivers with contingent drops and priorities, trades with 48-hour expiry, weekly lineup locks, standings, playoffs, season archive/rollover. Every status change (draft, claim, trade, report) goes through an explicit state machine — impossible transitions are rejected with a 409. |
| **AI assistant (analyst + secretary)** | Uses your signed-in local CLI plan (Claude, Codex, or Antigravity). Reads loose, misspelled questions ("shud i start jefferosn or gibbs wk 9"), stays fantasy-only, answers from real per-game stats with Bklit visuals (radar stat profile, weekly PPR line, bars), and can prepare lineup moves, waiver claims with FAAB bids and trade offers — shown as a **Confirm this change?** card and sent through the normal, validated league endpoints only when the user taps Confirm. |
| **Abuse controls** | One in-flight request per user, a CLI process cap (default 8), HTTP rate limits and checks for off-topic requests and prompt injection. |
| **Your own AI plan** | People use the Claude, Codex, or Antigravity subscription they already have through their local CLI — no OpenRouter or personal API keys. |
| **Built to scale** | Load-balanced app servers, background workers, Redis, one Postgres. Runs with Docker Compose or Kubernetes (autoscales from 3 to 6 servers), with Prometheus and Grafana dashboards, tested alerts, nightly backups that restore themselves to prove they work, and a request ID that follows a problem through every log. |
| **Live data** | ESPN scoreboard and news, Sleeper projections/stats/trending, with a shared cache that serves the last good data (clearly marked stale) when a provider fails. Missing values are shown as missing — never as zero. |
| **Front end** | Mobile-first UI with a bottom tab bar, bottom-sheet player cards (drag to dismiss), a Duolingo-style league setup, Airbnb-style player search and filters, Bklit charts, light/dark themes, reduced-motion support. |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/players-dark.png">
  <img src="docs/screenshots/players-light.png" alt="Players research workspace comparing Playbook model projections against Sleeper">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/assistant-dark.png">
  <img src="docs/screenshots/assistant-light.png" alt="Matchup view with the Playbook AI Assistant showing a projection bar chart and a confirm-this-change lineup card">
</picture>

## Architecture

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/system-design-dark.png">
  <img src="docs/screenshots/system-design-light.png" alt="System design: browsers reach an NGINX load balancer, which sends requests to three app servers sharing Redis and Postgres. Two workers settle waivers and autopicks. Backups, monitoring and an AWS version are shown too.">
</picture>

Solid boxes are built and tested on one PC. Dashed boxes are only written down: the Cloudflare tunnel has never been
switched on and nothing exists in AWS. Design, trade-offs and limits: [research/scale-architecture.md](research/scale-architecture.md).

- **App servers keep nothing another server needs**, so any of them can die or be added. NGINX picks the least busy one.
- **Waivers and autopicks run in separate workers.** Redis hands out the work, Postgres decides what is due, and each league is settled in one transaction, so a killed worker loses nothing.
- **Redis can disappear.** It holds the cache, rate limits, job queue and live-draft messages, all of which can be rebuilt.
- **Live drafts** use WebSockets, with Redis passing each saved pick to every server.

- **No framework on the server**: plain `node:http`, `node:crypto` and `pg`. Authorization is checked per route; every mutation requires a same-origin JSON request.
- **Postgres, two ways**: a real server through a capped connection pool when `DATABASE_URL` is set, or the same engine embedded in the app (PGlite) for local use, so there is nothing to install. Rules that must hold under competition (waivers, picks, joins) run in a transaction that takes a per-league lock.
- **Explicit state machines everywhere state matters** — server lifecycles in `backend/lifecycles.mjs`, UI flows (onboarding, bottom sheet, assistant, live polling) via `dist/state-machine.js`.
- **The model never writes a request.** It may only suggest a change in plain terms; `backend/assistant-actions.mjs` resolves names to real players, checks ownership, slot eligibility, locks, FAAB and league rules, then builds the exact request. A stale suggestion is rejected by an optimistic-concurrency check.

## Load tests

Simulated users on one PC with k6, so there is no internet delay in these times. Data: 10,000 users in 830 leagues.

| Test | Load | Result |
|---|---|---|
| Sunday spike, first version (one server) | 830 requests/s, 5,000 online | 57-60% failed |
| Sunday spike, two servers | same | p95 5 ms, 0.01% errors; worst of seven runs 21 ms, 0.19% |
| Same spike, one of three servers killed | same | 0.01% errors |
| Waiver night, one of two workers killed | 29,880 claims due at once | settled within 5.2 s, none lost or awarded twice |
| Draft night | 1,200 live connections | p95 within 4 ms of a pick being saved |
| Steady traffic | 170 requests/s for 25 minutes | p95 under 6 ms throughout, no server errors |

Two servers handle about 1,500 requests/s before Postgres becomes the limit. All runs, including the bad ones:
[prototype/load/README.md](prototype/load/README.md).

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
cp .env.example .env.local      # optional local configuration
node server.mjs                 # http://127.0.0.1:4173
```

The sample league works with no keys. Create an account in the app; for local testing, verify it with
`node scripts/manage-account.mjs verify-local you@example.com`.

To run the whole system (load balancer, three app servers, two workers, Redis, Postgres, monitoring) with Docker on Windows:

```powershell
cd prototype
.\infra\compose.ps1 start -Monitoring   # http://127.0.0.1:4180
```

Kubernetes, backups and recovery: [prototype/infra/README.md](prototype/infra/README.md).

## Tests

```bash
npm run check          # syntax + static checks
npm run check:api      # API, auth gates, trending, cached sources
npm run check:engine   # drafts, waivers, trades, lifecycles
npm run check:assistant
npm run check:ui
npm run check:postgres # two app servers racing on a real Postgres (needs TEST_DATABASE_URL)
```

More than 50 test files cover the API, league engine, identity/MFA, backups, assistant (with fake models — no
provider calls), UI rendering and state machines. Browser tests (`*.browser.test.mjs`) need Chrome.

## Repository layout

```
prototype/
  server.mjs          HTTP server + static files
  backend/            API, league engine, lifecycles, assistant, identity, data sources
  dist/               the web app (ES modules, CSS, fonts)
  src/                chart components (Bklit) built into dist/charts.js
  load/               load tests and their results
  helper/             connects your own AI plan to the site
  scripts/            account management, backups, browser checks
  infra/              load balancer, Kubernetes, monitoring, backups, Terraform for AWS (never launched)
research/             product and design notes, system design
docs/screenshots/     images used in this README
```

## Status

A working prototype, not a production deployment. Projections shown in the app are dated, archived
model snapshots, labelled as such. Player images and third-party data need licence review before any
public release.
