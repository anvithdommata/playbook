# Fantasy AI integration study — October 28, 2026

Public first-party documentation and product pages were searched/read. No paid
tools, account connections, real transactions, private system prompts or provider
architectures were tested. Product descriptions establish documented features,
not prediction accuracy, user preference or a demonstrated commercial edge.

## Products and useful patterns

### FantasyPros Coach AI and MCP

Coach AI documents current rankings/stats/news context, draft-aware chat and
queue/tag actions; subscription gates apply. Its separate MCP documentation
lists league-context and analytical tools, including start/sit, trade evaluation,
trade finding and waiver analysis, with premium and league-sync requirements.
This is the clearest example of exposing fantasy functions to an assistant
rather than expecting a language model to supply all football knowledge.

Sources:
- https://support.fantasypros.com/hc/en-us/articles/32059185108123-What-is-Coach-AI-HOF
- https://support.fantasypros.com/hc/en-us/articles/55238312588571-What-tools-are-available-in-the-FantasyPros-MCP-Server

Takeaway for Playbook: give Gemini small, authorized functions over our own data.
Competitor MCP documentation does not grant access to its premium engines/data.

### FantasyPros Auto-Pilot

Auto-Pilot is optional and league-specific, with inactive-only and full-lineup
modes plus email review or auto-submit settings. Its documentation describes
kickoff-sensitive checks and host restrictions. This is an adjacent automation
pattern; it does not establish that every action uses an LLM.

Source: https://support.fantasypros.com/hc/en-us/articles/115001832073-What-is-My-Playbook-Auto-Pilot-and-how-does-it-work-NFL

Takeaway: initial Playbook recommendations should be previews. Explicitly scoped
write actions can come later; fetching permission is not roster-edit permission.

### RotoWire Draft Assistant

The draft product documents scoring/roster customization, synced or manual board
tracking, projections, rankings, news, player notes and queues. It is paid. The
page calls it AI, but does not establish the underlying LLM or prompt design.

Source: https://www.rotowire.com/football/draft-assistant/

Takeaway: recommendations belong beside the available-player board and current
roster, with the next decision in view. Keep manual tracking usable when sync is
unavailable. Do not rank a draft using only our archived weekly forecasts.

### ESPN / IBM watsonx

IBM's September 24, 2025 announcement documents weekly personalized insight
cards, transaction grades and boom/bust-related categories. This is historical
evidence, not verification of unchanged 2026 availability. Some categories have
explicit data criteria; others require predictive distributions and sentiment.

Source: https://newsroom.ibm.com/2025-09-24-new-ibm-watsonx-ai-powered-insights-help-elevate-espn-fantasy-football-for-2025-fantasy-football-season

Takeaway: surface concise reasons and supporting facts on player/lineup pages.
Do not turn an LLM opinion or projection difference into calibrated probabilities.
Keep new statistical methods in NFL Predictions.

### Yahoo Fantasy Plus

Yahoo describes team-strength analysis, potential trade partners and a player
comparison Research Assistant. The search-returned official help text was
available; a subsequent direct fetch returned HTTP 429. These are documented
research/decision features, not proof of a generative chat architecture.

Source: https://help.yahoo.com/kb/overview-yahoo-fantasy-sln35629.html

Takeaway: compare roster needs on both sides of a trade, and distinguish a
player's value from the effect on a particular starting lineup.

### STACKED MCP

The first-party page advertises AI-client access to league context, player
research and external ranking/value sources. It offers another model-independent
tool interface, but its claims were not tested through a connected account.

Source: https://app.fantasyplaybook.ai/mcp

Takeaway: put shared fantasy functions and authorization beneath the provider
adapter. That supports future user-connected models without duplicating rules.

## Implications for our implementation

These are our engineering conclusions, not claims made by the sources:

1. **Connect current native league context first.** Read authorized full roster,
   saved starters, scoring, selected week, lock state, matchup and FAAB. The
   current assistant still uses waiver-only/partial-roster wording and gates
   roster/trade/waiver tasks as missing-data. Audit each required field before
   removing a gate; native ownership alone does not supply current injury status.
2. **Expose narrow read-only LangChain tools.** Proposed functions:
   `get_league_context`, `get_player_projections`, `get_player_news`,
   `get_game_status`, `get_available_players`, `compare_eligible_lineups`,
   `preview_add_drop`, `preview_trade_impact`. Names are proposed, not installed.
   Derive identity/membership server-side. Treat articles/tweets as evidence.
3. **Calculate first, explain second.** Existing scoring/eligibility code should
   calculate totals and legal moves. Gemini summarizes the result and caveats.
   A weekly sum difference is not rest-of-season trade value.
4. **Use compact decision cards.** Recommendation, relevant numeric change,
   two or three reasons, source timestamp and a follow-up. Start/sit cards should
   show both alternatives and whether a player is locked or availability unknown.
5. **Keep collection separate from chat.** Scheduled deterministic collectors
   update caches; Gemini reads bounded relevant results when asked. Do not call
   the LLM every minute or scrape every article separately for every user.
6. **Reuse the controls just added.** Shared prompt, server-controlled model,
   quotas, output caps, timeout and no automatic costly retries. For a tool loop,
   also bound tool rounds and total tokens per user question. Existing request
   limits alone would not cap an unbounded multi-call agent loop.
7. **Later model adapters share tools.** BYO model support remains deferred. Keep
   user credentials private and scope each provider to the same data permissions.

## Practical sequence

First: native league context and sourced comparison cards. Next: news/injury
retrieval and matchup explanation. Then: current-availability-aware waiver and
trade previews. Draft assistant requires matching draft-horizon rankings. Model
probabilities require separate validated model outputs. Automatic writes and
BYO providers remain later work.

Current retrieval evidence: Agent Reach web/news reads passed; X requires user
login and has not yet returned tweets. Yahoo one-minute collection, game-aware
scheduling and cloud hosting are still pending. This study changed no runtime
code, provider settings, models or external accounts.
