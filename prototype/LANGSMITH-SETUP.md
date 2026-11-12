# LangSmith connection

Installed official LangSmith CLI 0.3.9 from GitHub, with its release checksum
verified. The user authorized the default OAuth profile through the browser;
the CLI and LangSmith JS SDK reuse and refresh that profile. No API key or GitHub
password was copied into Playbook. The SDK is an explicit pinned dependency.

CLI executable: `C:\Users\anvit\AppData\Local\Programs\langsmith\bin\langsmith.exe`.
The directory was added to the user PATH for future terminals. T3 can invoke the
CLI directly from its terminal; no separate T3 plugin registration was required.
This is CLI access, not an installed MCP server.

Project: **Playbook Assistant**. A redacted connection trace was created and
retrieved with the authenticated CLI, confirming remote write and read access.

Local ignored settings enable `PLAYBOOK_LANGSMITH_TRACING=true`. To disable, set
it to false. The default in `.env.example` remains false. The project is selected
by `PLAYBOOK_LANGSMITH_PROJECT`. The runtime uses the OAuth profile on the host;
moving the website to a different machine does not transfer this authentication.

## Privacy and scope

Automatic LangChain/full-payload tracing stays disabled. The application writes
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
disabled so dependencies cannot silently include full messages.

## Use from T3

```powershell
langsmith auth info
langsmith traces list --project-id 1e46e201-dae3-412b-b623-88cc3c23660d --limit 5 --include-metadata
```

If authorization expires without a usable refresh token, run `langsmith auth
login` and approve the browser request. Never paste tokens into chat or run an
unfiltered `auth token` command in agent-visible output.

`npm run check:assistant` includes metadata-redaction/failure-isolation tests
using a fake client with no external requests. `node
scripts/check-assistant-live.mjs --live` separately makes one real Gemini request
through a disposable authenticated API instance and can incur provider charges.
