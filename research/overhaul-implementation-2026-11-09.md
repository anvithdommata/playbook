# Playbook UI overhaul: implementation, 2026-11-09

Implements `research/overhaul-study-2026-11-09.md` (build list P0 to P3) on top of the Opero reskin
(`opero-reskin-2026-11-08.md`). This was website work only. I made no changes to `NFL Predictions`, model
logic, artifacts, data or source labels, and I made no commits, pushes or deploys. Missing values still show
"—" or "Unavailable".

## Architecture
- There are two new layers, `prototype/dist/overhaul.css` and `prototype/dist/overhaul.js`. They load after
  `opero.css` and `ui-kit.js`. `mobile-shell.js` keeps `opero.css` and then `overhaul.css` as the last
  stylesheets in the page.
- Each filter control in `overhaul.js` sets the app's existing control (same element ids, same events). That
  leaves `app.js` as the only source of truth for filtering, counts and data. The module reads `state`,
  `players`, `projection` and `filtered`, all of which `app.js` already exported.

## What was built

### P0: foundations
1. **Tokens.** I added these to the overhaul layer:
   - Type scale (display, h1, h2, h3, body, small, caption, micro and stat) using clamp() between 390px and
     1280px.
   - Weights 400, 510 and 600.
   - Radius scale (4, 8, 12, 16, 24 and pill) and a 4px spacing scale. The gutter is 16px, rising to 24px
     from 768px.
   - Easing tokens (out, out-soft, ui, in-out, snap, quart) and duration tokens (press 90ms, hover 160ms,
     chip 220ms, sheet 320ms, reveal 560ms).
   - Hairlines `--line` and `--line-strong` as rgba values.
   - One accent colour, field green: `#4ade80` in dark mode and `#1f6b3a` in light mode.
   - A warm "paper" light theme: page `#fbfaf5`, tiles `#fff`, surface `#f6f5ee`, text `#1f1f1d` and
     secondary text `#5d5d57`.
   - Texture ink tokens.
   - Bug fixed: an old `html[data-theme=light]{background:#f5f5f2}` rule in `styles.css` was overriding the
     light page colour.
2. **Buttons.** All buttons are at least 44px high (36px small buttons become 44px on touch screens).
   - Labels use weight 510.
   - Secondary buttons get a hairline border.
   - With a mouse, hovering lifts a button 1px, and primary buttons drop to 0.88 opacity.
   - Pressing scales to 0.97 over 90ms.
   - There is a `.pb-btn-edge` variant with a 2px depth edge, used only in onboarding.
   - Under reduced motion the transform is switched off.
3. **Tiles and hairlines.** I added `.pb-tile`, `.pb-tile-head` and `.pb-hairline-list`.
   - Cards now get a 1px hairline frame.
   - On My Team, the stat cards became Notion-style widgets: label, then number, then note.
   - Roster rows are a hairline list with 56px rows.
   - The Matchup scoreboard became a framed tile.
   - Section headings moved to the sans font. The serif stays for page titles and the wordmark.

### P1: interaction
4. **Players search and filters.**
   - **Search pill:** 56px high, with a second line reading "N players · Week N · PPR". A `/` key hint shows
     on mouse devices, and the `/` key focuses search.
   - **Chip row:** a scrolling row of position chips. "Available only" and "Watchlist" are quick-toggle
     chips.
   - **Filters button:** a round 48px button with an accent badge showing how many filters are on.
   - **Filter sheet:**
     - It reuses the ui-kit bottom sheet (grab handle, drag to dismiss, Escape to close, focus return) and
       opens as a centred modal on desktop.
     - It contains a Position segmented control, Availability tiles, a status control, a team select and a
       Sort control.
     - It has a **Projected PPR histogram** with a dual-handle slider and min/max fields. The histogram uses
       only supplied sample-forecast values and states how many players have no value.
     - The sticky footer has **Clear all** and **Show N players**. The count updates live, and the list
       behind the sheet updates as you change filters.
   - `Ctrl/Cmd+K` stays bound to the existing global palette, so it is not bound twice.
   - Change in `ui-kit.js`: when sheet mode is on, the Filters button dispatches `playbook:open-filters`
     instead of expanding the old inline panel.
