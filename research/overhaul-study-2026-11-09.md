# Playbook UI overhaul study - 2026-11-09

Research only. No app code was edited, no accounts created, no data-sending forms submitted.
Method: T3 preview browser, one tab reused for all sites, phone (390px) and desktop (1280px),
computed styles read with `preview_evaluate`. Captures in `research/overhaul-study-captures/`
(named `NN-site-view.png`). Context: Playbook is currently the dark "Opero" look
(`research/opero-reskin-2026-11-08.md`): `#0a0a0a` canvas, `#161616` 22px cards, Newsreader Light
headlines, Inter data, white pill buttons.

Caveats: the preview browser reports a screenshot DPR of ~1.5 on some captures, and a few pages
were mid-lazy-load (Notion, Aesop, Framer). Hover on Framer is JS-driven and could only be
measured once (opacity). Numbers below are measured unless marked "known" or "est.".

Access log: all ten reachable. Muji: `muji.com/us`, `/us/en/store` returned "Page Not Found" /
sorry page and `muji.com/jp/en/store` returned a maintenance page (`maintenance_s_20261106`);
retried once, then studied the same brand's `muji.eu` instead. Duolingo: went Get started ->
language pick -> mascot intro screens -> "How did you hear about Duolingo?" and stopped there (before
any account step). Muji.eu showed a newsletter popup and cookie bar; closed with X / Reject, nothing
submitted. Pentagram cookie bar rejected.

---

## 1. Linear (linear.app) - overall UI design

Captures: `01-linear-mobile.png`, `01-linear-desktop.png`

### What to borrow
- Surfaces: page `#08090a`, text `#f7f8f8`, secondary text `#8a8f98`, tertiary/eyebrow `#62666d`,
  in-page app mock frame `#090a0b` with 12px radius. Almost no fill difference between page and
  card: structure is carried by hairlines, not by lightness steps.
- Hairlines: header bottom border `0.667px solid rgba(255,255,255,0.08)`. Use `1px` rgba-white
  at 6-10% opacity everywhere instead of shadows.
- Type: Inter Variable (falls back to SF Pro/system). Hero H1 64px desktop / 38px mobile, weight
  510, letter-spacing -1.408px (-0.022em) / -0.836px, line-height ~1.09. Lede 24px, weight 510,
  -0.288px (-0.012em), color `#8a8f98` (the second sentence of a headline is dimmed, not smaller).
  Body 15px (0.9375rem) / 1.6, -0.011em. Small 14px/1.5, mini 13px, micro 12px, tiny 10px.
  Weights are 300/400/510/590/680 (variable font, "medium" is 510 not 500).
- Eyebrow labels: monospace (Berkeley Mono -> ui-monospace), 12px uppercase, line-height 1.4,
  color `#62666d`, no tracking. Gives a "spec sheet" feel at no cost.
- Radius scale tokens: 4 / 6 / 8 / 12 / 16 / 24 / 32 / pill 9999. Primary CTA is a pill:
  32px high, 13px/510, bg `#e5e5e6`, text `#08090a`.
- Motion tokens: quick 0.1s, regular 0.25s, button transition 0.16s `cubic-bezier(.25,.46,.45,.94)`
  (ease-out-quad) on border/bg/color/shadow/opacity/transform together. Easing library exposed:
  ease-out-quart `(.165,.84,.44,1)`, ease-out-quint `(.23,1,.32,1)`, ease-out-expo `(.19,1,.22,1)`,
  in-out-quart `(.77,0,.175,1)`.
- Nav: fixed, 64.7px tall, `backdrop-filter: blur(20px)`, transparent bg, hairline bottom; mobile
  collapses to logo + "Log in" text + "Sign up" pill + 2-line burger. Desktop shows real product UI in
  the hero (sidebar of 13px/510 items at `#d0d6e0`, icon + label rows ~30px high, tight 12px-radius frame).
- Density in the app mock: rows ~30px, 13px type, icon-left, no row borders, active row = subtle
  filled rounded rect. Wireframe isometric line illustrations in cards (1px strokes, no fills) are a
  strong cheap texture precedent for X's-and-O's diagrams.
- Keyboard hints (known product pattern, not shown signed-out): `C` create, `/` search, `Cmd/Ctrl+K`
  palette, shown as small mono `kbd` chips (~11-12px, 1px hairline, 4px radius).

### Playbook mapping
- Landing: dim-second-sentence headline, mono eyebrow, hairline-framed real product screenshot (we
  already iframe My Team; give it a 12px radius, 1px `rgba(255,255,255,.08)` frame, no shadow).
- My Team dashboard / Matchup: replace card fills with hairline sections; roster rows 13px/510, ~34-40px
  high on mobile (touch minimum 44px: keep 44 on phones), secondary stats `#8a8f98`.
- Players search/filter: desktop `/` focuses search, `Cmd/Ctrl+K` opens player palette; show a `kbd`
  chip inside the search field on pointer:fine devices only.
- Player sheet: hairline dividers between stat groups, mono 12px uppercase section labels ("PROJECTION",
  "SOURCE", "AS OF"). Mono also suits provenance/timestamp strings.
- Bottom nav: blurred (20px) translucent bar with 1px top hairline.
- Buttons: 13-14px/510 label, pill, 0.16s ease-out-quad.

### Do NOT copy
- Berkeley Mono / Linear's wordmark, product copy, indigo `#5e6ad2` as brand accent.
- Ultra-low-contrast tertiary text (`#62666d` on `#08090a` is ~3.4:1: fine for decorative
  eyebrows, not for stats or anything a manager must read). Keep data text >= 4.5:1.
- The long scroll-reveal hero (content sat blank until animation fired in the capture). Keep first
  paint useful.

---

## 2. Notion (notion.com) - dashboard layout

Captures: `02-notion-templates-desktop.png`, `02-notion-dashboard-blocks-mobile.png`

### What to borrow
- Calm light palette: page `#fff`, text `rgba(0,0,0,.95)`, tile fill `#f8f8f7` / `#f6f5f4` (warm gray),
  accent blue `#0075de` for a single CTA (8px radius, 4px 14px padding, 16px/500).
- Block structure: every feature is one big rounded tile (16px radius desktop, ~20-24px phone),
  no border, no shadow, warm gray fill on white, 24-32px internal padding. Inside: small blue
  icon (24px) -> bold 16-18px title -> 16px/1.5 body in near-black -> the embedded UI "window"
  (white, 12-16px radius, faint shadow) bleeding off the tile edge (crop = implies more).
