# Native league engine — local implementation

This is the current implementation handoff after the October 27 competitor audit. It supersedes the earlier checkpoint's list of unbuilt native-engine features. It does not claim full ESPN/Yahoo parity or production readiness.

## Reach the features

Run `npm start` from `prototype/` (restart an existing server to load backend changes). Open Manage leagues or Commish Tools, select an account league and expand League season tools. Account contains verification/recovery and authenticator controls; ADMIN contains the catalog importer. The top-level illustrative My Team, Matchup and Standings pages remain separate sample experiences. Native data is displayed inside the account-league workspace.

No dependencies were added. New tables and the two claim columns are added on API startup without dropping existing records. Saved forecasts, model defaults, raw model data and the sibling model repository were not changed.

## Drafts

The manager starts a shared snake draft in a new league after at least two participants join. Membership freezes when a draft or season schedule exists. A draft cannot start with existing ownership, pending claims or a scheduled waiver run. Participants make only their own picks. Revision checks reject duplicate/stale picks. Picks and roster ownership commit together.

Each pick has a persisted 10–600 second deadline. Timeout selection uses the participant's private queue, then sorted player IDs; this is a deterministic fallback, not a ranking/recommendation. The Node server checks deadlines once per second. Deadline state survives restart; workers resume when the server runs again. This is one SQLite API instance, not a distributed scheduler. The browser polls draft state every five seconds when not editing its pick form. Refresh league tools to refresh the roster after an automatic pick.

The manager can pause/resume and undo the last pick while paused. Completed drafts cannot be undone. The catalog must contain enough players for every pick; the original 18-player sample is not enough for a normal 12-team full draft. Import an authorized catalog before using that format. Auction drafts, pick trades and bot strategies are not implemented.

## Catalog and actual statistics

ADMIN can append supported offensive players with this shape:

```json
{
  "provider": "Your authorized catalog source",
  "version": "unique-catalog-version",
  "asOf": "2026-10-27T12:00:00Z",
  "players": [
    {"id": "stable_canonical_id", "name": "Player name", "position": "WR", "team": "TEAM"}
  ]
}
```

IDs are stable and must match imported stat rows. Existing player positions cannot change while saved lineups depend on them. Imports append/update names and teams without deleting players or generating projections. Supported positions are QB/RB/WR/TE; this format has no kicker, defense or IR rules. The original sample aliases remain available. Importer attribution is recorded as supplied, not independently certified. No actual catalog or current news/injury feed was downloaded or installed by this change.

The manager generates a persistent round-robin schedule (2–12 members, 1–16 regular-season weeks). Odd team counts have byes. Before setting lineups, the manager sets each week's future lock time. Locks are immutable and cover the entire week. There is no automatic NFL kickoff import or per-game locking yet.

Completed stats are imported with:

```json
{
  "week": 1,
  "provider": "Your authorized actual-stat source",
  "version": "unique-source-version-for-this-week",
  "asOf": "2026-10-27T12:00:00Z",
  "rows": {
    "stable_canonical_id": {
      "passYards": 0, "passTD": 0, "interceptions": 0,
      "rushYards": 0, "rushTD": 0, "receptions": 0,
      "receiveYards": 0, "receiveTD": 0, "fumblesLost": 0, "twoPoint": 0
    }
  }
}
```

The zeroes illustrate the schema, not a real player record to import. Every supplied player must have all ten numeric fields. Missing player rows remain unavailable. An empty lineup slot contributes zero. Scores appear only after the whole-week lock. Imported batches are considered completed, manager-supplied stats; no live scoring is implied.

Fixed PPR: passing yards 0.04, passing TD 4, interceptions −2, rushing/receiving yards 0.1, rushing/receiving TD 6, reception 1, lost fumble −2, two-point conversion 2. Counts must be nonnegative integers; finite yardage may be negative. Scoring rounds totals to two decimals.

Stat versions are immutable. Before playoff seeding, activate an older imported batch to roll back a correction. Standings recalculate from the active versions; incomplete matchups do not count. Tiebreaks are record (ties count half), points for, fewer points against, then stable team ID. This explicit last fallback is not claimed to reproduce another provider's rule set.

## Playoffs and history

Seed two or four teams only after every regular-season matchup has sourced scores. Regular-season imports freeze at seeding. Four-team semifinals advance to a final only after both scores are available. Tied playoff scores advance the higher regular-season seed. Brackets must finish by week 18. Champion and highest completed team score are displayed.

Archive only after all scheduled games are scored and pending claims/deadlines/active trade offers are resolved. Archived rosters/stats are read-only. Export contains frozen lineups, stat batches, version history, standings and schedules, without account credentials or private bids. Rollover creates a fresh redraft league for the same members and original FAAB budget, preserving the prior archive. It is idempotent per prior league. Reseeding after later corrections, arbitrary custom scoring and keeper migration remain unbuilt.

## Waivers, trades and commissioner recovery

Claims support private bids, editable priorities and contingent drops. Lower numeric same-team priorities resolve before alternatives. Eligible claims across teams then compete by highest bid, earliest submission and claim ID. If two alternatives require the same dropped player, only one can succeed. Budget and roster updates are atomic, and repeated settlement cannot award twice. Edits reset submission time. A manager may set an immutable future processing deadline; before it passes, bids cannot be resolved; after it passes, claims cannot be changed. The durable worker processes due runs on startup/while running. Without a deadline, managers can process manually. FAAB is season-long with no weekly reset. Rolling waiver priority, auction-style waiver rules and automatic recurring weekly deadlines are not implemented.

