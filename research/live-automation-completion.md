# Local implementation handoff — 2026-10-29

## Delivered files

- `prototype/scripts/collect-yahoo.mjs`: persistent browser reused across serialized sweeps; ignored dedicated profile; one-second target across the existing Eastern game-day window, including gaps; cached schedule checked every minute; off-window sleeps; SIGINT/SIGTERM cleanup; explicit `--recover-lock` only when recorded PID is absent. No app server stopped.
- `prototype/backend/live-automation.mjs`: private atomic snapshot writes, lock ownership, scope-checked Next25 pagination, duplicate/loop/empty/logout rejection. No normalized Yahoo fantasy points are invented.
- `prototype/backend/live-state.mjs`: heartbeat + actual collection freshness, pure estimates with preserved caller provenance, UTC whole-slate slot scheduling.
- `prototype/backend/live-budget.mjs`: SQLite BEGIN IMMEDIATE durable reservations, duplicate tick protection, 95 regular + 5 final requests, lower account-wide remaining cap, failures charged, UTC reset.
- `prototype/backend/primary-heartbeat.mjs`: optional HTTPS transport sending only operational timestamps/status, no personal league records.
- `prototype/infra/cloudflare/{worker.mjs,schema.sql,wrangler.toml}`: disabled, unpublished Worker/D1 scaffold. D1 transactional reservation is a durable one-shot scheduled-tick lease; abandoned ticks consume quota instead of retrying. Primary freshness stops future fallback calls. API-NFL games polling is API-only and contains no Yahoo profile.
- `prototype/live-automation.test.mjs`, `prototype/scripts/check-yahoo-fixture.mjs`: isolated checks.

Existing game-day helper, football-feed and web-operations were preserved. Existing `api-anything` 0.3.1 genuinely supplies the public ESPN schedule operation used by the collector. Supplemental ESPN/Sleeper data must not be labeled Yahoo primary.

## Actual verification

`node --test prototype/live-automation.test.mjs prototype/game-day-window.test.mjs`: seven passing tests, including existing Eastern midnight/gaps/final helper checks. Quota durability/reopen, daily boundary, lower account quota, reserve, duplicate requests, freshness, estimates, pagination errors and locks exercised without provider requests.

`node prototype/scripts/check-yahoo-fixture.mjs`: passed with installed Chrome against intercepted local HTML; no Yahoo network traffic. This validates real DOM extraction, not authenticated Yahoo selectors or completeness on the live site.

`node --check prototype/scripts/collect-yahoo.mjs` and Worker syntax check passed.

One authorized quota-free NFL `/status` check returned HTTP 200, active Free subscription, daily limit 100, used 0, no provider errors. No paid NFL calls, live Yahoo scrape, deployment, provisioning, commits or secret output occurred.

Official documentation: https://api-sports.io/documentation/nfl/v1 confirms NFL base, quota-free status, games endpoint and remaining headers. https://api-sports.io/sports/nfl confirms UTC reset. Account status proves NFL access, not current-season coverage, game/player completeness, scoring compatibility or licensed publication.

## Parent integration — exact snippets and boundaries

Dependency: retain `"api-anything": "0.3.1"`; add `"playwright-core": "1.64.1"` (installed version verified). Collector uses installed Chromium. No dependency/lock edits made here.

Run from prototype (URL in private process environment):

```powershell
node scripts/collect-yahoo.mjs --login
node scripts/collect-yahoo.mjs --run
# Only after confirming old collector is dead:
node scripts/collect-yahoo.mjs --run --recover-lock
```

Collection can exceed a second; next sweep begins at completion, never overlaps. Source errors/logout pause this process and retain prior complete snapshot; operator must fix/login and restart. A fresh heartbeat alone never establishes fresh data. Current readiness remains raw-table-only even after successful extraction; do not publish this as validated scoring.

Parent API imports (no public raw-snapshot route):

