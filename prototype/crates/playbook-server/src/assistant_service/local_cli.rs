//! Finds, checks and runs the `claude`, `codex` and `agy` commands installed next to the server.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use futures_util::future::join_all;
use playbook_core::js as core_js;
use regex::Regex;
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;
use tokio_util::sync::CancellationToken;

use super::providers::{Choice, CliHealth, CliStatus, Prompt, Provider, Reply, PROVIDERS};
use super::AssistantError;
use crate::js;
use crate::security::random_hex;

const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const RUN_TIMEOUT: Duration = Duration::from_secs(45);
const HEALTH_LASTS: Duration = Duration::from_secs(30);
const MAX_STDOUT: usize = 2 * 1024 * 1024;
const MAX_STDERR: usize = 64 * 1024;
const API_KEYS: [&str; 6] = [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "CODEX_API_KEY",
];

type Cached = Mutex<Option<(Instant, CliHealth)>>;

#[derive(Default)]
pub struct LocalCli {
    /// The last check of each provider. Held during a check, so callers share one.
    health: [Cached; 3],
}

impl LocalCli {
    pub async fn check_all(&self) -> Vec<CliHealth> {
        join_all(PROVIDERS.iter().zip(&self.health).map(|(provider, cached)| async move {
            let mut cached = cached.lock().await;
            if let Some((at, health)) = &*cached {
                if at.elapsed() < HEALTH_LASTS {
                    return health.clone();
                }
            }
            let health = probe(provider).await;
            *cached = Some((Instant::now(), health.clone()));
            health
        }))
        .await
    }

    pub async fn forget(&self) {
        for cached in &self.health {
            *cached.lock().await = None;
        }
    }

    /// Asks once. Stops the command and everything it started when `cancel` fires.
    pub async fn call(
        &self,
        choice: &Choice,
        prompt: &Prompt<'_>,
        cancel: &CancellationToken,
    ) -> Result<Reply, AssistantError> {
        let provider = Provider::find(&choice.provider)
            .ok_or_else(|| AssistantError::provider_error(400, "Choose a supported CLI provider."))?;
        let cli = find_cli(provider.id).ok_or_else(|| {
            AssistantError::provider_error(503, format!("Install {} and refresh providers.", provider.label))
        })?;
        let dir = std::env::temp_dir().join(format!("playbook-cli-{}", random_hex(16)));
        let ran = run_in(&dir, &cli, choice, prompt, cancel).await;
        remove_dir(&dir).await;
        let output = ran.map_err(|error| match error {
            RunError::TimedOut => AssistantError::provider_error(
                504,
                format!(
                    "{} did not respond within {} seconds. You can retry manually; no automatic retry or model switch was made.",
                    provider.label,
                    RUN_TIMEOUT.as_secs()
                ),
            ),
            RunError::Cancelled | RunError::Failed(_) => AssistantError::unexpected(error.to_string()),
        })?;
        read_reply(provider, &output)
    }
}

struct Cli {
    command: PathBuf,
    prefix_args: Vec<String>,
}

/// Never executes a batch or PowerShell script: only its quoted npm entry point is used.
fn find_cli(name: &str) -> Option<Cli> {
    let extensions: &[&str] = if cfg!(windows) { &["exe", "cmd", "bat", "ps1"] } else { &[""] };
    for dir in std::env::split_paths(&std::env::var_os("PATH")?).filter(|dir| dir.is_absolute()) {
        for extension in extensions {
            let path = dir.join(name).with_extension(extension);
            if !is_runnable(&path) {
                continue;
            }
            if matches!(*extension, "" | "exe") {
                return Some(Cli { command: path, prefix_args: vec![] });
            }
            if let Some(cli) = fs::read_to_string(&path).ok().and_then(|shim| read_shim(&dir, &shim)) {
                return Some(cli);
            }
        }
    }
    None
}

fn is_runnable(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else { return false };
    #[cfg(unix)]
    if std::os::unix::fs::PermissionsExt::mode(&meta.permissions()) & 0o111 == 0 {
        return false;
    }
    meta.is_file()
}