- Hierarchy: H1 64px/700/-2.125px; section H2 42px/700/-1.5px, line-height 48px (1.14); mobile H2
  32px/-0.75px; card title 26px/700/-0.625px/32px; eyebrow 12px/500 with +0.125px tracking and a tiny
  icon; subtitle 16-17px regular. One bold weight (700) + one regular; no mid weights.
- Tile hover: `background-color .15s ease-in-out, border-color .15s ease-in-out` (very quiet).
- Layout grid: content column ~1126px, 24px gutters; hero tile full-width, then 2-up (2/3 + 1/3)
  tiles, then 3-up. Mixed widths create rhythm without changing the style.
- Dashboard idiom: "widgets" (chart tiles, "Today P0 bugs", "Tasks by person") sit side by side as
  independent blocks with a small icon + 12-13px label header; numbers are the largest element.
- Search: single wide field with 8-12px radius, hairline border, faint shadow, placeholder with
  count ("Search 70,000+ templates") - count communicates breadth.
- Top tabs ("Marketplace / Templates / Skills ...") are plain 16px text links, active = bold + icon.

### Playbook mapping
- My Team dashboard: stat tiles as Notion-style widgets: 12px label (icon + name) on top, 32-40px
  number, 12px delta/source below; 2-up on 390px, 4-up on desktop. Roster = one larger tile.
  Already done in `stat-cards.js`; restructure padding to 20/24px and label-first order.
- Matchup: two side-by-side tiles (You / Opp), then a full-width "projection by position" tile.
- Landing feature sections: alternate full-width tile / 2-up tiles, UI crop bleeding off right edge.
- Light theme: use warm gray `#f6f5f4` tiles on `#fff`, not cool gray.
- Empty states: calm tile with icon + one sentence + one button (no illustration needed).

### Do NOT copy
- Notion's blue as Playbook accent, emoji-as-icons in headings, the "Notion AI/agent" marketing tone.
- Heavy 700 weight everywhere: Playbook's serif headline voice would clash. Take only the tile
  structure and crop-bleed device.

---

## 3. Airbnb (airbnb.com) - search and filters

Captures: `03-airbnb-search-mobile.png`, `03-airbnb-filter-sheet-mobile.png`, `03-airbnb-search-desktop.png`

### What to borrow
- Search pill (mobile): centered 223x57 pill, `border-radius 9999px`, 0.667px `#ddd` border,
  shadow `0 6px 20px rgba(0,0,0,.1)`, two lines: 14px/500 main ("Homes in Denver"), 12-13px gray
  secondary ("Any week . Add guests"). Left: 40x40 back arrow. Right: 40x40 round filter-icon button
  (sliders icon, `border-radius 50%`, no border). Tapping the pill reopens search.
- Chip row below: horizontally scrolling, chips 33px high, 12px/400, 8px 12px padding, 0.667px `#ddd`
  border, radius ~24px (full pill), white bg; first chip has a chevron (opens a dropdown); the rest
  are one-tap toggles ("Allows pets", "Free parking"). Row gap ~8px, left gutter 12px, row bleeds off the
  right edge to signal scroll. Desktop adds a "Filters" chip with icon at the start, separated by a thin divider.
- Chip transitions: `box-shadow .2s`, `transform .1s`, `border-color .3s`, `background-color .3s`, all
  `cubic-bezier(.2,0,0,1)` (a strong ease-out). Press = tiny scale/translate via the .1s transform.
- Filter sheet: full-height sheet from bottom, top corners ~24px radius, header "Filters" 16px/600
  centered with X right and a hairline under it; first row is a pill "Search all filters" with
  shadow; sections separated by 1px hairlines with ~32px vertical rhythm; section titles ~22px/500.
  - "Recommended for you": 3 square tiles (~72px) with illustration + label below, tap-to-toggle.
  - "Type of place": a segmented control (Any | Home | Room | Hotel), selected = 2px dark border +
    `#f7f7f7` fill, others divided by 1px hairlines inside one rounded 12px container.
  - "Price range": histogram bars behind a dual-handle slider (bars pink inside range, gray
    outside), Min/Max pill inputs under it. The histogram is the standout idea: you see where supply is.
- Sticky footer: `Clear all` (14px/500 text, grays out when nothing set) left, primary
  "Show 1,000+ places" right: bg `#222`, white text, 12px radius, 40px high, 14px/500, padding 11px 20px.
  The count in the button updates live as filters change. Footer has 12px top padding and a hairline top.
- Mobile list/map: bottom sheet with 4px grab handle over a map, peeking list header "Over 1,000
  homes in Denver"; bottom tab bar of 3 items (Explore/Wishlists/Log in) with icon over 11-12px label,
  active item colored.
- First-visit education is a bottom-sheet modal with one illustration, one sentence, one dark full-width
  "Got it" button (12px radius, 48-52px high).

### Playbook mapping
- Players search/filter: search pill at top (shows "All players . Week 10 . PPR" as the two-line
  secondary text), chip row beneath = position (QB RB WR TE FLEX K DST), status (Healthy, Q/D/O),
  team/bye, "Available only". Right 40px round "filters" button opens the sheet.
- Filter sheet: Position segmented control; "Availability" toggle tiles; "Projected points" histogram
  slider using the model's projection distribution (only supplied values; no fabricated data);
  Sort segmented control. Sticky footer `Reset` + `Show 37 players` live count.
- League setup: "Type of place" segmented pattern fits scoring format (Standard | Half | PPR).
- Bottom nav: keep 4-5 items max with icon over 11px label; active item uses accent color.
- Buttons: dark/white 12px-radius full-width primary in sheet footers (Playbook's white pill on dark works
  as the inverse).

### Do NOT copy
- Airbnb red/pink (`#ff385c`), Cereal font, map-as-hero, the AI-search toggle banner.
- Hiding results until "Show" is pressed on desktop: on desktop, update the list live and still show
  the count in the footer button.

---

## 4. Duolingo (duolingo.com) - onboarding

Captures: `04-duolingo-choice-cards-mobile.png`, `04-duolingo-onboarding-mobile.png`
(stopped before the account step; selection/progress states were read from DOM, not all screenshotted)

