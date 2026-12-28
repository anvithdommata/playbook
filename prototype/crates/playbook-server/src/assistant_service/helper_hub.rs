//! People's own computers. A small helper program connects from the computer to `/helper`, and
//! questions run on the command-line assistant signed in there. With Redis, a question can arrive
//! at one server while the computer is connected to another.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::response::Response;
use chrono::Utc;
use futures_util::StreamExt;
use playbook_core::js as core_js;
use playbook_core::state_machines::{
    ConnectionLiveness, ConnectionLivenessEvent, HelperRouterEvent, HelperRouterState,
};
use playbook_db::{Db, DbError, DbRow};
use regex::Regex;
use serde_json::{json, Value};
use tokio::sync::{mpsc, oneshot};
use tokio::time::{sleep, timeout};
use tokio_util::sync::CancellationToken;

use super::providers::{Choice, CliHealth, CliStatus, Prompt, Provider, Reply, EFFORTS, PROVIDERS};
use super::AssistantError;
use crate::js;
use crate::redis_link::RedisLink;
use crate::security::{random_hex, sha256_hex};

const PREFIX: &str = "pb:helper:";
const LOGIN_TIMEOUT: Duration = Duration::from_secs(10);
const LOGIN_MAX_BYTES: usize = 128;
const HEALTH_MAX_BYTES: usize = 4096;
const ANSWER_MAX_BYTES: usize = 2 * 1024 * 1024;
const PULSE: Duration = Duration::from_secs(15);
const SEEN_FOR_MS: i64 = 35_000;
const CODE_LASTS_MS: i64 = 300_000;
const ANSWER_WITHIN: Duration = Duration::from_secs(45);
/// How long the computer has to confirm that a cancelled command stopped.
const CANCEL_GRACE: Duration = Duration::from_millis(1500);
/// A computer that never reports back is disconnected.
const TASK_LIMIT: Duration = Duration::from_secs(46);

const REJECTED: u16 = 4001;
const ALREADY_CONNECTED: u16 = 4002;
const BAD_MESSAGE: u16 = 1008;

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

fn disconnected() -> AssistantError {
    AssistantError::provider_error(503, "Computer disconnected. Restart the helper and refresh providers.")
}

fn outage() -> AssistantError {
    AssistantError::provider_error(503, "Computer connection interrupted. Reconnect and try again.")
}

/// What a connection's own task should do next.
enum Order {
    Send(String),
    Close(u16),
    Terminate,
}

/// The one question a computer may work on.
#[derive(Clone)]
struct Task {
    id: String,
    /// The server that is waiting for the answer.
    from: String,
}

enum Work {
    Idle,
    /// The pairing is being checked again; nothing was sent yet.
    Checking(Task),
    Running(Task),
}

struct Computer {
    user: String,
    work: Work,
    orders: mpsc::UnboundedSender<Order>,
}

/// How a routed question ended.
enum Outcome {
    Answer(String),
    Failed,
    Interrupted,
}

struct Device {
    id: String,
    user: String,
    created: i64,
    host: String,
    connection: String,
    connected: bool,
    health: Vec<Value>,
}

pub struct HelperHub {
    db: Db,
    redis: Option<RedisLink>,
    providers: Vec<&'static Provider>,
    /// This server's name for messages between servers.
    host: String,
    router: Mutex<HelperRouterState>,
    computers: Mutex<HashMap<String, Computer>>,
    waiting: Mutex<HashMap<String, oneshot::Sender<Outcome>>>,
    closed: CancellationToken,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

impl HelperHub {
    pub fn start(db: Db, redis: Option<RedisLink>, allowed: Vec<String>) -> Arc<Self> {
        let hub = Arc::new(Self {
            db,
            providers: PROVIDERS.iter().filter(|p| allowed.iter().any(|id| id == p.id)).collect(),
            host: random_hex(16),
            router: Mutex::new(HelperRouterState::NotReady),
            computers: Mutex::default(),
            waiting: Mutex::default(),
            closed: CancellationToken::new(),
            redis: redis.clone(),
        });
        match redis {
            // One server needs no subscription.
            None => {
                hub.advance(HelperRouterEvent::BeginSubscribe);
                hub.advance(HelperRouterEvent::Subscribed);
            }
            Some(redis) => {
                tokio::spawn(Arc::clone(&hub).listen(redis));
            }
        }
        hub
    }

