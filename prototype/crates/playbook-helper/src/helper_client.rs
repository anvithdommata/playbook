//! Connects this computer to a Playbook site so its assistant can use the user's own CLI plan.
//! Mirrors `helper/playbook-helper.mjs`.

use std::fs;
use std::future::Future;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use futures_util::{future, SinkExt, StreamExt};
use playbook_core::state_machines::{HelperClientEvent, HelperClientState};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;
use tokio::sync::watch;
use tokio::task::JoinSet;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, WebSocketConfig};
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async_with_config, MaybeTlsStream, WebSocketStream};
use url::Url;

use crate::cli_providers::{call, check, Env, Prompt, Provider};

const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
const HEALTH_INTERVAL: Duration = Duration::from_secs(35);
const MAX_MESSAGE: usize = 256 * 1024;
const MAX_PROMPT: usize = 128 * 1024;

pub const CLOSE_UNPAIRED: u16 = 4001;
pub const CLOSE_ALREADY_CONNECTED: u16 = 4002;
pub const CLOSE_VIOLATION: u16 = 1008;
/// The connection ended without a closing message.
pub const CLOSE_LOST: u16 = 1006;

/// The helper address of a site. Plain HTTP is only accepted for this computer.
pub fn endpoint(site: &str) -> Result<Url, String> {
    let refused = || "Use an HTTPS site origin.".to_string();
    let mut url = Url::parse(site).map_err(|_| refused())?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    let scheme = match url.scheme() {
        "https" => "wss",
        "http" if local => "ws",
        _ => return Err(refused()),
    };
    if !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some_and(|q| !q.is_empty())
        || url.fragment().is_some_and(|f| !f.is_empty())
    {
        return Err(refused());
    }
    url.set_scheme(scheme).map_err(|()| refused())?;
    url.set_path("/helper");
    Ok(url)
}

#[derive(Debug, Clone)]
pub enum Credentials {
    Token(String),
    Code(String),
}

impl Credentials {
    fn message(&self) -> Value {
        match self {
            Self::Token(token) => json!({ "token": token }),
            Self::Code(code) => json!({ "code": code }),
        }
    }
}

fn is_hex(text: &str, length: usize) -> bool {
    text.len() == length && text.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn is_pairing_code(code: &str) -> bool {
    let hex = |part: &str| part.bytes().all(|b| matches!(b, b'0'..=b'9' | b'A'..=b'F'));
    code.split_once('-').is_some_and(|(a, b)| a.len() == 8 && b.len() == 12 && hex(a) && hex(b))
}

/// True when the message has exactly these fields.
fn exact(message: &Value, fields: &[&str]) -> bool {
    message.as_object().is_some_and(|m| m.len() == fields.len() && fields.iter().all(|f| m.contains_key(*f)))
}

#[derive(Debug, PartialEq)]
enum Request {
    Run { id: String, prompt: Prompt },
    Cancel { id: String },
}

fn read_request(message: &Value) -> Option<Request> {
    let text = |key: &str| message[key].as_str().map(str::to_string);
    let id = text("id").filter(|id| is_hex(id, 32))?;
    if exact(message, &["id", "type"]) && message["type"] == "cancel" {
        return Some(Request::Cancel { id });
    }
    if !exact(message, &["effort", "id", "model", "provider", "system", "type", "user"]) || message["type"] != "run" {
        return None;
    }
    let prompt = Prompt {
        provider: Provider::from_id(message["provider"].as_str()?)?,
        model: text("model")?,
        effort: text("effort")?,
        system: text("system")?,
        user: text("user")?,
    };
    (prompt.provider.supports(&prompt.model, &prompt.effort) && prompt.system.len() + prompt.user.len() <= MAX_PROMPT)
        .then_some(Request::Run { id, prompt })
}

/// The providers this site may ask for, and the new device token when pairing.
fn read_ready(message: &Value, credentials: &Credentials) -> Option<(Vec<Provider>, Option<String>)> {
    let token = match credentials {
        Credentials::Token(_) if exact(message, &["providers", "type"]) => None,
        Credentials::Code(_) if exact(message, &["providers", "token", "type"]) => {
            Some(message["token"].as_str().filter(|t| is_hex(t, 64))?.to_string())
        }
        Credentials::Token(_) | Credentials::Code(_) => return None,
    };
    if message["type"] != "ready" {
        return None;
    }
    let mut providers = Vec::new();
    for id in message["providers"].as_array()? {
        let provider = Provider::from_id(id.as_str()?)?;
        if providers.contains(&provider) {
            return None;
        }
        providers.push(provider);
    }
    Some((providers, token))
}

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Session<'a, Save, Log> {
    state: HelperClientState,
    socket: Socket,
    credentials: Credentials,
    env: &'a Env,
    save: Save,
    log: Log,
    providers: Vec<Provider>,
    health: JoinSet<Vec<Value>>,
    jobs: JoinSet<(String, Result<String, String>)>,
    /// Holds the ID of the last request the site cancelled. Closing it cancels everything.
    cancelled: watch::Sender<String>,
}

