# Sample coverage implementation — 2026-10-29

## Boundary and root cause

The apparent lock had two distinct causes. Sample My Team selected `completedTeam()` for weeks 1–7, displayed LOCKED and suppressed swaps. It now mounts an editable browser-local practice plan for every selected week. The frozen fictional season (Overview/Matchup/Standings) is intentionally unchanged by practice moves; the team page explains this. No saved historical guards were modified.

Saved lineup writes require league membership, a valid eligible roster, no active draft, and an explicit future whole-week lock configured by that league's manager. Missing lock is **not** an unlocked week: backend `league-workspace.mjs` `unlocked()` rejects it. Manager POST `/api/leagues/:id/week-lock` needs `{week, locksAt}` with a future timezone-qualified timestamp. Existing lock times are immutable, including elapsed historical locks. Safe parent integration: show the manager's set-lock workflow when `lock === null`, explain the prerequisite to participants, then refetch workspace. Do not automatically create/change locks or remove historical guards. This implementation does not write any real lock/roster.

## Route inventory (all current hash routes)

| Route | Sample behavior | Boundary |
|---|---|---|
| home | Existing landing and frozen fictional preview | Navigation only |
| overview | Existing frozen fictional weekly summary/matchup | Not recomputed by practice moves |
| team | Editable shared practice lineup in all weeks, eligible individual swaps, full Quick Lineup, confirmed bench drops | Separate from frozen scores; one practice plan per sample league, not per week |
| players | Existing original illustrative pool, filtering/comparison/watchlists and imported expanded card | Original research availability is the frozen sample pool, not the expanded practice acquisition roster; imported-only identities available in acquisitions/draft |
| matchup | Existing fictional matchup switching and week selection | Frozen season only |
| standings | Existing fictional league table/charts | Frozen season only; practice acquisitions don't rewrite standings |
| transactions | Expanded identity free agents, local FAAB claim/cancel/process, reviewed one-for-one trade and explicit simulated acceptance, local activity | Uncontested awards only; cancel/resubmit edits bids; max 16 players; blocked claims remain pending |
| leagues | Sample hub, fictional opponent roster, escaped persistent local chat notebook, core navigation | No real recipients, invites or membership changes |
| draft | Local six-team snake board, queue/remove/pick, pause/resume/undo | User controls all teams; no clocks, multiplayer or automatic bots; first 60 remaining identities shown each time; doesn't populate season roster |
| commish | Persistent sample name, local claim processing, draft navigation | Fixed sample PPR/slots; no real imports, invites or permission changes |
| lab | Sortable fictional PPR board | No Playbook/provider source masquerade; imported-only players have no points |
| account | Real registration/login/security routes | No simulated identity, verification, password/MFA or role grants |
| admin | Existing real server-authorized ADMIN surface | Signed-out sample visitor sees ADMIN access required |

Assistant remains the real authenticated server service. It is not a mock conversation or a sample privilege bypass. Live provider availability was not tested here.

## Isolation and persistence

`pb-sample-workspace-v1` stores per-league plans, opponent holdings, budget/claims, chat, draft and settings. No sample mutation calls fetch/API. Reset clears all sample workspace states plus legacy local watch/draft/lineup storage; real account state is untouched. Storage unavailable means in-memory operation only, as disclosed. Catalog snapshot is 840 identity-only imported records from the existing SQLite catalog, read with `readOnly: true`, including provider/version/asOf. No database updates, feed collection, current metrics, models or provider changes. Matching existing demo identities are excluded from the expanded local identity array by name. Catalog can contain retired/stale entries; it is not an active-player claim. Refresh requires another deliberate export, not an authenticated request at sample startup.

## Actual checks

- `node prototype/sample-workspace.test.mjs`: passed state transitions, duplicate/ineligible lineup refusal, claims/budget, review-before-trade, escaped chat, queue/pause/pick/undo and all new rendered routes.
- `npm --prefix prototype run check`: passed existing sample data/render/eligibility/search checks.
- `npm --prefix prototype run check:ui`: passed existing actual renderer, saved roster helpers and reveal tests.
- `node prototype/scripts/check-sample-browser.mjs` from repository root: passed isolated disposable static HTTP/browser journey, all sample routes, lineup save/reload, persistent chat/settings, claims/processing, reviewed trade and drop, draft queue/pick, mobile overflow checks, reset, real account/admin gates, zero page console errors and **zero API mutation requests**. Uses the installed headless CDP helper; never touches the running app server, real accounts or DB. API GETs are local fixture responses. This establishes browser-local behavior, not live-server/account integration.

## Changed files and remaining scope

Owned edits: `prototype/dist/app.js`, `prototype/dist/platform.js`. New: `sample-workspace.js`, `sample-controller.js`, `sample-catalog.js`, `sample-workspace.css` under dist; `prototype/sample-workspace.test.mjs`; `prototype/scripts/check-sample-browser.mjs`; this report. No taskbar, shared CSS, saved-fantasy, backend, package, provider or model edits. Parent owns final build/integration.

This is bounded functional sample coverage, not every screenshot feature complete. Multi-player trades, contingent/competing waivers, draft clocks/bots, live chat peers, sample standings regenerated from moves, expanded catalog inside original player-card research, sample K/DEF/IR, and real commissioner operations are not simulated. Real email/MFA/admin configuration, live feeds, saved league creation/mutations and forecast access require their actual services/permissions. No deployment, commit, server restart or real roster write occurred.
