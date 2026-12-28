//! Pairs the helper with a fake site and a fake `agy` command. No real assistant CLI is ever run:
//! this program copies itself to `agy` and plays that role when started under that name.

use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use playbook_helper::cli_providers::Env;
use playbook_helper::helper_client::{connect, endpoint, token_file, Credentials, CLOSE_LOST, CLOSE_UNPAIRED, CLOSE_VIOLATION};
use serde_json::{json, Value};
use tokio::io::AsyncWriteExt;
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

fn fake_cli() {
    match std::env::args().nth(1).as_deref() {
        Some("--version") => println!("1.2.3"),
        Some("models") => println!("gemini-4-neon"),
        _ => {
            let mut prompt = String::new();
            std::io::stdin().read_to_string(&mut prompt).unwrap();
            assert!(std::env::var("GEMINI_API_KEY").is_err(), "API keys must not reach the CLI");
            let mode = fs::read_to_string(std::env::var("MODE").unwrap()).unwrap();
            match mode.as_str() {
                "wait" => {
                    fs::write(std::env::var("PIDFILE").unwrap(), std::process::id().to_string()).unwrap();
                    std::thread::sleep(Duration::from_secs(50));
                }
                "overflow" => std::io::stdout().write_all(&vec![b'x'; 2_100_000]).unwrap_or(()),
                "echo" => println!("{}", json!({ "result": prompt })),
                answer => println!("{}", json!({ "result": answer })),
            }
        }
    }
}

struct Site {
    listener: TcpListener,
    address: String,
}

struct Peer(WebSocketStream<TcpStream>);

impl Site {
    async fn open() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        Self { listener, address }
    }

    async fn accept(&self) -> Peer {
        let (stream, _) = within(self.listener.accept()).await.unwrap();
        Peer(tokio_tungstenite::accept_async(stream).await.unwrap())
    }
}

impl Peer {
    async fn read(&mut self) -> Value {
        loop {
            match within(self.0.next()).await.expect("connection open").unwrap() {
                Message::Text(text) => return serde_json::from_str(&text).unwrap(),
                Message::Close(frame) => panic!("closed: {frame:?}"),
                _ => {}
            }
        }
    }
    async fn write(&mut self, message: Value) {
        self.0.send(Message::text(message.to_string())).await.unwrap();
    }
    async fn close(mut self, code: u16) {
        self.0.close(Some(CloseFrame { code: code.into(), reason: "".into() })).await.unwrap();
        while let Some(Ok(_)) = within(self.0.next()).await {}
    }
}

async fn within<T>(work: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(20), work).await.expect("timed out")
}

