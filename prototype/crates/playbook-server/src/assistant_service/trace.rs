//! Optional LangSmith traces, the old `assistant-tracing.mjs`. A trace holds counts, names and
//! status only: never the question, the evidence, the answer or a raw error. A failed trace
//! never fails an answer.

use std::path::PathBuf;
use std::time::Duration;

use chrono::{DateTime, Utc};
use playbook_core::assistant::PROMPT_VERSION;
use serde_json::{json, Value};

const DEFAULT_ENDPOINT: &str = "https://api.smith.langchain.com";

/// Present only with `PLAYBOOK_LANGSMITH_TRACING=true`.
#[derive(Debug, Clone, Default)]
pub struct LangsmithSettings {
    pub project: String,
    pub endpoint: Option<String>,
    pub api_key: Option<String>,
    pub workspace: Option<String>,
    /// Where `langsmith auth login` keeps its sign-in, and which profile to use.
    pub config_file: Option<PathBuf>,
    pub profile: Option<String>,
}

/// How requests reach LangSmith.
#[derive(Debug, PartialEq)]
struct Access {
    endpoint: String,
    header: (&'static str, String),
    workspace: Option<String>,
}

impl LangsmithSettings {
    /// `LANGSMITH_API_KEY`, or else the sign-in saved by the LangSmith CLI. An expired sign-in
    /// counts as none: only the CLI renews it, because it owns the file.
    fn access(&self) -> Option<Access> {
        let config: Value = (self.config_file.as_ref())
            .and_then(|file| std::fs::read_to_string(file).ok())
            .and_then(|text| serde_json::from_str(&text).ok())
            .unwrap_or_default();
        let filled = |value: &Value| value.as_str().map(str::trim).filter(|v| !v.is_empty()).map(str::to_owned);
        let name = self.profile.clone().or_else(|| filled(&config["current_profile"])).unwrap_or_else(|| "default".into());
        let profile = &config["profiles"][name];
        let oauth = &profile["oauth"];
        let expired = (oauth["expires_at"].as_str())
            .and_then(|at| DateTime::parse_from_rfc3339(at).ok())
            .is_some_and(|at| at <= Utc::now());
        let header = if let Some(key) = &self.api_key {
            ("x-api-key", key.clone())
        } else if let Some(token) = filled(&oauth["access_token"]) {
            if expired {
                return None;
            }
            ("authorization", format!("Bearer {token}"))
        } else {
            ("x-api-key", filled(&profile["api_key"])?)
        };
        let endpoint = self.endpoint.clone().or_else(|| filled(&profile["api_url"])).unwrap_or_else(|| DEFAULT_ENDPOINT.into());
        let workspace = self.workspace.clone().or_else(|| filled(&profile["workspace_id"]));
        Some(Access { endpoint: endpoint.trim_end_matches('/').to_owned(), header, workspace })
    }
}

pub(super) struct Details<'a> {
    pub task: Option<&'a str>,
    pub provider: &'a str,
    pub model: &'a str,
    pub effort: &'a str,
    pub question_chars: usize,
    pub evidence_chars: usize,
    pub has_league: bool,
    pub tools: Vec<&'a str>,
}

pub(super) enum Outcome {
    Answered { input_tokens: i64, output_tokens: i64, answer_chars: usize },
    Failed(u16),
}

/// A started trace.
pub(super) struct Trace {
    http: reqwest::Client,
    access: Access,
    id: String,
}

impl Trace {
    pub async fn start(settings: Option<&LangsmithSettings>, details: Details<'_>) -> Option<Self> {
        let settings = settings?;
        let started = async {
            let http = reqwest::Client::builder().timeout(Duration::from_millis(2500)).build().ok()?;
            let trace = Self { http, access: settings.access()?, id: uuid::Uuid::new_v4().to_string() };
            let body = json!({
                "id": trace.id,
                "name": "Playbook assistant",
                "run_type": "chain",
                "session_name": settings.project,
                "start_time": Utc::now().to_rfc3339(),
                "inputs": {
                    "task": details.task,
                    "model": details.model,
                    "thinking": details.effort,
                    "promptVersion": PROMPT_VERSION,
                    "questionChars": details.question_chars,
                    "evidenceChars": details.evidence_chars,
                    "hasLeague": details.has_league,
                    "tools": details.tools,
                },
                "tags": ["playbook", "redacted"],
                "extra": { "metadata": {
                    "mode": "cli",
                    "provider": details.provider,
                    "model": details.model,
                    "thinking": details.effort,
                    "promptVersion": PROMPT_VERSION,
                    "privacy": "metadata-only",
                } },
            });
            trace.send(reqwest::Method::POST, "/runs", &body).await.then_some(trace)
        }
        .await;
        if started.is_none() {
            tracing::warn!("assistant.trace_unavailable");
        }
        started
    }

    pub async fn finish(self, outcome: Outcome) {
        let (outputs, error) = match outcome {
            Outcome::Answered { input_tokens, output_tokens, answer_chars } => (
                json!({ "status": "success", "statusCode": null, "inputTokens": input_tokens,
                    "outputTokens": output_tokens, "answerChars": answer_chars }),
                None,
            ),
            Outcome::Failed(status) => (
                json!({ "status": "error", "statusCode": status, "inputTokens": null, "outputTokens": null, "answerChars": 0 }),
                Some(format!("Assistant error ({status})")),
            ),
        };
        let body = json!({ "end_time": Utc::now().to_rfc3339(), "outputs": outputs, "error": error });
        if !self.send(reqwest::Method::PATCH, &format!("/runs/{}", self.id), &body).await {
            tracing::warn!("assistant.trace_unfinished");
        }
    }

    async fn send(&self, method: reqwest::Method, path: &str, body: &Value) -> bool {
        let (name, value) = &self.access.header;
        let mut request = self.http.request(method, format!("{}{path}", self.access.endpoint)).header(*name, value).json(body);
        if let Some(workspace) = &self.access.workspace {
            request = request.header("x-tenant-id", workspace);
        }
        request.send().await.is_ok_and(|answer| answer.status().is_success())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_comes_first_then_the_saved_sign_in() {
        let file = std::env::temp_dir().join(format!("pb-langsmith-{}.json", uuid::Uuid::new_v4()));
        let save = |expires: &str| {
            let config = json!({ "current_profile": "home", "profiles": {
                "home": { "api_url": "https://eu.example/", "workspace_id": "w",
                    "oauth": { "access_token": "token", "refresh_token": "r", "expires_at": expires } },
                "work": { "api_key": "work-key" },
            } });
            std::fs::write(&file, config.to_string()).unwrap();
        };
        let mut settings = LangsmithSettings { config_file: Some(file.clone()), ..Default::default() };
        let header = |s: &LangsmithSettings| s.access().map(|a| a.header);

        save("2999-01-01T00:00:00Z");
        let saved = Access {
            endpoint: "https://eu.example".into(),
            header: ("authorization", "Bearer token".into()),
            workspace: Some("w".into()),
        };
        assert_eq!(settings.access(), Some(saved));
        save("2020-01-01T00:00:00Z");
        assert_eq!(settings.access(), None, "an expired sign-in is not sent");
        settings.profile = Some("work".into());
        assert_eq!(header(&settings), Some(("x-api-key", "work-key".into())));
        settings.api_key = Some("key".into());
        assert_eq!(header(&settings), Some(("x-api-key", "key".into())));
        std::fs::remove_file(&file).unwrap();
        settings.api_key = None;
        assert_eq!(settings.access(), None);
    }
}