### What to borrow
- Flow (signed-out): Landing (mascot + one-line promise + 2 buttons) -> "I want to learn..." (course
  choice grid) -> Mascot greeting "Hi there! I'm Duo!" -> "Let's get this party started!" -> "How did
  you hear about Duolingo?" (single-choice list) -> more questions -> account only at the end.
  Rule: account creation comes after value/personalisation, never first.
- One question per screen. Mascot + speech bubble holds the question (bubble: white, 2px `#e5e5e5`
  border, ~16px radius, 14px tail). Large 28-32px/700 heading when there is no mascot.
- Progress bar: `role="progressbar"`, 16px high, fully rounded, track `#e5e5e5`, fill owl-green
  `#58cc02`, with a 3px lighter "shine" highlight stripe near the top of the fill. Starts at 10%
  (aria-valuenow .1) on the first question so it never looks empty; back arrow (gray, ~24px) sits to the left.
- Choice cards: 12px radius (language tiles 16px), `2px solid #e5e5e5` plus a thicker 4px bottom
  border (the "3D" edge), white bg, row height 62px, icon left 32-40px + label 17px/700 `#4b4b4b`.
  Language tiles: 2-up grid, ~116px wide at 390px, flag 60px, 2 lines (name 17px/700, "41.9M learners" 15px
  gray). Selected = blue family (text `#1899d6`, fill `#ddf4ff`, border `#84d8ff` - known values).
- Primary button: full width (min 48px, 50px measured), 12px radius, 15px/700 UPPERCASE, +0.8px
  tracking, white text on `#58cc02` with a 4px darker bottom edge (`#58a700`, known) - on press the edge
  collapses (translateY 4px, border 0). Secondary: white fill, 2px `#e5e5e5` border + 4px bottom,
  blue `#1cb0f6` uppercase label. Disabled "CONTINUE" = gray `#e5e5e5` fill, `#afafaf` label, no 3D edge.
  Footer: pinned bottom, hairline top, 24px side padding, Continue button inside.
- Encouragement micro-copy between questions ("Let's get this party started!"); short, warm,
  imperative; each screen auto-advances only after a tap on Continue (no accidental skip).
- Social proof inline: "41.9M learners" under each option.

### Playbook mapping (onboarding / league setup)
- Wizard: 1) Where is your league? (Sleeper / ESPN / Yahoo / Manual) tiles; 2) Scoring (Standard/Half/PPR)
  segmented; 3) Roster slots (QB RB WR TE FLEX K DST + bench) stepper; 4) Your team; 5) Done / account
  later. One decision per screen, 16px-tall progress bar at top starting at 10%, back arrow left,
  pinned footer with a Continue button that is disabled until a choice is made.
- Encouragement lines, e.g. "Good call - half-PPR it is." Keep copy plain; the mascot can be a simple
  football/whistle glyph or a play-diagram doodle; no cartoon character needed.
- Choice cards: 2px hairline border + a 3-4px darker bottom edge on dark theme = `rgba(255,255,255,.14)`
  border with `rgba(0,0,0,.5)` bottom; selected = accent border + 8% accent fill.
- Button press physics (the 4px edge collapsing) is Duolingo's signature; for Playbook use it only on
  onboarding primary buttons, with a gentler 2px edge, to keep the rest of the app calm.

### Do NOT copy
- Duolingo green, Feather Bold font, the owl/characters/illustrations, uppercase-everything buttons
  app-wide, gamification (streaks/XP).
- Asking "How did you hear about us?" before showing value. Skip marketing questions entirely.
- Fully 3D skeuomorphic buttons on the dashboard: out of character for the Opero look.

---

## 5. Apple (apple.com/iphone-18-pro) - animations

Captures: `05-apple-carousel-desktop.png`, `05-apple-sticky-pill-mobile.png`

### What to borrow
- Page is JS scroll-driven, not CSS `animation-timeline` (0 elements use scroll/view timelines; page
  height 33.9k px desktop / 36.0k px phone; one section ("pro camera") is 4,503px tall with a
  `position: sticky` stage inside).
- Scroll reveal measured mid-transition: heading at opacity 0.43 and `translateY(9.7px)` (so reveals
  move ~10-20px, not 60), settled to opacity 1 / transform none one viewport later. Tie opacity and
  y to scroll progress across ~40% of the viewport height; no stagger gymnastics.
- Standard transitions found (counts across the page): `.32s cubic-bezier(.4,0,.6,1)` color (230
  elements; links), `.344s ease` background-color (120), `.24s ease opacity,transform` (115), `.32s ease
  opacity,transform`, `.22s`, `.18s`, `.2s`. Pattern: 180-340ms, mostly `ease`/material-ish
  `(.4,0,.6,1)`; icon swaps use `cubic-bezier(0,0,.5,1)` 0.3s (ease-out).
- Sticky local nav ("localnav"): floating rounded bar, `rgba(18,18,18,.8)` + `backdrop-filter: blur(20px)`,
  radius 18px, 51.5px high, product name left, `Explore` outline pill + blue `Buy` pill right. On phone
  it floats 12px inside the viewport edges and stays pinned through the whole page. Great model for the
  Playbook "week/league context bar".
- Hero: pure black, one light beam, huge 80-96px "Pro further." (SF Pro Display 600, tight negative
  tracking); sub-heads 48px/52px/600/-0.144px; story heads 25.5px/37.5px/600/-0.374px; eyebrow product
  name 19px/600/+0.228px. Display type sets tracking by size: ~0 at 48px, -0.37px at 25px, positive at 17-19px.
- Media cards: 28-32px radius, carousel with scroll-snap and a pill progress indicator
  (active dot expands into a ~48px bar that fills during autoplay (`aap-animate-progress`, 6150ms
  linear)), pause button in a round dark chip.
- Compare block on phone: stacked stats, "Up to" 13px gray -> big 28-32px/600 number -> 13px gray
  caption. Numbers-first stat format, tight 8px stack.
- Buttons: `Buy` pill (blue `#0071e3`, 12-17px, radius 120px, padding 6px 10px small / 8px 16px normal).

### Playbook mapping
- Landing: sticky floating context pill (logo + "Sign in" + "Start") with 20px blur; hero phone
  reveal that rises 16px and fades in over ~600ms; one pinned "story" section with 3 steps that swap
  while the phone mock stays sticky (Pick league -> See projections -> Set lineup).
- My Team: stat count-up already exists; add scroll-progress reveal only for below-fold tiles
  (opacity 0 -> 1, y 12px -> 0, 320ms ease-out, once).