/// Stays connected until the site or `shutdown` ends the connection. Returns the close code.
pub async fn connect(
    url: &Url,
    credentials: Credentials,
    env: &Env,
    save: impl FnMut(&str) -> io::Result<()>,
    log: impl FnMut(&str),
    shutdown: impl Future<Output = ()>,
) -> u16 {
    tokio::pin!(shutdown);
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_MESSAGE))
        .max_frame_size(Some(MAX_MESSAGE));
    let opening = tokio::time::timeout(
        HANDSHAKE_TIMEOUT,
        connect_async_with_config(url.as_str(), Some(config), false),
    );
    let socket = tokio::select! {
        opened = opening => match opened {
            Ok(Ok((socket, _))) => socket,
            Ok(Err(_)) | Err(_) => return CLOSE_LOST,
        },
        () = &mut shutdown => return CLOSE_LOST,
    };
    let mut session = Session {
        state: HelperClientState::Authenticating,
        socket,
        credentials,
        env,
        save,
        log,
        providers: vec![],
        health: JoinSet::new(),
        jobs: JoinSet::new(),
        cancelled: watch::channel(String::new()).0,
    };
    let code = tokio::select! {
        code = session.run() => code,
        () = &mut shutdown => CLOSE_LOST,
    };
    // Wait for the running command to be stopped before this process may exit.
    drop(session.cancelled);
    while session.jobs.join_next().await.is_some() {}
    code
}