    fn advance(&self, event: HelperRouterEvent) -> bool {
        let mut state = lock(&self.router);
        match state.transition(event) {
            Ok(next) => {
                *state = next;
                true
            }
            Err(_) => false,
        }
    }

    pub fn is_ready(&self) -> bool {
        *lock(&self.router) == HelperRouterState::Ready
    }

    pub fn close(&self) {
        if self.advance(HelperRouterEvent::Close) {
            self.closed.cancel();
            self.drop_everyone();
        }
    }

    fn drop_everyone(&self) {
        for (_, done) in lock(&self.waiting).drain() {
            let _ = done.send(Outcome::Interrupted);
        }
        for computer in lock(&self.computers).values() {
            let _ = computer.orders.send(Order::Terminate);
        }
    }

    // ---- Messages between servers ----

    async fn listen(self: Arc<Self>, redis: RedisLink) {
        while !self.closed.is_cancelled() {
            if !redis.ready_within(Duration::from_secs(1)).await {
                continue;
            }
            self.advance(HelperRouterEvent::BeginSubscribe);
            let channel = format!("{PREFIX}{}:*", self.host);
            let subscribed = async {
                let mut messages = redis.client().get_async_pubsub().await?;
                messages.psubscribe(&channel).await?;
                Ok::<_, redis::RedisError>(messages)
            };
            if let Ok(Ok(messages)) = timeout(Duration::from_secs(2), subscribed).await {
                self.advance(HelperRouterEvent::Subscribed);
                self.receive(messages, &redis).await;
            }
            if self.advance(HelperRouterEvent::Interrupt) {
                self.drop_everyone();
            }
            sleep(Duration::from_millis(200)).await;
        }
    }

    /// Handles messages until either Redis connection is lost.
    async fn receive(self: &Arc<Self>, mut messages: redis::aio::PubSub, redis: &RedisLink) {
        let mut stream = messages.on_message();
        loop {
            tokio::select! {
                message = stream.next() => {
                    let Some(message) = message else { return };
                    let id = message.get_channel_name().rsplit(':').next().unwrap_or_default().to_string();
                    let body = message.get_payload::<String>().ok();
                    if let Some(body) = body.and_then(|text| serde_json::from_str(&text).ok()) {
                        self.deliver(&id, &body);
                    }
                }
                () = sleep(Duration::from_millis(250)) => {
                    if !redis.ok() {
                        return;
                    }
                }
                () = self.closed.cancelled() => return,
            }
        }
    }

    async fn send(self: &Arc<Self>, host: &str, id: &str, message: Value) -> Result<(), AssistantError> {
        if !self.is_ready() {
            return Err(outage());
        }
        if host == self.host {
            self.deliver(id, &message);
            return Ok(());
        }
        let Some(redis) = &self.redis else { return Err(disconnected()) };
        let mut publish = redis::cmd("PUBLISH");
        publish.arg(format!("{PREFIX}{host}:{id}")).arg(message.to_string());
        match redis.run::<i64>(&publish).await {
            Ok(receivers) if receivers > 0 => Ok(()),
            Ok(_) | Err(_) => Err(disconnected()),
        }
    }

    fn deliver(self: &Arc<Self>, id: &str, message: &Value) {
        let connection = message["connection"].as_str().unwrap_or_default();
        match message["type"].as_str() {
            Some("result") => {
                if let Some(done) = lock(&self.waiting).remove(id) {
                    let text = message["text"].as_str().filter(|text| !text.is_empty());
                    let _ = done.send(text.map_or(Outcome::Failed, |text| Outcome::Answer(text.into())));
                }
            }
            Some("remove") => self.order(connection, Order::Close(REJECTED)),
            Some("cancel") => self.cancel(connection, id),
            Some("run") => self.run(connection, id, message),
            Some(_) | None => tracing::warn!("assistant.helper_message_ignored"),
        }
    }

    fn order(&self, connection: &str, order: Order) {
        if let Some(computer) = lock(&self.computers).get(connection) {
            let _ = computer.orders.send(order);
        }
    }

    fn cancel(self: &Arc<Self>, connection: &str, id: &str) {
        let unsent = match lock(&self.computers).get(connection) {
            None => return,
            Some(computer) => match &computer.work {
                Work::Running(task) if task.id == id => {
                    let stop = json!({ "type": "cancel", "id": id }).to_string();
                    let _ = computer.orders.send(Order::Send(stop));
                    false
                }
                Work::Checking(task) => task.id == id,
                Work::Running(_) | Work::Idle => false,
            },
        };
        if unsent {
            self.finish(connection, None);
        }
    }