- Player sheet / bottom sheet: open/close 320ms `cubic-bezier(.4,0,.6,1)`; backdrop 240ms ease.
- Highlight carousels (news, waiver targets): scroll-snap + progress pill indicator.

### Do NOT copy
- Multi-thousand-pixel pinned sequences or video scrubbing in the app itself (jank, accessibility).
  Landing only, and respect `prefers-reduced-motion` (render final state).
- Apple's SF fonts and the black "beam" hero.
- Autoplaying carousels in app screens (confusing with data).

---

## 6. Framer (framer.com) - micro-interactions

Captures: `06-framer-desktop.png`

### What to borrow
- Dark hero `#000`, H1 desktop 54px/-2.16px tracking (-0.04em) / line-height 54px (1.0); H2 44px/-1.76px
  /48.4px (1.1); phone H1 36px/-1.44px/36px. GT Walsheim Medium (500). Tracking is a constant -0.04em at
  display sizes; tight 1.0-1.1 line-height.
- Buttons: primary = white fill, black text, 8px radius, 34px high, 12-14px padding, 12px label
  weight 400-500; secondary = `rgba(255,255,255,.1)` fill + white text, same size. Hover (measured with a
  real hover): primary drops to **opacity 0.6**, `will-change: transform` is set (a press scale is applied
  via framer-motion on pointerdown, est. 0.96-0.98 with a fast spring). Hover is a JS tween, not CSS
  (`transition: all`, stylesheet has no button :hover rules), ~200-300ms (est.).
- Product UI shown with blue neon rim glow (animated `conic/linear` border light travelling around the
  card) and soft blue radial bloom behind. Nested UI windows with a 1px hairline and 14-16px radius.
