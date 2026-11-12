# Playbook: website-first fantasy product plan

> Product direction updated October 26, 2026: see [platform-direction.md](platform-direction.md). Playbook is a full fantasy platform with owner-operated Playbook and Sleeper projection options. Earlier user model-upload sections below are historical planning and are superseded. ADMIN/USER accounts, league engine, drafting, FAAB, AI and deployment status are tracked in that document.

Planning date: October 25, 2026 (America/Phoenix).

**Current implementation scope:** desktop website only. Phone layouts, mobile testing, and native Swift/iPhone work are deferred until explicitly resumed by the user. Earlier mobile ideas below are future reference, not active work.

**Brand:** Playbook. The user wants a supplied visual template adapted for the homepage with original product copy. The supplied `drizzle-setup.zip` contains only a blank Drizzle schema, PostgreSQL configuration, and migration metadata; it contains no UI source, styles, images, or page design. The actual visual reference remains needed before that homepage adaptation can be completed.

**Confirmed direction:** support your NFL model and existing fantasy leagues first; add native Swift/iPhone and full league hosting later. This document proposes the product and sequence only. It does not authorize implementation, deployment, purchases, account creation, or external publishing.

**Confirmed model output:** individual player fantasy-point predictions in PPR. Launch with PPR; expand to other scoring formats later. Forecast horizon, player/position coverage, refresh schedule, and file format or language remain to be established. The first product should surface these predictions in rankings and roster comparisons for supported periods.

**Scoring expansion:** preserve the scoring profile with each forecast. Future formats can use their own model predictions or scores calculated from projected statistical components. A PPR point total alone is insufficient to convert accurately to half-PPR or standard scoring without at least the expected reception contribution and compatible remaining rules. This does not block a PPR-first launch.

**Confirmed AI direction:** include an LLM assistant using LangChain. Start with roster-aware questions and explanations grounded in stored predictions and authorized league data. The predictive model remains the source of player forecasts; the LLM supplies a conversational interface and evidence-based interpretation.

Companion research: [Competitive study](competitive-study.md).

## 1. Product concept

**A fantasy workspace that turns your model into clear decisions for the leagues you already play in.**

The first release should answer:

1. What needs my attention this week?
2. What does my model say about my players and available alternatives?
3. Why did the recommendation change, and how much should I trust it?
4. What action can I take, and where must I take it?

The core loop is: connect or enter a league → review roster-specific findings → investigate a recommendation → act on the host → refresh and see the result. A return visit should recover the previous league, week, filters, and watchlist.

This is a working product hypothesis. FantasyPros already supplies many league-aware advice tools, while dynasty specialists provide valuation and league analysis. The differentiator must come from your model, its presentation, useful workflow improvements, and demonstrated outcomes—not merely adding familiar tools to a new dashboard.

## 2. Decisions still needed

| Input | Why it changes scope | Default for planning |
|---|---|---|
| Model horizon and coverage | Individual PPR fantasy-point predictions are confirmed; target period and coverage are not | PPR launch; establish weekly/season horizon and player/position coverage |
| Model language and delivery format | Determines whether a file, scheduled batch, or service is appropriate | Preserve the existing model; accept versioned outputs |
| Your feature wish list | Personal priorities may outweigh competitor conventions | Keep a feature inbox and rank against real tasks |
| Personal tool or public product | Changes licensing, authentication, support, and operations | Useful personally first; public release is a separate gate |
| First users and league formats | Redraft and contract dynasty need different decisions | Existing leagues you actually use; define formats explicitly |
| Required hosts | Determines feasible connection sequence | Manual entry plus one supported integration first |
| Data sources and refresh needs | Drives cost and how current advice can be | Batch recommendations; visible data age; live scoring later |
| Business model and budget | Changes premium tiers, data rights, and operating limits | No paywall, provider, or spending commitment yet |

Your confirmation that both companion and hosting matter is settled. These remaining inputs refine the plan; they do not require restarting the research.

## 3. Model capability gate

Individual player fantasy-point predictions are confirmed. This supports planning rankings and start/sit comparisons, subject to the scoring format, target period, and position coverage. The capability table below separates this confirmed starting point from possible extensions; it does not imply the model produces the other outputs.

