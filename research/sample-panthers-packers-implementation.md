# Panthers / Packers sample fixture implementation

Changed files:
- prototype/dist/app.js
- prototype/dist/sample-controller.js
- prototype/dist/sample-season.js
- prototype/dist/sample-workspace.js
- NEW prototype/dist/sample-team-fixture.js
- NEW prototype/sample-team-fixture.test.mjs
- NEW prototype/sample-team-fixture.browser.test.mjs
- NEW research/sample-panthers-packers-implementation.md (this report)

The two legacy selector keys now mean views of one Panthers vs Packers two-team sample: syndicate = Carolina, dynasty = Green Bay. Selector labels are replaced at render time without editing the shared HTML/taskbar files. All QB/RB/WR/TE identities assigned CAR or GB in the imported 2026-10-29T15:31:46.442Z Sleeper catalog belong to that team's roster. This catalog is not proof of active status, depth chart or injury clearance. Seven eligible starters are explicitly selected by catalog ID; the complete opposite roster is counterparty. Opponent starter display follows the other view's saved week plan if present. Every sample score/projection is missing, including Jayden Reed despite the old illustrative research record. Historical incomplete games are excluded symmetrically from standings. No live/provider stats or model values were added.

Storage uses pb-sample-workspace-car-gb-v2 plus car-gb-2026-10-29-v1 fixture version. Old workspace state is intentionally retained under its old key but never loaded into these fixtures. Saved/auth/watch/draft keys are not deleted by sample reset. Claims, trades and draft imports are rejected for team fixtures so they cannot reintroduce mixed-team rosters; standalone practice draft research remains available. Generic engine helpers remain usable for existing tests.

Actual checks:
- node --check prototype/dist/app.js and sample-controller.js and sample-workspace.js: passed.
- node prototype/sample-team-fixture.test.mjs: passed roster purity, slot eligibility, complete opposite roster, missing scores, standings exclusion and acquisition/import boundaries.
- node prototype/sample-workspace.test.mjs: passed both existing suites.
- node prototype/sample-team-fixture.browser.test.mjs: passed real Chromium against existing http://127.0.0.1:4173 at 1440x900 and 390x900. Both team views, reload, seeded old all-star storage, unrelated-key preservation, opponent lineup, overview/matchup/standings/hub/home/team routes, zero page exceptions and zero API writes. No server restarted.
- npm --prefix prototype run check: FAILS existing check.mjs:22 expecting the old Josh Allen all-star lineup to validate for syndicate. Dedicated fixture checks supersede that expectation; check.mjs is outside owned files and was not changed.

UI repair handoff: CSS, taskbar, player-card and saved-fantasy files were untouched. Team labels in the existing selector are rewritten by app.js so retain data-league keys. New fixture uses no metrics: do not replace missing values with demo scores or relabel provider data as Playbook forecasts. Legacy homepage research feature illustrations still show clearly illustrative original-pool examples; the preview roster now uses the selected NFL team and unavailable scores. Acquisition forms still render but their mutations show an explicit team-preservation error; a later UI polish may disable them visually. No screenshot parity or full accessibility audit claimed.

Limitations: browser-local practice, dated directory membership including reserves/older identities, no verified current depth chart, no connected live CAR/GB scoring, no real roster mutations, no model work, commit or deployment. The ignored Yahoo/reference and Sleeper stat captures were not promoted into sample scores because this task adds no verified identity/week/scoring adapter.

Parent integration: updated check.mjs to assert both real team memberships, eligible lineups, missing historical scores, and actual sample renderers instead of old all-star expectations. Added an assistant missing-forecast guard to prevent NaN roster answers. npm run check and team fixture unit/Playwright checks now pass at 1440px and 390px against the running server. UI repair remains a separate running task.