    fn run(self: &Arc<Self>, connection: &str, id: &str, message: &Value) {
        let from = message["from"].as_str().unwrap_or_default().to_string();
        let user = message["user"].as_str().unwrap_or_default().to_string();
        let task = Task { id: id.into(), from };
        // Recheck the pairing after routing, including races with removal or a new login.
        let accepted = match lock(&self.computers).get_mut(connection) {
            Some(computer) if computer.user == user && matches!(computer.work, Work::Idle) => {
                computer.work = Work::Checking(task.clone());
                true
            }
            Some(_) | None => false,
        };
        if !accepted {
            self.report(task, None);
            return;
        }
        let hub = Arc::clone(self);
        let connection = connection.to_string();
        let deadline = message["deadline"].as_i64().unwrap_or(0);
        let mut prompt = message["prompt"].clone();
        tokio::spawn(async move {
            let allowed = hub
                .db
                .query_one(
                    "SELECT 1 AS found FROM helper_devices d JOIN helper_requests r ON r.user_id=d.user_id \
                     WHERE d.connection=? AND d.user_id=? AND r.request=?",
                    &[connection.as_str().into(), user.into(), task.id.as_str().into()],
                )
                .await
                .is_ok_and(|row| row.is_some());
            if !allowed || now_ms() >= deadline {
                hub.finish_task(&connection, &task.id, None);
                return;
            }
            prompt["type"] = json!("run");
            prompt["id"] = json!(task.id);
            {
                let mut computers = lock(&hub.computers);
                let Some(computer) = computers.get_mut(&connection) else { return };
                if !matches!(&computer.work, Work::Checking(now) if now.id == task.id) {
                    return;
                }
                computer.work = Work::Running(task.clone());
                let _ = computer.orders.send(Order::Send(prompt.to_string()));
            }
            sleep(TASK_LIMIT).await;
            if hub.is_working_on(&connection, &task.id) {
                hub.order(&connection, Order::Terminate);
            }
        });
    }

    fn is_working_on(&self, connection: &str, id: &str) -> bool {
        lock(&self.computers).get(connection).is_some_and(|computer| match &computer.work {
            Work::Checking(task) | Work::Running(task) => task.id == id,
            Work::Idle => false,
        })
    }

    fn finish_task(self: &Arc<Self>, connection: &str, id: &str, text: Option<&str>) {
        if self.is_working_on(connection, id) {
            self.finish(connection, text);
        }
    }

    /// Ends the current question, if any, and tells the server that asked.
    fn finish(self: &Arc<Self>, connection: &str, text: Option<&str>) {
        let work = lock(&self.computers)
            .get_mut(connection)
            .map(|computer| std::mem::replace(&mut computer.work, Work::Idle));
        match work {
            Some(Work::Checking(task) | Work::Running(task)) => self.report(task, text),
            Some(Work::Idle) | None => {}
        }
    }

    fn report(self: &Arc<Self>, task: Task, text: Option<&str>) {
        let (hub, message) = (Arc::clone(self), json!({ "type": "result", "text": text }));
        tokio::spawn(async move {
            // The other server gives up by itself when this does not arrive.
            let _ = hub.send(&task.from, &task.id, message).await;
        });
    }

    // ---- Pairing and settings ----

    pub async fn issue_pairing_code(&self, user: &str) -> Result<Value, AssistantError> {
        let selector = random_hex(4).to_uppercase();
        let code = format!("{selector}-{}", random_hex(6).to_uppercase());
        let expires = now_ms() + CODE_LASTS_MS;
        self.db
            .execute(
                "INSERT INTO helper_codes(user_id,selector,digest,expires,attempts) VALUES(?,?,?,?,0) \
                 ON CONFLICT(user_id) DO UPDATE SET selector=excluded.selector,digest=excluded.digest,\
                 expires=excluded.expires,attempts=0",
                &[user.into(), selector.into(), sha256_hex(&code).into(), expires.into()],
            )
            .await?;
        Ok(json!({ "code": code, "expires": expires }))
    }

