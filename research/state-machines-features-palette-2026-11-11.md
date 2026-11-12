# State machines, missing features and palette (2026-11-11)

Backup of `prototype/` (without `node_modules` and `data`) taken before any change:
`%TEMP%\claude\…\scratchpad\backup-20261111-0523` (session scratchpad; copy it elsewhere if you want to keep it).

## 1. Implicit state machines made explicit

| Where | Before | After |
|---|---|---|
| `backend/league-engine.mjs`, `league-workspace.mjs` | Draft, waiver claim, trade and report statuses written as loose strings; snake-order formula copied four times; "clock expired" and "trade expired" re-derived inline | `backend/lifecycles.mjs`: transition tables `DRAFT`, `CLAIM`, `TRADE`, `REPORT`; every status write goes through `next()` (409 on an unlisted move); `draftPhase()` adds `AWAITING_AUTOPICK`; `onClock()` and `tradeStatus()` shared. Stored strings unchanged, so no migration. |
| `backend/football-feed.mjs`, `trending.mjs` | `cached` / `pending` / `lastError` / `lastAttempt` variables | `backend/cached-source.mjs`: empty → loading → fresh ⇄ refreshing → stale, or failed. Trending now serves the last list marked stale when Sleeper fails. |
| `backend/live-status.mjs` heartbeat | `busy` + `stopped` booleans | `phase`: idle ⇄ sending, stopped is final |
| `dist/overhaul.js` onboarding | 8 loose fields (`step`, `busy`, `me` undefined/null/object, `done`, `mode`, …) | Two machines: flow (editing / submitting / done) and account (unknown / checking / signed-in / signed-out / authenticating) |
| `dist/player-card-controller.js` | `loading`, `error`, `compareLoading`, watch button `disabled` | research, compare and watch machines |
| `dist/sample-controller.js` live poller | `liveFeed`, `liveError`, `livePending`, `liveTimer`, `lastAttempt` | idle / fetching / live / failed |
| `dist/ui-kit.js` bottom sheet | `start`, `dragging`, `data-sheet-closing` | per-sheet idle / pressed / dragging / settling / closing |
| `dist/app.js` assistant | `assistantBusy` | idle ⇄ waiting |

Shared helper: `dist/state-machine.js` (`machine(initial, states, onChange)`; unlisted events are ignored and return false).

Bugs fixed by doing this:
- Onboarding: Back, Close and Escape worked while "Create league" was in flight; now blocked until the request settles. Responses arriving after the guide closed no longer touch a new session.
- Player card: a failed comparison showed "Choose a comparison" with a player selected; now says the research is unavailable. Changing season now clears the comparison instead of showing a stale selection.
- Draft panel offered a pick form after the clock expired (server answered 409); it now shows "Clock expired" and that an automatic pick is being made.
- Resolving a moderation report twice now returns 409 instead of silently rewriting it.
- Garbled text: "Priority must be 0?1000" → "0–1000"; Yahoo collector's Next-link matcher `[??>]` → `[›»>]`.
- `live-automation.test.mjs` was failing before this work (its fixture predated the collector's rendered-scope check). Fixture updated; passes.

Left alone on purpose: the filters-panel open/closed boolean (one bit, not a machine) and per-button "disable while saving" code (local to each button).

## 2. Features added (all from data the server already fetched)
- **Trending on Sleeper** card on the main and saved-league Players pages. New `GET /api/trending` (signed-out OK). Shows provider, fetch time and stale label; links to a player card only when the Sleeper ID matches a Playbook catalog player. Replaces the "trending unavailable" note.
- **NFL news**: latest five ESPN headlines under the saved-league scoreboard.
- **Lineup check** on My Team (sample and saved): empty slots, starters on bye, starters out of a live game, Sleeper injury designations. New `injuryStatus()` uses the same strict identity rules as `referenceForecast()`; unmatched players show nothing. No replacement suggestions or point estimates.
- **Week label fix**: the player card's "Current PPR" now reads "Week N PPR · Sleeper stats" (or "live"), so it no longer looks like it contradicts the roster row for a different week.

## 3. Palette
`dist/palette.css`, loaded last (the `keepThemeLast` helper in `mobile-shell.js` now keeps opero → overhaul → palette at the end of `<head>`).
- Dark: navy `#14213D` ground, cream `#F4EDE0` text, coral `#FF6B5B` for the primary action, active dots and small badges.
- Light: cream ground, navy text and navy primary pill; coral as fills, `#B8392A` where coral must be readable text.
- Coral pills use navy ink (≈6:1). White on coral would be ≈2.7:1, below AA.
- From the reference layout: fluted-glass hero with a coral glow, glass cards (phone preview, matchup scoreboard), glass labels with a coral dot like its top nav, and a five-item feature strip along the bottom of the landing hero with the first item marked in coral.

## Checks (final run)
- `npm run check`, `check:ui`, `check:api`, `check:workspace`, `check:engine`, `check:identity`, `check:backup`, `check:assistant`: all exit 0.
- Every standalone `*.test.mjs` passes, including the previously failing `live-automation.test.mjs`.
- New tests: `lifecycles.test.mjs`, `cached-source.test.mjs`, `state-machine.test.mjs`, `trending-api.test.mjs`, `lineup-check.test.mjs` (added to the npm scripts).
- `sample-workspace.browser.test.mjs`: 4/4 PASS (1440px and 390px).
- Mocked end-to-end run (onboarding create, 401 path, sign-in, sheet drag): 4/4 PASS.
- Screenshots: no page errors and no horizontal scroll at 390px and 1280px in both themes.

## Not done / open
- Saved-league pages were not checked while signed in.
- The lineup check cannot see bye weeks in the sample league (its catalog has no bye field); saved leagues show byes when the catalog supplies them.
- The phone bezel in the landing preview stays near-black on purpose (it is a device frame).
