# Playbook overhaul: browser test plan

This is a manual click-through test plan for the `overhaul/review-loop` build. It is run by two Codex
`gpt-6.3-astra` (medium) testers that drive the T3 in-app browser (`preview_*` tools). The coordinator
compiles their findings and routes each one to the frontend or backend pipeline thread.

## Ground rules (both testers)

- **Test target is a frozen snapshot**, not the live worktree. Do not edit any app code, tests, docs or
  data. Write only inside your own agent folder (below).
- **Browser:** T3 preview tools only (`preview_status`, `preview_open`, `preview_navigate`,
  `preview_snapshot`, `preview_act`, `preview_resize`, `preview_set_appearance`, `preview_evaluate`,
  `preview_wait_for`, `preview_dialog`). Use snapshot locators, not coordinates. Open your own tab
  and never touch another tab. Close your tab when finished.
- **Confirmations are in-app `<dialog>` elements** (round 2), not native browser dialogs: message report,
  season archive, stat activate, playoff advance, drop player, delete message, accept trade. Drive them
  with snapshot locators. If any native `prompt`/`confirm`/`alert` still appears, handle it with
  `preview_dialog` and log it as an fe-interaction issue.
- **Never** use the main checkout, its `data/` or `.env.local`. Never change the user's real accounts.
- **Assistant prompts cost the user's real subscriptions** through the local CLIs. Tester B may send at
  most **one** short prompt in total. Tester A sends none.
- Viewports: desktop **1280×800**, phone **390×844**. Also check the header at **1024, 1440 and
  1920** wide with motion on, using real pointer presses: no overlap, no size change on press, no lost click. Themes: light and dark (account menu).
  Motion: on and off (account menu), plus reduced motion where you can emulate it.
- After every route and every major action, capture: console errors and warnings, failed or 4xx/5xx
  network requests, horizontal overflow, clipped or overlapping text, controls with no accessible
  name, phone tap targets under 40px, and focus loss after re-render.
- **Honesty rules to verify:** missing values show "Not supplied", "—" or "unavailable", never an
  invented 0. Sample, fictional, host and Playbook sources are labelled distinctly. Numbers animate
  only when a real value changes, never counting up from 0 on first load.
- Save evidence screenshots as PNG files in your agent folder, named `<id>-<route>-<viewport>-<theme>.png`.

## Environment

| | Tester A: sample workspace and core UI | Tester B: saved leagues, account, admin, assistant, API |
|---|---|---|
| URL | `http://localhost:4210` | `http://127.0.0.1:4211` |
| Browser profile | default | **incognito** (keeps cookies and storage apart from A) |
| Database | `qa/run-a/data/qa-a.sqlite` (scratch) | `qa/run-b/data/qa-b.sqlite` (scratch) |
| Agent folder | `qa/agent-a3/` (round 3) | `qa/agent-b3/` (round 3) |

`qa/` = `C:\Users\anvit\AppData\Local\Temp\claude\91b1094d16e12b98\26c28261-b098-4055-98c7-31b956e46c0f\scratchpad\qa`.
The coordinator runs both servers from `qa/snapshot` (2-hour limit). If a server stops answering, report
it; do not restart it. Local dev preview auth is on: you are automatically signed in as
`user@local.playbook` (USER). The header account menu and `#account` have an **Admin view / User view**
switch (it calls `POST /api/auth/dev-switch` with `{"role":"ADMIN"|"USER"}`). Test the button itself;
use `fetch` only for the API contract checks.

## Tester A: sample workspace and core UI

Switch to the sample workspace first: league dropdown → Workspace → **Sample demo**.
Run every section at 1280 light, 1280 dark, 390 light and 390 dark. Do motion-off once per route at 1280.

