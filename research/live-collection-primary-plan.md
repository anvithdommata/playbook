# Primary live collection plan

Yahoo displayed rostered offensive-player data is the primary source, every 60 seconds while NFL games are live. Deterministic Playwright pagination, one sweep at a time; missed minute ticks are skipped rather than launching overlapping work. If a sweep takes longer than a minute, the next starts when it completes. Login expiry or changed rows stop the source rather than substituting fake data.

API-SPORTS is a separate reset/reconciliation source. Its total 100-request UTC-day allowance is shared across the entire day's game windows, not 100 per game/player. Every actual request, including unsuccessful requests, must be reserved in a persistent budget before sending. Reserve the last calls for final reconciliation. Single-game days allocate the day budget to that game; Sunday spreads it over the whole slate. Verify that the configured key/endpoint serves American football before enabling it; the existing dashboard link alone does not establish this.

Clock estimate: actual points + frozen pregame projection × regulation fraction remaining. Final uses actual points. Overtime, missing clocks, absent initial projections and byes need explicit states, not fabricated fractions.

Current implementation: `scripts/collect-yahoo.mjs`, syntax-checked, reads YAHOO_PLAYERS_URL from the process environment. Dedicated persistent profile under ignored data/yahoo-profile. `--login` opens a browser for the user to sign in directly; `--run` performs serialized live-game sweeps. Raw headers/cells are retained until normalization is checked against the actual Yahoo page. Not yet authenticated-page tested or running. API budget scheduling/reconciliation and estimate normalization are not wired yet. This is setup in progress, not a working end-to-end live scoring claim.

Cloud deferred. The collector stops when the local machine stops until cloud deployment is completed.

User cadence update: target one-second ticks through the first-kickoff-to-last-final window, including gaps. One sweep at a time; if a sweep exceeds a second the next starts at completion. Schedule checks cached for 60 seconds. Outside the window, check the schedule once per minute. Default PLAYBOOK_SCRAPE_INTERVAL_MS=1000. Game-day logic uses NFL Eastern date and carries a live game over midnight. Window tests pass; authenticated Yahoo extraction and API reconciliation remain unverified/unwired. Earlier one-minute descriptions are superseded by this explicit user update.