5. **Onboarding and league setup wizard at `#setup`.** It is a full-screen dialog on a blueprint-grid
   background.
   - **Layout:** one question per screen. A 12px progress bar starts at 10%. A back arrow sits on the left
     and a close button on the right.
   - **Continue button:** pinned to the bottom and disabled until the current step has a valid answer.
   - **Choice cards** have radio semantics and a depth edge, and arrow keys move between them. Each step
     has one line of encouragement.
   - **Create flow:** intent, then name (3–80 characters), then FAAB budget ($100, $200, $1,000 or $0), then
     a review screen, then account.
   - **Join flow:** intent, then invite code (12 hex characters), then account.
   - **Sample option:** "Look around first" switches to the sample workspace and opens My Team.
   - **Real APIs only, and the account step comes last.** The wizard uses `/api/auth/me`,
     `/api/auth/login` (with an authenticator-code field when the server asks for one) and
     `/api/auth/register`. Registering states that the account must be verified first and that no league
     was created. Creating calls `POST /api/leagues {name,faab}` and joining calls
     `POST /api/leagues/join {code}`.
   - **Engine-fixed settings:** PPR scoring and the 12-team cap are set by the engine. They appear on the
     review screen as "set by the league engine" and are not offered as choices.
   - **Finish screen:** a small celebration (a route line draws and X/O marks burst out), the real invite
     code with a Copy button, and an "Open your league" link to `#leagues`.
   - **Entry points:** the landing page's primary button and a "Guided setup" card above the Leagues
     forms.
6. **Navigation bars.**
   - On phones the header is a floating bar: 18px radius, 12px inset, 20px blur.
   - The bottom tab bar uses a 20px blur and a hairline border, and the active tab is accent-coloured.
   - On desktop the header gets a 20px blur and a hairline bottom border.
   - Under `prefers-reduced-transparency` the blur is replaced with a solid background.
7. **Scroll reveal.** Uses IntersectionObserver.
   - It only affects items that are below the fold when a route first renders. Re-renders from live
     refreshes and filters never hide content.
   - Items move 12px and fade in over 560ms with ease-out, staggered 70ms apart, at most 6 at a time.
   - It is skipped under reduced motion and inside the hero's preview iframe.

### P2: art direction
8. **Landing page.** I rewrote `homePage()` in `app.js`.
   - **Frame:** a column with hairline side rules.
   - **Hero background:** blueprint grid, grain and a field-green gradient, masked so the edges fade.
   - **Hero copy:** a mono eyebrow above a two-tone serif headline (the last line is dimmed) that reveals
     line by line behind a mask, once.
   - **Buttons:** primary "Set up your league" (goes to `#setup`), secondary "Open the sample", and a text
     link to projection sources.
   - **Phone preview:** rises into place over 640ms on a halftone backdrop.
   - **Floating nav:** a pill nav bar over the page.
   - **Section 01:** the existing "weekly picture" preview, kept as it was, including the particle football
     link.
   - **Section 02:** five feature tiles in a 2/3 + 1/3 then 3-up layout. The UI crop bleeds off the edge of
     the first tile, and it keeps its existing SAMPLE labels.
   - **Section 03:** "How it works". On desktop the play-diagram card stays fixed while the three steps
     scroll past and swap. On phones the steps stack.
   - **Closing band:** the honest "Live data is next" note and the projection-sources call to action, over
     the single subtle field-stripe texture.
9. **Textures.** Only the blueprint set is used. Each texture is an inline data URI under 1 KB, so none
   needs a network request.
   - Grid: used on the landing hero and in onboarding.
   - Grain: an SVG noise texture, drawn once as a tiled background (no live filter on scrolling
     elements).
   - Contour lines: only in the Matchup header band and on the "how it works" card.
   - Halftone: behind the hero phone and behind the player sheet's main number.
   - Field stripes: one use, in the landing closing band.
   - Play-diagram routes: the hero, the "how it works" card, the onboarding finish screen and loading
     skeletons.
   - All textures are `aria-hidden` and hidden under `forced-colors`. They are reduced under
     `prefers-reduced-transparency` and dropped in print.
10. **Odometer digits, live glow and skeletons.**
    - **Odometer:** Matchup scores roll digit by digit (about 420ms, ease-out-quart) when a supplied score
      changes between renders. The first value never animates up from zero. "Unavailable" is never
      touched.
    - **Live glow:** a rotating accent border (`@property` angle) on the game card. It appears only when the
      real feed reports `state==='in'` (one-line change in `sample-layout.js`). It is static under reduced
      motion.
    - **Skeletons:** loading cards gain a play-diagram outline, and the shimmer runs at 1.4s.

### P3: polish
11. **Labels, key hints and the sentence filter.**
    - Provenance and timestamp strings use mono type: the projection-info source line, the table
      footnote, the footer source text, the preview context and the player-sheet section labels.
    - The player sheet gets hairline frames and tabular numbers.
    - `kbd` key hints show only on mouse devices.
    - The Players page has a sentence-style filter: "Show [all positions] from [all players] sorted by
      [projection]". Each choice drives the same controls.