The existing offer/accept/reject/cancel lifecycle remains immediate, with 48-hour expiry and no commissioner trade-review period or counteroffer shortcut. During a draft, outside roster transactions are rejected. Commissioner roster corrections require a reason, membership and roster-limit checks; open lineups must be benched first. Affected users receive in-app notifications and the reason appears in the league activity trail. Frozen lineups are preserved.

## Messaging, notifications and notes

Member-only text chat retains its 15-second visible-page polling. Authors/managers can remove messages. Members can report messages or hide another member's messages, and later unhide them. Managers can resolve reports and use the existing remove control. New-message notifications honor the recipient's hide preference.

In-app notifications cover draft picks, waiver results, trade activity, scoring updates, reports, corrections and rollover. Users can disable new notifications or mark them read; notification links select the correct account league. Private draft queues, watchlists, tiers and notes are account-scoped. Workspace printing uses the browser print dialog. No messaging content or notes are added to Gemini context.

Direct messages, attachments, typing/read receipts, retention policy automation, email/SMS/mobile push and delivery retries remain unbuilt. Notifications are in-app records, not a claim that external delivery works.

## Identity configuration

The server now loads ignored `.env.local` on startup, without printing values. `.env.example` contains blank settings only.

- `EMAIL_DELIVERY_URL` and `EMAIL_DELIVERY_TOKEN` enable an optional HTTPS bridge. The server posts `{to, purpose, url, token}` with bearer authentication. Your authorized bridge must turn this into a verification/reset email; this is an integration contract, not a provisioned email provider. No email is sent at startup. Delivery errors invalidate the code and create a generic audit event. Delivery is not durable across process shutdown; request a new code after a failed/interrupted delivery.
- Without that bridge, email requests return an unavailable response and the UI explains the local test-account workflow. No token is returned by a public API. Codes are 256-bit random values, stored hashed, single-use and valid for 30 minutes. Password reset revokes sessions and still requires an authenticator code when MFA is enabled.
- `MFA_ENCRYPTION_KEY` must be a stable, securely provisioned 32-byte key encoded as 64 hex characters. Without it enrollment is unavailable. MFA secrets are encrypted with AES-256-GCM. Enrollment requires the current password and an authenticator confirmation. Login, password changes and disabling MFA require fresh codes when enabled. Enrollment/disable/password changes revoke sessions. ADMIN login and ADMIN APIs require enrollment when `NODE_ENV=production`.
- TOTP uses six-digit SHA-1 codes and 30-second steps, with a one-step clock tolerance and replay rejection. Verified against the public [RFC 6238 test vectors](https://datatracker.ietf.org/doc/html/rfc6238). Recovery token choices follow the [OWASP recovery guidance](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html). These checks are not a complete security audit.

No real encryption key, provider token, account, email or paid subscription was created/configured. Lost-authenticator recovery/backup codes, hardened delivery operations and independent security review remain required before public launch. Back up the encryption key separately; rotating/loss of it without migration prevents decrypting enrolled authenticators. Request counters now persist in SQLite across restarts, but there is still no PostgreSQL/shared multi-instance deployment.

## Backups and verification

From `prototype/`:

```powershell
node scripts/database-backup.mjs backup data/playbook.sqlite data/backups/snapshot.sqlite
node scripts/database-backup.mjs restore-new data/backups/snapshot.sqlite data/restored.sqlite
```

The backup uses SQLite `VACUUM INTO` to capture a consistent snapshot, including WAL-backed writes, and validates integrity/foreign keys. Existing files are never overwritten. Restore targets a new database path: stop the app and point `DATABASE_PATH` at the restored file before restarting. Backups contain private account/league data; keep them in private storage. No real project database backup or restoration was executed during development.

All eight checks passed: `check`, `check:api`, `check:workspace`, `check:engine`, `check:identity`, `check:assistant`, `check:backup`, `check:ui`. Integration fixtures are isolated/in-memory or disposable temporary databases. UI checks execute the real HTML renderers with mocked requests; browser layout, real multi-browser UX, production load and external providers remain unverified. No external mail/AI/data requests were made by these checks. No commit, push, deployment or model job ran.

New implementation: `backend/league-engine.mjs`, `backend/player-catalog.mjs`, `backend/identity.mjs`, `backend/email-delivery.mjs`, `dist/league-engine.js`, `dist/account-security.js`, `scripts/database-backup.mjs`; corresponding integration/render/recovery tests. Existing API/workspace/platform/server/styles/package/docs were updated as needed.

Remaining commercial/service work: actual authorized stats/news/injury/catalog feeds and game times; exact live projections; production email/push delivery and keys; database/service scaling and real security/load/browser validation. Advanced forecast horizons, uncertainty, valuation, training/evaluation and model promotion remain owned by NFL Predictions and require a separate model-session handoff. Full-format parity (IR, kickers/defense, auction/keeper/dynasty/pick trading and the other exclusions above) is not implemented by this local redraft engine.