```js
import {readFile} from 'node:fs/promises';
import {primaryHealthy} from './live-state.mjs';
import {sendPrimaryHeartbeat} from './primary-heartbeat.mjs';
// Run in server-owned serialized 30-second task, catch transport failure locally.
const h = JSON.parse(await readFile(new URL('../data/primary-heartbeat.json', import.meta.url), 'utf8'));
await sendPrimaryHeartbeat(h, {url: process.env.FALLBACK_COORDINATOR_URL,
  token: process.env.FALLBACK_INGEST_TOKEN});
// Authenticated operational route, e.g. GET /api/live/status, admin-only:
// return { primaryFresh: primaryHealthy(h), status: h.status,
//          heartbeatAt: h.heartbeatAt, collectedAt: h.collectedAt };
```

Parent must enforce existing admin authentication and origin checks. Never return Yahoo snapshot, league URL or profile in public endpoints. Current collector heartbeat is refreshed per sweep; long sweeps can legitimately trigger failover. Freshness threshold 90 seconds is explicit, adjustable via helper argument.

Cloud setup requires separate authorization and account connection. Apply schema only after authorization, configure D1 binding and server-only secrets API_SPORTS_KEY/INGEST_TOKEN, and populate private `control` key `slate` with JSON `{start,end,season,date,updatedAt,final}`. Epoch milliseconds start/end describe whole slate; date is provider query date. Update via authenticated schedule integration, including late games and official last-final. `final:true` enables five one-minute final-reserve ticks after end. No automatic deployment or account resource exists. ENABLED and PLAN_VERIFIED remain false. Minutely cron limits fallback precision; this is separate from one-second laptop cadence.

## Explicit remaining blockers / limits

- User must directly login in dedicated Yahoo browser. Live-page Next25 URLs, rostered offense semantics, columns and empty roster cases still need authenticated review. No passwords or cookies copied/exported.
- Scaffold D1 transaction/concurrency and Worker runtime are not integration-tested. Pure local SQLite reservations are tested; do not claim cloud readiness. Workers require Web-compatible live-state only (no Node SQLite imports).
- Parent owns server start/stop lifecycle, heartbeat timer, authorized routes, dependencies and current slate ingestion. Slate date/season coverage needs official NFL schedule reconciliation, particularly cross-UTC-midnight queries. Slots reset by UTC day, but provider date must remain game identity date rather than blindly using UTC current day.
- API games response is scores/status only, not player fantasy actuals. Player endpoint fan-out cannot fit an unqualified 100/day promise. No invented normalized API or Yahoo points, no scoring model changes.
- Account-wide remaining is checked before paid cloud calls. Other independent API-key users can consume quota between status and request; a hard account-wide guarantee requires all consumers to use the same coordinator/key budget. Local and cloud ledgers must not independently make paid calls with the same key; only cloud scaffold currently contains paid fetch code.
- Five final reserves require schedule integration to mark official final and maintain end; no guessed final-state transition. Actual final reconciliation is not end-to-end wired.
- No freeze store for pregame projections is wired. Estimate helper requires caller-provided frozen values and provenance/player/game/scoring identity; missing values remain missing. Overtime returns actual only with explicit overtime state, not a regulation formula.
- Nothing was deployed or published; no frontend/API/model-owned files were changed.

## Parent integration applied

- Added `backend/live-status.mjs`: fixed-path operational status reader, timestamp/state validation and redaction; serialized optional 30-second HTTPS heartbeat transport. No configured destination/token means no transport activity.
- Added ADMIN-only `/api/admin/live-status` under existing authentication. No raw Yahoo snapshots or league URLs exposed.
- `server.mjs` starts and cleans up the optional heartbeat transport; it does not start browser collection automatically.
- Collector now reports `raw-collected` rather than `ready`. Raw/unvalidated tables do not suppress fallback; a normalized and validated scoring pipeline must explicitly establish readiness.
- Added direct pinned playwright-core dependency and updated lockfile with scripts disabled. npm audit reported zero vulnerabilities at update.
- Re-ran seven automation/window tests, actual Chromium HTML fixture, live-status redaction/freshness test, API regressions and prediction-input route checks: passed. App server restart deferred until concurrent backend format work completes. No deployment or real Yahoo login occurred.
