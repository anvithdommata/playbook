# NFL fantasy product competitive study

Research date: October 25, 2026 (America/Phoenix). Scope: United States, NFL fantasy, desktop web and iPhone. This is research and planning; no application has been built.

## Decision in one paragraph

Start with a website that connects existing leagues and turns your NFL model into useful weekly decisions. Full league hosting remains the longer-term direction, as you confirmed. The immediate competitive set includes FantasyPros and specialist analytics tools alongside Sleeper, Yahoo, and ESPN. A promising position is **a clear, league-aware workspace that shows what your model thinks, what changed, why it matters to this roster, and what action is available**. Its advantage must be demonstrated through model evaluation and user testing; the research does not establish that your model is better.

## How to interpret the evidence

- **Confirmed:** a capability described in current official documentation or a publisher-controlled App Store listing. This establishes availability as documented, not quality in practice.
- **Observed:** a layout visible on a public web page or in public iPhone screenshots inspected during this study. Screenshots are promotional examples and can lag the shipped interface.
- **Reported:** user feedback, with its date retained. This is evidence of a complaint, not its prevalence or proof the problem persists.
- **Assessment:** my interpretation of strengths, tradeoffs, and opportunities.
- **Unverified:** private, paid, account-dependent, or insufficiently documented behavior. An unverified capability is not an absent capability.

Public pages, help centers, API documentation, App Store descriptions, and selected community discussions were reviewed. I visually inspected public web surfaces for Sleeper, Yahoo, ESPN, Fleaflicker, Fantrax, FantasyPros, and Dynasty Daddy; iPhone screenshot sets for Sleeper, Yahoo, ESPN, CBS, Fantrax, Fleaflicker, League Tycoon, MFL Mobile, and FantasyPros.

I did not sign into private leagues, install or operate native iPhone apps, buy subscriptions, submit transactions, or time production scoring. Consequently, this is a broad public-source study with detailed planning implications, not an exhaustive hands-on certification of every feature. The account-level validation checklist at the end identifies exactly what still needs testing. Some sites returned rate limits; those claims use indexed official material or are marked provisional.

## 1. Market map

| Segment | Products studied | Why it matters |
|---|---|---|
| Mainstream season-long hosting | Sleeper, Yahoo, ESPN, CBS; NFL Fantasy transition | Weekly management conventions and migration barriers |
| Configurable and dynasty hosting | Fantrax, Fleaflicker, MyFantasyLeague, League Tycoon | Commissioner flexibility, long-term assets, uncommon formats |
| Specialist hosting | Reality Sports Online, Ottoneu, RealTime Fantasy Sports, FFPC | Contracts, auctions, financial context, competitive workflows |
| Model/advice companions | FantasyPros, Dynasty Daddy, KeepTradeCut, FantasyCalc | Closest competition for the initial product |
| Drafting and contest products | Underdog, DraftKings, FanDuel | Focused draft rooms, lineup building, portfolio management |

This covers 20 products/platforms, including NFL Fantasy as a transition case. These are not a market-share ranking. Small new tools and every DFS operator are outside the main comparison.

## 2. Mainstream platforms

### Sleeper

**Position:** social league hosting and dynasty workflows are the most relevant reference points.