1. **Shell and header**
   - The brand link goes home.
   - League dropdown: open and close it; it shows the **12-Team PPR** sample (your team "Your Team" vs the fictional "Fourth & Forever"). Check that the week select changes the content, including "Week not stated (screenshot)".
   - Every nav pill, plus the League submenu, navigates correctly. Exactly one `aria-current="page"`. The active pill slides between choices.
   - Search: the button and Ctrl+K open it; type, use arrow keys and Enter, close with Esc and by clicking outside.
   - Assistant split pill: the main part opens the drawer; the caret goes to `#account`. In the drawer, open and close only; send no prompt.
   - The Motion and Theme toggles (account menu) persist across a reload.
   - Account menu: it opens and shows the preview account and role. Use the Admin view / User view switch both ways: the Admin link and `#admin` appear and disappear without a full reload, and login/register/password/MFA/sign-out are hidden.
   - Skip link: the first Tab shows it, and Enter moves focus to `#content`.
2. **Phone shell (390)**
   - The bottom tab bar has Matchup, My team, Players, League and More.
   - The header does not overflow and shows one logo.
   - Each tab navigates, and the active state is correct.
3. **Home (`#home`)**
   - Hero headline rotator, scroll-scrubbed hero, logo reveal.
   - The CTAs "Set up your league", "Open the sample" and "Explore projection sources" all work.
   - The phone-preview iframe renders, and the feature list and features section render.
4. **Overview (`#overview`)**
   - The activity marquee pauses when off-screen or in a hidden tab.
   - Every card link works, and empty states are honest.
5. **My team (`#team`)**
   - League chat, View matchup, Refresh scores and the ⋯ menu (every item).
   - The 4-up "This week" strip: Lineup, Injury, Kickoff, Scoring.
   - The roster is the user's screenshot: 9 starters QB Jordan Love, RB Bijan Robinson (Q), RB Sean Tucker, WR Christian Watson, WR Malik Nabers, TE Brock Bowers, FLEX Carnell Tate (Q), D/ST Chiefs, K Will Reichard. Total 124.2 pts (8 of 9 played), host proj 132.03. Values are labelled "From your screenshot" / "Host proj. (screenshot)"; the bench is empty and says "Not supplied"; Chiefs D/ST shows "Not played", not 0.
   - Lineup: swap starters between eligible slots (bench is empty). The FLIP/magnet animation plays, totals update only from real values, and invalid swaps are refused with a clear message.
   - The lineup check flags the two questionable starters and any empty slots.
   - Player rows open the player card, including research, compare and watchlist.
6. **Matchup (`#matchup`)**
   - Banner and team badges ("Your Team" vs "Fourth & Forever"); team accent edges are visible in dark mode. The opponent side is labelled fictional and shows "Not supplied" for points; D/ST and K rows have D/ST and K tags.
   - Edit lineup, Refresh scores, the ⋯ menu.
   - Starter rows on both sides. Slim position tags in the centre column. "Not supplied" uses the small muted style.
   - Banner drift/beam pauses off-screen.
7. **Players (`#players`)**
   - Search, including the `/` shortcut.
   - Position filters (All, QB, RB, WR, TE, FLEX). The active pill slides.
   - Show/from/sorted-by selects; Available only and Watchlist toggles; the filter (sliders) button.
   - Sort every column header both ways; rows reorder with FLIP.
   - Star (watch) and the compare checkbox. Compare two players, open the compare view, then close it.
   - Open a player card from a row.
   - Record the trending panel state (a 503 from `/api/trending` is known; check that it shows the unavailable notice and that Retry works).
8. **Projections / lab (`#lab`)**
   - Every control, chart reveal/sweep, hover-dim, tooltips, the date ticker.
   - Source labels distinguish Playbook model, Sleeper sample and host.
9. **Standings (`#standings`)**
   - Table tools, sorting and pagination (Prev/Next).
   - The table does not overflow at 390, and the honest copy about the sample season shows.
10. **Transactions (`#transactions`)**
    - The transaction type filter and every action button. Use `preview_dialog` for confirmations.
11. **Leagues (`#leagues`) and Draft (`#draft`) in sample mode**
    - Practice draft: pick, Queue, Draft board, Pause, Undo, Search players, Reset.
12. **Motion audit**
    - Route-enter stagger, cursor spotlight on cards and rows, click ripple, hover lift and press scale.
    - Number roll plus green/red flash only on change.
    - Shimmer text instead of grey skeleton bars.
    - With motion off, and with reduced motion: no transforms animate, and the content is still complete.

## Tester B: saved leagues, account, admin, assistant, API

