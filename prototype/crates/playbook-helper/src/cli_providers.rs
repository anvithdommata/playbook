//! Finds, checks and runs the user's own `claude`, `codex` and `agy` command-line tools.
//! Mirrors `backend/assistant-cli-providers.mjs`.

use std::collections::HashMap;
use std::fs;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::Duration;

use regex::Regex;
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::{Child, Command};

pub type Env = HashMap<String, String>;

const PROBE_TIMEOUT: Duration = Duration::from_secs(10);
const RUN_TIMEOUT: Duration = Duration::from_secs(45);
const MAX_STDOUT: usize = 2 * 1024 * 1024;
const MAX_STDERR: usize = 64 * 1024;
const EFFORTS: [&str; 3] = ["low", "medium", "high"];
const API_KEYS: [&str; 6] = [
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "CODEX_API_KEY",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Provider {
    Claude,
    Codex,
    Agy,
}

impl Provider {
    pub fn from_id(id: &str) -> Option<Self> {
        match id {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "agy" => Some(Self::Agy),
            _ => None,
        }
    }

    /// The provider ID, which is also the name of its command.
    pub fn id(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Agy => "agy",
        }
    }

    fn models(self) -> &'static [&'static str] {
        match self {
            Self::Claude => &["claude-opus-5-6", "claude-sonnet-5-5", "claude-haiku-5-5"],
            // The empty name is Codex's own default model.
            Self::Codex => &["", "gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"],
            Self::Agy => &["gemini-4-neon", "gemini-4-carbon", "gemini-4-hydrogen"],
        }
    }

    pub fn supports(self, model: &str, effort: &str) -> bool {
        self.models().contains(&model) && EFFORTS.contains(&effort)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Prompt {
    pub provider: Provider,
    pub model: String,
    pub effort: String,
    pub system: String,
    pub user: String,
}

struct Cli {
    command: PathBuf,
    prefix_args: Vec<String>,
}

fn path_value(env: &Env) -> &str {
    env.iter()
        .find(|(key, _)| key.eq_ignore_ascii_case("PATH"))
        .map_or("", |(_, value)| value)
}

/// Never executes a batch or PowerShell script: only its quoted npm entry point is used.
fn find_cli(name: &str, env: &Env) -> Option<Cli> {
    let (separator, extensions): (char, &[&str]) = if cfg!(windows) {
        (';', &[".exe", ".cmd", ".bat", ".ps1"])
    } else {
        (':', &[""])
    };
    for raw in path_value(env).split(separator) {
        let dir = Path::new(raw.trim_matches('"'));
        if !dir.is_absolute() {
            continue;
        }
        for extension in extensions {
            let path = dir.join(format!("{name}{extension}"));
            if !is_runnable(&path) {
                continue;
            }
            if matches!(*extension, "" | ".exe") {
                return Some(Cli { command: path, prefix_args: vec![] });
            }
            if let Some(cli) = fs::read_to_string(&path).ok().and_then(|shim| read_shim(dir, &shim)) {
                return Some(cli);
            }
        }
    }
    None
}

fn is_runnable(path: &Path) -> bool {
    let Ok(meta) = fs::metadata(path) else { return false };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return false;
        }
    }
    meta.is_file()
}

fn read_shim(dir: &Path, shim: &str) -> Option<Cli> {
    static SCRIPT: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?i)"(?:%dp0%|\$basedir)[\\/]([^"\r\n]+\.[cm]?js)""#).unwrap());
    static NATIVE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?i)"%dp0%[\\/]([^"\r\n]+\.exe)""#).unwrap());

    let script = SCRIPT.captures(shim).map(|c| c.get(1).unwrap().as_str());
    let native = || {
        NATIVE
            .captures_iter(shim)
            .map(|c| c.get(1).unwrap().as_str())
            .find(|name| !name.eq_ignore_ascii_case("node.exe"))
    };
    let relative = script.or_else(native)?;
    let mut target = dir.to_path_buf();
    for part in relative.split(['\\', '/']) {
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

/// Removes terminal control sequences, with the same pattern Node uses.
fn clean(text: &str) -> String {
    static ANSI: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(concat!(
            r"[\x{1b}\x{9b}][\[\]()#;?]*(?:(?:(?:(?:;[-a-zA-Z0-9/#&.:=?%@~_]+)*",
            r"|[a-zA-Z0-9]+(?:;[-a-zA-Z0-9/#&.:=?%@~_]*)*)?(?:\x{07}|\x{1b}\\|\x{9c}))",
            r"|(?:(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-PR-TZcf-nq-uy=><~]))"
        ))
        .unwrap()
    });
    ANSI.replace_all(text, "").into_owned()
}

