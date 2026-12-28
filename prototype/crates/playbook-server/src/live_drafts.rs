//! Live drafts WebSocket hub with local broadcast fanout, optional Redis pub/sub,
//! global/per-session connection caps, explicit `WsGatewayState` and `ConnectionLiveness`
//! state machines, and 30-second heartbeat + DB membership re-verification.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::time::Duration;

use axum::extract::ws::{CloseFrame, Message, Utf8Bytes, WebSocket};
use futures_util::{SinkExt, StreamExt};
use playbook_core::state_machines::DraftPick;
pub use playbook_core::state_machines::{
    ConnectionLiveness, ConnectionLivenessEvent, WsGatewayEvent, WsGatewayState,
};
use playbook_db::Db;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::{broadcast, watch};

use crate::metrics_log::AppMetrics;

pub const DRAFT_CHANNEL_PREFIX: &str = "pb:draft:";
pub const MAX_GLOBAL_WS_CONNECTIONS: usize = 5_000;
pub const MAX_SESSION_WS_CONNECTIONS: usize = 5;
pub const WS_HEARTBEAT_INTERVAL_SECS: u64 = 30;
const LEAGUE_BROADCAST_CAPACITY: usize = 128;

/// Live draft event broadcast over WebSockets and Redis pub/sub (`pb:draft:{league}`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DraftEventMsg {
    pub revision: u64,
    pub status: String,
    pub deadline: Option<i64>,
    pub phase: String,
    #[serde(rename = "onClock")]
    pub on_clock: Option<String>,
    pub count: usize,
    #[serde(rename = "savedAt")]
    pub saved_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub teams: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rounds: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clock: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pick: Option<DraftPick>,
}

struct LiveDraftHubInner {
    state: RwLock<WsGatewayState>,
    rooms: RwLock<HashMap<String, broadcast::Sender<String>>>,
    sessions: RwLock<HashMap<String, usize>>,
    active_connections: AtomicUsize,
    shutdown_tx: watch::Sender<bool>,
    redis_url: Option<String>,
    session_idle_ms: i64,
}

/// RAII guard that releases both global and per-session WebSocket connection slots on drop.
pub struct WsSlotGuard {
    hub: LiveDraftHub,
    session_hash: String,
    released: bool,
}

impl WsSlotGuard {
    fn release(&mut self) {
        if self.released {
            return;
        }
        self.released = true;
        self.hub
            .inner
            .active_connections
            .fetch_sub(1, Ordering::SeqCst);
        let mut sessions = self
            .hub
            .inner
            .sessions
            .write()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(count) = sessions.get_mut(&self.session_hash) {
            if *count <= 1 {
                sessions.remove(&self.session_hash);
            } else {
                *count -= 1;
            }
        }
    }
}

impl Drop for WsSlotGuard {
    fn drop(&mut self) {
        self.release();
    }
}

/// Cheaply cloneable live draft WebSocket hub.
#[derive(Clone)]
pub struct LiveDraftHub {
    inner: Arc<LiveDraftHubInner>,
}

impl LiveDraftHub {
    /// Creates a new hub. If `redis_url` is set, starts in `WsGatewayState::Subscribing`
    /// and spawns a background Redis `psubscribe pb:draft:*` listener; otherwise starts in `Ready`.
    pub fn new(redis_url: Option<String>, session_idle_ms: i64) -> Self {
        let initial_state = if redis_url.is_some() {
            WsGatewayState::Subscribing
        } else {
            WsGatewayState::Ready
        };
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let hub = Self {
            inner: Arc::new(LiveDraftHubInner {
                state: RwLock::new(initial_state),
                rooms: RwLock::new(HashMap::new()),
                sessions: RwLock::new(HashMap::new()),
                active_connections: AtomicUsize::new(0),
                shutdown_tx,
                redis_url: redis_url.clone(),
                session_idle_ms,
            }),
        };
        if let Some(url) = redis_url {
            let hub_bg = hub.clone();
            tokio::spawn(async move {
                hub_bg.run_redis_subscriber(url, shutdown_rx).await;
            });
        }
        hub
    }

