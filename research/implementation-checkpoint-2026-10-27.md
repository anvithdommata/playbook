# Implementation checkpoint — 27 October 2026

The competitor audit remains the inventory. This implementation delivers a first connected native-league slice, not every audit item or a production release.

## Implemented

- Account league workspace in Manage leagues and Commish Tools. Existing illustrative My Team/Matchup/Standings screens remain explicitly separate.
- Uses existing persistent ownership as the roster source, with a 16-player award cap. Catalog remains the same 18 supported player IDs; no fake current NFL catalog was introduced.
- Persisted week 1–18 lineups: position eligibility, no duplicates, owned-player checks, atomic replacement and stale-client detection for the UI.
- Manager-set timezone-aware whole-week lock; once set it is immutable. No automatic NFL kickoff source or individual-player game locks is connected. Existing historical lineups are preserved when players subsequently move.
- Players must be benched in all open weeks before dropping or trading. Drop and accepted trades are transactional; trades validate ownership again at acceptance and cannot exceed roster limits.
- Member-to-member multi-player offers, 48-hour expiry, cancellation, rejection and immediate acceptance. No commissioner review period, counteroffer shortcut, pick trades or automated expiry notifications.
- Private pending FAAB bid edits and cancellation. Edits reset the submission timestamp, so equal-bid priority moves later. Settlement refuses additional awards to full rosters. Contingent drops, ranked alternative claims and automated deadlines remain absent.
- Private account watchlists persisted on the server.
- Member-only plain-text league messages: 2,000-character limit, three-second send throttle, latest 50 display, cursor pagination API, author/manager removal and removed-message tombstones. No external messages were sent while implementing/testing.
- League activity summary for roster, lineup, waiver, trade and moderation events, without private pending bids or message contents.

## Messaging choice

Use the existing authenticated Node API and SQLite for the local single-instance build. The open league workspace refreshes messages every 15 seconds only while the document is visible; refresh does not overwrite the message composer. Text is escaped, never interpreted as HTML. Messages are never sent to the assistant provider.

No new dependency, account, external chat provider or paid service was added. Before public launch: identity improvements, abuse reporting/blocking, retention/deletion policy, notification preferences and operational moderation. Direct messages, attachments, push delivery, read receipts and typing indicators are not implemented. PostgreSQL and a shared event transport are needed before horizontal scaling; the current implementation makes no claim of production real-time chat.

## Remaining audit work and blockers

1. Native schedules, deterministic stat scoring, standings, playoff rules and corrections. Requires explicit scoring/season contracts and an authorized actual-stats/schedule source; existing archived projections are not actual scores.
2. Full player catalog, current injuries/news/logs and game-specific kickoff locks. Provider contracts and freshness/missing-data semantics must be established.
3. Full waiver lifecycle: contingent drops, ranked alternatives, scheduled settlement, deadline/timezone rules, priority policies and commissioner recovery.
4. Shared authoritative draft rooms, clocks, reconnect, queue, pause/undo and draft-to-roster population.
5. Commissioner scoring/settings adjustment workflow, season archives/record book, notifications and moderation tools.
6. Production email verification/recovery, ADMIN MFA, shared rate limiting, backup/recovery and scale checks. No email/SMS/provider account was provisioned or key requested.
7. Advanced research sources, notes/tiers and supported horizon/valuation outputs. Canonical model work remains in NFL Predictions; none was performed here.

## Files and verification

Backend: `prototype/backend/league-workspace.mjs`, `prototype/backend/api.mjs`. UI: `prototype/dist/league-workspace.js`, `prototype/dist/platform.js`, `prototype/dist/styles.css`. Tests: `prototype/workspace.test.mjs`, `prototype/package.json`. Docs: this checkpoint and prototype README.

Run `npm run check:workspace` for membership/CSRF, lineup eligibility/persistence/locks/stale writes, trade concurrency/atomicity/stale ownership, message moderation/throttle, claim changes/cancellation/roster caps and watchlist isolation. Existing `check`, `check:api` and `check:assistant` also run without external provider calls. No browser verification, live-provider transaction, deployment or production capacity check was performed. Restart a local server to load the new backend; startup automatically creates the additional tables without removing existing data.