12. **Type audit.** No visible weight is above 600. I measured this at runtime: 700 had been used on
    position chips, slots, badges, deltas and model points, and those are now 600. All stats and
    projections use tabular numbers, and data notes wrap instead of being cut off.
13. **Accessibility.**
    - Focus rings are 2px in the accent colour (lighter `#86efac` in dark mode) with a 2px offset.
    - On touch screens, chips, tabs and chip-remove buttons are at least 44px.
    - Forced-colours fallbacks are in place.
    - I ran a scripted contrast audit on 7 pages × 2 themes and fixed the failures it found:
      - Scoreboard labels and "vs" (4.19–4.34:1).
      - Phone caption (4.38:1).
      - The `count-badge` in light mode (2.60:1).
      - The "Available" label in light mode (1.57:1).
      - The duel slot chip in light mode (4.48:1).
      - The skip link.

## Bugs fixed
- **Player card header in light mode:** the subtitle and name were grey or near-black on the team colour
  (unreadable). The header text now inherits its white colour.
- **Light theme page colour:** overridden by an old `styles.css` rule (see P0).
- **Skip link:** after the restyle it peeked into view at the top. It is now hidden until focused.
- **Landing on desktop:** the in-flow sticky header doubled the shell's 112px top padding, leaving an empty
  band. **Landing on phones:** the header wrapped onto two rows.
- **Onboarding:** each choice re-ran the screen's entrance animation (now it only plays when the step
  changes), and the progress bar did not move after a choice.
- The `.home-details::after` "Playbook" wordmark from `linear-style.css` no longer appears inside the new
  landing page.

