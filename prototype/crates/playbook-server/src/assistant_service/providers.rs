//! The command-line assistants a person can use, and what is known about each on this computer.

use playbook_core::assistant::validate_model_name;
use serde_json::{json, Value};

use super::AssistantError;

pub const EFFORTS: [&str; 3] = ["low", "medium", "high"];

pub struct Provider {
    pub id: &'static str,
    pub label: &'static str,
    pub login_hint: &'static str,
    /// Model IDs with their labels. The first is the default.
    pub models: &'static [(&'static str, &'static str)],
}

pub const PROVIDERS: [Provider; 3] = [
    Provider {
        id: "claude",
        label: "Claude Code",
        login_hint: "claude auth login",
        models: &[
            ("claude-opus-5-6", "Opus 5.6"),
            ("claude-sonnet-5-5", "Sonnet 5.5"),
            ("claude-haiku-5-5", "Haiku 5.5"),
        ],
    },
    Provider {
        id: "codex",
        label: "Codex CLI",
        login_hint: "codex login",
        models: &[
            ("", "Default model"),
            ("gpt-6.3-astra", "GPT-6.3 Astra"),
            ("gpt-6.2-sol", "GPT-6.2 Sol"),
            ("gpt-6.1-terra", "GPT-6.1 Terra"),
            ("gpt-6-luna", "GPT-6 Luna"),
        ],
    },
    Provider {
        id: "agy",
        label: "Antigravity (AGY)",
        login_hint: "agy login",
        models: &[
            ("gemini-4-neon", "Gemini Neon"),
            ("gemini-4-carbon", "Gemini Carbon"),
            ("gemini-4-hydrogen", "Gemini Hydrogen"),
        ],
    },
];

impl Provider {
    pub fn find(id: &str) -> Option<&'static Provider> {
        PROVIDERS.iter().find(|p| p.id == id)
    }

    pub fn has_model(&self, model: &str) -> bool {
        self.models.iter().any(|(id, _)| *id == model)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CliStatus {
    Missing,
    SignedOut,
    Ready,
}

#[derive(Clone)]
pub struct CliHealth {
    pub provider: &'static Provider,
    pub status: CliStatus,
    pub version: Option<String>,
    pub auth_detail: Option<String>,
    pub hint: Option<String>,
    /// Only known when the command runs on a paired computer.
    pub disconnected: Option<bool>,
}

impl CliHealth {
    pub fn usable(&self) -> bool {
        self.status == CliStatus::Ready
    }

    pub fn summary(&self) -> Value {
        json!({
            "id": self.provider.id,
            "label": self.provider.label,
            "installed": self.status != CliStatus::Missing,
            "auth": match self.status {
                CliStatus::Missing => "unknown",
                CliStatus::SignedOut => "unauthenticated",
                CliStatus::Ready => "authenticated",
            },
            "authDetail": self.auth_detail,
            "usable": self.usable(),
            "version": self.version,
            "hint": self.hint,
        })
    }

    /// The summary with what the settings page needs to offer a choice.
    pub fn details(&self) -> Value {
        let mut out = self.summary();
        out["cli"] = json!(self.provider.id);
        out["efforts"] = json!(EFFORTS);
        out["loginHint"] = json!(self.provider.login_hint);
        out["models"] =
            self.provider.models.iter().map(|(id, label)| json!({ "id": id, "label": label })).collect();
        if let Some(disconnected) = self.disconnected {
            out["disconnected"] = json!(disconnected);
        }
        out
    }
}

/// What answers this person's questions.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Active {
    None,
    Cli(Choice),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Choice {
    pub provider: String,
    pub model: String,
    pub effort: Option<String>,
}

impl Active {
    pub fn choice(&self) -> Option<&Choice> {
        match self {
            Self::None => None,
            Self::Cli(choice) => Some(choice),
        }
    }

    pub fn to_json(&self) -> Value {
        match self {
            Self::None => json!({ "mode": "none", "provider": null, "model": null, "effort": null }),
            Self::Cli(c) => json!({
                "mode": "cli", "provider": c.provider, "model": c.model, "effort": c.effort,
            }),
        }
    }
}

/// Reads a requested choice. A field that is absent gets its default; any other wrong value fails.
pub fn read_choice(body: &Value) -> Result<(&'static Provider, Choice), AssistantError> {
    let bad = |message: &str| AssistantError::provider_error(400, message);
    let provider = body["provider"].as_str().and_then(Provider::find);
    let provider = provider.ok_or_else(|| bad("Choose a supported CLI provider."))?;
    let effort = match body.get("effort") {
        None => "low",
        Some(value) => value
            .as_str()
            .filter(|effort| EFFORTS.contains(effort))
            .ok_or_else(|| bad("Invalid reasoning effort."))?,
    };
    let model = match body.get("model") {
        None => provider.models[0].0,
        Some(value) => value
            .as_str()
            .filter(|model| validate_model_name(provider.id, model))
            .ok_or_else(|| bad("Invalid CLI model name."))?,
    };
    let choice =
        Choice { provider: provider.id.into(), model: model.into(), effort: Some(effort.into()) };
    Ok((provider, choice))
}

pub struct Prompt<'a> {
    pub system: &'a str,
    pub user: &'a str,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Reply {
    pub text: String,
    pub input_tokens: i64,
    pub output_tokens: i64,
}
