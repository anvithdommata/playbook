# Playbook platform direction — October 26, 2026

This supersedes earlier bring-your-own-model plans. Playbook is a full fantasy football product. Users choose Playbook's owner-operated NFL model or Sleeper projections; they do not upload or tune their own models.

## Roles

ADMIN is the platform owner: model development, version review/publication, sandbox league simulation and platform tests. USER covers all participants and commissioners. Commissioner/manager privileges are scoped to league membership and never confer platform ADMIN. Sensitive operations must be authorized by the server, not by hidden UI controls.

## Current implemented slice

- Email/password registration, local verification gate, persistent sessions and role enforcement.
- Participant/manager league creation and invitation-code joining.
- Private FAAB bids; transactional manager-triggered settlement; highest bid then earliest submission; insufficient budgets rejected. Balances cannot go negative, duplicate settlements cannot award twice.
- Projection-source page using an archived experimental Week 7 model board and captured Sleeper component-scoring approximations. Explicit snapshot timestamps; missing provider values stay missing. These data are read from ignored local data, behind sign-in. Sample Week 8–10 lineup pages remain separate.
- Local six-team, three-round mock draft with snake order, unique picks and browser persistence; human operates every team.
- Account-saved ordered cheat-sheet board and CSV export.
- ADMIN versioned configuration drafts and sandbox league creation with audit trail. These do not retrain, publish, or simulate a season.
- Eighteen accurately matched local player portraits with source manifest and initials fallback.
- Local container/proxy and single-replica Kubernetes scaffolds. No external deployment.

## Remaining required implementation

1. Production identity: verified-email delivery, recovery, MFA for ADMIN, centralized rate limiting and session policy, permission/security review.
2. League engine: validated scoring rules, full NFL player catalog, complete rosters, league-scoped lineups, matchups, schedules, standings, playoffs, stat ingestion, scoring corrections, locks and timezone-aware deadlines. Current sample overview is not connected to persisted leagues.
3. Waivers: roster/drop validation, multi-claim priority, ties/rolling priority, weekly reset and scheduled settlement. Current transaction subset is not a full waiver engine.
4. Drafts: authoritative shared state, real-time updates, clocks, reconnects, snake/auction options, traded picks, roster constraints and mock opponents. Mid-draft trades need offers, recipient acceptance, ownership validation, deadlines, audit and idempotent atomic settlement.
5. Cheat sheets: manual ranking/tiering, notes, keeper/draft context, source/horizon selection and printable layout beyond current board export.
6. Model lifecycle: read-only source adapter, reproducible training/evaluation jobs, versioned artifacts, acceptance gates, rollback and ADMIN-only publication. Existing model has boosted-tree/linear/component experiments; do not describe it as an already-trained PyTorch service. No source model files were changed or training launched here.
7. Sleeper integration: official documented API is read-only and commercial use requires discussing licensing. Saved reference is a scoring approximation, not a verified exact PPR live feed. Confirm commercial data rights and scoring contract before release. Native league writes belong to Playbook's engine, not Sleeper's read-only API.
8. AI: server-side LangChain tools for authorized league context; no keys in browser, bounded token costs, rate limits, tools grounded in current data, and confirmation for any future roster-changing action. LangChain + Gemini 3.1 Flash-Lite low is now connected as a read-only single-turn assistant with bounded archived context, source selection, authorized optional league context, output caps, concurrency limits and persistent daily request/token counts. Live football data, write tools, broader evals and production cost controls remain pending.
9. Scale: PostgreSQL, shared sessions/rate limits, background queue, cached projection reads, managed load balancing, observability, backups and recovery tests; only then multiple API replicas/autoscaling. SQLite current single instance is local testing infrastructure.
10. User tests: participant, commissioner and ADMIN journeys; malicious cross-role access, concurrent draft/waiver actions, kickoff traffic, model source gaps, reconnection and AI latency. Browser agents are usability aids, not evidence of production capacity.

Develop participant and ADMIN slices together behind these authorization boundaries. No Swift/phone work or hosting publication is in scope yet.
