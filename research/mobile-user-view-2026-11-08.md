# Mobile user view pass - 2026-11-08

## Current structure
No separate dev/user mode exists. The "dev" view is the full desktop workspace (taskbar, Admin, Projections, sample vs saved workspace). The user view is the same pages (My Team, Matchup, Players, League, Account) presented for phones. This pass adds a presentation layer shared by both.

## Competitor patterns (public pages, signed out, 390px)
- Sleeper: hamburger + wordmark top bar, horizontal sport/section chips, dark game-score cards with logo, team, record, kickoff and network. Dense, card-based.
- ESPN Fantasy: red top bar with Scores, secondary Fantasy Football bar with More menu, large editorial hero plus news cards. Signed-in league screens (matchup, roster rows, player card) were not visible; see existing ESPN deep audit.
- Yahoo: page timed out in the preview browser; rely on the existing yahoo-deep-audit-2026-10-29.
- Common mobile patterns from these plus prior audits: bottom tab bar, matchup card, roster rows with slot/position chip, player, opponent and points, player card as a sheet.

## What was missing
No bottom tab bar (phone header used two rows plus a Menu drop-down), oversized slot pickers (82px pills, 59px tall), shortcuts wrapping as plain text, player card as a centered modal.

## Built
`prototype/dist/mobile-shell.js` and `mobile-shell.css` (loaded from `index.html`):
- Bottom tab bar (Matchup, My Team, Players, League, More) on <=900px, hidden on the landing page and desktop; current-route state with aria-current.
- Single-row sticky header on phones (brand, league switcher, Assistant, theme).
- Compact roster rows with 44px position chips, tighter portrait/points, scrollable chip strip for shortcuts.
- Player card becomes a bottom sheet with grab handle; centered 720px column on tablets.
- Uses existing theme tokens, so light/dark both apply. No data, labels or model logic were touched; missing values still render as dashes/Unavailable.

## Files changed
- prototype/dist/mobile-shell.js (new), prototype/dist/mobile-shell.css (new), prototype/dist/index.html
- playbook-mobile-user-view.png, playbook-desktop-user-view.png

## Checks
- `npm run check`: passed.
- `npm run check:ui`: passed (ui-render, saved-fantasy, logo-reveal).
- Manual browser check at 390px and 1280px on the sample My Team page.

## Remaining gaps
- Matchup, Players, League and light-mode phone pages and the player sheet were not visually reviewed.
- Search button hidden on phones (Players tab covers search); league switcher text is truncated.
- No Q/O/IR badges, trending/waiver cards or start/sit view: no live injury/trend feed is wired.
- Yahoo and signed-in ESPN/Sleeper screens not inspected live. Static server may cache CSS; hard reload after changes.

## Follow-up
See [opero-reskin-2026-11-08.md](opero-reskin-2026-11-08.md) for the Opero reskin, UI kit addendums, fixes and checks that build on this pass.