impl<Save, Log> Session<'_, Save, Log>
where
    Save: FnMut(&str) -> io::Result<()>,
    Log: FnMut(&str),
{
    async fn run(&mut self) -> u16 {
        let mut timer = tokio::time::interval_at(tokio::time::Instant::now() + HEALTH_INTERVAL, HEALTH_INTERVAL);
        let mut outcome = self.send(self.credentials.message()).await;
        while outcome.is_ok() {
            outcome = tokio::select! {
                message = self.socket.next() => self.receive(message).await,
                _ = timer.tick() => {
                    self.check_health();
                    Ok(())
                }
                Some(health) = self.health.join_next() => match health {
                    Ok(health) => self.send(json!({ "type": "health", "health": health })).await,
                    Err(_) => Err(CLOSE_LOST),
                },
                Some(job) = self.jobs.join_next() => match job {
                    Ok((id, result)) => self.finish(id, result).await,
                    Err(_) => Err(CLOSE_LOST),
                },
            };
        }
        outcome.unwrap_err()
    }

    async fn send(&mut self, message: Value) -> Result<(), u16> {
        self.socket.send(Message::text(message.to_string())).await.map_err(|_| CLOSE_LOST)
    }

    /// Ends the connection because the site broke the protocol.
    async fn refuse(&mut self) -> Result<(), u16> {
        let _ = self.socket.close(Some(CloseFrame { code: CloseCode::Policy, reason: "".into() })).await;
        Err(CLOSE_VIOLATION)
    }

    fn change(&mut self, event: HelperClientEvent) -> Result<(), u16> {
        self.state = self.state.clone().transition(event).map_err(|_| CLOSE_LOST)?;
        Ok(())
    }

    fn check_health(&mut self) {
        if self.state != HelperClientState::Ready || !self.health.is_empty() {
            return;
        }
        let (providers, env) = (self.providers.clone(), self.env.clone());
        self.health
            .spawn(async move { future::join_all(providers.into_iter().map(|p| check(p, &env))).await });
    }

    async fn receive(
        &mut self,
        message: Option<Result<Message, tokio_tungstenite::tungstenite::Error>>,
    ) -> Result<(), u16> {
        let text = match message {
            Some(Ok(Message::Text(text))) => text,
            Some(Ok(Message::Ping(_) | Message::Pong(_) | Message::Frame(_))) => return Ok(()),
            Some(Ok(Message::Close(frame))) => {
                return Err(frame.map_or(CLOSE_LOST, |frame| frame.code.into()));
            }
            Some(Ok(Message::Binary(_))) => return self.refuse().await,
            Some(Err(_)) | None => return Err(CLOSE_LOST),
        };
        let Ok(message) = serde_json::from_str::<Value>(&text) else {
            return self.refuse().await;
        };
        match &self.state {
            HelperClientState::Authenticating => self.start(&message).await,
            HelperClientState::Ready | HelperClientState::ActiveJob { .. } => self.request(&message).await,
            HelperClientState::Unpaired
            | HelperClientState::Paired
            | HelperClientState::Connecting
            | HelperClientState::Closed => Err(CLOSE_LOST),
        }
    }

    async fn start(&mut self, message: &Value) -> Result<(), u16> {
        let Some((providers, token)) = read_ready(message, &self.credentials) else {
            return self.refuse().await;
        };
        if let Some(token) = token {
            (self.save)(&token).map_err(|_| CLOSE_LOST)?;
        }
        self.providers = providers;
        self.change(HelperClientEvent::Authenticated)?;
        (self.log)("Connected. Keep this window open. Press Ctrl+C to disconnect.");
        self.check_health();
        Ok(())
    }

    async fn request(&mut self, message: &Value) -> Result<(), u16> {
        let (id, prompt) = match read_request(message) {
            Some(Request::Cancel { id }) => {
                self.cancelled.send_replace(id);
                return Ok(());
            }
            Some(Request::Run { id, prompt }) if self.providers.contains(&prompt.provider) => (id, prompt),
            Some(Request::Run { .. }) | None => return self.refuse().await,
        };
        if matches!(self.state, HelperClientState::ActiveJob { .. }) {
            return self.send(json!({ "type": "failed", "id": id })).await;
        }
        self.change(HelperClientEvent::StartJob { request_id: id.clone() })?;
        let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        (self.log)(&format!("{now} {}", prompt.provider.id()));
        let (env, mut cancelled) = (self.env.clone(), self.cancelled.subscribe());
        self.jobs.spawn(async move {
            let cancel = async {
                let _ = cancelled.wait_for(|cancelled| *cancelled == id).await;
            };
            let result = call(&prompt, &env, cancel).await;
            (id, result)
        });
        Ok(())
    }

    async fn finish(&mut self, id: String, result: Result<String, String>) -> Result<(), u16> {
        self.change(HelperClientEvent::FinishJob)?;
        self.send(match result {
            Ok(text) => json!({ "type": "answer", "id": id, "text": text }),
            Err(_) => json!({ "type": "failed", "id": id }),
        })
        .await
    }
}

/// The private file that remembers this computer's pairing with one site.
pub fn token_file(url: &Url) -> io::Result<PathBuf> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "No home folder"))?;
    let name = hex::encode(Sha256::digest(url.origin().ascii_serialization()));
    Ok(Path::new(&home).join(".playbook").join(name + ".token"))
}

fn save_token(file: &Path, token: &str) -> io::Result<()> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut handle = options.open(file)?;
    #[cfg(windows)]
    let written = restrict_to_owner(file).and_then(|()| handle.write_all(token.as_bytes()));
    #[cfg(not(windows))]
    let written = handle.write_all(token.as_bytes());
    if written.is_err() {
        drop(handle);
        let _ = fs::remove_file(file);
    }
    written
}

#[cfg(windows)]
fn restrict_to_owner(file: &Path) -> io::Result<()> {
    use std::process::Command;
    let failed = || io::Error::other("Could not make the token file private");
    let system = PathBuf::from(std::env::var_os("SystemRoot").ok_or_else(failed)?).join("System32");
    let who = Command::new(system.join("whoami.exe")).args(["/user", "/fo", "csv", "/nh"]).output()?;
    let who = String::from_utf8_lossy(&who.stdout);
    let sid = regex::Regex::new(r"S-1-[0-9-]+").unwrap().find(&who).ok_or_else(failed)?.as_str();
    let done = Command::new(system.join("icacls.exe"))
        .arg(file)
        .args(["/inheritance:r", "/grant:r", &format!("*{sid}:F")])
        .output()?;
    if done.status.success() { Ok(()) } else { Err(failed()) }
}