    /// Trades a pairing code for a device token. Each code allows five attempts.
    async fn pair(&self, code: &str) -> Result<Option<String>, DbError> {
        static CODE: LazyLock<Regex> = LazyLock::new(|| core_js::regex(r"^[A-F0-9]{8}-[A-F0-9]{12}$"));
        if !CODE.is_match(code) {
            return Ok(None);
        }
        let (selector, digest) = (code[..8].to_string(), sha256_hex(code));
        self.db
            .transaction(None, |tx| {
                let (selector, digest) = (selector.clone(), digest.clone());
                async move {
                    let row = tx
                        .query_one(
                            "UPDATE helper_codes SET attempts=attempts+1 WHERE selector=? AND expires>? \
                             AND attempts<5 RETURNING user_id,digest",
                            &[selector.into(), now_ms().into()],
                        )
                        .await?;
                    let Some(row) = row.filter(|row| row.get_opt_str("digest") == Some(&digest)) else {
                        return Ok(None);
                    };
                    let user = row.get_str("user_id")?;
                    tx.execute("DELETE FROM helper_codes WHERE user_id=?", &[user.into()]).await?;
                    let token = random_hex(32);
                    tx.execute(
                        "INSERT INTO helper_devices(id,user_id,digest,created) VALUES(?,?,?,?)",
                        &[random_hex(16).into(), user.into(), sha256_hex(&token).into(), now_ms().into()],
                    )
                    .await?;
                    Ok(Some(token))
                }
            })
            .await
    }

    pub async fn remove_device(self: &Arc<Self>, user: &str, id: &str) -> Result<(), AssistantError> {
        let row = self
            .db
            .query_one(
                "DELETE FROM helper_devices WHERE id=? AND user_id=? RETURNING host,connection",
                &[id.into(), user.into()],
            )
            .await?;
        if let Some((host, connection)) =
            row.as_ref().and_then(|row| Some((row.get_opt_str("host")?, row.get_opt_str("connection")?)))
        {
            // The token is gone already; an unreachable computer is refused at its next pulse.
            let remove = json!({ "type": "remove", "connection": connection });
            let _ = self.send(host, &random_hex(16), remove).await;
        }
        Ok(())
    }

    async fn devices(&self, user: &str) -> Result<Vec<Device>, AssistantError> {
        let rows = self
            .db
            .query_all(
                "SELECT id,user_id,created,host,connection,seen,health FROM helper_devices \
                 WHERE user_id=? ORDER BY created DESC",
                &[user.into()],
            )
            .await?;
        let (ready, recent) = (self.is_ready(), now_ms() - SEEN_FOR_MS);
        let computers = lock(&self.computers);
        let text = |row: &DbRow, column: &str| row.get_opt_str(column).unwrap_or_default().to_string();
        Ok(rows
            .iter()
            .map(|row| {
                let connection = text(row, "connection");
                let seen = row.get_opt_i64("seen").is_some_and(|seen| seen > recent);
                Device {
                    id: text(row, "id"),
                    user: text(row, "user_id"),
                    created: row.get_opt_i64("created").unwrap_or(0),
                    host: text(row, "host"),
                    connected: ready && seen && (self.redis.is_some() || computers.contains_key(&connection)),
                    connection,
                    health: serde_json::from_str(&text(row, "health")).unwrap_or_default(),
                }
            })
            .collect())
    }

    pub async fn list_devices(&self, user: &str) -> Result<Value, AssistantError> {
        let devices = self.devices(user).await?;
        Ok(devices
            .iter()
            .map(|d| json!({ "id": d.id, "created": d.created, "connected": d.connected }))
            .collect())
    }

    pub async fn check_all(&self, user: &str) -> Result<Vec<CliHealth>, AssistantError> {
        let devices = self.devices(user).await?;
        let online: Vec<&Device> = devices.iter().filter(|d| d.connected).collect();
        Ok(self
            .providers
            .iter()
            .map(|provider| {
                let reports: Vec<&Value> =
                    online.iter().flat_map(|d| &d.health).filter(|h| h["id"] == provider.id).collect();
                let find = |key: &str| reports.iter().find(|h| h[key] == true).copied();
                let (status, report) = match (find("usable"), find("installed")) {
                    (Some(report), _) => (CliStatus::Ready, Some(report)),
                    (None, Some(report)) => (CliStatus::SignedOut, Some(report)),
                    (None, None) => (CliStatus::Missing, None),
                };
                let hint = match status {
                    _ if online.is_empty() => Some("Connect your computer and refresh providers.".into()),
                    CliStatus::Ready => None,
                    CliStatus::SignedOut => Some(format!("Sign in: {}", provider.login_hint)),
                    CliStatus::Missing => Some(format!("Check {} on your computer.", provider.label)),
                };
                CliHealth {
                    provider,
                    status,
                    version: report.and_then(|h| h["version"].as_str()).map(str::to_string),
                    auth_detail: None,
                    hint,
                    disconnected: Some(online.is_empty()),
                }
            })
            .collect())
    }

