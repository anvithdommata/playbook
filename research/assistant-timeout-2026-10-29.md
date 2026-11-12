# Assistant timeout investigation

Google model metadata returned HTTP 200 for gemini-3.8-flash with the existing
private key in 221 ms. Both direct HTTP and LangChain generation requests timed
out; another LangChain request returned Google HTTP 503 with a high-demand error.
This isolates the observed failure to model generation/service capacity, not an
absent key or failed basic network connectivity. It does not guarantee there are
no other intermittent problems.

An authenticated HTTP request through a disposable instance of the real app API
also reached the 45-second provider timeout and returned HTTP 504. No real user
account, session or roster was modified by this smoke test. A control call to
gemini-3.1-flash-lite succeeded in 10.1 seconds. The configured site model stayed
gemini-3.8-flash / low pending user preference about a temporary switch.

Changes:
- Provider timeout is bounded at 45 seconds instead of 25.
- Provider overload, quota, auth/access and timeout errors map to distinct safe
  messages/statuses. Raw SDK errors/credentials are never forwarded.
- UI shows waiting status and an explicit Retry question button. No automatic
  retries or fallback-model charges were introduced. Existing quotas remain.
- Only final text blocks are exposed by the output parser; thought-marked and
  reasoning blocks from the SDK are omitted.
- Added an explicit `node scripts/check-assistant-live.mjs --live` smoke check.
  It makes one potentially billable real request against an isolated test DB.

Checks: assistant/tool tests, frontend/data checks and UI renderer tests passed.
Live Gemini 3.8 answer generation remains externally blocked by the observed
capacity/timeouts. Do not call it operational merely because the key is present.
