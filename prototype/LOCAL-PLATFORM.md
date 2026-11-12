# Local development account workflow

Read [LOCAL-LEAGUE-ENGINE.md](LOCAL-LEAGUE-ENGINE.md) for the current engine and optional identity/email configuration. This section describes the fallback when services are not configured.

Register at `http://127.0.0.1:4173/#account` using email/password. No email is sent unless the optional authorized HTTPS delivery bridge is configured and the user requests a code.
For local test accounts only:

```powershell
node scripts/manage-account.mjs verify-local your-test-email
```

The owner email is stored in ignored `data/owner.json`. After the owner registers and is locally verified, the local operator can run:

```powershell
node scripts/manage-account.mjs promote-admin owner-email
```

No account or password was created for the owner. Do not put a password in CLI arguments. Registration always creates USER. Promotion checks the owner allowlist; an email string alone never grants ADMIN through the API. Expiring hashed email tokens, password recovery and authenticator MFA are implemented behind server configuration; delivery, keys, lost-authenticator recovery, audit monitoring and security validation still need setup before production. Local verification refuses to run with NODE_ENV=production.

Authentication: asynchronous scrypt with unique salts, hashed opaque session tokens, HttpOnly/SameSite cookies, 8-hour expiration, Secure cookies when HTTPS PUBLIC_ORIGIN is configured, logout revocation, origin checks on mutation endpoints, JSON-only writes, request size limits, prepared SQL, server-side role and membership checks, and expiring request counters persisted in SQLite. This is a development baseline, not a completed security audit or production auth system. Use HTTPS, configured verified-email delivery and a reviewed identity/recovery/MFA deployment before inviting real users. Do not expose the local verification workflow to a network.

## Run and verify

`npm start` runs loopback only. `npm run check` validates the browser logic. `npm run check:api` tests auth, roles, origin, membership, private bids, duplicate settlement and FAAB budgets with an isolated in-memory database. `node scripts/simulate-users.mjs 12` exercises concurrent local user journeys on loopback port 4318; creates no persistent test users.

## Container and Kubernetes scaffolds

`docker compose config --quiet` validates the Compose document. `docker compose up --build` would run a local NGINX reverse proxy and one Node instance, with a named database volume. It is intentionally bound to 127.0.0.1. Docker Desktop's engine was unavailable during implementation; images were not built or run. Nothing was deployed.

`infra/kubernetes.yaml` defines one non-root replica, a persistent volume, resource limits, health probes and an internal Service. Replace the placeholder HTTPS origin and image before applying. It is a deployment starting point, not a validated cluster or load-balancing benchmark. TLS ingress is not configured. Do not increase replicas with this SQLite storage design.

To scale horizontally: migrate the account/league repository to PostgreSQL, keep sessions and rate limits in shared storage, run stateless API replicas behind managed HTTPS load balancing, keep forecast snapshots versioned/cached, and move training, waiver scheduling and AI jobs to durable workers. Add autoscaling only after representative load tests. Model training never runs inside an HTTP request. Deployment remains local-only until the owner authorizes publication.

## Gemini API setup

Paste a Gemini API key into `.env.local` after `GOOGLE_API_KEY=`. This file is ignored by Git/Docker; the API reads it on each request, so saving a new key does not require a restart. Never paste the key in chat, a browser field, source code or a shell command. The existing Gemini chat subscription is separate from this API configuration. Sign in to Playbook and open Ask Assistant. The backend selects Gemini 3.1 Flash-Lite, explicit low thinking, at most 700 total output tokens (including reasoning), and no retries or paid search. No account email, password, invite code, other-user bids, full model, or model weights are included in prompts. Optional league context is restricted by server membership checks and only includes the caller's FAAB balance/waiver-owned players.

The key was verified with one neutral API prompt. Assistant tests use a fake provider; they never consume tokens. Set a Google project billing/quota cap separately: local request caps are not a provider-wide hard dollar budget. The assistant's current data is an archived Week 7 board; it has no live injuries/news, full roster, or write tools. Prompts and conversation messages are not saved by Playbook, but daily request/token counts are persisted. External LangSmith tracing is disabled.

See [Assistant controls](ASSISTANT-CONTROLS.md) for the current server-side system prompt, configurable Gemini model/thinking/output cap, persistent per-user minute/day quotas and app-wide daily budget. Earlier fixed limits above describe the defaults; configuration now controls them. Bring-your-own-model support is planned for later.

Current integration: [Read-only assistant tools](ASSISTANT-TOOLS.md) supersedes the earlier partial-roster description. Native full rosters, saved starters, scoring, locks and matchup now connect to bounded LangChain tools; current news/game feeds remain pending. Comparisons and eligible single-swap previews use dated matching forecasts and deterministic decision cards.

[LangSmith diagnostics](LANGSMITH-SETUP.md): the CLI OAuth account is connected. Optional explicit metadata-only tracing is enabled locally; automatic/full-payload tracing stays disabled. No raw questions, league data, credentials or answers are sent to LangSmith.