    // ---- Questions ----

    pub async fn call(
        self: &Arc<Self>,
        user: &str,
        choice: &Choice,
        prompt: &Prompt<'_>,
        cancel: &CancellationToken,
    ) -> Result<Reply, AssistantError> {
        let effort = choice.effort.as_deref().filter(|effort| EFFORTS.contains(effort));
        let supported = self.providers.iter().any(|p| p.id == choice.provider && p.has_model(&choice.model));
        let Some(effort) = effort.filter(|_| supported) else {
            return Err(AssistantError::provider_error(400, "Select a supported model and effort."));
        };
        let device = self.devices(user).await?.into_iter().find(|d| {
            d.connected && d.health.iter().any(|h| h["id"] == choice.provider.as_str() && h["usable"] == true)
        });
        let device = device.ok_or_else(disconnected)?;
        let question = json!({
            "provider": choice.provider, "model": choice.model, "effort": effort,
            "system": prompt.system, "user": prompt.user,
        });
        let text = self.request(&device, question, cancel).await?;
        Ok(Reply { text, input_tokens: 0, output_tokens: 0 })
    }

    async fn request(
        self: &Arc<Self>,
        device: &Device,
        prompt: Value,
        cancel: &CancellationToken,
    ) -> Result<String, AssistantError> {
        if !self.is_ready() {
            return Err(outage());
        }
        let (id, now) = (random_hex(16), now_ms());
        let deadline = now + ANSWER_WITHIN.as_millis() as i64;
        // One question per person. A crashed server must not leave a permanent reservation.
        let held = self
            .db
            .query_one(
                "INSERT INTO helper_requests(user_id,request,expires) VALUES(?,?,?) ON CONFLICT(user_id) \
                 DO UPDATE SET request=excluded.request,expires=excluded.expires \
                 WHERE helper_requests.expires<=? RETURNING request",
                &[device.user.as_str().into(), id.as_str().into(), (deadline + 3000).into(), now.into()],
            )
            .await?;
        if held.is_none() {
            return Err(AssistantError::provider_error(429, "Your previous assistant request is still running."));
        }
        let answer = self.ask(device, &id, prompt, deadline, cancel).await;
        lock(&self.waiting).remove(&id);
        self.db
            .execute(
                "DELETE FROM helper_requests WHERE user_id=? AND request=?",
                &[device.user.as_str().into(), id.into()],
            )
            .await?;
        answer
    }

    async fn ask(
        self: &Arc<Self>,
        device: &Device,
        id: &str,
        prompt: Value,
        deadline: i64,
        cancel: &CancellationToken,
    ) -> Result<String, AssistantError> {
        let cancelled = || AssistantError::provider_error(503, "Request cancelled.");
        if cancel.is_cancelled() {
            return Err(cancelled());
        }
        let (done, mut result) = oneshot::channel();
        lock(&self.waiting).insert(id.into(), done);
        let run = json!({
            "type": "run", "connection": device.connection, "user": device.user, "prompt": prompt,
            "from": self.host, "deadline": deadline,
        });
        self.send(&device.host, id, run).await.map_err(|_| outage())?;
        let ended = tokio::select! {
            outcome = &mut result => return match outcome {
                Ok(Outcome::Answer(text)) => Ok(text),
                Ok(Outcome::Interrupted) => Err(outage()),
                Ok(Outcome::Failed) | Err(_) => Err(AssistantError::provider_error(
                    503,
                    "Helper disconnected or the CLI failed. Check your computer.",
                )),
            },
            () = cancel.cancelled() => cancelled(),
            () = sleep(ANSWER_WITHIN) => AssistantError::provider_error(504, "Helper timed out."),
        };
        // Keep the reservation until the computer confirms that the command stopped.
        let stop = json!({ "type": "cancel", "connection": device.connection });
        if self.send(&device.host, id, stop).await.is_ok() {
            let _ = timeout(CANCEL_GRACE, result).await;
        }
        Err(ended)
    }