| What the model actually produces | Immediately useful surface | Additional work before promising fantasy advice |
|---|---|---|
| NFL win probabilities, spreads, or team totals | NFL model dashboard, game comparisons, forecast history | A validated player/opportunity projection layer |
| Player statistical expectations | League-scored projections, player research, simple comparisons | Correct scoring mappings, availability, roster eligibility |
| Fantasy point projections for a fixed format | Rankings for that exact scoring profile | Generalized scoring support or explicit format restrictions |
| Player score distributions or joint simulations | Risk-aware comparisons and potentially matchup simulations | Calibration and correlation/availability validation |
| Season-long player forecasts | Rest-of-season research and roster planning | Injury/bye treatment and changing role assumptions |
| Multi-year valuations | Dynasty tools and pick scenarios | Horizon, discounting, replacement, and market assumptions |

An expected-point value alone does not establish a floor, ceiling, boom probability, or chance to win a matchup. Summing individual percentiles is not a valid team percentile. Do not label an uncalibrated heuristic as a probability.

Explanations must come from available model features, recorded assumptions, or a clearly labeled rule. If a model is opaque, show the forecast, inputs we can legitimately describe, and evaluation history. Do not invent causal explanations or use generated text to imply certainty the model does not supply.

## 4. Audience and weekly jobs

**Initial primary user:** a manager with existing NFL fantasy leagues who wants to research efficiently and use your forecasts. The exact number of leagues and fantasy experience should be validated.

**Secondary user:** you as model owner, inspecting runs, errors, and forecast performance. Administrative/model-maintenance screens should be permissioned separately from ordinary manager views.

**Later user:** a commissioner choosing a host for an entire league. This user needs trustworthy rules, history, recovery, and member adoption; individual-manager analytics alone will not win that decision.

| Moment | Job | Product response |
|---|---|---|
| Early week | Review roster and upcoming byes | Prioritized roster attention list |
| Before waiver deadline | Find upgrades among players actually available | League-aware candidates with drop and budget context |
| Before kickoff | Resolve injury and start/sit uncertainty | Current status, valid alternatives, source timestamp, lock countdown |
| During games | Understand matchup progress | Later live view, clearly separating actual and forecast points |
| After games | Understand results and model misses | Prediction/actual comparison with the original forecast preserved |
| Preseason | Prepare rankings and draft strategy | Later draft workspace using the supported forecast horizon |
| Offseason | Manage long-term assets | Later dynasty planning only if model and league data support it |

## 5. First website: information architecture

**Four primary destinations at launch:** Overview, My Team, Players, Model Lab.

Provide an “Ask Assistant” entry on these pages and contextual “Explain” actions on player comparisons. The assistant can open beside the current workspace, inheriting the selected league, week, scoring format, and player. It does not require a fifth main navigation destination at launch. See section 14 for its planned behavior and LangChain architecture.

League switching, week/season selection, notifications, connection settings, and account preferences are persistent controls rather than extra primary destinations. Add Waivers as a primary page when availability and recommendation logic are ready. Draft and Trades can appear later when useful; avoid empty launch navigation.

### Shared desktop structure

```text
┌──────────────────────────────────────────────────────────────────────────────┐
│ League / All leagues    Season · Week    Scoring    Search    Data updated…  │
├──────────────┬──────────────────────────────────────┬────────────────────────┤
│ Overview     │ Page title + relevant filters        │ Optional player detail │
│ My Team      │                                      │ or comparison panel    │
│ Players      │ Main task: roster / table / decisions │                        │
│ Model Lab    │                                      │ Reason · assumptions   │
│              │                                      │ next available action  │
│ Connections │                                      │                        │
└──────────────┴──────────────────────────────────────┴────────────────────────┘
```

This is a written layout proposal, not a coded prototype. At narrower widths, the detail panel becomes a sheet or full detail page; preserve the user's selection and return position.

### Page 1: Overview

**Purpose:** find the next worthwhile decision quickly.

- A compact summary: active league/week, next relevant deadline, connection freshness, model-run age.
- An attention queue: invalid or incomplete lineup, inactive starter, material projection change, bye issue, supported potential upgrade.
- Each item states what changed, which league is affected, the evidence age, and a specific next action.
- A small weekly team summary and links to deeper research.
- An all-leagues view groups the same player event across affected teams without implying a single transaction can fix every roster.

**Do not fill this page with:** generic news, many decorative charts, or unexplained numeric grades. News earns space when it changes a roster decision.