/// Checks one provider. The report holds nothing about the account itself.
pub async fn check(provider: Provider, env: &Env) -> Value {
    static VERSION: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?-u)\bv?[0-9]+(?:\.[0-9]+)+(?:-[\w.-]+)?").unwrap());

    let id = provider.id();
    let Some(cli) = find_cli(id, env) else {
        return json!({ "id": id, "installed": false, "usable": false, "version": null });
    };
    let probe = |args: &'static [&'static str]| {
        execute(&cli, args.iter().map(|a| a.to_string()).collect(), None, env, "", PROBE_TIMEOUT, std::future::pending())
    };
    let Ok(output) = probe(&["--version"]).await else {
        return json!({ "id": id, "installed": true, "usable": false, "version": null });
    };
    let text = clean(if output.stdout.is_empty() { &output.stderr } else { &output.stdout });
    let version = VERSION.find(&text).map(|m| m.as_str());
    let status = match provider {
        Provider::Claude => probe(&["auth", "status"]).await,
        Provider::Codex => probe(&["login", "status"]).await,
        Provider::Agy => probe(&["models"]).await,
    };
    let usable = status.is_ok_and(|status| status.success && signed_in(provider, &status));
    json!({ "id": id, "installed": true, "usable": usable, "version": version })
}

fn signed_in(provider: Provider, status: &Output) -> bool {
    let text = clean(&format!("{}\n{}", status.stdout, status.stderr)).to_lowercase();
    match provider {
        Provider::Claude => serde_json::from_str::<Value>(clean(&status.stdout).trim())
            .is_ok_and(|value| value["loggedIn"] == true),
        Provider::Codex => text.contains("logged in") && !text.contains("not logged in"),
        Provider::Agy => {
            !text.trim().is_empty()
                && !["please sign in", "not logged in", "not authenticated", "sign in to view"]
                    .iter()
                    .any(|phrase| text.contains(phrase))
        }
    }
}

/// A private working folder, removed when the call ends.
struct WorkDir(PathBuf);

impl WorkDir {
    fn create() -> Result<Self, String> {
        let dir = std::env::temp_dir().join(format!("playbook-cli-{}", uuid::Uuid::new_v4().simple()));
        fs::create_dir(&dir).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        fs::set_permissions(&dir, std::os::unix::fs::PermissionsExt::from_mode(0o700)).map_err(|e| e.to_string())?;
        Ok(Self(dir))
    }
}

