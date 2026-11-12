# Matchup and compact navigation fixes

Applied the three actionable findings from the Taste Skill trial within the
existing design. No new direction draw, assets, dependencies or model changes.

## Changes

- `prototype/dist/index.html`: labelled Menu button controlling the existing
  navigation, with `aria-controls` and `aria-expanded`.
- `prototype/dist/app.js`: menu toggle, close on route/render, action selection,
  outside click and Escape; Escape returns focus to Menu.
- `prototype/dist/workspace.css`: compact sticky header at 1200px and below,
  visible Search/Assistant/theme actions, expandable two-column page navigation,
  larger matchup names/context/status/slot labels, and tighter phone score header.
  Existing paired rosters, white portrait borders, Motion and Bklit retained.
- `prototype/check.mjs`: added `setAttribute` to the minimal DOM stub because
  rendering now updates the new navigation control's expanded state.

## Checks actually run

- `npm run check` and `npm run check:ui`: passed.
- Bundled Taste Skill inspector at 1440, 768 and 390px, followed by review of
  all six final fold/full-page screenshots. Saved in
  `.taste-skill/matchup-after/`.
- Browser interaction smoke check in `.taste-skill/verify-navigation.mjs`:
  header action bounds at 320/390/768/1024/1200/1280/1440px, native Enter
  activation, seven visible navigation destinations, Escape/focus restoration,
  navigation to My Team and menu closure, Search dialog, Assistant drawer,
  light theme, no browser exceptions. No AI question or provider generation.
- Viewed additional mobile menu-open and light-theme screenshots.

## Result and limits

Desktop text blocks below 11px decreased from 117 to 33 in the inspector;
tiny tracked uppercase labels decreased from 30 to 6. These counts include
shared shell, chart and footer content outside the focused matchup changes.
The phone title is now 26px; the header actions fit, and all page destinations
are available through Menu. Supporting player text wraps instead of shrinking.

Subjective round 1 after-fix critique: design 7.0, usability 7.5, creativity 6.0,
content 7.0; weighted overall 7.0/10. No missing-navigation usability cap remains.
Remaining visible issues: some global/chart captions are small, roster rows grow
on phones to retain readable context, and the analysis column ends before the
long roster. These do not require stretching panels or reducing text again.

The generic inspector still reports 4 FAIL categories and 4 WARN categories:
remaining micro-labels/tiny text, decorative theme/assistant symbols, desktop
button effects, uneven roster/sidebar height, monochrome chart data, large score
figures and portrait/crest classification as icon tiles. This is a focused fix,
not a claim that the whole app passes its opinionated house style. No full
authenticated account/league workflow review, commit, publication or deployment.