async fn until(mut check: impl FnMut() -> bool) {
    within(async {
        while !check() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
}

fn is_running(pid: &str) -> bool {
    if cfg!(windows) {
        let list = std::process::Command::new("tasklist").args(["/NH", "/FI", &format!("PID eq {pid}")]).output().unwrap();
        String::from_utf8_lossy(&list.stdout).contains(&format!(" {pid} "))
    } else {
        std::process::Command::new("kill").args(["-0", pid]).stderr(Stdio::null()).status().unwrap().success()
    }
}

fn run(id: char, user: &str) -> Value {
    json!({ "type": "run", "id": id.to_string().repeat(32), "provider": "agy", "model": "gemini-4-neon",
        "effort": "low", "system": "rules", "user": user })
}

struct Fake {
    dir: PathBuf,
    mode: PathBuf,
    pid: PathBuf,
    env: Env,
}

impl Fake {
    fn create() -> Self {
        let dir = std::env::temp_dir().join(format!("playbook-helper-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let name = if cfg!(windows) { "agy.exe" } else { "agy" };
        fs::copy(std::env::current_exe().unwrap(), dir.join(name)).unwrap();
        let (mode, pid) = (dir.join("mode"), dir.join("pid"));
        let text = |path: &Path| path.to_string_lossy().into_owned();
        let mut env: Env = [
            ("PATH", text(&dir)),
            ("MODE", text(&mode)),
            ("PIDFILE", text(&pid)),
            ("GEMINI_API_KEY", "must-not-be-used".into()),
        ]
        .map(|(key, value)| (key.to_string(), value))
        .into();
        if let Ok(root) = std::env::var("SystemRoot") {
            env.insert("SystemRoot".into(), root);
        }
        Self { dir, mode, pid, env }
    }

    async fn child(&self) -> String {
        until(|| fs::read_to_string(&self.pid).is_ok_and(|pid| !pid.is_empty())).await;
        let pid = fs::read_to_string(&self.pid).unwrap();
        fs::remove_file(&self.pid).unwrap();
        assert!(is_running(&pid));
        pid
    }
}

async fn answers_requests(fake: &Fake) {
    let site = Site::open().await;
    let url = endpoint(&site.address).unwrap();
    let (mut token, mut logs) = (String::new(), Vec::new());
    let client = async {
        let save = |new: &str| {
            token = new.into();
            Ok(())
        };
        let log = |line: &str| logs.push(line.to_string());
        connect(&url, Credentials::Code("CODE".into()), &fake.env, save, log, std::future::pending()).await
    };
    let server = async {
        let mut peer = site.accept().await;
        assert_eq!(peer.read().await, json!({ "code": "CODE" }));
        peer.write(json!({ "type": "ready", "providers": ["agy", "claude"], "token": "a".repeat(64) })).await;
        let health = json!([
            { "id": "agy", "installed": true, "usable": true, "version": "1.2.3" },
            { "id": "claude", "installed": false, "usable": false, "version": null },
        ]);
        assert_eq!(peer.read().await, json!({ "type": "health", "health": health }));

        fs::write(&fake.mode, "Personal response").unwrap();
        peer.write(run('1', "secret question")).await;
        assert_eq!(peer.read().await, json!({ "type": "answer", "id": "1".repeat(32), "text": "Personal response" }));

        // A prompt near the size limit must not block the pipes.
        fs::write(&fake.mode, "echo").unwrap();
        peer.write(run('2', &"q".repeat(130_000))).await;
        assert_eq!(peer.read().await["text"].as_str().unwrap().matches('q').count(), 130_000);

        fs::write(&fake.mode, "overflow").unwrap();
        peer.write(run('3', "x")).await;
        assert_eq!(peer.read().await, json!({ "type": "failed", "id": "3".repeat(32) }));

        fs::write(&fake.mode, "wait").unwrap();
        peer.write(run('4', "x")).await;
        let pid = fake.child().await;
        peer.write(run('5', "x")).await;
        assert_eq!(peer.read().await, json!({ "type": "failed", "id": "5".repeat(32) }), "one request at a time");
        peer.write(json!({ "type": "cancel", "id": "5".repeat(32) })).await;
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(is_running(&pid), "cancelling another request changes nothing");
        peer.write(json!({ "type": "cancel", "id": "4".repeat(32) })).await;
        assert_eq!(peer.read().await, json!({ "type": "failed", "id": "4".repeat(32) }));
        assert!(!is_running(&pid));

        peer.write(run('6', "x")).await;
        let pid = fake.child().await;
        drop(peer);
        pid
    };
    let (code, pid) = tokio::join!(client, server);
    assert_eq!(code, CLOSE_LOST);
    assert!(!is_running(&pid), "a lost connection stops the command");
    assert_eq!(token, "a".repeat(64));
    let logs = logs.join("\n");
    assert!(!logs.contains("Personal") && !logs.contains("secret") && !logs.contains(&token));
    assert_eq!(logs.matches(" agy").count(), 5);
}

async fn refuses_bad_messages(fake: &Fake) {
    let ready = json!({ "type": "ready", "providers": ["claude"] });
    let mut extra = run('1', "x");
    extra["args"] = json!(["--yolo"]);
    let mut unknown = ready.clone();
    unknown["providers"] = json!(["bash"]);
    // The last one asks for a provider this site did not announce.
    for messages in [vec![unknown], vec![ready.clone(), extra], vec![ready.clone(), json!("x")], vec![ready, run('1', "x")]] {
        let site = Site::open().await;
        let url = endpoint(&site.address).unwrap();
        let client = connect(
            &url,
            Credentials::Token("t".into()),
            &fake.env,
            |_| panic!("no new token expected"),
            |_| {},
            std::future::pending(),
        );
        let server = async {
            let mut peer = site.accept().await;
            assert_eq!(peer.read().await, json!({ "token": "t" }));
            for message in messages {
                peer.write(message).await;
            }
            while let Some(message) = within(peer.0.next()).await {
                if let Message::Close(frame) = message.unwrap() {
                    return u16::from(frame.unwrap().code);
                }
            }
            CLOSE_LOST
        };
        assert_eq!(tokio::join!(within(client), server), (CLOSE_VIOLATION, CLOSE_VIOLATION));
    }
}

/// Runs the documented command with an isolated home folder.
async fn documented_command(fake: &Fake) {
    let site = Site::open().await;
    let start = |input: &str| {
        let input = input.to_string();
        let mut command = tokio::process::Command::new(env!("CARGO_BIN_EXE_playbook-helper"));
        command.arg(&site.address).env_clear().envs(&fake.env).env("HOME", &fake.dir).env("USERPROFILE", &fake.dir);
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
        let mut child = command.spawn().unwrap();
        let mut stdin = child.stdin.take().unwrap();
        async move {
            stdin.write_all(input.as_bytes()).await.unwrap();
            drop(stdin);
            let done = within(child.wait_with_output()).await.unwrap();
            (done.status.code(), String::from_utf8(done.stdout).unwrap(), String::from_utf8(done.stderr).unwrap())
        }
    };
    let name = token_file(&endpoint(&site.address).unwrap()).unwrap().file_name().unwrap().to_owned();
    let file = fake.dir.join(".playbook").join(name);
    let token = "b".repeat(64);

    let (status, _, stderr) = start("not a code\n").await;
    assert_eq!((status, stderr.trim()), (Some(1), "Check the HTTPS site, pairing code and private token file."));

    let pair = async {
        let mut peer = site.accept().await;
        assert_eq!(peer.read().await, json!({ "code": "0123ABCD-0123456789AB" }));
        peer.write(json!({ "type": "ready", "providers": ["agy"], "token": token })).await;
        assert_eq!(peer.read().await["health"][0]["usable"], true);
        assert_eq!(fs::read_to_string(&file).unwrap(), token);
        peer.close(1012).await;
    };
    let ((status, stdout, _), ()) = tokio::join!(start("0123abcd-0123456789ab\n"), pair);
    assert_eq!(status, Some(0));
    assert!(stdout.contains("Connected. Keep this window open.") && stdout.contains("Disconnected. Run the command again"));
    assert!(!stdout.contains(&token));

    let busy = async {
        let mut peer = site.accept().await;
        assert_eq!(peer.read().await, json!({ "token": token }));
        peer.close(4002).await;
    };
    let ((status, _, stderr), ()) = tokio::join!(start(""), busy);
    assert_eq!(status, Some(0));
    assert!(stderr.contains("already connected"));
    assert!(file.exists());

    let removed = async {
        let mut peer = site.accept().await;
        peer.read().await;
        peer.close(CLOSE_UNPAIRED).await;
    };
    let ((_, _, stderr), ()) = tokio::join!(start(""), removed);
    assert!(stderr.contains("Pairing expired or removed."));
    assert!(!file.exists());
}

fn main() {
    let program = std::env::current_exe().unwrap();
    if program.file_stem().is_some_and(|name| name == "agy") {
        return fake_cli();
    }
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let fake = Fake::create();
    runtime.block_on(async {
        answers_requests(&fake).await;
        println!("test answers_requests ... ok");
        refuses_bad_messages(&fake).await;
        println!("test refuses_bad_messages ... ok");
        documented_command(&fake).await;
        println!("test documented_command ... ok");
    });
    fs::remove_dir_all(&fake.dir).unwrap();
}