fn read_shim(dir: &Path, shim: &str) -> Option<Cli> {
    static SCRIPT: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)"(?:%dp0%|\$basedir)[\\/]([^"\r\n]+\.[cm]?js)""#).expect("valid pattern")
    });
    static NATIVE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)"%dp0%[\\/]([^"\r\n]+\.exe)""#).expect("valid pattern")
    });
    let script = SCRIPT.captures(shim).map(|found| found.extract::<1>().1[0]);
    let native = || {
        NATIVE
            .captures_iter(shim)
            .map(|found| found.extract::<1>().1[0])
            .find(|name| !name.eq_ignore_ascii_case("node.exe"))
    };
    let mut target = dir.to_path_buf();
    for part in script.or_else(native)?.split(['\\', '/']) {
        if part.is_empty() || part == "." || part == ".." || part.contains(':') {
            return None;
        }
        target.push(part);
    }
    if !target.is_file() {
        return None;
    }
    if script.is_none() {
        return Some(Cli { command: target, prefix_args: vec![] });
    }
    let sibling = dir.join("node.exe");
    Some(Cli {
        command: if sibling.is_file() { sibling } else { "node".into() },
        prefix_args: vec![target.to_string_lossy().into_owned()],
    })
}

/// Text without terminal control sequences.
fn clean(text: &str) -> String {
    static ANSI: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"[\x{1b}\x{9b}][\[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z0-9/#&.:=?%@~_]+)*",
            r"|[a-zA-Z0-9]+(?:;[-a-zA-Z0-9/#&.:=?%@~_]*)*)?(?:\x{07}|\x{1b}\\|\x{9c}))",
            r"|(?:(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-PR-TZcf-nq-uy=><~]))"
        ))
        .expect("valid pattern")
    });
    ANSI.replace_all(text, "").into_owned()
}

async fn probe(provider: &'static Provider) -> CliHealth {
    static VERSION: LazyLock<Regex> =
        LazyLock::new(|| core_js::regex(r"\bv?\d+(?:\.\d+)+(?:-[\w.-]+)?"));
    let mut health = CliHealth {
        provider,
        status: CliStatus::Missing,
        version: None,
        auth_detail: None,
        hint: Some(format!("Install {}", provider.label)),
        disconnected: None,
    };
    let Some(cli) = find_cli(provider.id) else { return health };
    health.status = CliStatus::SignedOut;
    health.hint = Some(format!("Sign in: {}", provider.login_hint));
    let never = CancellationToken::new();
    let run = |args: &[&str]| {
        let args = args.iter().map(|arg| arg.to_string()).collect();
        execute(&cli, args, None, "", PROBE_TIMEOUT, &never)
    };
    let Ok(version) = run(&["--version"]).await else { return health };
    let text = clean(if version.stdout.is_empty() { &version.stderr } else { &version.stdout });
    health.version = VERSION.find(&text).map(|found| found.as_str().to_string());
    let status = match provider.id {
        "claude" => run(&["auth", "status"]).await,
        "codex" => run(&["login", "status"]).await,
        _ => run(&["models"]).await,
    };
    if let Some(detail) = status.ok().and_then(|status| signed_in(provider, &status)) {
        health.status = CliStatus::Ready;
        health.auth_detail = Some(detail);
        health.hint = None;
    }
    health
}