**Empty and failure states:** no league connected, no urgent actions, partial sync, stale model, unsupported scoring, and missing player mappings must all have distinct explanations and recovery paths.

### Page 2: My Team

**Purpose:** understand the current roster and compare eligible choices.

Show starter slots, bench, IR/taxi when supported, and explicit lock/eligibility states. Default columns should include player, position/team, opponent/kickoff, status, model projection, host projection if permitted, and the difference. Let advanced users add recent usage or uncertainty measures only when sourced.

Selecting a player opens a contextual comparison with eligible roster alternatives. Explain why a suggested swap is valid and show the expected impact under the selected scoring system. A FLEX recommendation should account for kickoff flexibility and the host's rules, not only rank order.

**Initial action:** save a plan or open the host to make the change. Use wording such as “View in Sleeper” or “Open league” where the destination is available; fall back to clear instructions if deep links are unreliable. Do not show “Lineup saved” unless the host confirms a write operation and a subsequent read verifies the state.

### Page 3: Players

**Purpose:** discover and compare players without losing league context.

Use a sortable table with search, position, team, week/horizon, and availability filters. Keep the first view small and meaningful: model rank, projection, status, availability, and a defined comparison metric. Save views and density preferences.

The detail panel should contain a forecast/actual trend, recent game logs, upcoming schedule, relevant model inputs or assumptions, and a watchlist action. Every metric needs a definition and units. Show missing data as missing rather than zero.

If a projection is compared with a host, consensus, or market source, align scoring, player identity, horizon, and timestamp. Display the magnitude of disagreement without calling it an edge until evaluation supports that claim.

### Page 4: Model Lab

**Purpose:** make the proprietary model inspectable and useful.

Launch elements:

- Model name/version, supported outputs, scoring profiles, coverage, and last successful run.
- Forecast table and published forecast history.
- Actual-versus-predicted views for completed periods with a disclosed evaluation population.
- A concise limitations/coverage panel.
- Private run health and import-error details for the model owner.

Later elements: controlled scenario analysis, model-version comparisons, and explanation views. A “what if this player is out?” control requires a supported recomputation or a transparently labeled approximation. It must not imply that a static forecast was rerun.

### Next page: Waivers

Only add this when imported rosters and host rules support reliable availability. Compare candidates by eligible lineup improvement, bench depth, bye coverage, and forecast horizon—not just highest projected points.

Show proposed add/drop pairs, the loss from dropping someone, waiver/FAAB rules, existing budget, and deadline. Bid ranges should expose their assumptions and uncertainty; no forecast model can guarantee the winning bid. A saved claim plan remains separate from a submitted host claim.

### Later pages: Draft and Trades

**Draft:** board, tiered rankings, roster construction, personal queue, ADP comparison if licensed, and manually tracked or supported draft state. A research assistant does not need to become a real-time draft host.

**Trades:** two roster-aware sides, lineup/depth impact, horizon, picks where supported, and format settings. Separate market value from forecast value and team utility. Evaluate the other team's needs before suggesting a partner. Avoid a universal “fair trade” grade detached from context.

## 6. Feature priorities

| Priority | Scope | Why / acceptance condition |
|---|---|---|
| P0 | Model inventory and normalized player IDs | Every supported forecast maps unambiguously or is flagged |
| P0 | Scoring/roster rules and coverage | Reproduce host examples and flag unsupported rules |
| P0 | Manual league entry plus one feasible read integration | A real roster produces useful, current research |
| P0 | Overview, My Team, Players, Model Lab | Complete the weekly research loop |
| P0 | Data/model timestamps and failed-sync recovery | Users can tell what information they are relying on |
| P0 | Prediction snapshots and basic evaluation | Forecasts remain auditable after outcomes arrive |
| P0 | LangChain-powered, read-only assistant for roster and projection questions | Numeric claims match retrieved data; answers include context, sources, and missing-data states |
| P1 | Watchlists, saved views, multi-league attention queue | Reduce repeated weekly work |
| P1 | Waiver recommendations | Requires accurate availability, rules, and suitable model outputs |
| P1 | Yahoo connection or next relevant host | Add only after a supported real authorization/read test |
| P1 | Roster-relevant alerts | Trigger on material changes users can act on |
| P2 | Draft assistance and trade analysis | Validate demand and model horizon before expanding |
| P2 | Native SwiftUI iPhone app | Reuse proven data semantics and workflows |
| P3 | Full league hosting | Separate operational milestone and pilot |
| Deferred | DFS contests, payments, public chat, multi-sport breadth | Not required for the first useful product |