    // ---- The connection from a computer ----

    pub fn accept(self: Arc<Self>, upgrade: WebSocketUpgrade) -> Response {
        upgrade
            .max_message_size(ANSWER_MAX_BYTES + 1024)
            .on_upgrade(move |socket| async move { self.serve(socket).await })
    }

    async fn serve(self: Arc<Self>, mut socket: WebSocket) {
        let login = timeout(LOGIN_TIMEOUT, self.login(&mut socket)).await;
        let (connection, orders) = match login {
            Ok(Ok(login)) => login,
            Ok(Err(Order::Close(code))) => return close(socket, code).await,
            Ok(Err(Order::Terminate | Order::Send(_))) | Err(_) => return,
        };
        let end = self.converse(&mut socket, &connection, orders).await;
        self.finish(&connection, None);
        lock(&self.computers).remove(&connection);
        let _ = self
            .db
            .execute(
                "UPDATE helper_devices SET connection=NULL,host=NULL,seen=NULL,health=NULL WHERE connection=?",
                &[connection.into()],
            )
            .await;
        if let Some(code) = end {
            close(socket, code).await;
        }
    }

    /// Reads the first message and binds the computer to its owner. An error says how to hang up.
    async fn login(
        &self,
        socket: &mut WebSocket,
    ) -> Result<(String, mpsc::UnboundedReceiver<Order>), Order> {
        let failed = |_: DbError| Order::Terminate;
        let first = loop {
            match socket.recv().await {
                Some(Ok(Message::Text(text))) => break text,
                Some(Ok(Message::Binary(_))) => return Err(Order::Close(BAD_MESSAGE)),
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                Some(Ok(Message::Close(_)) | Err(_)) | None => return Err(Order::Terminate),
            }
        };
        if first.len() > LOGIN_MAX_BYTES {
            return Err(Order::Close(BAD_MESSAGE));
        }
        let hello: Value = serde_json::from_str(&first).map_err(|_| Order::Close(BAD_MESSAGE))?;
        let paired = js::truthy(&hello["code"]);
        let token = if paired {
            self.pair(hello["code"].as_str().unwrap_or_default()).await.map_err(failed)?
        } else {
            hello["token"].as_str().map(str::to_string)
        };
        static TOKEN: LazyLock<Regex> = LazyLock::new(|| core_js::regex("^[a-f0-9]{64}$"));
        let token = token.filter(|token| TOKEN.is_match(token)).ok_or(Order::Close(REJECTED))?;
        let (connection, digest) = (random_hex(16), sha256_hex(&token));
        let device = self
            .db
            .query_one(
                "UPDATE helper_devices SET host=?,connection=?,seen=?,health=NULL WHERE digest=? \
                 AND (seen IS NULL OR seen<?) RETURNING user_id",
                &[
                    self.host.as_str().into(),
                    connection.as_str().into(),
                    now_ms().into(),
                    digest.as_str().into(),
                    (now_ms() - SEEN_FOR_MS).into(),
                ],
            )
            .await
            .map_err(failed)?;
        let Some(device) = device else {
            let known = self
                .db
                .query_one("SELECT 1 AS found FROM helper_devices WHERE digest=?", &[digest.into()])
                .await
                .map_err(failed)?;
            return Err(Order::Close(if known.is_some() { ALREADY_CONNECTED } else { REJECTED }));
        };
        let (orders, inbox) = mpsc::unbounded_channel();
        let mut ready = json!({
            "type": "ready", "providers": self.providers.iter().map(|p| p.id).collect::<Vec<_>>(),
        });
        if paired {
            ready["token"] = json!(token);
        }
        let _ = orders.send(Order::Send(ready.to_string()));
        let user = device.get_str("user_id").map_err(failed)?.to_string();
        lock(&self.computers).insert(connection.clone(), Computer { user, work: Work::Idle, orders });
        Ok((connection, inbox))
    }