    pub fn state(&self) -> WsGatewayState {
        *self.inner.state.read().unwrap_or_else(|e| e.into_inner())
    }

    pub fn active_connections(&self) -> usize {
        self.inner.active_connections.load(Ordering::SeqCst)
    }

    pub fn session_connections(&self, session_hash: &str) -> usize {
        self.inner
            .sessions
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(session_hash)
            .copied()
            .unwrap_or(0)
    }

    /// Reserves a global (`< 5000`) and per-session (`< 5`) connection slot.
    /// Returns HTTP status `503` when gateway is not `Ready` or full, `429` when session cap is hit.
    pub fn try_acquire_slot(&self, session_hash: &str) -> Result<WsSlotGuard, u16> {
        if self.state() != WsGatewayState::Ready {
            return Err(503);
        }
        let prev = self.inner.active_connections.fetch_add(1, Ordering::SeqCst);
        if prev >= MAX_GLOBAL_WS_CONNECTIONS {
            self.inner.active_connections.fetch_sub(1, Ordering::SeqCst);
            return Err(503);
        }
        {
            let mut sessions = self
                .inner
                .sessions
                .write()
                .unwrap_or_else(|e| e.into_inner());
            let entry = sessions.entry(session_hash.to_string()).or_insert(0);
            if *entry >= MAX_SESSION_WS_CONNECTIONS {
                self.inner.active_connections.fetch_sub(1, Ordering::SeqCst);
                return Err(429);
            }
            *entry += 1;
        }
        Ok(WsSlotGuard {
            hub: self.clone(),
            session_hash: session_hash.to_string(),
            released: false,
        })
    }

    /// Subscribes to local broadcast events for `league_id`.
    pub fn subscribe_league(&self, league_id: &str) -> broadcast::Receiver<String> {
        let mut rooms = self.inner.rooms.write().unwrap_or_else(|e| e.into_inner());
        let tx = rooms
            .entry(league_id.to_string())
            .or_insert_with(|| broadcast::channel(LEAGUE_BROADCAST_CAPACITY).0);
        tx.subscribe()
    }

    fn deliver_local(&self, league_id: &str, payload: String) {
        let tx_opt = {
            let rooms = self.inner.rooms.read().unwrap_or_else(|e| e.into_inner());
            rooms.get(league_id).cloned()
        };
        if let Some(tx) = tx_opt {
            let _ = tx.send(payload);
        }
    }

    fn cleanup_empty_room(&self, league_id: &str) {
        let mut rooms = self.inner.rooms.write().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = rooms.get(league_id) {
            if tx.receiver_count() == 0 {
                rooms.remove(league_id);
            }
        }
    }

    /// Publishes a draft event to Redis `pb:draft:{league_id}` (if configured, with local fallback)
    /// or directly to the local league broadcast room.
    pub fn publish(&self, league_id: &str, msg: DraftEventMsg) {
        let Ok(payload) = serde_json::to_string(&msg) else {
            return;
        };
        let Some(ref redis_url) = self.inner.redis_url else {
            self.deliver_local(league_id, payload);
            return;
        };
        let url = redis_url.clone();
        let channel = format!("{DRAFT_CHANNEL_PREFIX}{league_id}");
        let league_owned = league_id.to_string();
        let hub = self.clone();
        tokio::spawn(async move {
            let publish_ok = async {
                let client = redis::Client::open(url).ok()?;
                let mut conn = client.get_multiplexed_async_connection().await.ok()?;
                let res: redis::RedisResult<i64> =
                    redis::AsyncCommands::publish(&mut conn, &channel, &payload).await;
                res.ok()
            }
            .await
            .is_some();
            if !publish_ok {
                hub.deliver_local(&league_owned, payload);
            }
        });
    }