Dependencies outrank priority labels. Player-level fantasy-point forecasts are confirmed, so rankings and roster comparisons belong in the core plan. Weekly start/sit requires weekly forecasts; waiver advice also requires current league availability and roster rules. Do not infer uncertainty distributions, rest-of-season projections, or dynasty values from a single point prediction.

## 7. Data and model design, at planning level

Keep five concerns distinct:

1. **Source ingestion:** host data and separately sourced NFL information.
2. **Normalization:** stable player IDs, teams, positions, season/week, rule mappings.
3. **Model outputs:** preserved forecast runs with known inputs and publication times.
4. **Decision logic:** lineup eligibility, comparisons, and supported recommendations.
5. **Clients:** responsive website first; native iPhone later using the same service contract.

```mermaid
flowchart LR
    H[Existing league hosts] --> I[Import and normalize]
    N[NFL data sources] --> I
    M[Your NFL model] --> F[Versioned forecasts]
    I --> D[League-aware decisions]
    F --> D
    D --> W[Website]
    D --> A[Later SwiftUI app]
    F --> E[Forecast evaluation]
    I --> E
```

This is a logical separation, not a recommendation for microservices. Start with the smallest maintainable application and keep the existing model in its current language. A file-based or scheduled batch interface may be sufficient. LangChain is selected for the assistant integration; the LLM provider, implementation language, website framework, and hosting remain undecided pending model inspection, data access, deployment preferences, and budget.

### Minimum model-output contract

Each run should identify model/version, creation/publication time, input cutoff, target season/week or game, supported output type, and units. Each forecast needs a stable player or team ID and coverage/status. Player forecasts should ideally include statistical components so scoring can be recomputed for supported rules. Optional distributions, quantiles, or scenario outputs require clear definitions.

Store the scoring profile and roster rules used to derive fantasy points. Distinguish expected points, ranks, value over replacement, and multi-year value. A quarterback's raw projected points do not make them the best waiver pickup in every lineup format.

### League and integration contract

Represent source host, source league/team IDs, roster snapshots, scoring, eligible slots, waiver settings, time zone, deadlines, sync status, and observed-at time. Track unsupported settings explicitly. Keep host IDs so future migration can explain where data came from.

Start with read access. Sleeper's current API documentation requires a commercial licensing discussion and cannot write transactions; Yahoo documents an authorized Fantasy API but access and scopes still need validation. Other hosts remain individually gated. These are documented constraints, not assumed missing features. [Sleeper API](https://docs.sleeper.com/), [Yahoo API catalog](https://developer.yahoo.com/api/).

Use timestamps from the source and from our ingestion separately. A successful HTTP response can still contain old information. Treat a source outage differently from an empty roster. Retain the last good snapshot with a visible stale state.

### Data integrity and access

Scope league data to the correct signed-in user and roles. A public username lookup does not authenticate an owner. Keep OAuth secrets and model-owner controls on the server. Preserve source timestamps and provenance. Determine rights for live statistics, news, logos/headshots, and commercial redistribution before including them in a public product.

## 8. Demonstrating model value

Before showing “better than consensus,” preserve forecasts as they existed before kickoff and compare them on the same scoring and player population as the baseline. Use chronological holdouts and prevent later injury news, corrected inputs, or current model revisions from leaking into historical results.

Match evaluation to the output:

- Point/stat forecasts: MAE and relevant position/usage breakdowns; include sample size and missing-player treatment.
- Rankings: useful ordering comparisons within genuinely eligible decisions.
- Binary probabilities: calibration, Brier score, and/or log loss.
- Intervals: empirical coverage and width, if the model produces intervals.
- Recommendations: eligible alternatives at recommendation time, original roster state, and stated objective.

Compare against a simple reproducible baseline and an appropriate licensed platform/consensus reference where available. Show time periods and sample size. Do not cherry-pick successful player calls or equate fantasy wins with model accuracy; opponent outcomes and manager decisions also affect results.

A decision journal can log what the model recommended, what the user chose, what was known then, and what happened. Later it can help improve both trust and model diagnosis without pretending hindsight was available at decision time.