/// The documented command: `playbook-helper https://your-site`.
pub async fn run_helper(site: &str) -> Result<(), String> {
    let error = |e: io::Error| e.to_string();
    let url = endpoint(site)?;
    let file = token_file(&url).map_err(error)?;
    fs::create_dir_all(file.parent().expect("token file has a folder")).map_err(error)?;
    let credentials = match fs::read_to_string(&file) {
        Ok(token) if is_hex(&token, 64) => Credentials::Token(token),
        Ok(_) => return Err("Invalid device token".into()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Credentials::Code(ask_for_code().map_err(error)?),
        Err(e) => return Err(error(e)),
    };
    if let Credentials::Code(code) = &credentials {
        if !is_pairing_code(code) {
            return Err("Invalid code".into());
        }
    }
    let shutdown = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    let env: Env = std::env::vars().collect();
    let code = connect(&url, credentials, &env, |token| save_token(&file, token), |line| println!("{line}"), shutdown).await;
    match code {
        CLOSE_UNPAIRED => {
            let _ = fs::remove_file(&file);
            eprintln!("Pairing expired or removed. Get a new code and run the command again.");
        }
        CLOSE_ALREADY_CONNECTED => {
            eprintln!("This computer is already connected. Wait 35 seconds after a lost connection.")
        }
        _ => println!("Disconnected. Run the command again to reconnect."),
    }
    Ok(())
}

fn ask_for_code() -> io::Result<String> {
    print!("Playbook pairing code: ");
    io::stdout().flush()?;
    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    Ok(line.trim().to_uppercase())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run_message() -> Value {
        json!({ "type": "run", "id": "1".repeat(32), "provider": "agy", "model": "gemini-4-neon",
            "effort": "low", "system": "rules", "user": "question" })
    }

    #[test]
    fn only_exact_requests_are_accepted() {
        assert!(matches!(read_request(&run_message()), Some(Request::Run { .. })));
        for (key, value) in [
            ("type", json!("command")),
            ("tools", json!([])),
            ("command", json!("node")),
            ("args", json!([])),
            ("env", json!({})),
            ("path", json!("x")),
            ("extra", Value::Null),
            ("provider", json!("other")),
            ("model", json!("other")),
            ("effort", json!("max")),
            ("user", json!("x".repeat(131072))),
        ] {
            let mut message = run_message();
            message[key] = value;
            assert_eq!(read_request(&message), None, "{key}");
        }
    }

    #[test]
    fn only_https_or_this_computer_is_accepted() {
        for site in ["http://site", "http://localhost.evil", "https://user@site", "ws://site", "https://site/x", "https://site/?a=1", ""] {
            assert!(endpoint(site).is_err(), "{site}");
        }
        assert_eq!(endpoint("https://site").unwrap().as_str(), "wss://site/helper");
        assert_eq!(endpoint("http://127.0.0.1:4173").unwrap().as_str(), "ws://127.0.0.1:4173/helper");
    }

    #[test]
    fn existing_pairings_keep_their_file_name() {
        // Node hashes the origin after the address was changed to a WebSocket one.
        for (site, origin) in [("https://site", "wss://site"), ("http://127.0.0.1:4173", "ws://127.0.0.1:4173")] {
            let file = token_file(&endpoint(site).unwrap()).unwrap();
            assert_eq!(file.file_stem().unwrap().to_str().unwrap(), hex::encode(Sha256::digest(origin)));
        }
    }

    #[test]
    fn ready_must_match_how_we_signed_in() {
        let (token, code) = (Credentials::Token(String::new()), Credentials::Code(String::new()));
        let plain = json!({ "type": "ready", "providers": ["agy", "claude"] });
        let paired = json!({ "type": "ready", "providers": ["agy"], "token": "a".repeat(64) });
        assert!(read_ready(&plain, &token).is_some());
        assert!(read_ready(&plain, &code).is_none());
        assert!(read_ready(&paired, &code).is_some());
        assert!(read_ready(&paired, &token).is_none());
        for providers in [json!(["agy", "agy"]), json!(["other"]), json!("agy")] {
            assert!(read_ready(&json!({ "type": "ready", "providers": providers }), &token).is_none());
        }
    }
}