    /// Transitions `WsGatewayState -> Closing` and triggers clean disconnect of all active sockets.
    pub fn shutdown(&self) {
        {
            let mut st = self.inner.state.write().unwrap_or_else(|e| e.into_inner());
            if *st != WsGatewayState::Closing {
                if let Ok(next) = st.transition(WsGatewayEvent::Close) {
                    *st = next;
                } else {
                    *st = WsGatewayState::Closing;
                }
            }
        }
        self.inner.shutdown_tx.send_replace(true);
    }

    /// Queries the current draft revision while verifying session validity and league membership.
    pub async fn check_membership_revision(
        &self,
        db: &Db,
        session_hash: &str,
        league_id: &str,
    ) -> Result<Option<u64>, playbook_db::DbError> {
        let now = chrono::Utc::now().timestamp_millis();
        let idle_cutoff = now - self.inner.session_idle_ms;
        let row = db
            .query_one(
                "SELECT d.state AS draft_state \
                 FROM sessions s \
                 JOIN members m ON m.user_id = s.user_id \
                 LEFT JOIN drafts d ON d.league = m.league_id \
                 WHERE s.hash = ? AND m.league_id = ? AND s.expires > ? \
                   AND (s.last_seen IS NULL OR s.last_seen > ?)",
                &[
                    session_hash.into(),
                    league_id.into(),
                    now.into(),
                    idle_cutoff.into(),
                ],
            )
            .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let rev = row
            .get_opt_str("draft_state")
            .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
            .and_then(|v| v.get("revision").and_then(|r| r.as_u64()))
            .unwrap_or(0);
        Ok(Some(rev))
    }