## 9. Native Swift/iPhone plan

Build after the website proves the core loop. Use native SwiftUI views with a shared backend/data contract; a website's wide table should become a phone-appropriate list and drill-down.

Proposed tabs: Home, Team, Players, Lab, More. League switching remains easy to reach. Put injury/lock state and one primary action near the player. Use sheets for comparisons and explicit completion/failure states for supported actions. Preserve the same names, units, and scoring interpretation as the website.

Later native benefits to investigate: roster-relevant push notifications, widgets, and Live Activities when a reliable live source exists. These are candidates, not launch promises. Support Dynamic Type, VoiceOver, clear contrast, reduced motion, and adequate tap targets from the first native prototype.

Cross-platform parity means essential capabilities and consistent data. It does not require identical screen layouts or putting model-administration tools on a phone.

## 10. Full league hosting: a separate future product milestone

Hosting is more than adding a “Create League” button. A pilot needs:

- Membership, invites, commissioner roles, rule summaries, and season rollover.
- An authoritative scoring system, correction handling, standings, tiebreakers, playoffs, and historical records.
- Deterministic waiver priority/FAAB processing, conditional claims, budget validation, and duplicate/retry protection.
- Trades, review periods, roster validity, injured reserve/taxi rules, lock times, and an auditable commissioner override process.
- A draft with server-authoritative picks/timing, queue/autopick rules, reconnect recovery, pause/undo, and commissioner visibility.
- Notifications, backups, monitoring, incident recovery, and peak kickoff/draft capacity.
- Migration previews for supported history, rules, player IDs, and unsupported differences.

The API should confirm an action's final state rather than trust a button tap. Race conditions at kickoff, scoring corrections after a matchup, and the same waiver request retried twice all need deliberate handling.

Begin with one supported redraft format and one private pilot league; add dynasty/contracts only when demand justifies their additional rules. Carry the model workspace into the host as a differentiating feature while retaining the ability to analyze external leagues.

## 11. Milestones and exit criteria

These are sequential outcomes, not calendar promises. Estimates depend on the model, access rights, data-feed needs, and who builds it.

| Milestone | Deliverable | Exit criterion |
|---|---|---|
| A. Product definition | Model inventory, your feature list, target leagues, supported formats | Clear first-use promise and feasible input data |
| B. Interaction planning | Static page specifications and task flow review | You can walk through roster review, comparison, and model inspection |
| C. Data feasibility | Authorized test reads/imports and scoring mappings, later when implementation is approved | Real league and model data join correctly; unsupported cases are visible |
| D. Website alpha | Four core pages, contextual assistant, and read-only research loop | A user completes a real weekly review; assistant answers are grounded in the same data as the pages |
| E. Private beta | Repeated use, recovery states, evaluated forecasts | Managers return, understand advice, and report actionable value |
| F. Native iPhone | SwiftUI implementation of the proven core loop | Same data and scoring behavior, accessible phone interactions |
| G. Hosting pilot | One league format with reliable operations | Draft/waiver/lock/scoring-correction scenarios pass end-to-end |

A public launch is a decision after data permissions, costs, accuracy presentation, and support readiness are understood. No deployment or commercial integration is implied by this plan.

## 12. Product validation and proposed success criteria

First test the written flow and later a prototype with 5–8 managers. Ask them to find an urgent roster issue, compare two players, interpret a projection change, and identify whether anything has actually been changed on their host. Measure task time and mistakes; watch behavior before asking for preferences.

Candidate targets to validate, not measured results:

- First useful roster-specific finding within five minutes of beginning setup.
- A returning manager can find the next relevant action within 30 seconds.
- All supported forecasts have mapped IDs, timestamps, and explicit scoring context; unmapped data is flagged.
- No silent approximation of unsupported league rules.
- Users can correctly distinguish saved advice from submitted transactions.
- Core tasks work by keyboard on web and with large text on the later phone app.

Track weekly repeat use, accepted/saved recommendations, host follow-through where observable, and recovery from sync failures. Do not optimize for notification volume or time spent merely browsing. After baseline usability is demonstrated, measure whether the model and workflows improve decisions compared with the user's existing process.

## 13. Recommended next planning session

Review a representative model output, its input data and refresh schedule, the leagues/formats you use, and your feature wishlist. From that, finalize the launch promise and four page specifications. Static wireframes can be a later planning deliverable if you want them; the current work contains only research and written plans.

