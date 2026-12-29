# LangSmith connection

Installed official LangSmith CLI 0.3.9 from GitHub, with its release checksum
verified. The user authorized the default OAuth profile through the browser, and
the CLI reuses and refreshes that profile. The Rust server uses `LANGSMITH_API_KEY`
if set, or else the CLI's saved sign-in. It does not renew an expired sign-in: traces
stop until the CLI renews it, for example with `langsmith auth info`.

CLI executable: `C:\Users\anvit\AppData\Local\Programs\langsmith\bin\langsmith.exe`.
The directory was added to the user PATH for future terminals. T3 can invoke the
CLI directly from its terminal; no separate T3 plugin registration was required.
This is CLI access, not an installed MCP server.

Project: **Playbook Assistant**. A redacted connection trace was created and
retrieved with the authenticated CLI, confirming remote write and read access.

Tracing needs `PLAYBOOK_LANGSMITH_TRACING=true` in the environment or ignored
`.env.local`; it is off by default. The project is selected
by `PLAYBOOK_LANGSMITH_PROJECT`. `LANGSMITH_ENDPOINT` changes the API address.

## Privacy and scope

The application never traces full payloads. It writes
explicit metadata-only traces around model requests: task, model, thinking,
prompt version, character counts, tool names, success/error status, token counts
and elapsed run timing. It does not upload raw questions, evidence, rosters,
league names/IDs, other-user bids, emails, credentials, answers or model thoughts.
Provider errors become safe numeric error categories in traces.

Consequently these traces diagnose latency, routing and error status; they do
not permit inspecting the full prompt text. No evaluation/insights jobs,
scheduled analysis, model changes or paid-plan upgrade was created. Diagnostic
uploads themselves remain subject to LangSmith account limits.

Tracing failures do not fail the assistant. Network operations use short
timeouts and zero automatic retries. The assistant may spend a few additional
seconds creating/finishing its diagnostic trace. Global auto-tracing remains
absent, so no dependency can silently include full messages.

## Use from T3

```powershell
langsmith auth info
langsmith traces list --project-id 1e46e201-dae3-412b-b623-88cc3c23660d --limit 5 --include-metadata
```

If authorization expires without a usable refresh token, run `langsmith auth
login` and approve the browser request. Never paste tokens into chat or run an
unfiltered `auth token` command in agent-visible output.

A Rust test with a fake LangSmith server checks that only metadata is sent.