Stay in **Saved leagues** mode unless a step says otherwise. Run at 1280 light and 390 dark, with spot
checks at 1280 dark and 390 light.

1. **Dev preview auth**
   - `/api/auth/me` returns `devPreviewAuth:true` as USER.
   - Switch to ADMIN with the account menu's **Admin view** button (no reload). The admin link and `#admin` appear. Switch back with **User view**, and they disappear. Repeat once from the `#account` page switch.
   - A bad role returns 400 `{error,code}`. `GET` on dev-switch returns 405 with `Allow: POST`.
2. **Account (`#account`)**
   - Every section renders.
   - Email-delivery messaging is honest (delivery is not connected here).
   - Logout and logout-all: record what happens under dev preview (expected: a new auto-session).
   - MFA status renders without errors.
3. **Your AI model (Account) and the Assistant drawer switcher**
   - Local CLI cards: Claude Code, Codex CLI and Antigravity (AGY) with its "Sign in: agy login" hint. Re-check CLIs.
   - Change provider, model and effort in the drawer. Check that the change shows in Account without a reload, and the reverse.
   - Rapid toggling must not leave stale state.
   - The disconnected bring-your-own-model option and any unconfigured option (e.g. LangChain backup with no key, a CLI that is not installed or signed in) show as disabled with a reason. Forcing a select via `fetch('/api/assistant/providers/select',...)` for one returns 409 `PROVIDER_UNAVAILABLE` and leaves the saved choice unchanged.
   - The OpenRouter connect button: confirm it starts the flow, then cancel. Do not complete it.
   - Send **exactly one** short prompt ("who should I start at flex? one sentence"), using the cheapest model and effort available. Record the latency, the response attribution line, and Confirm-gated actions. Do not confirm any action.
4. **Leagues (`#leagues`)**
   - Create a league with each format option, including 12 teams with K and DEF on. Exercise every field's validation (empty, too long, out-of-range team count).
   - Join with valid and invalid codes.
   - League limits show (`limits.maxTeams`, `rosterSize`).
5. **Saved-league routes**, after creating a league and selecting it in the dropdown. Use the league dropdown's saved-league select and week select. Then cover each route:
   - Overview, My team: lineup save, including locked-slot conflicts.
   - Matchup: the `.duel-board`.
   - Players: claim/waiver with a FAAB bid, then drop (dialog).
   - Transactions: propose a trade, then accept or reject it (dialog).
   - Messages/chat: post, delete (dialog), report (prompt dialog).
   - Standings.
   - Draft: live draft picks, the two-column board.
   - Commissioner actions: season archive, stat activate, playoff advance (dialogs).
6. **Admin (`#admin`, as ADMIN)**
   - Overview, live status, model readiness and prediction inputs.
   - The model-config form: validation only; do not change defaults unless it is clearly scoped to this scratch DB.
   - Simulate.
   - Every panel's error and empty states are honest. A model readiness of 503 `MODEL_READINESS_ARTIFACT_UNAVAILABLE` is possible; record it.
7. **API contract spot checks** (via `preview_evaluate` + `fetch`, same origin)
   - Every error body is `{error, code}`.
   - Unknown `/api/*` returns 404 with the NOT_FOUND code.
   - A wrong method returns 405 with `Allow`.
   - A non-JSON POST returns 415.
   - A bad Origin returns 403.
   - A huge body is rejected cleanly.
   - Rate limiting returns 429 RATE_LIMITED (stop as soon as it triggers).
8. **Resilience**
   - Reload mid-flow, use back/forward across routes, deep-link straight into each route, and open two tabs on the same origin (your own tabs only).
   - Check the offline/failed-fetch UI by evaluating `fetch` overrides. Do not stop the server.

## Round 2 regression checks