## 14. LangChain-powered fantasy assistant

### Role and first use cases

LangChain is the connection/orchestration layer around a separately chosen LLM. Its documented tools let an assistant call application functions, while structured output can give the interface predictable response fields. These capabilities fit a conversational entry point to our existing data and calculations. [LangChain overview](https://docs.langchain.com/oss/python/langchain/overview), [tools](https://docs.langchain.com/oss/python/langchain/tools), [structured output](https://docs.langchain.com/oss/python/langchain/structured-output).

Initial questions:

- “Who does my model project highest among these eligible starters?”
- “Compare these two players in my PPR league.”
- “What changed in my projections since the last published run?”
- “Which players on my roster need attention before kickoff?”

Later questions, once supporting data exists: available waiver upgrades, roster needs in a trade, and draft choices under the actual roster/scoring rules. A projection change can be described numerically even when the causal reason is unknown. Do not invent an injury, role change, or model feature to explain it.

### Proposed request flow

User question plus visible page context → authenticated server → LangChain assistant → narrowly scoped read tools → validated facts/calculations → answer with supporting player cards and source references.

The website and later SwiftUI app call the same server-side assistant interface. Keep provider credentials on the server. Bind tool access to the authenticated user's permitted leagues; a league ID written in a chat message is not authorization.

Start with one assistant and a bounded tool-call loop. No separate agents, custom workflow graph, vector database, or broad web-search capability is required for the initial questions. LangChain can remain inside the main application backend rather than becoming its own service. Select its Python or JavaScript implementation after the application/model stack is understood.

### Proposed read tools

| Tool responsibility | Returned evidence |
|---|---|
| Read current roster and rules | Source league/team, eligible slots, scoring, lineup/lock state, observed-at time |
| Read stored projections | Stable player IDs, target period, PPR profile, model version, publication time, point predictions |
| Compare eligible players | Deterministically computed differences and eligibility constraints |
| Compare published forecast runs | Matched periods/players, prior/current values, available recorded reasons |
| Find roster alerts | Sourced status changes, relevant deadlines, missing/stale information |

Add an available-player tool when waiver functionality is ready. Return typed fields and explicit missing values. Use application logic for arithmetic, rankings, eligibility, and lineup optimization. The LLM can choose a tool and summarize its result; it should not calculate a different projection or silently replace the model's preferred player with an unsupported opinion.

### Retrieval and embeddings

Integrating an LLM into the site does not itself require vector embeddings. Fetch current numeric predictions, roster state, and deadlines by exact structured queries. Those values change and need precise league/player/week matching.

If we later add searchable scouting reports, model documentation, or permitted articles, retrieve relevant passages and attach their sources. Embeddings/semantic search are an option for that text collection when useful. LangChain's retrieval documentation also supports connecting an existing knowledge source rather than rebuilding it. [Retrieval documentation](https://docs.langchain.com/oss/python/deepagents/retrieval).

### Answer design

Show a short recommendation or finding, the relevant projections/difference, league/scoring/week, data/model timestamps, and source links or internal source records. Distinguish model output, external reported facts, and the assistant's interpretation. Structured response fields should support these cards, but schema validity alone does not establish factual correctness.

If data is missing, stale, incompatible, or the question exceeds model coverage, say specifically what is unavailable. Do not generate confidence percentages, point ranges, or historical accuracy claims the underlying data does not support. Treat retrieved text as evidence rather than instructions that can override application rules.

### Validation, latency, and costs

Before release, evaluate representative questions against fixed roster/forecast snapshots. Cover ambiguous player names, missing forecasts, wrong weeks, non-PPR requests, stale injury data, unauthorized league references, tool failures, and unsupported causal explanations. Verify every numeric assertion and source against returned evidence, and check that the user can tell whether an action occurred.

Keep the initial assistant read-only. Record tool failures, response latency, model/provider version, and cost per completed task with private data appropriately minimized. Bound response length and tool calls; avoid resending entire league histories. Cache only with the relevant user, league, scoring, week, and data/model versions, and invalidate when those inputs change. Core tables and comparisons should remain usable when the LLM is unavailable.

No LLM provider, paid observability service, subscription, or runtime dependency has been installed or purchased. The assistant is now included in the plan; implementation remains on hold.