## Decisions where I deviated from the study
- **Mono font:** I used the system mono stack (`ui-monospace`, SF Mono, Cascadia Mono, then JetBrains Mono if
  installed) instead of shipping JetBrains or IBM Plex Mono. This avoids a new font download (the
  study's 15 KB rule).
- **Grain:** an inline SVG-noise data URI drawn as a tiled background image, not a raster PNG (no image
  tooling is available and it costs 0 network requests). It is never a live filter.
- **Primary button:** stays the white pill in dark mode and the `#222` pill in light mode. The green accent
  is kept for selected, live and progress states only. That means one accent and calmer screens.
- **Players results:** they update live behind the sheet on both phone and desktop, and the footer still
  shows the count. This is simpler and honest, and the study recommends it for desktop.
- **The landing's ASCII "signal" canvas and "Replay intro" button were removed.** They are a texture outside
  your chosen set. `charts.js` already handles the canvas being absent. The particle football and the
  first-visit logo reveal are kept.
- **Onboarding has no scoring or roster-slot choice screens.** The real API fixes PPR and 12 teams, so
  offering choices there would fake persistence. Those values are shown, labelled as engine-set.
- **Floating context bar:** done as the phone header and the landing nav, not as a separate week bar.
- **Asset size:** the study's "no network asset over 15 KB" check is met for every texture and image. The
  two new code files are bigger than that raw (`overhaul.css` 52.8 KB, 12.4 KB gzipped; `overhaul.js`
  34.0 KB, 11.5 KB gzipped). Both are under 15 KB gzipped.

## Week-8 points: card 11.4 vs roster "—" (investigated, not changed)
This is a **website-side adapter difference, not a model or data defect.** No handoff to NFL Predictions is
needed, and neither value is labelled as a Playbook prediction.
- **Roster row:** `sample-controller.js` reads `/api/football/public`. That live feed is currently on
  **season 2026, week 9** (checked 2026-11-10T04:29Z). `referenceForecast()` in `forecast-identity.js`
  deliberately returns missing with "Feed season/week mismatch" when the sample is pinned to week 8. So the
  row shows "—", which is correct under that strict rule.
- **Player card:** `player-card-research.js` uses `/api/players/:id/research?season=2026&week=8`.
  `backend/player-research.mjs` falls back to the historical Sleeper weekly-stats row
  (`current.actual = ... ?? weekRow.points`), which gives 11.4 for Bryce Young in week 8. The card
  labels it "Current PPR" with a "Final" game state.
- **Why I didn't fix it:** making the roster agree means feeding per-player historical weekly rows into the
  sample live adapter (one research request per starter, or a new batch endpoint). That would also change
  the scoreboard totals and coverage rules that `sample-live` and the browser tests pin. It isn't cheap,
  so it is left as is.
- **Recommended website follow-up:** either add a batch "historical week actuals" endpoint and let the
  adapter accept completed-week rows with a "Sleeper weekly stats (final)" source label, or relabel the
  card's "Current PPR" as "Week 8 PPR · Sleeper weekly stats" whenever the live feed week differs. The
  second option also needs `scripts/check-player-card-research-browser.mjs` updated.

## Files changed
- **New:** `prototype/dist/overhaul.css`, `prototype/dist/overhaul.js`, this report, and the repo-root
  screenshots listed below.
- **Edited:**
  - `prototype/dist/index.html`: links the overhaul CSS and JS.
  - `prototype/dist/mobile-shell.js`: keeps the theme stylesheets last, in order.
  - `prototype/dist/ui-kit.js`: hands the Filters button over to the sheet and stops overwriting the
    button's markup in sheet mode.
  - `prototype/dist/app.js`: `homePage()` only.
  - `prototype/dist/sample-layout.js`: the `is-live` class, set from the feed's game state.
- No server, backend, test or model files changed.

## Checks (final run, after the last edit)
- `npm run check`: exit 0 (5/5 Passed lines).
- `npm run check:ui`: exit 0 (5 PASS, including the stat-cards test).
- `check:api`, `check:workspace`, `check:engine`, `check:identity`, `check:backup`: all exit 0, PASS.
  - `check:api` first failed with EADDRINUSE because my isolated test server was holding port 4319. After
    I stopped it, it passed.
- `check:assistant`: exit 0 (4 PASS).
- `node sample-workspace.browser.test.mjs` (includes the team-fixture and ui-repair browser checks): exit 0.
  It passed at 1440 and 390, both on the live server and with isolated mocks.
- **Onboarding end to end** (scratch Playwright script, isolated server on 4319 with a temporary
  database): 21/21 checks passed, at 390 dark, 1280 light, 390 light and again after the final edits.
  - The script registered an account. Sign-in was rejected until the account was verified with
    `scripts/manage-account.mjs verify-local`.
  - It then created a league; the real invite code appeared and `/api/leagues` listed it with FAAB 200.
  - It also checked the bad-code join error, Escape to close and back navigation.
  - The user's own database was not touched.
- **Visual sweep:** 10 views (landing, onboarding, My Team, Matchup, Players, League, More/account, player
  sheet, filter sheet, assistant) at 390 and 1280 in both themes, 40 captures in all. No horizontal scroll
  anywhere, and no console errors except the signed-out assistant's known `401 /api/leagues`.
- **Keyboard and motion checks:** 12/12 passed.
  - `/` focuses search.
  - The Filters sheet opens with Enter, takes focus, shows the live count, closes with Escape and returns
    focus to the Filters button.
  - Ctrl+K still opens the palette.
  - With reduced motion, the landing animations are `none` and nothing is hidden by the reveal.
- **Contrast audit:** only the white-on-orange "CIN" team badge is left (3.37:1).
- **T3 preview tab:**
  - It is a background tab, so `requestAnimationFrame` paused and snapshots timed out at first. After it
    resumed, I confirmed the Players page and live filter sheet there ("Show 3 players" for TE).
  - Most of the visual verification used headless Chrome through the repo's `playwright-core`.

## What's left
- **CIN team badge contrast:** this is a team brand colour, so I left it.
- **Lighthouse:** I didn't run Lighthouse (it isn't installed), so the "a11y ≥ 95" target is not
  confirmed. The scripted contrast, focus and target checks above stand in for it.
- **Saved-league (signed-in) Players page** (`saved-fantasy.js`): it has its own filter bar and doesn't get
  the sheet or chip row. It only gets the shared token, button and focus styles.
- **Odometer and live glow:** both need real changing scores or a game in progress to be seen. The sample
  feed has none right now. The odometer was checked directly (12.4 → 15.0 rolls 4 digit columns and ends
  as "15.0").
- **Week-8 card/roster difference:** see the section above.
- **No undo for saved-league lineup saves** (unchanged). Win probability is still always "Unavailable"
  because there is no source.

## Screenshots (repo root)
- `playbook-overhaul-landing.png`: landing, 1280, dark.
- `playbook-overhaul-onboarding.png`: setup step 1, 390, dark.
- `playbook-overhaul-myteam-dark.png`: My Team, 390, dark.
- `playbook-overhaul-myteam-light.png`: My Team, 390, light.
- `playbook-overhaul-players-filter.png`: filter sheet, 390, dark.
- `playbook-overhaul-desktop.png`: Players, 1280, light.
