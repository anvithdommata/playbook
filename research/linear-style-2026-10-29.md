# Linear-inspired Playbook and Tailwind

Studied https://linear.app/ through web fetch and rendered desktop/mobile
screenshots. Applied its left-aligned medium-weight headline, Inter typography,
graphite surfaces, compact controls and app-preview sidebar to Playbook.
No Linear logo, marketing claims, client logos or proprietary assets copied.

Changed: prototype/dist/app.js (homepage copy and preview sidebar),
dist/index.html (stylesheet), src/linear-style.css (editable source),
dist/linear-style.css (compiled output), scripts/build-charts.mjs (Tailwind
application stylesheet build), dist/fonts/inter-variable.ttf and Inter-OFL.txt.
The previous Ghost stylesheet remains the shared base; Linear overrides it.
Previous homepage markup is saved locally in .taste-skill/ghost-home-markup.txt.

Tailwind v4.3.3 was already installed. The new stylesheet uses official
@reference and @apply for grids, flex layouts, responsive sidebar, spacing,
controls and overflow. npm run build now compiles both chart utilities and the
Linear application stylesheet. No CDN runtime or global Preflight reset added.
No framework migration or new npm dependency. Motion and Bklit retained.

Checks: npm run build, npm run check and npm run check:ui passed. Browser
checks passed for 320-1440px header bounds, Menu Enter/Escape/focus, navigation,
Search, Assistant drawer, light theme, homepage font, no mobile page overflow,
reduced-motion content, player drawer, matchup CTA and transaction filters.
Final captures at 1440, 768 and 390px verified no page overflow and all desktop
navigation labels fitting. No Gemini generation requests or account mutations.
Screenshots and scripts: .taste-skill/linear-home-final and .taste-skill/verify-linear.mjs.

This is an inspired trial, not an exact clone or a clean Taste Skill gate.
Its inspector reports 12 FAIL / 7 WARN categories, largely for preserved
outlines, small product labels, legacy indices and the three-line phone title.
Visual review: design 7.5, usability 7.5, creativity 7, content 7.5, overall 7.4/10
(subjective). No random direction/seed: the user selected Linear. Remaining
limitations: legacy feature graphics still have some older font overrides and
small captions; full account workflow/accessibility audit not performed.
No new stock imagery, model changes, deployment, commit or publication.
