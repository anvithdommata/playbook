# Fantasy workspace formatting refresh

Used the sanitized ESPN, Yahoo and Flock evidence HTMLs from the competitor
audit, plus the user's paired-roster matchup image. The evidence HTMLs are
semantic reconstructions, not pixel-accurate copies of authenticated pages.

Implemented in Playbook's existing monochrome light/dark theme:

- Matchup: mirrored player rows around a central position column, portraits,
  score summary, separate actual/projected controls, bench disclosure, week
  navigation and selectable league results. Missing rosters stay unavailable.
  No predictive win percentages were added.
- My Team: compact lineup rows with opponent/time context, position, points and
  actions; locked historical lineup and excluded bench points remain explicit.
- Standings: rank/team identity, W-L, PF/PA, recent form and FAAB; an actual
  vendored Bklit line chart shows the fictional weekly score history.
- Players: removed the oversized decorative hero so research controls and
  existing filters/comparisons appear sooner.
- Saved account leagues: section jump controls, grouped lineup selectors,
  clearer expandable draft/season/waiver/commissioner surfaces and loaded catalog
  count. Section jumps do not change application routes.
- White portrait outlines; Motion package provides restrained row/panel entrances
  and respects reduced motion. Bklit legends/tooltips/tables accept the real
  series labels rather than calling final scores model projections.

Files: dist/app.js, dist/matchup-view.js, dist/workspace.css, dist/index.html,
dist/league-workspace.js, src/charts.tsx, src/workspace-motion.ts; generated
dist/charts.js and chart-utilities.css. check.mjs covers all sample leagues/weeks
and matchup selections, missing values and escaped names.

Checked: npm run build, npm run check, npm run check:ui, changed JS syntax,
HTTP 200 from the local server. Browser layout has not been visually verified.
Sample screens remain distinct from persisted account leagues. No live stats,
model changes, training, deployment, commit or publication occurred.