    /// Handles an upgraded live-draft WebSocket connection:
    /// - Enforces global (<5000) and per-session (<5) caps.
    /// - Sends initial `{ "sync": revision }`.
    /// - Pushes live draft events from `publish(...)`.
    /// - Every 30s sends a ping, rechecks DB membership, and pushes `{ "sync": revision }`.
    /// - Immediately closes with `1008` if the client sends any text/binary message.
    pub async fn handle_ws_upgrade(
        &self,
        ws: WebSocket,
        league_id: String,
        session_hash: String,
        db: Db,
        metrics: Arc<AppMetrics>,
    ) {
        let mut shutdown_rx = self.inner.shutdown_tx.subscribe();
        let slot_guard = match self.try_acquire_slot(&session_hash) {
            Ok(guard) => guard,
            Err(code) => {
                let close_code = if code == 429 { 1008 } else { 1012 };
                let (mut sink, _) = ws.split();
                let _ = sink
                    .send(Message::Close(Some(CloseFrame {
                        code: close_code,
                        reason: Utf8Bytes::from_static("rejected"),
                    })))
                    .await;
                return;
            }
        };

        let mut rx = self.subscribe_league(&league_id);
        metrics.inc_ws_connections();

        let (mut sink, mut stream) = ws.split();
        let mut liveness = ConnectionLiveness::Alive;

        // Send initial sync after joining room so no commit slips between read and subscription.
        match self
            .check_membership_revision(&db, &session_hash, &league_id)
            .await
        {
            Ok(Some(rev)) => {
                let text = json!({ "sync": rev }).to_string();
                if sink.send(Message::Text(text.into())).await.is_ok() {
                    metrics.inc_ws_message(false);
                } else {
                    metrics.dec_ws_connections();
                    drop(rx);
                    self.cleanup_empty_room(&league_id);
                    drop(slot_guard);
                    return;
                }
            }
            Ok(None) => {
                let _ = sink
                    .send(Message::Close(Some(CloseFrame {
                        code: 1008,
                        reason: Utf8Bytes::from_static("unauthorized"),
                    })))
                    .await;
                metrics.dec_ws_connections();
                drop(rx);
                self.cleanup_empty_room(&league_id);
                drop(slot_guard);
                return;
            }
            Err(_) => {
                let _ = sink
                    .send(Message::Close(Some(CloseFrame {
                        code: 1012,
                        reason: Utf8Bytes::from_static("service restart"),
                    })))
                    .await;
                metrics.dec_ws_connections();
                drop(rx);
                self.cleanup_empty_room(&league_id);
                drop(slot_guard);
                return;
            }
        }

        let mut heartbeat = tokio::time::interval(Duration::from_secs(WS_HEARTBEAT_INTERVAL_SECS));
        heartbeat.tick().await; // consume immediate first tick

        loop {
            tokio::select! {
                _ = shutdown_rx.changed() => {
                    // A subscriber restart also invalidates every existing socket.
                    {
                        let _ = liveness.transition(ConnectionLivenessEvent::Close);
                        let _ = sink
                            .send(Message::Close(Some(CloseFrame {
                                code: 1012,
                                reason: Utf8Bytes::from_static("service restart"),
                            })))
                            .await;
                        break;
                    }
                }
                _ = heartbeat.tick() => {
                    if liveness == ConnectionLiveness::AwaitingPong {
                        let _ = liveness.transition(ConnectionLivenessEvent::Timeout);
                        break;
                    }
                    liveness = liveness
                        .transition(ConnectionLivenessEvent::PingSent)
                        .unwrap_or(ConnectionLiveness::AwaitingPong);
                    if sink.send(Message::Ping(Default::default())).await.is_err() {
                        break;
                    }
                    match self.check_membership_revision(&db, &session_hash, &league_id).await {
                        Ok(Some(rev)) => {
                            let text = json!({ "sync": rev }).to_string();
                            if sink.send(Message::Text(text.into())).await.is_ok() {
                                metrics.inc_ws_message(false);
                            } else {
                                break;
                            }
                        }
                        Ok(None) => {
                            let _ = sink
                                .send(Message::Close(Some(CloseFrame {
                                    code: 1008,
                                    reason: Utf8Bytes::from_static("membership revoked"),
                                })))
                                .await;
                            break;
                        }
                        Err(_) => {
                            let _ = sink
                                .send(Message::Close(Some(CloseFrame {
                                    code: 1012,
                                    reason: Utf8Bytes::from_static("check failed"),
                                })))
                                .await;
                            break;
                        }
                    }
                }
                event = rx.recv() => {
                    match event {
                        Ok(text) => {
                            let picked_at = pick_saved_at(&text);
                            if sink.send(Message::Text(text.into())).await.is_ok() {
                                metrics.inc_ws_message(false);
                                if let Some(saved) = picked_at {
                                    let took = (chrono::Utc::now().timestamp_millis() - saved).max(0);
                                    metrics.observe_pick_delivery(Duration::from_millis(took as u64));
                                }
                            } else {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => {
                            // Re-sync revision if client lagged behind broadcast buffer.
                            if let Ok(Some(rev)) = self.check_membership_revision(&db, &session_hash, &league_id).await {
                                let text = json!({ "sync": rev }).to_string();
                                if sink.send(Message::Text(text.into())).await.is_ok() {
                                    metrics.inc_ws_message(false);
                                } else {
                                    break;
                                }
                            }
                        }
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
                incoming = stream.next() => {
                    match incoming {
                        Some(Ok(Message::Pong(_))) => {
                            if liveness == ConnectionLiveness::AwaitingPong {
                                liveness = liveness
                                    .transition(ConnectionLivenessEvent::PongReceived)
                                    .unwrap_or(ConnectionLiveness::Alive);
                            }
                        }
                        Some(Ok(Message::Ping(data))) => {
                            if sink.send(Message::Pong(data)).await.is_err() {
                                break;
                            }
                        }
                        Some(Ok(Message::Text(_))) | Some(Ok(Message::Binary(_))) => {
                            // Live draft sockets are server-push only; any client message closes with 1008.
                            metrics.inc_ws_message(true);
                            let _ = liveness.transition(ConnectionLivenessEvent::Close);
                            let _ = sink
                                .send(Message::Close(Some(CloseFrame {
                                    code: 1008,
                                    reason: Utf8Bytes::from_static("client messages not allowed"),
                                })))
                                .await;
                            break;
                        }
                        Some(Ok(Message::Close(_))) | Some(Err(_)) | None => {
                            let _ = liveness.transition(ConnectionLivenessEvent::Close);
                            break;
                        }
                    }
                }
            }
        }

        metrics.dec_ws_connections();
        drop(rx);
        self.cleanup_empty_room(&league_id);
        drop(slot_guard);
    }

    async fn run_redis_subscriber(
        &self,
        redis_url: String,
        mut shutdown_rx: watch::Receiver<bool>,
    ) {
        loop {
            if *shutdown_rx.borrow_and_update() || self.state() == WsGatewayState::Closing {
                return;
            }
            let client = match redis::Client::open(redis_url.as_str()) {
                Ok(c) => c,
                Err(err) => {
                    tracing::warn!(error = %err, "live_drafts.redis_invalid_url");
                    tokio::time::sleep(Duration::from_secs(5)).await;
                    continue;
                }
            };
            let mut pubsub = match client.get_async_pubsub().await {
                Ok(ps) => ps,
                Err(err) => {
                    tracing::warn!(error = %err, "live_drafts.redis_connect_failed");
                    tokio::select! {
                        _ = shutdown_rx.changed() => return,
                        _ = tokio::time::sleep(Duration::from_secs(2)) => continue,
                    }
                }
            };
            let pattern = format!("{DRAFT_CHANNEL_PREFIX}*");
            if let Err(err) = pubsub.psubscribe(&pattern).await {
                tracing::warn!(error = %err, "live_drafts.redis_psubscribe_failed");
                tokio::select! {
                    _ = shutdown_rx.changed() => return,
                    _ = tokio::time::sleep(Duration::from_secs(2)) => continue,
                }
            }
            {
                let mut st = self.inner.state.write().unwrap_or_else(|e| e.into_inner());
                if *st == WsGatewayState::Subscribing {
                    if let Ok(next) = st.transition(WsGatewayEvent::Subscribed) {
                        *st = next;
                    }
                }
            }
            let mut msg_stream = pubsub.on_message();
            loop {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            return;
                        }
                    }
                    msg = msg_stream.next() => {
                        match msg {
                            Some(m) => {
                                let channel = m.get_channel_name();
                                if let Some(league_id) = channel.strip_prefix(DRAFT_CHANNEL_PREFIX) {
                                    if let Ok(payload) = m.get_payload::<String>() {
                                        self.deliver_local(league_id, payload);
                                    }
                                }
                            }
                            None => {
                                tracing::warn!("live_drafts.redis_stream_ended; reconnecting");
                                let mut st = self.inner.state.write().unwrap_or_else(|e| e.into_inner());
                                if *st == WsGatewayState::Ready {
                                    *st = WsGatewayState::Subscribing;
                                    // Trigger a 1012 reconnect without shutting down the listener.
                                    self.inner.shutdown_tx.send_replace(false);
                                }
                                break;
                            }
                        }
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    }
}

/// When the pick in this draft event was saved. `None` for events without a pick.
fn pick_saved_at(event: &str) -> Option<i64> {
    let event: serde_json::Value = serde_json::from_str(event).ok()?;
    event.get("pick").filter(|pick| !pick.is_null())?;
    event.get("savedAt")?.as_i64()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enforces_session_cap_and_shutdown_transition() {
        let hub = LiveDraftHub::new(None, 7_200_000);
        assert_eq!(hub.state(), WsGatewayState::Ready);

        let mut guards = Vec::new();
        for _ in 0..MAX_SESSION_WS_CONNECTIONS {
            guards.push(hub.try_acquire_slot("sess_a").expect("within session cap"));
        }
        assert_eq!(hub.session_connections("sess_a"), 5);
        assert_eq!(hub.try_acquire_slot("sess_a").err(), Some(429));

        drop(guards.pop());
        assert_eq!(hub.session_connections("sess_a"), 4);
        let _g = hub.try_acquire_slot("sess_a").expect("slot freed");

        hub.shutdown();
        assert_eq!(hub.state(), WsGatewayState::Closing);
        assert_eq!(hub.try_acquire_slot("sess_b").err(), Some(503));
    }
}
