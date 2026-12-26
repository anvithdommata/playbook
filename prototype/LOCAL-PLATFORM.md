# Local development account workflow

Read [LOCAL-LEAGUE-ENGINE.md](LOCAL-LEAGUE-ENGINE.md) for the current engine and optional identity/email configuration. This section describes the fallback when services are not configured.

Register at `http://127.0.0.1:4173/#account` using email/password. No email is sent unless the optional authorized HTTPS delivery bridge is configured and the user requests a code.
For local test accounts only:

```powershell
node scripts/manage-account.mjs verify-local your-test-email
```

Stop the app first: the embedded local database allows one process at a time.

The owner email is stored in ignored `data/owner.json`. After the owner registers and is locally verified, the local operator can run:

```powershell
node scripts/manage-account.mjs promote-admin owner-email
```

No account or password was created for the owner. Do not put a password in CLI arguments. Registration always creates USER. Promotion checks the owner allowlist; an email string alone never grants ADMIN through the API. Expiring hashed email tokens, password recovery and authenticator MFA are implemented behind server configuration; delivery, keys, lost-authenticator recovery, audit monitoring and security validation still need setup before production. Local verification refuses to run with NODE_ENV=production.

Authentication: asynchronous scrypt with unique salts, hashed opaque session tokens, HttpOnly/SameSite cookies, 8-hour expiration, Secure cookies when HTTPS PUBLIC_ORIGIN is configured, logout revocation, origin checks on mutation endpoints, JSON-only writes, request size limits, prepared SQL, server-side role and membership checks, and expiring request counters persisted in the database. This is a development baseline, not a completed security audit or production auth system. Use HTTPS, configured verified-email delivery and a reviewed identity/recovery/MFA deployment before inviting real users. Do not expose the local verification workflow to a network.

## Run and verify

`npm start` runs loopback only. `npm run check` validates the browser logic. `npm run check:api` tests auth, roles, origin, membership, private bids, duplicate settlement and FAAB budgets with an isolated in-memory database. `node scripts/simulate-users.mjs 12` exercises concurrent local user journeys on loopback port 4318; creates no persistent test users.

## Database

The app speaks Postgres in two ways:

- **Local (default):** the same engine embedded in the app (PGlite), stored in `data/postgres`. Nothing to install. It updates its own schema.
- **Server:** set `DATABASE_URL=postgres://...`. Run `npm run migrate` once per release before starting app servers; they refuse to start on an out-of-date schema. Production (`NODE_ENV=production`) requires this.

Server settings: `PG_POOL_MAX` connections per app server (10), `PG_CONNECT_TIMEOUT_MS` (5000), `PG_STATEMENT_TIMEOUT_MS` (10000). Size the total for the database, not for the number of app servers: with four servers on a 2-CPU Postgres, 3 connections each beat 10.

**Data from the old SQLite version:** on the first local start with an empty database, the app copies `data/playbook.sqlite` across, all or nothing. The old file is only read and stays where it is. For a server, run `npm run import:sqlite -- OLD_FILE` with `DATABASE_URL` set.

**Backups:** local ones are described in [LOCAL-LEAGUE-ENGINE.md](LOCAL-LEAGUE-ENGINE.md). For a server use Postgres' own tools, for example `docker compose exec -T db pg_dump -U playbook -Fc playbook > playbook.dump`, and restore into a new, empty database with `pg_restore`.

Still on SQLite: the small live-feed request budget file, and the optional Yahoo collector, whose adapter in NFL Predictions reads the player list from the old `data/playbook.sqlite`.

## Shared NFL data

One import serves every league. The app checks once a minute for finished NFL weeks and for a newer Playbook forecast.

- **Results:** Sleeper's public weekly stats, saved once per week and version. A week is only taken when every game is final and its points agree with our scoring rules. Leagues use them automatically for weeks that kick off after the league's season was created. A manager's own import for a week always wins, and results are pinned when playoffs are seeded or a season is archived.
- **Forecasts:** read from the model's exported folder (`FORECAST_DIR`), never recomputed here. The model version, issue time and range are shown with every number.
- `npm run sync:nfl -- stats SEASON FROM [TO]` or `npm run sync:nfl -- forecast FOLDER` does the same by hand.
- `AUTO_STATS=false` turns the automatic check off.

## Several servers

`npm start` is still one process that does everything, with an embedded database and no Redis. To spread the work:

| Setting | Meaning |
|---|---|
| `ROLE=web` / `worker` / `all` | API and live-draft connections / waivers, autopicks and NFL data / both (default) |
| `REDIS_URL` | Shared cache, rate limits, job queue and live-draft messages. Optional: without it, or while it is down, the app falls back to memory and Postgres |
| `METRICS_PORT` | Prometheus metrics on a separate port. Never expose it |
| `WORKER_CONCURRENCY` | Jobs at once per worker (4), always kept below `PG_POOL_MAX` |
| `RATE_LIMIT_AUTH`, `RATE_LIMIT_API`, `RATE_LIMIT_FLOOD` | Per minute: sign-in attempts per network (30), requests per session (240), requests per network (3000) |

A failed waiver or autopick job retries after 1, 5 and 15 seconds, then again after 10 minutes. A busy database only delays a job. Running a job twice changes nothing.

The whole stack runs on this PC with Docker Compose or Docker Desktop's Kubernetes: see [infra/README.md](infra/README.md). New accounts there need `docker exec playbook-scale-db-1 psql -U playbook -c "UPDATE users SET verified=1"` because no email service is set up. The AWS version in `infra/terraform` has only been checked offline and must not be launched without the owner's approval. The design and its measured results are in [scale-architecture.md](../research/scale-architecture.md).

## Assistant setup

Playbook supports signed-in local CLI plans (Claude Code, Codex CLI, or Antigravity). For local development only, you can also paste a Gemini API key into `.env.local` after `GOOGLE_API_KEY=` as a shared backup; it is never used when `NODE_ENV=production`. Never paste keys in chat, a browser field, source code or a shell command. Local Gemini selects Gemini 3.1 Flash-Lite, explicit low thinking, at most 700 total output tokens, and no retries or paid search; CLI plans skip owner-quota caps while keeping all safety, sandbox, privacy, confirmation and chart guardrails. No account email, password, invite code, other-user bids, full model, or model weights are included in prompts.

Assistant tests use fake providers and never make external model or CLI calls. Prompts and conversation messages are not saved by Playbook.

See [Assistant controls](ASSISTANT-CONTROLS.md) for the server-side system prompt, local CLI limits, and local-only Gemini backup quotas.

Current integration: [Read-only assistant tools](ASSISTANT-TOOLS.md) supersedes the earlier partial-roster description. Native full rosters, saved starters, scoring, locks and matchup now connect to bounded LangChain tools; current news/game feeds remain pending. Comparisons and eligible single-swap previews use dated matching forecasts and deterministic decision cards.

[LangSmith diagnostics](LANGSMITH-SETUP.md): the CLI OAuth account is connected. Optional explicit metadata-only tracing is enabled locally; automatic/full-payload tracing stays disabled. No raw questions, league data, credentials or answers are sent to LangSmith.