**Confirmed features:** customizable football leagues; a draft board with commissioner pause/undo/edit controls; league chat and private/group messaging; multi-team trades; contextual fantasy scoring; flexible playoffs; roster-limit enforcement that can allow a trade or draft to finish before requiring cleanup. Its feature documentation also describes waiver countdowns and activity in league chat. Some of this documentation dates to 2022, so exact current execution needs account-level verification. [Official unique-features guide](https://support.sleeper.com/en/articles/1951583-what-are-sleeper-s-unique-features).

**Web layout observed:** the football landing page presents a desktop draft screenshot with the board across the top and player pool, roster, and chat below. It shows an old-draftboard switch, so we should not assume older screenshots describe the sole current draft interface. The dark navy palette, cyan actions, and position colors support fast scanning. This is a published product example, not a live draft tested here. [Football page](https://sleeper.com/fantasy-football).

**iPhone layout observed:** current listing screenshots emphasize dark surfaces, colorful position-coded draft tiles, compact league tabs, and matchup context. The listing also foregrounds several other sports and money-game products; the screenshot set is not an NFL-only navigation audit. [iPhone listing](https://apps.apple.com/us/app/sleeper-fantasy-sports/id987367543).

**Relative pros:** strong reference for maintaining league context while communicating and making decisions; draft visualization makes positional runs visible.

**Tradeoffs and reported issues:** desktop parity is a recurring request in the community material sampled. A January 2026 discussion requests usable web access to app capabilities, and an August 2026 third-party desktop extension discussion describes related frustrations. These are self-selected reports, not a measured failure rate. [January feedback](https://www.reddit.com/r/SleeperApp/comments/1q5nbzs/sleeper_app_suggestions/), [August desktop discussion](https://www.reddit.com/r/fantasyfootball/comments/1vxxh9c/i_fixed_sleeper_desktop_update/).

**Borrow:** persistent league selection, a draft board with meaningful position colors, relevant activity context. **Improve on:** make desktop a complete research workspace and allow users to keep the product centered on fantasy decisions.

### Yahoo Fantasy

**Position:** an important reference for familiar season-long management and research-oriented desktop use.

**Confirmed features:** public/private leagues, live scores, waiver claims and FAAB, mock drafts, alerts, league communication, and premium assistance. The multi-sport listing describes several baseball-specific conveniences; those should not automatically be counted as NFL features. The optional premium offering includes draft and lineup assistance. [iPhone listing](https://apps.apple.com/us/app/yahoo-fantasy-sports-nfl-mlb/id328415391).

**Web layout observed:** a wide light interface with global Yahoo navigation, a second fantasy navigation row, a large central drafting/joining area, and a right-hand fantasy content column. The logged-out page dedicates substantial space to acquisition and content. Private roster pages were not operated.

**iPhone layout observed:** light roster and draft lists, purple actions, position filters, compact player rows, and bottom navigation. A live-play screenshot mixes matchup context with a vertical activity feed. The clearest pattern to borrow is a stable player list with obvious per-row actions. [Public football site](https://football.fantasysports.yahoo.com/).

**Current change to account for:** Yahoo announced a redesigned responsive web/mobile draft experience in August 2026. Earlier draft critiques may no longer describe the current flow. Direct page retrieval was rate-limited; the indexed official announcement confirms the redesign but was not fully audited here. [Draft announcement](https://sports.yahoo.com/fantasy/article/a-faster-redesigned-draft--welcome-to-the-new-yahoo-fantasy-draft-experience-125520188.html).

**Relative pros:** useful desktop conventions and a broad set of familiar league-management tasks. **Tradeoffs:** global navigation, promotional space, content, and premium tools create competing priorities around the core task. This is a layout assessment, not a claim that roster management is broken.

**Borrow:** sortable research lists, clear scoring context, consistent actions. **Improve on:** retain filters and selected players while switching leagues; make the current model and data age visible near every recommendation.

### ESPN Fantasy

**Position:** mainstream league hosting with a large sports-content ecosystem; also central to the NFL Fantasy migration.

**Confirmed features:** drafting, roster management, live matchups, player research, transactions, standings, chat, and configurable alerts. League Manager leagues support extra rule options including keepers and offline drafts. Avoid interpreting the mobile-help wording as a claim that desktop drafting is unavailable. [App and alerts guide](https://support.espn.com/hc/en-us/articles/47079238819092-ESPN-Fantasy-App-and-Alerts), [league types](https://support.espn.com/hc/en-us/articles/115003927611-League-Types).

**Web layout observed:** the public projections page has global sports navigation, a fantasy navigation row, a filter panel, and broad statistical/player-outlook sections. The inspected viewport included prominent ads above and beside the research area and horizontal overflow in the detailed statistics. This is a concrete opportunity for a more efficient research layout, not a universal accessibility finding. [Projections page](https://fantasy.espn.com/football/players/projections).

**iPhone layout observed:** team screens use a league/team header and the labeled tabs Roster, Matchup, Players, and League. The matchup gives the two scores strong hierarchy, then compares position rows. Current screenshots also expose Quick Lineup and player-stat display controls. The broader home screen mixes fantasy teams with other games and content. [iPhone listing](https://apps.apple.com/us/app/espn-fantasy-sports-more/id555376968).

**Relative pros:** understandable weekly-management vocabulary and a strong score-first matchup layout. **Tradeoffs:** research can occupy many sections; global content and advertising use attention and screen space. Deep custom dynasty/contract behavior should be checked individually rather than assumed equivalent to specialist hosts.

**Borrow:** explicit tab names, score hierarchy, simple weekly roster access. **Improve on:** let users compare their own players and alternatives without losing their place or traversing several screens.

### NFL Fantasy: transition case

Do not design an independent NFL.com integration as though its old hosting platform remains a normal new-league destination. NFL's current support category routes users to migration guidance, and its 2026 draft material identifies ESPN as the official fantasy game. The official FAQ describes importing settings, past standings, records, and keeper rosters, with the league manager initiating the move. [Migration FAQ](https://support.nfl.com/hc/en-us/articles/51432184474516-NFL-Fantasy-Football-League-Migration-to-ESPN-Fantasy-Football-Frequently-Asked-Questions), [2026 NFL draft guide](https://fantasy-www.nfl.com/news/fantasy-football-draft-kit-rankings-resources-cheat-sheet-for-2026).

**Lesson:** league history, owner identity, rules, and continuity are product features. A future migration into our own host needs a preview, mismatch report, and preserved source records. Historical NFL mobile layouts remain references, not a current standalone product audited here.

### CBS Sports Fantasy

**Position:** relevant for established leagues, commissioner tools, and expert-content integration.

**Confirmed features:** mobile standard/extended/salary-cap drafts, lineups, trades, standings, power rankings, player profiles, Gametracker, projections, recaps, news, and draft setup. Its current release notes also mention improvements to trade-block discovery. [iPhone listing and release notes](https://apps.apple.com/us/app/cbs-sports-fantasy/id658308834).

**Web:** paid Commissioner and free play are separate offerings, so comparisons must use the appropriate tier. Public product material emphasizes customizable scoring and multi-season franchise management. Private commissioner pages were not inspected. [Commissioner product overview](https://wildcard.soccer.cbssports.com/fantasy/games/football/).

**iPhone layout observed:** the screenshot set shows a position-colored draft grid, a team overview with an optimization action, and a separate stream of real-time scoring plays. Much of the presentation is dark with bright blue brand framing.

**Relative pros:** combines research and league operations, with useful attention to trade discovery and ongoing league identity. **Tradeoffs:** tier differences complicate a feature checklist; established-league flexibility can increase the number of settings users must understand.

**Reported issue:** a September 2024 App Store review describes draft failures. It is a historical risk signal for draft recovery requirements, not evidence of a continuing 2026 outage. The listing also contains much older complaints that should not drive current defect claims.

**Borrow:** integrated player research and trade-block discovery. **Improve on:** show exactly what a suggested action changes and whether it is only advice or a confirmed host transaction.

## 3. Configurable and dynasty platforms

### Fantrax

**Confirmed features:** keeper/dynasty support, custom best ball, trades, watchlists, chat, waiver claims, and commissioner tools. Its published premium tier adds salaries/contracts, advanced drafts and waivers, future-pick tools, custom roster columns, and other advanced configuration. The web page displayed $129.95 per league/season during research; App Store purchase amounts can differ. Treat that as a dated observation, not a purchasing quote. [Tier comparison](https://www.fantrax.com/premium-league-features).

**Web observed:** a persistent left rail and secondary league area frame a broad content panel. The inspected screen was the feature-comparison page, not a private roster or commissioner session.

**iPhone observed:** roster screens offer Standard/Stats/Fantasy Points/Trends views, a player table with multiple stat columns, and persistent bottom navigation for roster/scoring/players/more/chat. Draft results use a dense color-coded grid. [iPhone listing](https://apps.apple.com/us/app/fantrax-fantasy-sports/id1463442455).

**Pros:** a useful reference for unusual league rules and giving experienced users control over displayed statistics. **Cons/assessment:** high flexibility raises onboarding and configuration costs; wide tables need careful adaptation on a phone. A 2023 review reports frustrating future-lineup interactions; the publisher says league settings can explain them. That disagreement reinforces the need to make rule consequences legible, rather than establishing a universal defect.

**Borrow:** saved stat views and configurable columns. **Improve on:** use a simple default and progressively reveal the advanced settings.

### Fleaflicker

**Confirmed features:** year-round leagues, keeper/taxi support, email drafts, multi-team trades including future picks, live scoring, import tools, and configurable leagues. An explicit mobile-draft help page notes phone-interface limitations. [Platform features](https://www.fleaflicker.com/mobile), [mobile draft limitations](https://www.fleaflicker.com/help/can-i-draft-from-my-phone).

**Web observed:** the linked example league has a direct top navigation row, secondary league tabs, a compact league-summary sidebar, year selection, and wide standings tables. The inspected sample was the 2025 season, so it demonstrates information organization rather than 2026 live results. [Public sample league](https://www.fleaflicker.com/nfl/leagues/202?season=2025).

**iPhone observed:** compact matchup comparisons; separate chat/activity; a roster with clear position colors and action shortcuts; a player-news view. Both light and dark themes are documented. [iPhone listing](https://apps.apple.com/us/app/fleaflicker-fantasy-leagues/id1259897658).

**Pros:** particularly useful inspiration for a focused, information-dense utility and persistent historical access. **Cons/assessment:** desktop tables can become visually dense; mobile drafting cannot be assumed to match every desktop interaction. Marketing claims about speed were not benchmarked here.

**Borrow:** league metadata close to the data, compact comparisons, historical season selection. **Improve on:** readable type, explain abbreviations, and let density be a user choice.

### MyFantasyLeague (MFL)

**Confirmed features:** conditional scoring, several waiver mechanisms, multiple drafts, custom schedules, all-play and median formats, salary/contract support, and multi-team/future-pick trading. [Feature catalog](https://home.myfantasyleague.com/features). The homepage also documents custom league appearance and extensive historical records. [MFL overview](https://home.myfantasyleague.com/).

**Web assessment:** league-specific layouts are part of the platform's appeal, so one visual example cannot represent all leagues. The host should be studied as a configuration and rules reference, not assigned a single universal UI. A private league workflow was not tested.

**iPhone observed:** MFL Mobile, published by Eggplant Apps LLC, has a long task menu, dense draft lists, player-profile actions, watch/draft-list switches, and side-by-side weekly results. It documents blind-bid waivers, taxi/IR, and draft/trade support. This is one third-party client, not proof of the host's own native-app design or every client's parity. [MFL Mobile listing](https://apps.apple.com/us/app/mfl-mobile-myfantasyleague/id639397317).

**Pros:** a strong reference for edge cases and commissioner flexibility. **Cons/assessment:** custom league layouts and multiple mobile clients introduce consistency and support challenges. Avoid the stale blanket assertion that MFL has no viable iPhone experience.

**Borrow:** rule expressiveness, history, and exportable league identity. **Improve on:** consistent defaults and a rule summary understandable without a commissioner explaining it.

### League Tycoon

**Confirmed features:** standard dynasty, slow auctions, future picks, trade auctions, compensatory picks, draft lotteries, league history, and chat. Contract dynasty adds automated cap/contract management, extensions, tags, rookie options, restricted free agency, and dead-money enforcement. Published pricing during research was free standard dynasty and $11.99/team/year for contract dynasty. [Features](https://leaguetycoon.com/features/), [pricing](https://leaguetycoon.com/pricing/).

**Web:** the vendor advertises a full web experience and cross-platform consistency. That is a publisher claim; private-task parity was not tested. [Platform overview](https://leaguetycoon.com/).

**iPhone observed:** the available screenshot shows a prominent team identity, compact starter list, and visible shortcuts for contracts, activity, trade, news, and overview. Other tiles did not fully render in this inspection and are not evidence. [iPhone listing](https://apps.apple.com/us/app/league-tycoon-fantasy-football/id1488816698).

**Pros:** an instructive example of building around a clearly defined audience and automating work commissioners often do manually. **Cons/assessment:** contract mechanics add a substantial learning burden and are not automatically relevant to redraft users.

**Borrow:** show cap and contract consequences at the decision point if these formats become relevant. **Improve on:** tie advanced analytics to the user's actual format and model coverage.

## 4. Specialist hosts worth studying

These are documented feature scans. Their private web and native iPhone layouts were not directly audited in this pass.

| Product | Documented distinction | Relative advantage | Tradeoff and lesson |
|---|---|---|---|
| Reality Sports Online | Free-agency auctions, rookie drafts with trading, multi-team deals, tags/extensions/options, automated salary/contract handling | A coherent NFL front-office simulation | More rules and financial context to learn; preview future costs before a move |
| Ottoneu Football | Auction-based dynasty, salary cap, college prospects, in-season blind auctions, offseason arbitration | Multi-year roster economics are integral to play | Specialized rules differ materially from ordinary redraft; show horizon and assumptions explicitly |
| RealTime Fantasy Sports | Custom rules, live scoring, IDP, contracts, multiple matchups, message boards, web/mobile access | Mature commissioner-tool reference | Many configuration combinations to support; pair advanced settings with a readable rules summary |
| FFPC | App-based live/slow drafting, roster management, blind bids, contest entry, dynasty-orphan access, light/dark modes | Competitive multi-team management and team continuity | Contest rules matter more than general host customization; make deadlines and bid status prominent |

Sources: [RSO product features](https://realitysportsonline.com/), [Ottoneu rules](https://ottoneu.fangraphs.com/football/help/rules), [RealTime commissioner](https://www.rtsports.com/fantasy-football), [FFPC mobile guide, May 2026](https://myffpc.com/cms/public/blog/on-the-go-stay-in-the-game).

Do not infer native iPhone availability, absence, feature parity, or measured reliability for any specialist from this table. FFPC explicitly documents iOS; the other mobile claims need client-specific verification before design decisions depend on them. NFFC and additional contest operators can be evaluated if high-stakes formats become part of the scope.

## 5. Closest competitors for our first release

### FantasyPros / My Playbook

**Confirmed:** league import, player comparisons, available-player views, power rankings, news, and schedule research. Premium capabilities include start/sit, waivers, trades, multi-league assistance, and supported automated management. Availability depends on host and plan. [My Playbook overview](https://www.fantasypros.com/nfl/myplaybook/intro), [league-sync explanation](https://support.fantasypros.com/hc/en-us/articles/115001364408-Why-should-I-sync-my-league-into-My-Playbook).

**Web observed:** a global product rail beside a second My Playbook navigation column; league sync sits prominently above task groups for lineup and waivers. Premium locks communicate restrictions. The logged-out team page presents a demo and connection prompt. [My Team page](https://www.fantasypros.com/nfl/myplaybook/my-team.php).

**iPhone observed:** feed cards, rankings with positional filters and a league-sync pitch; bottom navigation is visible in listing examples. The screenshot set was partially rendered, so it does not establish every assistant's interaction pattern. [iPhone listing](https://apps.apple.com/us/app/fantasypros-fantasy-advice/id1141119371).

**Pros:** demonstrates demand for advice attached to real rosters and available players. **Cons/assessment:** a broad tool catalog and multiple navigation levels can create choice overload. A generic start/sit or trade tool would provide weak differentiation on its own.

**Our opportunity:** one consistent decision view with model provenance, uncertainty where supported, explicit scoring compatibility, and a visible recommendation history. Whether people prefer it must be tested.

### Dynasty Daddy

**Observed web:** an app-style left rail for Search, Leagues, Players, Analytics, Trivia, and Help; a prominent Link Leagues action; and a public option to continue without an account. The landing page describes team tracking and start/sit assistance. [Public site](https://dynasty-daddy.com/).

**Pros/assessment:** the guest entry pattern offers a useful way to demonstrate value before requiring setup. League analysis is a direct reference for our eventual portfolio view. **Tradeoff:** multiple tools can bury the next useful action unless the dashboard prioritizes it. **iPhone:** native-app existence and layout were not verified; mobile web should not be mislabeled as a native client.

### KeepTradeCut

**Confirmed:** dynasty rankings and trade tools with crowdsourced, tradesourced, and blended values; settings for format and TE premium; shareable trade calculations; historical value views and a real-trade database. The publisher explains differences between fast-moving sentiment and values inferred from actual deals. [Calculator](https://keeptradecut.com/trade-calculator), [value methodology](https://keeptradecut.com/about/player-values).

**Web pattern:** two trade sides, format controls, source selection, and value/trend feedback on one page. **Pros:** focused interaction and explicit value provenance. **Cons/assessment:** market value is not a prediction of fantasy points or guaranteed acceptance by a trade partner. Packaging adjustments and roster context need explanation.

**Borrow:** source toggles and shareable scenarios. **Our distinction:** keep model forecasts, market prices, and roster improvement as separate quantities. **iPhone:** native layout not verified; do not infer absence.

### FantasyCalc

The public site was heavily JavaScript-rendered in the text fetch. An indexed publisher-hosted model table explicitly compares value over replacement, predicted trade value, and difference from actual trade value. Its example player data appears historical; it is evidence of a presentation pattern, not a current player ranking. [Public site](https://fantasycalc.com/), [published model-table example](https://fantasycalc.com/assets/player-projections-table-desktop.html).

**Pros/assessment:** the separation of predicted and observed value is especially relevant to housing a proprietary model. **Tradeoff:** a large disagreement can come from model error, market behavior, or different assumptions; the UI should help investigate it. Current full tool coverage, private workflows, and native iPhone layout remain unverified.

## 6. Adjacent products: draft and contest lessons

These products are not substitutes for a normal private redraft host. Their useful lessons are narrower.

**Underdog:** its current official help distinguishes draft stages—Lobby, Active, Completed, Live, Results—and explains that web and mobile navigation reach those stages differently. On mobile, drafts are currently reached through Originals. This is a reminder that familiar old tab names can become stale. **Borrow:** explicit lifecycle states and clear separation between an ongoing draft and a scoring contest. **Tradeoff:** additional game categories can make a recurring task harder to find. Native screens were not operated here. [Current draft navigation guide](https://help.underdogfantasy.com/en/articles/8974266-where-are-my-best-ball-drafts).

**DraftKings:** official guides document salary-cap lineup building, contest filtering, late-swap eligibility, and global player replacement. The global replacement flow distinguishes desktop and app controls and only offers eligible replacements under stated constraints. **Borrow:** visible locks, clear validity constraints, and portfolio-level impact previews. **Tradeoff:** bulk changes can affect many entries and need clear results and failures. This is an interaction-documentation review, not a hands-on contest test. [Contest entry](https://help.draftkings.com/hc/en-us/articles/4405229766163-How-do-I-enter-a-Fantasy-Sports-contest-US), [global swap](https://help.draftkings.com/hc/en-us/articles/4405224012819-How-do-I-edit-my-lineup-with-global-player-swap-US), [late swap](https://help.draftkings.com/hc/en-us/articles/4405224380051-Late-Swap-Overview-US).

**FanDuel:** its DFS overview organizes the journey into contest selection, lineup creation, and live tracking, and lists several contest styles including friends formats and best ball. **Borrow:** make the current task and contest type explicit; avoid mixing incompatible scoring assumptions. **Tradeoff:** contest-first navigation has different priorities from managing one season-long roster. Web/private iPhone layouts were not directly audited. [DFS overview](https://www.fanduel.com/daily-fantasy-sports).

Operating money contests is outside the proposed first release. Researching their interaction design does not imply building their payments or contest systems.

## 7. Comparative feature coverage

This is a concise comparison of documented strengths, not a claim that every unlisted feature is absent. Exact settings and entitlements need testing in the target league format.

| Area | Mainstream references | Specialist references | Implication for us |
|---|---|---|---|
| League setup and ordinary weekly management | Sleeper, Yahoo, ESPN, CBS | Fleaflicker, Fantrax | Import the rules instead of asking users to re-enter everything |
| Social interaction | Sleeper chat; Yahoo feed; ESPN chat | Fleaflicker activity; League Tycoon chat | Use existing host communication initially |
| Draft board | Sleeper's desktop example; CBS/Fantrax phone grids | MFL multiple draft types; League Tycoon slow auctions | Draft assistance is separate from running the draft |
| Player research | Yahoo lists; ESPN filters/outlooks; CBS profiles | Fantrax stat views; FantasyPros roster-aware tools | Compare alternatives while retaining roster context |
| Dynasty and future assets | Sleeper | MFL, Fantrax, Fleaflicker, League Tycoon | Launch only the horizons the model actually supports |
| Salaries and contracts | CBS Commissioner offering | Fantrax premium, MFL, League Tycoon, RSO, Ottoneu | Future costs must be part of advanced valuations |
| Uncommon scoring and schedules | League-manager settings vary | MFL, Fantrax, RealTime | Flag unsupported rules instead of approximating silently |
| Multi-league advice | Individual hosts expose own leagues | FantasyPros; specialist companion tools | An account-wide attention queue can reduce repeated work |
| Value provenance | Platform projections and research | KTC source selection; FantasyCalc value differences | Identify model, data timestamp, and valuation type |
| League history | Existing-host continuity | MFL, League Tycoon; NFL-to-ESPN migration case | Treat historical snapshots and exports as first-class data |
| Automation | Host-specific and sometimes premium | FantasyPros supported automation | Never display advice as though a host transaction succeeded |

For detailed feature evidence, use each product's linked source above; this table introduces no additional availability claims.

## 8. What the layout study tells us

### Desktop should support investigation

The clearest desktop patterns are a persistent league selector, enough width to compare players, a central data table, and contextual details without leaving the table. Fleaflicker demonstrates density; FantasyPros demonstrates task grouping; ESPN demonstrates how much space content and ad placement can consume. Sleeper's draft example demonstrates coordinated panels.

**Proposed synthesis:** one main navigation column, a global league/week/scoring bar, a central workspace, and an optional player-detail panel. Use one scroll region wherever possible. A selected player's details should not clear the ranking filters.

### iPhone should support a timely decision

The inspected listings repeatedly use compact rows, position colors, obvious matchup scores, and short task tabs. A wide web table cannot simply shrink into a good phone view.

**Proposed synthesis:** five destinations at most; one primary action per screen; quick league switching; a comparison sheet; text labels for injury/lock/availability; and the same scoring/model terminology as the website. This is a proposal for a later native Swift app, not an assumption about competitors' implementation languages.

### Visual identity should aid interpretation

Use color to identify position, status, and changes consistently. Offer light/dark and compact/comfortable density. Do not use red/green alone for recommendation direction. Distinguish a confirmed injury status from model uncertainty and data staleness. Avoid decorative field views or charts that make the decision harder to read.

## 9. Issues translated into product requirements

| Evidence or concern | What we can conclude | Product requirement |
|---|---|---|
| Recent Sleeper web-parity feedback | Some desktop-oriented users report friction | Keep the essential research/decision workflows complete on web |
| Fantrax review and publisher response about future-lineup behavior | Settings can explain surprising outcomes | Preview rule consequences and explain why an action is blocked |
| Historical CBS draft-failure report | Draft failure is consequential; current frequency unknown | Future hosting must include pause/reconnect/recovery and an event history |
| Old reviews dominate some App Store pages | Featured reviews are a biased and sometimes stale sample | Verify current issues in controlled tasks before calling them defects |
| Public ESPN page has large ad areas and wide details | The inspected research page has competing demands on space | Keep our core research workspace focused and responsive |
| NFL migration requires league-manager action | Continuity and role permissions constrain migration | Preserve history and show which migration actions require a commissioner |
| Scores and injury feeds were not benchmarked | No justified comparative reliability ranking | Display source/data age and test latency separately |
| Individual PPR fantasy-point predictions are confirmed; horizon and coverage remain unknown | PPR rankings and roster comparisons are promising; advanced advice needs more inputs | Launch with PPR; gate features by target periods, coverage, and validated evaluation |

## 10. Integration feasibility affects the product promise

**Sleeper:** the published API is read-only, tokenless, and exposes league/draft/roster information. Its current introduction says non-commercial use is free and asks commercial users to discuss licensing. It cannot submit host transactions. A username lookup is not proof that someone owns that account. [API documentation](https://docs.sleeper.com/).

**Yahoo:** the official developer catalog documents a Fantasy Sports API with league/team/player information and OAuth authorization. This supports investigating an authorized integration. App registration, scopes, access, terms, quotas, and exact read/write operations still need validation; this study did not perform a live authorization test. [API catalog](https://developer.yahoo.com/api/), [authorization documentation](https://developer.yahoo.com/oauth2/guide/flows_authcode/).

**Fleaflicker:** public HTTP API documentation exists. That makes it a credible later integration candidate; it does not establish commercial permission or support for every operation. [API reference](https://www.fleaflicker.com/api-docs/index.html).

**ESPN, CBS, Fantrax, MFL, and other hosts:** do not promise production integrations based on an assumed stable public interface. Endpoint access, permission, scope, quotas, freshness, and commercial use must be checked individually. No supported ESPN developer contract was established in this research. Start with manual roster/rules entry or a documented file import where a supported connection is unavailable. Do not ask users to paste session cookies into our product.

**NFL data is a separate dependency:** league metadata, current rosters, injuries, schedules, actual statistics, projections, and news have different sources and usage rights. Reading a league API does not automatically provide a production live-stat or news feed. No data provider or paid service was selected or purchased.

## 11. What to validate before visual design is locked

Run the same tasks on desktop and iPhone for the priority products, using authorized test leagues and the correct paid tier where needed:

1. Find a team, switch leagues, and confirm the active week and scoring format.
2. Compare two starters and a free agent; preserve filters when returning.
3. Move an eligible player, encounter a locked player, and handle an IR/roster conflict.
4. Create, reorder, edit, and cancel a waiver claim, including a contingent drop and FAAB.
5. Evaluate a trade with picks; find the partner's roster needs and the review/deadline rules.
6. Reconnect to a draft, inspect the queue, change ranks, and exercise commissioner recovery.
7. Change a notification preference and follow an alert into the relevant decision.
8. Find a past season, a scoring correction, and the reason standings changed.
9. Use large text, keyboard navigation, and VoiceOver on important tasks.
10. Inspect loading, stale-data, failed-sync, no-results, empty-roster, and offline states.

Record task completion, elapsed time, taps/clicks, errors, recovery, and confidence. Do not invent metrics before conducting the tasks. Prioritize Sleeper, Yahoo, ESPN, and FantasyPros; then Fleaflicker/Fantrax and the dynasty host closest to your own leagues.

Interview 5–8 multi-league managers and 2–3 commissioners, treating this as qualitative research rather than a statistically representative survey. Find out which decisions cost the most effort, what users distrust about projections, and what would justify returning every week. Validate with task behavior, not just requests for more features.

## Final recommendation

The strongest initial concept is a **league-aware model workspace** with reliable data context, fast comparisons, a prioritized weekly action queue, and an inspectable model record. The accompanying website plan specifies the pages, model contract, phased scope, and conditions for adding native iOS and full hosting. Your model produces individual player PPR fantasy-point predictions; other scoring formats are a later expansion. Its horizon, coverage, delivery format, and your personal feature list remain explicit inputs, not assumptions disguised as requirements.