Round 1 found these; confirm each is fixed (record "fixed" or "still present" in coverage). Tester A:
A-001 compare shows no `NaN`; A-002 sample claim/trade gives a relevant practice message; A-003 the
compare bar and toasts clear the phone tab bar at 390; A-004 sort order survives a watch toggle; A-005
the Undo toast is visible and clickable; A-006 roster status agrees everywhere; A-007 focus stays put
after re-render; A-008 no portrait 404s. Tester B: B-001 unconfigured providers can't be activated;
B-002 a new league is selected and listed at once; B-003/B-009..B-012 in-app dialogs; B-004 descriptive
`#commish` table headers; B-005 `#leagues` tap targets ≥40px at 390; B-006 two-column draft board at
1280; B-007 League chat jumps to the league messages; B-008 `#admin` shows Live status, Model readiness
and Prediction inputs panels; no 429 during normal browsing.

## Round 3: focused pass

Round 3 is **not** a full repeat. Do these in order: (1) the regression list, (2) the gaps earlier rounds
missed, (3) one quick pass over each of your routes at 1280 and 390 for anything newly broken. Record
each regression item as "fixed" or "still present".

**Tester A regression:** A2-001 sample week choice works or is explained; A2-002 toast and Compare bar do
not overlap at 390; A2-003 totals, coverage and bench labels agree after a practice claim and trade;
A2-004 the Admin/User switch works on `http://localhost`; A2-005 standings records show "Not supplied";
A2-006 the My team ⋯ menu is fully on-screen and clickable at 390; A2-007 the Columns menu is clickable on
`#standings` and `#lab`; A2-008 focus stays on the control after a position filter and Refresh scores;
A2-009 a refused swap shows a visible message.
**Tester A gaps:** outside-click dismissal of the search and menus; hero rotator; `#lab` charts, tooltips
and source labels (say so if the sample has none); phone sort controls on `#players`; trending Retry.

**Tester B regression:** B2-001 a draft pick selection survives polling for 15 s or more, then drafts the
chosen player; B2-002 the header week select shows the saved week and 18 choices; B2-003 the League chat
heading is visible at 390; B2-004 "Set week lock" reaches the lock form; B2-005 a 5 MB POST returns 413
`PAYLOAD_TOO_LARGE` promptly; B2-006 no stray "?" in commissioner record lines; B2-007 the drawer lists
bring-your-own-model as disabled with a reason.
**Tester B gaps:** Claude's top model reads **Opus 5.6** in both Account and the drawer, and no "Opus 5.5"
appears (send no prompt this round); playoff advance and its in-app dialog if a small league can reach it;
in saved mode, whether the league dropdown wrongly ticks a sample matchup as the current one.

## Issue format (both testers)

Return every issue as a structured record:

- `id`: `A-001` or `B-001`
- `severity`: `blocker` (broken flow or data loss), `major` (wrong output or unusable control), `minor`
  (visual or copy defect with a workaround), or `nit`
- `category`: one of
  - `fe-layout`, `fe-interaction`, `fe-a11y`, `fe-motion`, `fe-copy-honesty`, `fe-console`
  - `be-api`, `be-contract`, `be-data`, `be-auth`
  - `model-handoff` (forecast values or provenance that only NFL Predictions can fix)
  - `docs`
- `route`, `viewport`, `theme`, `motion`
- `steps` (numbered), `expected`, `actual`
- `evidence`: screenshot paths, console lines, and the failing request (method, URL, status, body excerpt)
- `suspectedFiles`: optional; your best guess, read-only
- `reasoning`: why it is a bug and how sure you are; mark `unsure` when it could be intended

Also return `coverage`: each numbered section with `tested`, `partial` (and why), or `skipped` (and why).

## Routing (coordinator)

- `fe-*` → [Overhaul · Frontend pipeline](t3-thread://v2/c3d4eb34-9fe5-4cb4-ad27-af3fd4000b04/mcp:launch:bf0cb36e17c12bb8d958a0bdcfa72217eea50c6308eae2e237de7b4a5a6a843d)
- `be-*` → [Overhaul · Backend pipeline](t3-thread://v2/c3d4eb34-9fe5-4cb4-ad27-af3fd4000b04/mcp:launch:874a4ed88fe24988000e3550ec953566181f374960e2da912de2f92bf81b8c01)
- `be-contract` issues that need a UI change go to both threads, with the coordinator locking the contract first.
- `model-handoff` → a written handoff for the NFL Predictions session; no change in this repo.
- `docs` → coordinator.
- Issues are de-duplicated across A and B, and ordered by severity, in `qa/issues.md`.