/// A short description of the signed-in account, or `None` when nobody is signed in.
fn signed_in(provider: &Provider, status: &Output) -> Option<String> {
    // Only known account words may leave the host.
    static KNOWN: LazyLock<Regex> = LazyLock::new(|| {
        core_js::regex(r"^(?i:claude\.ai|oauth|pro|max|team|enterprise|free|firstParty|bedrock|vertex|api_key|max_5x|max_20x)$")
    });
    if !status.success {
        return None;
    }
    let text = clean(&format!("{}\n{}", status.stdout, status.stderr)).to_lowercase();
    match provider.id {
        "claude" => {
            let account: Value = serde_json::from_str(clean(&status.stdout).trim()).ok()?;
            if account["loggedIn"] != true {
                return None;
            }
            let mut labels: Vec<&str> = Vec::new();
            for key in ["authMethod", "subscriptionType", "planTier", "apiProvider"] {
                if let Some(label) = account[key].as_str().filter(|label| KNOWN.is_match(label)) {
                    if !labels.contains(&label) {
                        labels.push(label);
                    }
                }
            }
            Some(if labels.is_empty() { "Claude account".into() } else { labels.join(" ") })
        }
        "codex" => {
            if !text.contains("logged in") || text.contains("not logged in") {
                return None;
            }
            Some(if text.contains("chatgpt") { "ChatGPT" } else { "Codex account" }.into())
        }
        _ => {
            let refused =
                ["please sign in", "not logged in", "not authenticated", "sign in to view"];
            if text.trim().is_empty() || refused.iter().any(|phrase| text.contains(phrase)) {
                return None;
            }
            Some("Antigravity account".into())
        }
    }
}

async fn run_in(
    dir: &Path,
    cli: &Cli,
    choice: &Choice,
    prompt: &Prompt<'_>,
    cancel: &CancellationToken,
) -> Result<Output, RunError> {
    fs::create_dir(dir)?;
    #[cfg(unix)]
    fs::set_permissions(dir, std::os::unix::fs::PermissionsExt::from_mode(0o700))?;
    let args = arguments(choice, prompt.system, dir)?;
    let input = if choice.provider == "agy" {
        format!("System instructions:\n{}\n\n{}", prompt.system, prompt.user)
    } else {
        prompt.user.to_string()
    };
    execute(cli, args, Some(dir), &input, RUN_TIMEOUT, cancel).await
}

