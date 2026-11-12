# Ghost-inspired Playbook presentation

Reference: https://thesapientdirective.com/ghost. Inspected its rendered desktop
and mobile pages and CSS. Adapted the near-black palette, thin large type, white
pill actions, quiet outlined panels, red brand bar, faint background text and
alternating feature layout. Kept Playbook content and existing interactions.

Changed: prototype/dist/app.js (homepage), dist/index.html (stylesheet),
dist/ghost-style.css, src/workspace-motion.ts and generated dist/charts.js /
dist/chart-utilities.css. Added dist/fonts/dm-sans-variable.ttf and its OFL
license. DM Sans is an open font alternative; the reference's proprietary fonts,
logo, text, tracking scripts and implementation were not copied.

The homepage preview calculates its final scores from the existing fictional
Week 7 schedule, shows four actual sample lineup records and opens their player
drawers. It is explicitly a fictional final, not a live result. The interactive
particle football still links to PacmanJD. Existing Bklit charts and Motion
remain, with a staggered hero entrance and reduced-motion handling.

Checks: npm run build, npm run check and npm run check:ui passed. Browser
navigation smoke passed for compact Menu, keyboard Enter/Escape, focus return,
page selection, Search, Assistant, theme and header bounds from 320 to 1440px.
No AI question submitted. Screenshots reviewed across desktop/tablet/phone,
homepage and matchup. Files under .taste-skill/ghost-home-final and
.taste-skill/ghost-matchup; helper scripts are local verification artifacts.

Taste Skill is an inspection aid, not a clean gate: its final homepage scan
reports 11 FAIL categories and 7 WARN categories, including the reference's
intentional faint text, outlined panels and small interface labels. Do not
claim complete compliance or an accessibility audit. Small legacy feature-card
captions and some older font overrides remain. Subjective visual review:
design 7.5, usability 7, creativity 7, content 7.5, overall 7.3/10. Direction:
user-selected Ghost reference, no random draw/seed. No new stock imagery.
No backend/model changes, commit, deployment or publication.

Revert presentation by removing ghost-style.css from index.html and restoring
the previous homePage markup; the styling itself is isolated in one new file.
