# Opero reskin + research addendums - 2026-11-08

Follows `mobile-user-view-2026-11-08.md`. Website-side only. No model logic, artifacts or the
sibling NFL Predictions folder were touched. Nothing was committed, pushed or deployed.

## Phase 1 - Opero visual language
- `dist/opero.css` (new, loaded last; `mobile-shell.js` keeps it after runtime-added sheets):
  near-black `#0a0a0a` canvas, `#161616` cards (22px radius, no borders/shadows), clean off-white light
  inverse on the existing `data-theme` tokens/toggle. Newsreader Light serif (vendored woff2, OFL) for
  page/landing/section headlines with Georgia fallback; Inter sans for all data. White pill primary
  buttons, dark pill secondary, white "eyebrow" pills with a dot above page titles. Monochrome; colour
  only on status dots/badges and subtle tinted position chips. "Unavailable" score slots render as a
  quiet pill instead of a giant number (presentation only; text unchanged).
- Landing: serif hero, eyebrow pill, and a framed phone showing the real My Team page (same-origin
  `iframe`, `inert`, lazy). Particle football and preview kept. Phone header made single-row.
- `server.mjs`: `X-Frame-Options: DENY` -> `SAMEORIGIN` + `Content-Security-Policy: frame-ancestors 'self'`
  so only Playbook itself can frame Playbook (needed for the hero phone). Cross-origin framing still blocked.

## Phase 2 - addendums (each verified before the next)
Library review: EasyUI GitHub repo is MIT (Copyright 2026 Suraj Maurya). affectUI free components
MIT per brief; no Pro components used. layro.dev reviewed and **not used**: React/Tailwind/shadcn
registry installed via CLI/MCP, full catalog requires sign-in, per-component licences not visible
signed-out, and these pages are vanilla JS. No library code was copied; behaviours were rewritten in
vanilla JS/CSS (`dist/ui-kit.js`) because the app pages are not React (React only powers the Bklit
charts bundle). Attribution: `dist/UI-KIT-LICENSES.txt`.
1. Bottom sheet: every `dialog.saved-dialog` (player card, trades...) on <=900px gets a grab handle,
   slide-up, drag-to-dismiss (distance/velocity), rubber-band + spring-back, backdrop tap, animated
   Escape, body scroll lock with position restore, focus return to the (re-rendered) opener.
2. Animated segmented tabs: sliding pill (FLIP across re-renders) for position filters, player-card
   tabs and landing preview nav; arrow-key roving. Added FLEX filter (RB/WR/TE) to Players.
3. Stat cards (`dist/stat-cards.js`) on My Team: week points (+delta pill, sparkline of scored weeks,
   count-up), record, league rank, win probability. Only supplied values render; win probability is
   always "Unavailable - no win model connected" (no source exists). Unit test `stat-cards.test.mjs`.
4. Badges: Q/D/O/IR tones on the player-card status only when a status string exists; "Out" badge for
   out-for-game; sample "Q" designation is a badge still labelled `sample`.
5. Skeletons while `#platform-page` loads; undo toast ("X moved to bench - Undo") for local sample
   swap/lineup/drop moves - restores the browser-only sample snapshot.
6. Players filter menu: filters collapse behind a "Filters (n)" button, active values mirrored as
   removable chips + Clear all; search stays visible on phones. Profile/account menu (avatar) with
   account status from `/api/auth/me`, links, theme switch, sign-out via existing endpoint.
7. Floating pill bottom tab bar (hidden while a sheet/drawer is open). Matchup header rebuilt as a
   scoreboard card: logos, big scores, starters scored, live projection, win probability (unavailable).

## Phase 3 - bugs fixed
- Mojibake: "weeks 1?7", "W?L?T", "0?0?0" record, "7?16" error text (sample-workspace.js); modal close
  button "?" -> "x" (app.js).
- Phone content was edge-to-edge (0 gutter) -> 12px gutter + rounded cards.
- Standings toolbar labels overlapped and heading overflowed by 70px at 390px.
- Landing phone header wrapped to two rows; open Menu rendered as a blob.
- Slot pickers showed "QBQB" after restyle (caught + fixed); eyebrow pill text clipping.
- Assistant drawer composer covered by tab bar on phones.
- Form fields invisible inside same-tone boxes (Transactions, Account recovery forms).
- League hub nav stray separator dots; table header buttons with stray backgrounds.
- Desktop header overflowed at 1280 after adding the avatar -> league switcher capped with full name
  as tooltip/aria-label.
- favicon 404 (inline SVG favicon added).
- `scripts/ui-repair-interactions.mjs` still expected the pre-tab-bar phone "Menu"; phone branch now
  asserts Menu is hidden and navigates via the tab bar (desktop branch unchanged).
- Two self-inflicted observer feedback loops found and fixed during testing (0 idle DOM mutations
  measured over 3s on Players/My Team/Matchup).

## Files changed
New: `prototype/dist/opero.css`, `ui-kit.js`, `stat-cards.js`, `UI-KIT-LICENSES.txt`,
`fonts/newsreader-variable-latin.woff2`, `fonts/Newsreader-OFL.txt`, `prototype/stat-cards.test.mjs`.
Edited: `dist/index.html`, `mobile-shell.js`, `mobile-shell.css`, `theme.js` (theme-color),
`app.js` (hero, FLEX, Q badge, close glyph), `sample-layout.js` (stat cards, scoreboard),
`sample-workspace.js` (en dashes), `sample-controller.js` (undo), `player-card-controller.js`
(status tone), `server.mjs` (frame header), `scripts/ui-repair-interactions.mjs`, `package.json`
(check:ui adds stat-cards test). Screenshots: repo root `playbook-opero-*.png`.

## Checks (final run)
- `npm run check`: passed (5/5 lines). `npm run check:ui`: passed (5/5 incl. new stat-cards test).
- `check:api`, `check:workspace`, `check:engine`, `check:identity`, `check:backup`, `check:assistant`: all PASS.
- `node sample-workspace.browser.test.mjs`: PASS 1440 + 390 (live server and isolated mocks).
- Ad-hoc Playwright checks (scratchpad, not committed): sheet 8/8, undo+skeleton 7/7, filters 8/8,
  profile menu 10/10 at 390+1280, zero page errors; no horizontal overflow on any page at 390/1280.

## Missing / not built (and why)
- Win probability, live injury/news feed, trending/waivers cards, start/sit recommendations: no data
  source is wired (app documents these as pending); building UI would require invented values.
- Sample fixture has no supplied scores, so stat cards/scoreboard show "Unavailable"; numeric paths
  are covered by `stat-cards.test.mjs` only.
- Player card shows week-8 PPR values (e.g. 11.4) while the roster row shows "-" for the same week;
  likely different sources (live reference vs. sample fixture). Not investigated; may need a data check.
- Assistant opened while signed out logs a browser 401 for `/api/leagues` (handled in code; benign).
- @number-flow/react not used (pages are vanilla); a small vanilla count-up is used instead.
- Saved-league (signed-in) pages were reviewed signed-out only; no test account was created.
- Undo exists only for local sample moves; saved-league lineup saves have no undo endpoint.