    /// Runs until the connection ends. Returns the close code to send, if any.
    async fn converse(
        self: &Arc<Self>,
        socket: &mut WebSocket,
        connection: &str,
        mut orders: mpsc::UnboundedReceiver<Order>,
    ) -> Option<u16> {
        if !self.is_ready() {
            return None;
        }
        // The pairing may have been removed while the computer signed in.
        match self.touch(connection).await {
            Ok(true) => {}
            Ok(false) => return Some(REJECTED),
            Err(_) => return None,
        }
        let mut liveness = ConnectionLiveness::Alive;
        let mut pulse = tokio::time::interval(PULSE);
        pulse.tick().await;
        loop {
            tokio::select! {
                message = socket.recv() => match message {
                    Some(Ok(Message::Text(text))) => match self.hear(connection, &text).await {
                        Ok(()) => {}
                        Err(Order::Close(code)) => return Some(code),
                        Err(Order::Terminate | Order::Send(_)) => return None,
                    },
                    Some(Ok(Message::Binary(_))) => return Some(BAD_MESSAGE),
                    Some(Ok(Message::Pong(_))) => {
                        // An unasked pong changes nothing.
                        liveness = liveness.transition(ConnectionLivenessEvent::PongReceived).unwrap_or(liveness);
                    }
                    Some(Ok(Message::Ping(_))) => {}
                    Some(Ok(Message::Close(_)) | Err(_)) | None => return None,
                },
                order = orders.recv() => match order {
                    Some(Order::Send(text)) => socket.send(Message::Text(text.into())).await.ok()?,
                    Some(Order::Close(code)) => return Some(code),
                    Some(Order::Terminate) | None => return None,
                },
                _ = pulse.tick() => {
                    // No answer to the last ping: the computer is gone.
                    liveness = liveness.transition(ConnectionLivenessEvent::PingSent).ok()?;
                    socket.send(Message::Ping(Default::default())).await.ok()?;
                    match self.touch(connection).await {
                        Ok(true) => {}
                        Ok(false) => return Some(REJECTED),
                        Err(_) => return None,
                    }
                }
            }
        }
    }

    /// Marks the computer as seen. False when its pairing no longer exists.
    async fn touch(&self, connection: &str) -> Result<bool, DbError> {
        let rows = self
            .db
            .execute(
                "UPDATE helper_devices SET seen=? WHERE connection=?",
                &[now_ms().into(), connection.into()],
            )
            .await?;
        Ok(rows > 0)
    }

    async fn hear(self: &Arc<Self>, connection: &str, text: &str) -> Result<(), Order> {
        let message: Value = serde_json::from_str(text).map_err(|_| Order::Close(BAD_MESSAGE))?;
        if message.is_null() {
            return Err(Order::Close(BAD_MESSAGE));
        }
        if message["type"] == "health" && text.len() <= HEALTH_MAX_BYTES {
            let health = self.read_health(&message["health"]).ok_or(Order::Close(BAD_MESSAGE))?;
            self.db
                .execute(
                    "UPDATE helper_devices SET health=? WHERE connection=?",
                    &[health.to_string().into(), connection.into()],
                )
                .await
                .map_err(|_| Order::Terminate)?;
        } else if let Some(id) = message["id"].as_str() {
            let answer = message["text"]
                .as_str()
                .filter(|text| message["type"] == "answer" && text.len() <= ANSWER_MAX_BYTES);
            self.finish_task(connection, id, answer);
        }
        Ok(())
    }

    /// Keeps only the known fields of a health report.
    fn read_health(&self, health: &Value) -> Option<Value> {
        static VERSION: LazyLock<Regex> =
            LazyLock::new(|| core_js::regex(r"^v?\d+(?:\.\d+)+(?:-[\w.-]+)?$"));
        let reports = health.as_array().filter(|list| list.len() <= self.providers.len())?;
        Some(
            self.providers
                .iter()
                .map(|provider| {
                    let report = reports.iter().find(|h| h["id"] == provider.id).unwrap_or(&Value::Null);
                    let installed = report["installed"] == true;
                    let version =
                        report["version"].as_str().filter(|v| VERSION.is_match(v) && v.len() <= 64);
                    json!({
                        "id": provider.id, "installed": installed,
                        "usable": installed && report["usable"] == true, "version": version,
                    })
                })
                .collect(),
        )
    }
}

/// Says goodbye and waits briefly for the other side to do the same.
async fn close(mut socket: WebSocket, code: u16) {
    let frame = CloseFrame { code, reason: "".into() };
    if socket.send(Message::Close(Some(frame))).await.is_ok() {
        let rest = async { while let Some(Ok(_)) = socket.recv().await {} };
        let _ = timeout(Duration::from_secs(2), rest).await;
    }
}
