# Screenshot layout restoration and live sample connection

Open `http://127.0.0.1:4173/?demo=live#matchup` for the signed-out Panthers/Packers live reference workspace. The explicit demo URL does not require an account or alter saved leagues. Defaults to Week 8; selected historical weeks never receive current-week stats.

## Changes

- Replaced the practice select-wall and text matchup with screenshot-based roster rows, white-outline player portraits, position controls, actual/projection columns, save/swap actions, team logos, mirrored matchup rows with centered positions and collapsible bench comparisons.
- Connected sample rendering to cached public NFL schedule and Sleeper PPR references. Exact catalog/provider identities, team, position, season and week must agree. Missing values remain dashes; partial team subtotals include coverage. Stale/error states remain visible. These are provider references, not Playbook model outputs or verified saved-league scoring.
- Refresh every 60 seconds during live games, no overlapping requests, hidden-tab pause/resume and protection for open editors/dialogs; manual refresh available. Dedicated Yahoo recurring automation is still separate and is not claimed running.
- Added rate-limited read-only `/api/football/public`, restricted to public schedule/stat/projection fields and CAR/GB identity metadata. Account, league and admin routes retain authorization. No private league data is published.
- Set appropriate current-game sample starters and updated fixture version. Sample rosters stay NFL-team-specific; historical sample scores remain unavailable. Real league ownership, lineups and locks were not changed.
- Cached 55 available CAR/GB portraits locally with public source metadata, avoiding remote image failures. One reserve portrait was unavailable and retains initials. CDN responses labeled JPEG sometimes contain PNG bytes; downloaded content is signature-validated and preserved without modification.

Main files: `dist/sample-layout.js`, `sample-workspace.js/css`, `sample-controller.js`, `sample-live.js`, `sample-team-fixture.js`, `app.js`, `backend/api.mjs`, `scripts/cache-team-portraits.mjs`, local portrait assets and test files.

## Actual verification

Read original roster/matchup screenshot references and visually inspected generated desktop/mobile views. Real-feed Playwright at 1440 and 390 px verified direct live URL, current NFL game, seven mirrored starter rows/fourteen players, player card pointer close, roster swap/reload persistence, no horizontal page overflow and no page exceptions. Repeated captures showed changing source scores/clock during CAR–GB. Images in `research/restored-live-captures/` are dated observations, not final game results.

Passed app check, complete UI checks, generic sample workspace unit checks, team fixture unit/browser checks, saved UI interaction checks, live reference helper tests and public feed authorization regression test. Isolated saved tests do not establish a production multi-user/live scoring service.

## Remaining boundaries

Usable local live reference viewing and browser-local lineup planning are connected. Current Playbook inference, exact native league scoring equivalence, a continuously authenticated Yahoo collector, cloud deployment and laptop-independent availability are not completed. Source corrections/latency remain provider-dependent. No model training/promotion, commit, deployment or real-user league mutations occurred.

## Live estimate follow-up
Team and Matchup live projections now use actual + frozen baseline times regulation fraction remaining, derived from quarter/clock, with halftime=50%, final/OT=actual only. Baselines persist per season/week/game/player in browser storage across reloads. This game's first baseline was captured midgame; the source note explicitly says no pregame snapshot exists. Pregame captures are identified separately. Unknown actuals or invalid clocks remain missing. Team projected subtotals show coverage. Formula/baseline tests, existing live helper/UI checks, and real-feed desktop/mobile journeys passed; final mobile matchup capture visually inspected.
