# Next session: game-day collection and assistant

User decisions recorded October 28, 2026. Implementation is planned for tomorrow,
with Thursday testing. No recurring collector or cloud deployment is running.

- Routine read-only stat fetching is authorized; do not ask again per request.
  If a source logs out, pause that source and ask the user to sign in directly.
  Do not store passwords in the repository.
- Use the actual NFL schedule and live status, including Thursday, Sunday,
  Monday and special game days. Begin collection at kickoff, repeat every 60
  seconds while games are live, and finish with a final sweep. Do not launch
  overlapping sweeps when pagination takes longer than a minute.
- Yahoo page demonstrated by the user: league player list, current-week actual
  stats (`stat1=S_W_<week>`). Follow Next 25 until complete. Skip unrostered
  players. The inspected All Taken Players filter (`status=T`) means rostered
  in that Yahoo league; do not silently interpret it as globally rostered or as
  Playbook roster ownership. Initial page was All Offense (`pos=O`).
- Save the pregame projection separately from actual points. Requested updated
  estimate: actual points + pregame projection * regulation fraction remaining.
  Use each player's game clock, not wall-clock time; handle pregame, halftime,
  final, bye, missing clocks and overtime explicitly. Label it a Playbook
  in-game estimate, not Yahoo's proprietary projection or a new trained model.
- Prefer deterministic browser extraction and arithmetic for recurring work.
  Preferred AI model when needed: Gemini 3.8 Flash with high thinking. Validate
  extraction against displayed rows; do not promise error-free model behavior.
- API-SPORTS key is already in ignored prototype/.env.local as API_SPORTS_KEY.
  Preserve the 100-request UTC-day budget and spread API calls across actual
  game windows. Yahoo collection is separate from this API budget. No key test
  has been run. Do not print the key or account details.
- Extend the existing LangChain assistant with read-only tools for the collected
  current data and authorized league context. It already supports archived
  forecasts, comparisons and Sleeper trends; do not rebuild that foundation.
- User wants cloud hosting so the laptop can be off. Plan an always-on Node app,
  persistent database and browser collector. T3's signed-in browser session is
  not automatically a cloud session. No hosting purchase or publication has
  been authorized. Keep model implementation in NFL Predictions.

Website update: homepage now surfaces saved rosters, trades, FAAB, league chat,
notifications, shared drafts, schedules, imported scoring, standings, playoffs,
archives, exports and account settings. Live collection remains labeled planned.
Existing sample league screens remain separate from saved account leagues.