impl Drop for WorkDir {
    fn drop(&mut self) {
        // Windows can hold the folder briefly after its process was stopped.
        for _ in 0..5 {
            if fs::remove_dir_all(&self.0).is_ok() {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
    }
}

/// Asks the provider once. Stops the command and everything it started when `cancel` completes.
pub async fn call(prompt: &Prompt, env: &Env, cancel: impl Future<Output = ()>) -> Result<String, String> {
    let cli = find_cli(prompt.provider.id(), env).ok_or("The CLI is not installed")?;
    let dir = WorkDir::create()?;
    let args = arguments(prompt, &dir.0)?;
    let input = match prompt.provider {
        Provider::Agy => format!("System instructions:\n{}\n\n{}", prompt.system, prompt.user),
        Provider::Claude | Provider::Codex => prompt.user.clone(),
    };
    let output = execute(&cli, args, Some(&dir.0), env, &input, RUN_TIMEOUT, cancel).await?;
    parse_output(prompt.provider, &output)
}

fn arguments(prompt: &Prompt, dir: &Path) -> Result<Vec<String>, String> {
    let Prompt { provider, model, effort, system, .. } = prompt;
    let mut args: Vec<String> = Vec::new();
    let mut add = |items: &[&str]| args.extend(items.iter().map(|s| s.to_string()));
    match provider {
        Provider::Codex => {
            add(&["exec", "--json", "--skip-git-repo-check", "--ignore-user-config"]);
            add(&["-c", "sandbox_mode=\"read-only\"", "-c", "approval_policy=\"never\"", "-c", "web_search=\"disabled\""]);
            add(&["-c", &format!("developer_instructions={}", json!(system))]);
            add(&["-c", &format!("model_reasoning_effort={}", json!(effort))]);
            for flag in [
                "shell_tool", "unified_exec", "apps", "plugins", "browser_use",
                "computer_use", "image_generation", "multi_agent", "in_app_browser",
            ] {
                add(&["--disable", flag]);
            }
            if !model.is_empty() {
                add(&["-m", model]);
            }
            add(&["-"]);
        }
        Provider::Agy => add(&[
            "-p", "--output-format", "json", "--disable-slash-commands", "--sandbox", "--mode", "plan",
            "--print-timeout", &format!("{}s", RUN_TIMEOUT.as_secs()), "--model", model, "--effort", effort,
        ]),
        Provider::Claude => {
            let (mcp, rules) = (dir.join("mcp.json"), dir.join("system-prompt.md"));
            fs::write(&mcp, r#"{"mcpServers":{}}"#).map_err(|e| e.to_string())?;
            fs::write(&rules, system).map_err(|e| e.to_string())?;
            add(&[
                "-p", "--output-format", "json", "--tools", "", "--strict-mcp-config",
                "--mcp-config", &mcp.to_string_lossy(), "--permission-mode", "dontAsk",
                "--setting-sources", "", "--system-prompt-file", &rules.to_string_lossy(),
                "--model", model, "--effort", effort,
            ]);
        }
    }
    Ok(args)
}

struct Output {
    success: bool,
    stdout: String,
    stderr: String,
}

async fn read_limited(mut reader: impl AsyncRead + Unpin, limit: usize) -> Result<String, String> {
    let mut bytes = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        match reader.read(&mut chunk).await.map_err(|e| e.to_string())? {
            0 => return Ok(String::from_utf8_lossy(&bytes).into_owned()),
            n if bytes.len() + n > limit => return Err("CLI output limit exceeded".into()),
            n => bytes.extend_from_slice(&chunk[..n]),
        }
    }
}

async fn execute(
    cli: &Cli,
    args: Vec<String>,
    dir: Option<&Path>,
    env: &Env,
    input: &str,
    time_limit: Duration,
    cancel: impl Future<Output = ()>,
) -> Result<Output, String> {
    // Probes and calls use the signed-in plan, never an API key.
    let env = env.iter().filter(|(key, _)| !API_KEYS.iter().any(|k| key.eq_ignore_ascii_case(k)));
    let mut command = Command::new(&cli.command);
    command
        .args(&cli.prefix_args)
        .args(args)
        .env_clear()
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    if let Some(dir) = dir {
        command.current_dir(dir);
    }
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    #[cfg(unix)]
    command.process_group(0);

    let mut child = command.spawn().map_err(|e| e.to_string())?;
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
        let status = child.wait().await.map_err(|e| e.to_string())?;
        Ok(Output { success: status.success(), stdout, stderr })
    };
    let result = tokio::select! {
        result = work => result,
        () = tokio::time::sleep(time_limit) => Err("CLI timeout".into()),
        () = cancel => Err("Cancelled".into()),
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

fn is_truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64() != Some(0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

fn parse_output(provider: Provider, output: &Output) -> Result<String, String> {
    let raw = clean(&output.stdout).trim().to_string();
    let mut events: Vec<Value> = match serde_json::from_str(&raw) {
        Ok(Value::Array(items)) => items,
        Ok(value) => vec![value],
        Err(_) => raw.lines().filter_map(|line| serde_json::from_str(line).ok()).collect(),
    };
    events.retain(Value::is_object);
    let failed = events.iter().any(|e| {
        is_truthy(&e["is_error"]) || is_truthy(&e["error"]) || e["type"] == "error" || e["type"] == "turn.failed"
    });
    if !output.success || failed {
        return Err("The CLI could not complete the request".into());
    }
    let mut text = String::new();
    for e in &events {
        match provider {
            Provider::Codex => {
                if e["type"] == "item.completed" && e["item"]["type"] == "agent_message" {
                    if let Some(answer) = e["item"]["text"].as_str().filter(|t| !t.is_empty()) {
                        text = answer.into();
                    }
                }
            }
            Provider::Claude => {
                if let Some(answer) = e["result"].as_str() {
                    text = answer.into();
                }
            }
            Provider::Agy => {
                let fields = ["result", "response", "text", "output", "content"].map(|key| &e[key]);
                let value = fields.into_iter().find(|v| !v.is_null()).unwrap_or(&e["message"]["content"]);
                if let Some(answer) = value.as_str() {
                    text = answer.into();
                } else if let Some(blocks) = value.as_array() {
                    let parts: Vec<&str> = blocks
                        .iter()
                        .filter(|b| b["type"] == "text" && b["thought"] != true)
                        .filter_map(|b| b["text"].as_str())
                        .collect();
                    if !parts.is_empty() {
                        text = parts.join("\n");
                    }
                }
            }
        }
    }
    let bare_answer = events.first().is_none_or(|e| {
        e["answer"].is_string() || e["clarify"].is_string() || e["offTopic"] == true
    });
    if provider != Provider::Codex && bare_answer {
        text = raw;
    }
    match text.trim() {
        "" => Err("The CLI returned no answer".into()),
        answer => Ok(answer.into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(provider: Provider, stdout: &str) -> Result<String, String> {
        parse_output(provider, &Output { success: true, stdout: stdout.into(), stderr: String::new() })
    }

    #[test]
    fn reads_each_providers_answer() {
        assert_eq!(parse(Provider::Claude, r#"{"result":" hi ","usage":{}}"#).unwrap(), "hi");
        assert_eq!(
            parse(
                Provider::Codex,
                "{\"type\":\"thread.started\"}\n{\"type\":\"item.completed\",\"item\":{\"type\":\"agent_message\",\"text\":\"yes\"}}\n{\"type\":\"turn.completed\"}"
            )
            .unwrap(),
            "yes"
        );
        let blocks = r#"{"result":null,"content":[{"type":"text","text":"plan","thought":true},{"type":"text","text":"a"},{"type":"text","text":"b"}]}"#;
        assert_eq!(parse(Provider::Agy, blocks).unwrap(), "a\nb");
        assert_eq!(parse(Provider::Agy, r#"{"answer":"kept whole"}"#).unwrap(), r#"{"answer":"kept whole"}"#);
        assert_eq!(parse(Provider::Claude, "\x1b[32mplain text\x1b[0m").unwrap(), "plain text");
    }

    #[test]
    fn rejects_failures_and_empty_answers() {
        for bad in [r#"{"result":"x","is_error":true}"#, r#"{"result":"x","error":"no"}"#, r#"{"type":"turn.failed"}"#, ""] {
            assert!(parse(Provider::Claude, bad).is_err(), "{bad}");
        }
        assert!(parse(Provider::Claude, r#"{"result":"x","error":""}"#).is_ok());
        let exited = Output { success: false, stdout: r#"{"result":"x"}"#.into(), stderr: String::new() };
        assert!(parse_output(Provider::Claude, &exited).is_err());
    }

    #[test]
    fn shims_only_resolve_inside_their_folder() {
        let dir = std::env::temp_dir().join(format!("playbook-shim-{}", uuid::Uuid::new_v4()));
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
        let mut prompt = Prompt {
            provider: Provider::Codex,
            model: String::new(),
            effort: "low".into(),
            system: "a \"rule\"".into(),
            user: "q".into(),
        };
        let dir = std::env::temp_dir();
        let codex = arguments(&prompt, &dir).unwrap();
        assert!(codex.contains(&"developer_instructions=\"a \\\"rule\\\"\"".to_string()));
        assert!(!codex.contains(&"-m".to_string()));
        assert_eq!(codex.iter().filter(|a| *a == "--disable").count(), 9);
        prompt.provider = Provider::Agy;
        prompt.model = "gemini-4-neon".into();
        let agy = arguments(&prompt, &dir).unwrap().join(" ");
        assert!(agy.contains("--sandbox --mode plan --print-timeout 45s --model gemini-4-neon --effort low"));
    }
}
