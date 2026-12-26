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

Server settings: `PG_POOL_MAX` connections per app server (10), `PG_CONNECT_TIMEOUT_MS` (5000), `PG_STATEMENT_TIMEOUT_MS` (10000). Keep app servers x `PG_POOL_MAX` below the database's connection limit.

**Data from the old SQLite version:** on the first local start with an empty database, the app copies `data/playbook.sqlite` across, all or nothing. The old file is only read and stays where it is. For a server, run `npm run import:sqlite -- OLD_FILE` with `DATABASE_URL` set.

**Backups:** local ones are described in [LOCAL-LEAGUE-ENGINE.md](LOCAL-LEAGUE-ENGINE.md). For a server use Postgres' own tools, for example `docker compose exec -T db pg_dump -U playbook -Fc playbook > playbook.dump`, and restore into a new, empty database with `pg_restore`.

Still on SQLite: the small live-feed request budget file, and the optional Yahoo collector, whose adapter in NFL Predictions reads the player list from the old `data/playbook.sqlite`.

## Shared NFL data

One import serves every league. The app checks once a minute for finished NFL weeks and for a newer Playbook forecast.

- **Results:** Sleeper's public weekly stats, saved once per week and version. A week is only taken when every game is final and its points agree with our scoring rules. Leagues use them automatically for weeks that kick off after the league's season was created. A manager's own import for a week always wins, and results are pinned when playoffs are seeded or a season is archived.
- **Forecasts:** read from the model's exported folder (`FORECAST_DIR`), never recomputed here. The model version, issue time and range are shown with every number.
- `npm run sync:nfl -- stats SEASON FROM [TO]` or `npm run sync:nfl -- forecast FOLDER` does the same by hand.
- `AUTO_STATS=false` turns the automatic check off.

## Container and Kubernetes scaffolds

`docker compose config --quiet` validates the Compose document. Set `POSTGRES_PASSWORD` in `prototype/.env` (ignored by Git), then `docker compose up --build` runs Postgres, a one-time schema job, one Node instance and a local NGINX reverse proxy bound to 127.0.0.1. Nothing is deployed. Data from an older Compose setup is imported with `docker compose run --rm playbook node scripts/import-sqlite.mjs /app/data/playbook.sqlite`.

`infra/kubernetes.yaml` defines one non-root replica, a persistent volume, resource limits, health probes and an internal Service. Replace the placeholder HTTPS origin and image before applying. It is a deployment starting point, not a validated cluster or load-balancing benchmark. TLS ingress is not configured. It needs a Postgres server and a `playbook-database` secret. Keep it at one replica until rate limits and caches are shared.

To scale horizontally: keep rate limits and caches in shared storage, run stateless API replicas behind managed HTTPS load balancing, keep forecast snapshots versioned/cached, and move training, waiver scheduling and AI jobs to durable workers. Add autoscaling only after representative load tests. Model training never runs inside an HTTP request. Deployment remains local-only until the owner authorizes publication.

## Assistant setup

Playbook supports signed-in local CLI plans (Claude Code, Codex CLI, or Antigravity). For local development only, you can also paste a Gemini API key into `.env.local` after `GOOGLE_API_KEY=` as a shared backup; it is never used when `NODE_ENV=production`. Never paste keys in chat, a browser field, source code or a shell command. Local Gemini selects Gemini 3.1 Flash-Lite, explicit low thinking, at most 700 total output tokens, and no retries or paid search; CLI plans skip owner-quota caps while keeping all safety, sandbox, privacy, confirmation and chart guardrails. No account email, password, invite code, other-user bids, full model, or model weights are included in prompts.

Assistant tests use fake providers and never make external model or CLI calls. Prompts and conversation messages are not saved by Playbook.

See [Assistant controls](ASSISTANT-CONTROLS.md) for the server-side system prompt, local CLI limits, and local-only Gemini backup quotas.

Current integration: [Read-only assistant tools](ASSISTANT-TOOLS.md) supersedes the earlier partial-roster description. Native full rosters, saved starters, scoring, locks and matchup now connect to bounded LangChain tools; current news/game feeds remain pending. Comparisons and eligible single-swap previews use dated matching forecasts and deterministic decision cards.

[LangSmith diagnostics](LANGSMITH-SETUP.md): the CLI OAuth account is connected. Optional explicit metadata-only tracing is enabled locally; automatic/full-payload tracing stays disabled. No raw questions, league data, credentials or answers are sent to LangSmith.
