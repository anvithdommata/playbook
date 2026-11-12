# Live game test — October 29, 2026

Real provider requests during CAR at GB, regular-season Week 8. At 00:24:18 UTC ESPN reported 11:43 Q1, CAR 3 / GB 0. Combined football feed returned 154 actual rows, 9 numeric actuals, 9418 projection rows, partial=false. These are source rows, not guaranteed unique or scoring-equivalent league forecasts.

Authenticated shared-browser Yahoo sweep completed five pages, 112 distinct rostered offensive players, selected status=T / pos=O / S_W_8. Final observation 2026-10-30T00:25:24.735Z. Nine numeric scores included real zeroes; others remained missing. Sample observed values: Hubbard 2.40, Watson 1.40, Love 0.16. Scores are timestamped observations, not final results.

Passed capture through the audited Python adapter against the read-only real catalog: all 840 catalog rows preserved, 30 source identities mapped, 82 source identities unmatched; 2 usable numeric catalog references (0 and 0.16), 28 mapped rows missing points, 810 catalog identities missing Yahoo crosswalks. modelReady=0. Private snapshot/output saved only under ignored prototype/data/yahoo-rostered.json and yahoo-reference.json. No roster/account mutations or paid API requests. Inspection tab closed.

App restarted in terminal and health endpoint responded successfully. Yahoo fixture pagination/adapter checks also rerun successfully.

Not an unattended or end-to-end league scoring success: dedicated Playwright profile does not exist, Yahoo URL/audited-contract environment settings are absent, and no recurring collector was started. Existing shared-browser login worked, but it does not authenticate the dedicated profile. Yahoo references are not consumed as native league scoring. Most live source rows remain unmapped; model inference and cloud fallback operation remain unverified. No fake heartbeat-ready state or model output was written.