/// Windows can hold the folder briefly after its process was stopped.
async fn remove_dir(dir: &Path) {
    for _ in 0..5 {
        if tokio::fs::remove_dir_all(dir).await.is_ok() || !dir.exists() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

fn arguments(choice: &Choice, system: &str, dir: &Path) -> Result<Vec<String>, RunError> {
    let effort = choice.effort.as_deref();
    let mut args: Vec<String> = Vec::new();
    let mut add = |items: &[&str]| args.extend(items.iter().map(|item| item.to_string()));
    if choice.provider == "codex" {
        add(&["exec", "--json", "--skip-git-repo-check", "--ignore-user-config"]);
        add(&["-c", "sandbox_mode=\"read-only\"", "-c", "approval_policy=\"never\""]);
        add(&["-c", "web_search=\"disabled\""]);
        add(&["-c", &format!("developer_instructions={}", json!(system))]);
        add(&["-c", &format!("model_reasoning_effort={}", json!(effort.unwrap_or("low")))]);
        for flag in [
            "shell_tool", "unified_exec", "apps", "plugins", "browser_use", "computer_use",
            "image_generation", "multi_agent", "in_app_browser",
        ] {
            add(&["--disable", flag]);
        }
        if !choice.model.is_empty() {
            add(&["-m", &choice.model]);
        }
        add(&["-"]);
        return Ok(args);
    }
    if choice.provider == "agy" {
        add(&["-p", "--output-format", "json", "--disable-slash-commands", "--sandbox"]);
        add(&["--mode", "plan", "--print-timeout", &format!("{}s", RUN_TIMEOUT.as_secs())]);
    } else {
        let (mcp, rules) = (dir.join("mcp.json"), dir.join("system-prompt.md"));
        fs::write(&mcp, r#"{"mcpServers":{}}"#)?;
        fs::write(&rules, system)?;
        add(&["-p", "--output-format", "json", "--tools", "", "--strict-mcp-config"]);
        add(&["--mcp-config", &mcp.to_string_lossy(), "--permission-mode", "dontAsk"]);
        add(&["--setting-sources", "", "--system-prompt-file", &rules.to_string_lossy()]);
    }
    add(&["--model", &choice.model]);
    if let Some(effort) = effort {
        add(&["--effort", effort]);
    }
    Ok(args)
}

struct Output {
    success: bool,
    stdout: String,
    stderr: String,
}

#[derive(Debug, thiserror::Error)]
enum RunError {
    #[error("CLI timeout")]
    TimedOut,
    #[error("CLI cancelled")]
    Cancelled,
    #[error("CLI failed: {0}")]
    Failed(#[from] std::io::Error),
}

async fn read_limited(mut from: impl AsyncRead + Unpin, limit: usize) -> std::io::Result<String> {
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        match from.read(&mut chunk).await? {
            0 => return Ok(String::from_utf8_lossy(&bytes).into_owned()),
            n if bytes.len() + n > limit => {
                return Err(std::io::Error::other("CLI output limit exceeded"));
            }
            n => bytes.extend_from_slice(&chunk[..n]),
        }
    }
}

async fn execute(
    cli: &Cli,
    args: Vec<String>,
    dir: Option<&Path>,
    input: &str,
    limit: Duration,
    cancel: &CancellationToken,
) -> Result<Output, RunError> {
    let mut command = Command::new(&cli.command);
    command
        .args(&cli.prefix_args)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    // Checks and calls use the signed-in plan, never an API key.
    for (key, _) in std::env::vars_os() {
        if API_KEYS.iter().any(|secret| key.eq_ignore_ascii_case(secret)) {
            command.env_remove(key);
        }
    }
    if let Some(dir) = dir {
        command.current_dir(dir);
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    #[cfg(unix)]
    command.process_group(0);

    let mut child = command.spawn()?;
    let mut stdin = child.stdin.take().expect("stdin is piped");
    let stdout = child.stdout.take().expect("stdout is piped");
    let stderr = child.stderr.take().expect("stderr is piped");
    let write = async {
        // The command may close its input early, for example when it is not signed in.
        let _ = stdin.write_all(input.as_bytes()).await;
        drop(stdin);
        Ok(())
    };
    let work = async {
        let (stdout, stderr, ()) =
            tokio::try_join!(read_limited(stdout, MAX_STDOUT), read_limited(stderr, MAX_STDERR), write)?;
        Ok(Output { success: child.wait().await?.success(), stdout, stderr })
    };
    let result = tokio::select! {
        result = work => result.map_err(RunError::Failed),
        () = tokio::time::sleep(limit) => Err(RunError::TimedOut),
        () = cancel.cancelled() => Err(RunError::Cancelled),
    };
    if result.is_err() {
        stop_tree(&mut child).await;
    }
    result
}

/// Stops the command and its descendants.
async fn stop_tree(child: &mut Child) {
    if let Some(pid) = child.id() {
        let mut killer = if cfg!(windows) {
            let mut taskkill = Command::new("taskkill");
            taskkill.args(["/PID", &pid.to_string(), "/T", "/F"]);
            taskkill
        } else {
            let mut kill = Command::new("kill");
            kill.args(["-KILL", "--", &format!("-{pid}")]);
            kill
        };
        #[cfg(windows)]
        killer.creation_flags(0x0800_0000);
        let _ = killer.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status().await;
    }
    let _ = child.kill().await;
}

fn read_reply(provider: &Provider, output: &Output) -> Result<Reply, AssistantError> {
    static LIMITED: LazyLock<Regex> =
        LazyLock::new(|| core_js::regex(r"(?i)rate.limit|quota|too many requests|\b429\b"));
    static SIGNED_OUT: LazyLock<Regex> =
        LazyLock::new(|| core_js::regex(r"(?i)auth|sign in|login|log in|logged in|\b40[13]\b"));

    let raw = clean(&output.stdout).trim().to_string();
    let mut events: Vec<Value> = match serde_json::from_str(&raw) {
        Ok(Value::Array(items)) => items,
        Ok(value) => vec![value],
        Err(_) => raw.lines().filter_map(|line| serde_json::from_str(line).ok()).collect(),
    };
    events.retain(Value::is_object);
    let failed = events.iter().any(|e| {
        js::truthy(&e["is_error"]) || js::truthy(&e["error"]) || e["type"] == "error" || e["type"] == "turn.failed"
    });
    if !output.success || failed {
        let details = format!("{}\n{raw}", output.stderr);
        return Err(if LIMITED.is_match(&details) {
            AssistantError::provider_error(429, format!("{} reached its usage limit. Try again later.", provider.label))
        } else if SIGNED_OUT.is_match(&details) {
            AssistantError::provider_error(503, format!("Sign in: {}", provider.login_hint))
        } else {
            AssistantError::provider_error(
                502,
                format!("{} could not complete the request. Check the selected model.", provider.label),
            )
        });
    }

    let mut text = String::new();
    let mut usage = &Value::Null;
    for e in &events {
        if provider.id == "codex" {
            let item = &e["item"];
            if e["type"] == "item.completed" && item["type"] == "agent_message" {
                if let Some(answer) = item["text"].as_str().filter(|answer| !answer.is_empty()) {
                    text = answer.into();
                }
            }
            if e["type"] == "turn.completed" {
                usage = &e["usage"];
            }
            continue;
        }
        let value = if provider.id == "claude" {
            &e["result"]
        } else {
            ["result", "response", "text", "output", "content"]
                .map(|key| &e[key])
                .into_iter()
                .find(|value| !value.is_null())
                .unwrap_or(&e["message"]["content"])
        };
        if let Some(answer) = value.as_str() {
            text = answer.into();
        } else if let (Some(blocks), "agy") = (value.as_array(), provider.id) {
            let parts: Vec<&str> = blocks
                .iter()
                .filter(|b| b["type"] == "text" && b["thought"] != true)
                .filter_map(|b| b["text"].as_str())
                .collect();
            if !parts.is_empty() {
                text = parts.join("\n");
            }
        }
        if js::truthy(&e["usage"]) {
            usage = &e["usage"];
        }
    }
    // The model's own JSON answer, printed without the command's wrapper.
    let bare = events.first().is_none_or(|e| {
        e["answer"].is_string() || e["clarify"].is_string() || e["offTopic"] == true
    });
    if provider.id != "codex" && bare {
        text = raw;
    }
    let text = text.trim();
    if text.is_empty() {
        return Err(AssistantError::provider_error(502, format!("{} returned no answer.", provider.label)));
    }
    let count = |keys: [&str; 3]| {
        let value = keys.map(|key| &usage[key]).into_iter().find(|value| !value.is_null());
        value.and_then(Value::as_f64).and_then(|n| js::integer(n, 0, i64::MAX)).unwrap_or(0)
    };
    Ok(Reply {
        text: text.into(),
        input_tokens: count(["input_tokens", "prompt_tokens", "inputTokens"]),
        output_tokens: count(["output_tokens", "completion_tokens", "outputTokens"]),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn provider(id: &str) -> &'static Provider {
        Provider::find(id).unwrap()
    }
    fn read(id: &str, success: bool, stdout: &str, stderr: &str) -> Result<Reply, (u16, String)> {
        let output = Output { success, stdout: stdout.into(), stderr: stderr.into() };
        read_reply(provider(id), &output).map_err(|e| (e.status, e.message))
    }

    #[test]
    fn reads_answers_and_usage() {
        let claude = read("claude", true, r#"{"result":" hi ","usage":{"input_tokens":3,"output_tokens":-1}}"#, "");
        assert_eq!(claude.unwrap(), Reply { text: "hi".into(), input_tokens: 3, output_tokens: 0 });
        let codex = "{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"yes\"}}\n{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":7,\"output_tokens\":2}}";
        assert_eq!(read("codex", true, codex, "").unwrap(), Reply { text: "yes".into(), input_tokens: 7, output_tokens: 2 });
        let agy = r#"{"content":[{"type":"text","text":"plan","thought":true},{"type":"text","text":"a"},{"type":"text","text":"b"}],"usage":{"prompt_tokens":4}}"#;
        assert_eq!(read("agy", true, agy, "").unwrap(), Reply { text: "a\nb".into(), input_tokens: 4, output_tokens: 0 });
        let bare = r#"{"answer":"kept whole"}"#;
        assert_eq!(read("agy", true, bare, "").unwrap().text, bare);
        assert_eq!(read("claude", true, "\x1b[32mplain\x1b[0m", "").unwrap().text, "plain");
    }

    #[test]
    fn explains_failures_without_the_details() {
        assert_eq!(read("codex", false, "", "HTTP 429 secret").unwrap_err().0, 429);
        assert_eq!(read("claude", false, "", "401").unwrap_err(), (503, "Sign in: claude auth login".into()));
        let failed = read("claude", true, r#"{"result":"x","is_error":true}"#, "").unwrap_err();
        assert_eq!(failed, (502, "Claude Code could not complete the request. Check the selected model.".into()));
        assert_eq!(read("claude", true, "", "").unwrap_err().1, "Claude Code returned no answer.");
        assert!(read("claude", true, r#"{"result":"x","error":""}"#, "").is_ok());
    }

    #[test]
    fn names_only_known_account_words() {
        let status = |stdout: &str| Output { success: true, stdout: stdout.into(), stderr: String::new() };
        let claude = r#"{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max","planTier":"me@private.test"}"#;
        assert_eq!(signed_in(provider("claude"), &status(claude)).unwrap(), "claude.ai max");
        assert_eq!(signed_in(provider("claude"), &status(r#"{"loggedIn":false}"#)), None);
        assert_eq!(signed_in(provider("codex"), &status("Not logged in")), None);
        assert_eq!(signed_in(provider("codex"), &status("Logged in using ChatGPT")).unwrap(), "ChatGPT");
        assert_eq!(signed_in(provider("agy"), &status("Please sign in")), None);
    }

    #[test]
    fn shims_only_resolve_inside_their_folder() {
        let dir = std::env::temp_dir().join(format!("playbook-shim-{}", random_hex(8)));
        fs::create_dir_all(dir.join("lib")).unwrap();
        fs::write(dir.join("lib/run.js"), "").unwrap();
        fs::write(dir.join("tool.exe"), "").unwrap();
        let script = read_shim(&dir, "\"%dp0%\\node.exe\"  \"%dp0%\\lib\\run.js\" %*").unwrap();
        assert_eq!(script.command, PathBuf::from("node"));
        assert_eq!(script.prefix_args, [dir.join("lib").join("run.js").to_string_lossy()]);
        let native = read_shim(&dir, "\"%dp0%\\node.exe\" \"%dp0%\\tool.exe\"").unwrap();
        assert_eq!(native.command, dir.join("tool.exe"));
        for bad in ["\"%dp0%\\..\\run.js\"", "\"%dp0%\\lib\\missing.js\"", "\"C:\\run.js\"", "start calc.exe"] {
            assert!(read_shim(&dir, bad).is_none(), "{bad}");
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn arguments_keep_tools_off() {
        let choice = |provider: &str, model: &str| Choice {
            provider: provider.into(),
            model: model.into(),
            effort: Some("low".into()),
        };
        let dir = std::env::temp_dir();
        let codex = arguments(&choice("codex", ""), "a \"rule\"", &dir).unwrap();
        assert!(codex.contains(&"developer_instructions=\"a \\\"rule\\\"\"".to_string()));
        assert!(!codex.contains(&"-m".to_string()));
        assert_eq!(codex.iter().filter(|arg| *arg == "--disable").count(), 9);
        let agy = arguments(&choice("agy", "gemini-4-neon"), "", &dir).unwrap().join(" ");
        assert!(agy.ends_with("--sandbox --mode plan --print-timeout 45s --model gemini-4-neon --effort low"));
    }
}