- Section pattern: 3-up icon feature cards ("Start with the agent / Refine on the canvas / Publish
  complete sites instantly") inside one hairline-bordered container (shared borders, no gaps).
- Cookie toast bottom-left, rounded 24px, white; small "Ok" button.
- Text reveal / number reveal: sections load with `opacity:0 -> 1` per element (inline `opacity:1`
  styles found at rest; transitions are scripted). Pattern worth reproducing: split lines, each line
  `translateY(100%) -> 0` inside an `overflow:hidden` mask, 600-800ms, `cubic-bezier(.22,1,.36,1)`,
  60-80ms stagger (est.; Framer default "appear" effect).

### Playbook mapping
- Buttons: hover = opacity .85 (not .6, we need contrast) + translateY(-1px) on desktop only; press =
  `scale(.97)` 80ms then spring back 200ms; keep 44px min touch target.
- Cards: hover/press feedback = border-color brighten (`rgba(255,255,255,.08)` -> `.16`) + 1.01 scale on
  pointer:fine; on touch, press scale .985.
- Numbers: count-up for week points (exists) and win/projection with `tabular-nums`; digit "odometer"
  roll for score updates in Matchup (each digit translateY inside a 1em mask, 400ms ease-out-quart).
- Landing hero headline: line-mask reveal (above), once.
- Neon-border glow: reuse as a single "live" accent on the one card that is currently updating
  (e.g. live game) - conic-gradient border with `@property --angle` animation 3s linear infinite,
  paused under reduced motion.

### Do NOT copy
- Blue neon palette and heavy glow on every card; GT Walsheim; the AI-agent messaging.
- Opacity-.6 hover on text-only controls (hurts legibility).
- Hover-dependent affordances on mobile.

---

## 7. Stripe (stripe.com) - landing page layout

Captures: `07-stripe-hero-desktop.png`, `07-stripe-mobile.png` (mobile capture not visually reviewed in detail;
values read by script)

### What to borrow
- Whole page sits inside a visible 1px hairline frame: outer column with left/right vertical rules and
  horizontal rules between sections (logo row has top and bottom rule). Gives a blueprint/ledger feel at
  zero cost - directly relevant to a blueprint-grid Playbook.
- Hero: left-aligned two-tone headline - first clause `#0a2540`-ish dark navy, continuation in muted gray
  (`#6b7c85`-ish), 48px desktop / 34px mobile, weight **300 (light)**, tracking -0.96px (-0.02em), line-height
  1.15. Section H2 32px/300/-0.64px/35px; card titles 26px/300/29px. Font: sohne-var, weight 300 is the brand.
- Hero background: large soft-edged gradient "ribbon" (orange -> pink -> violet -> periwinkle) clipped by a
  diagonal, behind the nav; nav is transparent over it. Gradients used: `radial-gradient(circle,
  #7f7dfc, #f44bcc 33%, #e5edf5 66%)` and white fade overlays `linear-gradient(transparent, #fff 20%,
  rgba(255,255,255,.8))` for text legibility.
- CTA pair: primary `#533afd`, white text, 4px radius, 14-16px label, padding 11.5px 20px (nav) / 14.5px 24px
  (hero), chevron glyph at end; secondary = white fill, 1px `#d6d9fc` border, purple text, with Google "G".
  Transitions: nav `.24s cubic-bezier(.45,.05,.55,.95)` (in-out sine), hero `.3s cubic-bezier(.25,1,.5,1)`.
  Small 4px radius reads "serious fintech"; Playbook can use 10-12px.
- Live counter above headline ("Global GDP running on Stripe: $1.74T" ticking) - one animated number as
  credibility. Logo strip below hero (6 logos, one row, hairline top/bottom).
- Product UI in page: real-looking checkout/dashboard mocks with 1px borders inside gradient frames; card
  tiles 3-up (with an expand "[ ]" icon button 32px square, `#f6f9fc` fill, top-right) - tiles invite
  open-in-modal.
- Section rhythm (measured section heights desktop): 617, 2156, 438, 560, 963, 3971, 761, 1014, 612, 1532
  px; section tops/bottoms ~96-128px padding, alternating white and very light blue-gray (`#f6f9fc`) bands.

### Playbook mapping
- Landing: left-aligned serif/sans headline in two tones (bright first clause, dim continuation);
  hairline frame column; one blurred gradient field behind the hero phone (use grainy gradient recipe,
  below); a counter ("37 players updated this week" only if truly sourced) or "Week 10" badge; 3-up
  tile row with expand icon opening the player/feature sheet.
- Section rhythm: 96px vertical padding mobile 64px; alternate bg `--bg` and `--bg-raised` bands.
- Matchup / My Team: hairline-framed tables with label rows; gradient only as a single accent behind one hero number.
- Buttons: primary solid accent + chevron, secondary white/outlined.

### Do NOT copy
- Stripe purple/orange ribbon, sohne, the logo wall (we have no customers to show), 4px radii
  (clashes with Opero's soft pills), Google sign-in button in hero.
- Light 300 weight for small data text (needs >= 400 on dark backgrounds at 13-14px).

---

## 8. Pentagram (pentagram.com) - typography

Captures: `08-pentagram-desktop.png`, `08-pentagram-grid-desktop.png`

### What to borrow
- Pairing: wordmark in a high-contrast transitional serif (looks like a Didone/Caslon-type) at ~22px next to
  everything else in one grotesk (Plain, a Suisse/Akzidenz-like face). Nothing else is serif: contrast
  comes from one deliberate swap, not from many fonts.
- Scale (desktop): nav 19px/400; section/story title 52px/400/-1.04px (-0.02em)/54.6px (1.05); phone 36px
  /-0.36px/37.8px (-0.01em, 1.05); caption 13px/400/16.25px (1.25), gray; body 16-19px/400.
  Menu overlay items 32px desktop / 24px phone, tracking -0.01em, line 1.2. Weight is **400 throughout** - hierarchy comes
  from size and color (`#1a1a1a` text, `#888` captions), not boldness. Scale contrast: 13px caption vs 52px title = 4x.
- Grid: 12px gutter, 8px row gap; project tiles flush, ragged-width (e.g. 379px + 769px beside each other
  at 1280) - mixed widths on a shared baseline. Image first, then a 16px title (500) and 13px gray
  description truncated with ellipsis on two lines.
- Hero: a single sentence built as a sentence-with-dropdowns ("We design [Everything] for [Everyone]") on a
  `#ececec` rounded chip, vertically centered in a white viewport. Selecting values filters the work. Interaction
  is the headline.
- Alternating white / `#222` bands; the dark band holds project cards (cards inside a near-black rounded
  container with 8px radius).
- Navigation: just 5 text items in 19px and a search icon, no hover decoration.

### Playbook mapping
- Landing/hero headline: "Playbook for [Standard/PPR] leagues in [Week 10]" sentence-with-selects pattern
  as a quick filter on Players (position + scoring dropdowns inline in a sentence at the top of the page).
- Typography: keep Newsreader (serif) ONLY for page titles and the wordmark; use one sans (Inter) for
  everything else; weights 400/500 only for UI text; tracking -0.02em on 32px+, -0.01em on 20-28px, 0 on <=16px.
- Player names in lists at 16px/500; team/position/status at 13px gray (the caption tier).
- Bottom nav labels 11-12px/500.
- Grid: 4px base, 12px gutters, 8px row gap for dense lists of player cards on desktop (3-4 columns).

### Do NOT copy
- Plain font, the specific "We design for" copy, near-zero-chrome nav with no active states (users need
  to know where they are), image-heavy tiles (we have few images).
- Ellipsis-truncated descriptions where the missing words are data (e.g. injury notes): wrap instead.

---

## 9. Muji (muji.com) - minimalism

Captures: `09-muji-eu-desktop.png`, `09-muji-eu-mobile.png` (mobile capture not visually reviewed in detail).
Note: muji.com (US/JP) returned not-found/maintenance pages; studied `muji.eu`, the same brand store.

### What to borrow
- Restraint: white page `#fff`, text `#3c3c43`, product band bg `#f5f3f2` (warm off-white), one accent
  (deep burgundy `#7d0c2a`-ish) used only for the membership button and the chat bubble. Everything else is
  neutral gray/black. Primary buttons: `#212121` fill, white text, 3.5px radius, 14.4px/uppercase/+0.3px,
  padding 14.4px 20.8px.
- Typography: Helvetica/Arial at 400; headings only 20px/700/+0.25px (section) and 33.3px/700/+0.2px
  (hero) - slightly open tracking, no negative tracking. Body 14.4-16px / 1.5. Prices 16px/700.
  Caption 12.8px. Total of about 7 sizes.
- Product presentation: **square images 270x270 (desktop) / 277x277 (phone)**, zero radius, no shadow,
  8px gap, caption directly under in 14.4px/700 (name only). Horizontal carousel with tiny arrow glyphs at
  the section header's right (gray when disabled). No borders, no badges on images.
- Whitespace: sections have ~40px top padding; header block is 3 rows only (utility strip, logo+icons,
  category row at 16px/400). Category nav is plain text spaced 24-32px, no underline.
- Full-bleed lifestyle photography band between product rows (warm, natural light, desaturated), text
  left-aligned at the bottom-left over a darkened gradient.
- Utility bar: 14px, three items separated by hairline pipes - information, not decoration.

### Playbook mapping
- Players list on light theme: square-ish avatar/headshot slot (no radius or 8px), name 14-16px/600,
  stat in gray beneath; lots of vertical air between rows (>= 12px padding + hairline).
- Reduce competing colors: one accent (the accent used for projections/live), position colors as
  tiny dots not filled chips.
- Landing: restrict to 3 sections (what it is / see a screen / start). Fewer, bigger blocks.
- League setup: radio rows with plain text labels, no illustrations.

### Do NOT copy
- Muji's logo/branding, popups (a "10 EUR off" modal + cookie bar + floating chat + floating coupon badge
  were all stacked on first view: a counter-example), uppercase buttons, burgundy accent.
- Tiny 3.5px radii when the rest of Playbook is soft; use the *spacing and restraint*, not the corners.

---

## 10. Aesop (aesop.com) - art direction

Captures: `10-aesop-mobile.png`, `10-aesop-product-desktop.png`

### What to borrow
- Palette (measured): page `#fffef2` (warm cream), alt surface `#f6f5e8` (most common fill, 193 nodes),
  text `#333333`, secondary `#666666`, primary button `#333333` with cream text `#fffef2`, pale blue-gray
  notice band `#d0d5dd`-ish, hero tint olive-gray `#e8e8da`. Almost never pure white or pure black.
  Overlay hero text is cream on a bottom-up dark gradient (`transparent -> rgba(51,51,51,.8)`).
- Type: Zapf Humanist (headlines, 25px/33px, light feel; a Optima-like flared sans) for editorial
  headlines ("Browse by category", "Gifts for the gathering"); SuisseIntl (Swiss grotesque) for UI at 12-14px
  400/500. Wordmark in a different serif-like custom face. Headlines are sentence case, no tracking; UI
  labels 12px uppercase for utility links only. Product H1 on desktop ~26-32px.
- Photography: macro, tactile, warm-lit, shot against flat color or hand-in-frame; tight crops of
  hands/skin; amber bottles are the only saturated element; backgrounds muted (dusty pink, deep brown,
  teal). Product pages show a cut-out hero shot first, then 4 mood thumbs (150px squares with 1px border) in deep
  blue/teal - one "studio" shot + moody lifestyle shots.
- Layout: square 234px category cards at 390px with 8px gap, label below at 14-18px; carousel with
  segmented underline progress (active 66px dark bar, others 46px pale, last 24px) and chevrons.
- Buttons: rectangular (0 radius), 47px high, `#333` fill, `background-color/color .25s ease-out`;
  outline buttons 1px cream border on photos. Size selector = two 1px-bordered boxes; selected = 2px
  dark border.
- Placeholders while images load: soft bottle silhouettes at the correct size (skeletons with identity).
- Tone: short declarative copy, sensorial vocabulary, no exclamation marks; gift/guide finder ("An end to
  aimless searching").
- Texture: subtle diagonal gradient wash on the cream background (`#fffef2 -> #f6f5e8`) reads as paper.

### Playbook mapping
- Light theme: swap pure white/cool gray for cream `#fffef2` / `#f6f5e8` with `#333`; dark theme keep near-black
  `#0a0a0a` but warm it slightly (`#0c0b09`) if desired. A Playbook "paper" light theme with chalk-green accent
  and line-art diagrams is on-brand.
- Imagery: no stock photos; use illustrated play diagrams (X's and O's, route lines) and contour/field lines
  as the "photography". Muted palette: chalk white, field green `#2f5d3a`-ish at 12% opacity, clay/amber accent.
- Landing hero: cream/olive field texture with a diagram, headline in serif, button = rectangle or soft pill
  in `#333`.
- Skeletons: use football silhouettes / helmet outlines as loading placeholders.
- Segmented underline progress bars for carousels (week selector) and onboarding.
- Copy tone: calm, specific, no hype: "Your lineup, set in a minute."

### Do NOT copy
- Aesop wordmark/typefaces, amber product imagery, "Add to cart"/commerce UI, the stacked cookie + promo
  banners, 12px type for important data (it is fine for captions only).
- Pure cream backgrounds for dense data tables: contrast and scanning suffer; use cream for marketing/landing
  and `#fff`/`#161616` tiles for tables.

---

## Texture recipes (cheap, accessible, light + dark)

All textures are decorative: `aria-hidden`, `pointer-events:none`, no text over them without a scrim,
opacity <= 8-12% behind data, and disabled/static under `prefers-reduced-motion` or
`prefers-reduced-data`. Define colors as tokens so one recipe serves both themes
(`--tex-ink` = `rgba(255,255,255,.07)` dark, `rgba(10,10,10,.06)` light).

### 1. Blueprint grid (CSS only, ~0 bytes of assets)
```css
.tex-grid{
  background-image:
    linear-gradient(var(--tex-ink) 1px, transparent 1px),
    linear-gradient(90deg, var(--tex-ink) 1px, transparent 1px);
  background-size: 24px 24px;           /* minor */
  mask-image: radial-gradient(ellipse at 50% 30%, #000 20%, transparent 75%); /* fade out */
}
.tex-grid::after{ /* major lines every 120px */
  content:""; position:absolute; inset:0; pointer-events:none;
  background-image:
    linear-gradient(var(--tex-ink-strong) 1px, transparent 1px),
    linear-gradient(90deg, var(--tex-ink-strong) 1px, transparent 1px);
  background-size: 120px 120px;
}
```
Use on landing hero and onboarding backgrounds. Add `+` registration marks via a second radial-gradient
layer (`radial-gradient(circle, var(--tex-ink-strong) 1px, transparent 1.5px)` at 120px) at the grid
intersections. Pair with Stripe-style hairline column frames.

### 2. Play-diagram marks (SVG, inline or `<symbol>` sprite)
X = two crossing 1.5px strokes, O = 1.5px circle, route = dashed path with arrowhead
(`stroke-dasharray: 3 5; stroke-linecap:round; marker-end`). Animate a route with
`stroke-dashoffset` from path length to 0 over 900ms `cubic-bezier(.22,1,.36,1)` on scroll-in, once.
Use as hero art, empty states, loading skeleton, section dividers. Stroke = `currentColor` at 40% opacity.

### 3. Contour / topographic lines (static SVG, ~2-4 KB)
Generate once (e.g. marching-squares over simplex noise, 12-18 levels, simplified to cubic paths) and
inline as an SVG with `fill:none; stroke: var(--tex-ink); stroke-width:1; vector-effect:non-scaling-stroke`.
Use as a background-image data URI or `<svg>` absolutely positioned, `opacity:.6`, masked to fade at edges.
Light-weight alternative with no generation: stack 6-8 irregular `border-radius` ellipses
(`border-radius: 52% 48% 55% 45% / 47% 53% 47% 53%`) with 1px borders, scaled 1.0 -> 1.9, slowly rotated;
looks like a topo hill and is pure CSS. Never animate paths with many points (use transform only).

### 4. Grainy gradients (SVG feTurbulence)
```html
<svg width="0" height="0" aria-hidden="true"><filter id="grain">
  <feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="2" stitchTiles="stitch"/>
  <feColorMatrix type="saturate" values="0"/>
  <feComponentTransfer><feFuncA type="table" tableValues="0 .5"/></feComponentTransfer>
</filter></svg>
```
```css
.grain{ position:relative; background: radial-gradient(120% 90% at 20% 0%, var(--g1), var(--g2) 55%, var(--bg)); }
.grain::before{ content:""; position:absolute; inset:0; filter:url(#grain); opacity:.18;
  mix-blend-mode: overlay; pointer-events:none; }   /* light theme: opacity .10, blend multiply */
```
Prefer rasterising once to a 200x200 PNG/WebP (~6-15 KB) tiled as `background-size:200px` - far cheaper than
live filters on large or scrolling elements (feTurbulence repaints; never animate it, never put it on
sticky elements). Gradient colors (dark): field green `#1d3a2a` -> `#0a0a0a`; (light): `#e9ecd9` -> `#fffef2`.

### 5. Halftone dots
Pure CSS: `radial-gradient(circle, var(--tex-ink) 1px, transparent 1.4px) 0 0/8px 8px` then fade density with a
`mask-image: linear-gradient(to bottom, #000, transparent)`. For size-graded dots (true halftone), layer
`conic/radial` masks or use an SVG `<pattern>` with a `feTurbulence` -> `feComponentTransfer` threshold
(`discrete`) filter over a gradient. Use for number-card backgrounds (e.g. behind a big projection) and
image treatment of player headshots (grayscale + halftone overlay at 15% `mix-blend-mode:multiply`).

### 6. Subtle grass / field texture
- Mowing stripes (CSS): `repeating-linear-gradient(90deg, rgba(47,93,58,.10) 0 48px, transparent 48px 96px)`
  over a green-tinted surface; yard lines: 1px lines every 40px with hash marks every 8px using stacked
  linear-gradients; a 50 yard-line number in 12px mono as a ruler along the left edge of the hero.
- Blade grain: a 128px tile of fine vertical noise: feTurbulence with `baseFrequency="0.02 0.8"` (anisotropic: long
  vertical strokes) + green `feColorMatrix`, rasterised once, `opacity:.12`, `mix-blend-mode:soft-light`.
- Use only in 1-2 hero/empty-state spots; never behind tables.

### Performance + accessibility rules for all textures
- Max one raster texture (<= 15 KB) and one SVG filter per view; no filters on scroll containers.
- Contrast: text on textured areas must keep >= 4.5:1 against the *worst* region; add a scrim
  (`linear-gradient(to top, var(--bg), transparent)`) if needed.
- `@media (prefers-reduced-motion: reduce)` freeze any texture animation; `forced-colors: active`
  hide textures. Keep textures out of print and out of the iframe hero phone preview.

---

# Implementation spec

## A. Design tokens

### Type
- Families:
  - Display / editorial (page titles, landing, wordmark): **Newsreader** (keep; OFL, already vendored).
    Alternatives: Source Serif 4, Fraunces (opsz soft) for a warmer look.
  - UI / data: **Inter** (keep; free). Alternatives to proprietary faces cited:
    - Linear's Inter Variable / SF Pro Display -> Inter Tight or Inter with `font-feature-settings:"cv11","ss03"`.
    - Aesop Suisse Intl -> Inter or "Hanken Grotesk"; Aesop Zapf Humanist -> "Marcellus" or "Cormorant Garamond"
      (display only) or Optima-like "Belleza".
    - Pentagram Plain / Stripe Sohne / Apple SF -> Inter, "Geist", or "Instrument Sans".
    - Framer GT Walsheim -> "Plus Jakarta Sans" or "Outfit"; Duolingo Feather -> "Nunito" 700-800.
    - Berkeley Mono (Linear mono eyebrows) -> "JetBrains Mono" or "IBM Plex Mono" at 11-12px.
  - Mono (eyebrows, provenance, timestamps, kbd): JetBrains Mono / IBM Plex Mono, 11-12px, uppercase.
- Scale (mobile / desktop), line-height, tracking:
  | Token | Mobile | Desktop | LH | Tracking | Weight |
  |---|---|---|---|---|---|
  | display | 38px | 64px | 1.05-1.1 | -0.022em | serif 300 / sans 510 |
  | h1 | 32px | 48px | 1.1 | -0.02em | 500 |
  | h2 | 24px | 32px | 1.15 | -0.012em | 500 |
  | h3 | 20px | 24px | 1.25 | -0.01em | 500 |
  | body-lg | 17px | 17px | 1.55 | 0 | 400 |
  | body | 15px | 15px | 1.55 | -0.011em | 400 |
  | small | 13px | 13-14px | 1.45 | -0.01em | 400/510 |
  | caption | 12px | 12px | 1.4 | 0 | 400 |
  | micro | 11px | 11px | 1.3 | +0.02em | 500 |
  | mono-eyebrow | 11-12px | 12px | 1.4 | +0.04em | 400 uppercase |
  | stat-number | 32-40px | 40-56px | 1 | -0.02em | 510, `tabular-nums` |
- Weights: 300 (serif display), 400, 510 (variable "medium"; fallback 500), 600 for primary numbers. Never 700+
  on dark UI text.
- Rules: negative tracking only >= 24px; `font-variant-numeric: tabular-nums` on every stat/projection; text
  max-width 62ch.

### Color (keep Opero base; add warmth + tokens)
- Dark: `--bg #0a0a0a`, `--surface #111214` (hairline sections) and `--surface-2 #161616` (tiles, existing),
  `--line rgba(255,255,255,.08)`, `--line-strong rgba(255,255,255,.16)`, `--text #f7f8f8`,
  `--text-2 #a1a5ad` (>= 4.5:1), `--text-3 #6f747c` (decorative only).
- Light ("paper"): `--bg #fffef2` (landing) / `#fbfaf5` (app), `--surface #f6f5e8`, tiles `#fff`,
  `--line rgba(10,10,10,.08)`, `--text #1f1f1d`, `--text-2 #5f5f5a`.
- Accent: one. Suggest chalk-field green `#4ade80` (dark) / `#1f6b3a` (light) used for primary CTA fill
  alternative, live indicators and selected states. Keep white pill as primary on dark if the green is
  held for state only. Status colors unchanged (Q/D/O badges).
- Selected/active: accent border + `color-mix(in srgb, var(--accent) 10%, transparent)` fill.

### Radius
`--r-xs 4 / --r-sm 8 / --r-md 12 / --r-lg 16 / --r-xl 24 / --r-pill 9999`. Mapping: chips pill; buttons pill
(secondary/sheet-footer buttons 12px); tiles 16px mobile, 22-24px for hero tiles (keep existing 22px for
dashboard tiles); inputs 12px; sheets 24px top corners; floating bars 18-20px; kbd 4px.

### Spacing
4px base: `4, 8, 12, 16, 20, 24, 32, 40, 48, 64, 96`. Page gutter 16px (390px) / 24px (>= 768) / max content
1126px. Tile padding 20px mobile / 24-32px desktop. Section vertical rhythm 64px mobile / 96px desktop. List
rows 44-56px (touch). Grid gutters 12px, row gap 8px for dense cards.

### Motion
- Easings: `--ease-out: cubic-bezier(.22,1,.36,1)` (quint-ish, entrances/reveals), `--ease-out-soft:
  cubic-bezier(.25,.46,.45,.94)` (Linear hover), `--ease-ui: cubic-bezier(.2,0,0,1)` (Airbnb chips),
  `--ease-in-out: cubic-bezier(.4,0,.6,1)` (Apple sheets), `--ease-snap: cubic-bezier(.77,0,.175,1)` (tab
  indicator).
- Durations: press 80-100ms; hover/colour 160ms; chip/toggle 200-250ms; tile hover 150ms ease-in-out;
  sheet open/close 320ms `--ease-in-out` (backdrop 240ms ease); reveal 500-700ms `--ease-out`
  (y 12-16px, opacity .0 -> 1, once, 60-80ms stagger, max 6 items); count-up 800-1000ms ease-out-quart; route-draw 900ms.
- Rules: animate only `transform`/`opacity`; no looping motion except one "live" glow; honour
  `prefers-reduced-motion` (final state, no movement); never block interaction during reveal.
- Press feedback: `transform: scale(.97)` at 80ms on buttons/cards (touch: `.985`).

## B. Component recipes (short)
- **Primary button**: white pill (dark) / `#222` pill (light), 44px high, 15px/510, 0 20px padding, hover opacity .88
  + y -1px (pointer:fine), press scale .97. Onboarding variant: 4px darker bottom edge + collapse on press.
- **Secondary**: transparent + 1px `--line-strong`, same size. **Tertiary**: text + chevron.
- **Chip**: 33-36px high, 13px, pill, 1px `--line`, toggled = text-on-accent-tint + accent border.
- **Search pill**: 56px, two-line (primary 14px/500, secondary 12px gray), 1px line, optional `kbd` hint (desktop).
- **Filter sheet**: 24px top radius, grab handle 4x36, header 16px/600 centered + X, sections with hairlines,
  sticky footer `Reset` + `Show N players` (live), 12px footer padding, backdrop tap closes.
- **Tile**: `--surface-2`, 16-22px radius, no shadow, 1px `--line` optional, 20-24px padding, header = icon + 12px label.
- **Segmented control**: 12px container radius, hairline dividers, selected = 2px border + fill (Airbnb) or sliding
  pill (existing FLIP pill; keep).
- **Progress bar (onboarding)**: 12-16px high, pill, track `--line`, fill accent with 3px lighter top stripe,
  starts at 10%, width animates 400ms `--ease-out`.
- **Floating context bar**: 51px, 18px radius, `rgba(18,18,18,.8)` + blur(20px), 12px inset from edges.
- **Bottom nav**: 64px + safe-area, blur(20px) bg, 1px top line, 4-5 items, icon 24 + 11px label, active = accent.
- **Skeleton**: football/helmet/diagram silhouette outline + shimmer 1.4s linear (reduced motion: static).
- **Kbd chip**: mono 11px, 1px line, 4px radius, 2px 6px padding; desktop only.

## C. Screen-level direction
- **Landing**: hairline-framed column on blueprint grid; grainy field-green gradient behind hero phone; headline
  serif two-tone (bright clause, dim continuation); mono eyebrow; sticky floating pill nav; 3 tile sections
  (Notion/Stripe tiles with crop-bleed); one pinned "how it works" step swap (landing only); one live-state glow.
- **Onboarding / league setup**: Duolingo wizard (1 decision per screen, progress bar, pinned Continue, warm
  one-line encouragement) on blueprint-grid background; choice cards with 2px border + depth edge; account last.
- **My Team**: Notion-style widget tiles (label -> number -> delta/source), hairline roster table with 44px rows,
  mono provenance line ("MODEL v? . AS OF ..." only with real supplied values), count-up numbers.
- **Matchup**: two tiles You/Opp with odometer score digits, projection-by-position strip; contour texture
  only in header band.
- **Players search/filter**: Airbnb search pill + chip row + filter sheet with live count, desktop `/` and
  Cmd/Ctrl+K, sentence-style quick filter ("Show [RB] in [PPR] for [Week 10]").
- **Player sheet**: existing bottom sheet; add mono section labels, hairline dividers, halftone only behind the
  hero number; sheet motion 320ms in-out.
- **Bottom nav / buttons**: as recipes above.
- Data integrity (from AGENTS.md): textures, counters and "highlights" must not imply model outputs; render
  "Unavailable" quietly when no value exists; keep source labels.

## D. Prioritized build list for the implementer
P0 - foundations (1-2 days; unlocks everything)
1. Token pass in `prototype/dist/opero.css`: type scale, `--line` hairlines, radius/spacing scales, easing and
   duration tokens, accent token, warm "paper" light theme variables. No visual regressions on data.
2. Button system: press/hover rules, 44px targets, onboarding 3D-edge variant, reduced-motion guard.
3. Hairline-section/tile primitives (`.tile`, `.tile-head`, `.hairline-list`) and apply to My Team + Matchup.

P1 - interaction wins (2-3 days)
4. Players search: search pill + chip row + filter sheet with sticky "Show N players" footer (reuse
   `ui-kit.js` bottom sheet), segmented controls, live count; `/` and Cmd/Ctrl+K on desktop.
5. Onboarding / league-setup wizard: one question per screen, progress bar (starts 10%), pinned Continue,
   choice cards, back arrow, encouragement lines.
6. Bottom nav + floating context bar with 20px blur; active-state accent.
7. Scroll reveal utility (IntersectionObserver, once, 12-16px, 500-600ms, max 6 items; honour reduced motion).

P2 - art direction (2-3 days)
8. Landing re-layout: hairline frame, two-tone headline, mono eyebrow, tile sections, sticky pill nav, grainy
   gradient + blueprint grid hero background, play-diagram route-draw SVG.
9. Textures: grid, grain PNG (rasterised once), contour SVG, halftone number backdrop, field stripes (hero/empty
   states only). Add `--tex-*` tokens for both themes.
10. Odometer score digits, one live-state glow border, skeletons with silhouettes.

P3 - polish
11. Mono provenance labels across cards; kbd hints; sentence-style filter header on Players.
12. Pentagram-style type audit: remove weights > 600, enforce tracking by size, caption tier 12-13px gray,
    wrap (not ellipsize) data text.
13. Accessibility pass: contrast (text-3 never carries data), focus rings (2px accent, 2px offset), reduced
    motion/data/forced colors, texture scrims, touch targets.

Acceptance checks for each item: 390px and 1280px captures in both themes; no horizontal scroll; Lighthouse a11y
>= 95; contrast >= 4.5:1 for data text; reduced-motion renders final states; no new network assets > 15 KB each;
existing unit tests (`stat-cards.test.mjs`) pass; model-facing fields and source labels unchanged.
