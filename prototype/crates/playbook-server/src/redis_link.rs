//! Optional Redis connection. It is never the source of truth: without `REDIS_URL`, or while it
//! is down, the app keeps working from memory and the database. Callers treat every failure here
//! as "no answer".

use std::sync::Arc;
use std::time::Duration;

use redis::aio::MultiplexedConnection;
use redis::{Client, Cmd, FromRedisValue};
use tokio::sync::watch;
use tokio::time::{sleep, timeout};

use crate::metrics_log::AppMetrics;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
const COMMAND_TIMEOUT: Duration = Duration::from_millis(250);
const CHECK_EVERY: Duration = Duration::from_secs(1);

#[derive(Clone)]
enum LinkState {
    Down,
    Ready(MultiplexedConnection),
    Closed,
}

/// Why a command has no answer.
#[derive(Debug, thiserror::Error)]
pub enum RedisLinkError {
    #[error("Redis is not connected")]
    NotConnected,
    #[error("Redis did not answer in time")]
    TimedOut,
    #[error(transparent)]
    Redis(#[from] redis::RedisError),
}

/// A command connection that reconnects by itself. Commands fail at once while it is down.
#[derive(Clone)]
pub struct RedisLink {
    client: Client,
    state: Arc<watch::Sender<LinkState>>,
}

impl RedisLink {
    /// Starts connecting in the background. Fails only when the URL is invalid.
    pub fn open(url: &str, metrics: Arc<AppMetrics>) -> Result<Self, redis::RedisError> {
        let link = Self {
            client: Client::open(url)?,
            state: Arc::new(watch::channel(LinkState::Down).0),
        };
        tokio::spawn(link.clone().keep_connected(metrics));
        Ok(link)
    }

    /// Every change of state goes through here. `Closed` is final.
    fn enter(&self, next: LinkState) -> bool {
        self.state.send_if_modified(|state| match state {
            LinkState::Closed => false,
            LinkState::Down | LinkState::Ready(_) => {
                *state = next;
                true
            }
        })
    }

    fn is_closed(&self) -> bool {
        matches!(*self.state.borrow(), LinkState::Closed)
    }

    async fn keep_connected(self, metrics: Arc<AppMetrics>) {
        let mut attempt: u64 = 0;
        while !self.is_closed() {
            attempt += 1;
            match timeout(CONNECT_TIMEOUT, self.client.get_multiplexed_async_connection()).await {
                Ok(Ok(connection)) if self.enter(LinkState::Ready(connection.clone())) => {
                    attempt = 0;
                    metrics.set_redis_up(true);
                    tracing::info!("redis.recovered");
                    self.watch_until_lost(connection).await;
                    metrics.set_redis_up(false);
                    if self.enter(LinkState::Down) {
                        tracing::warn!("redis.unavailable");
                    }
                }
                Ok(Ok(_)) => return,
                Ok(Err(_)) | Err(_) => {
                    metrics.set_redis_up(false);
                    tracing::warn!("redis.connection_failed");
                }
            }
            sleep(Duration::from_millis((attempt * 200).clamp(200, 2000))).await;
        }
    }

    async fn watch_until_lost(&self, mut connection: MultiplexedConnection) {
        while !self.is_closed() {
            let ping = redis::cmd("PING");
            match timeout(COMMAND_TIMEOUT, ping.query_async::<String>(&mut connection)).await {
                Ok(Ok(_)) => sleep(CHECK_EVERY).await,
                Ok(Err(_)) | Err(_) => return,
            }
        }
    }

    /// Is the command connection usable right now?
    pub fn ok(&self) -> bool {
        matches!(*self.state.borrow(), LinkState::Ready(_))
    }

    /// Waits for the connection to be usable; `false` when it did not happen in time.
    pub async fn ready_within(&self, limit: Duration) -> bool {
        let mut state = self.state.subscribe();
        let ready = timeout(limit, state.wait_for(|s| matches!(s, LinkState::Ready(_)))).await;
        matches!(ready, Ok(Ok(_)))
    }

    /// The live connection, or `None` while Redis is down.
    pub fn connection(&self) -> Option<MultiplexedConnection> {
        match &*self.state.borrow() {
            LinkState::Ready(connection) => Some(connection.clone()),
            LinkState::Down | LinkState::Closed => None,
        }
    }

    /// Runs one command. Gives up after 250 ms when Redis hangs.
    pub async fn run<T: FromRedisValue>(&self, command: &Cmd) -> Result<T, RedisLinkError> {
        let mut connection = self.connection().ok_or(RedisLinkError::NotConnected)?;
        timeout(COMMAND_TIMEOUT, command.query_async(&mut connection))
            .await
            .map_err(|_| RedisLinkError::TimedOut)?
            .map_err(RedisLinkError::from)
    }

    /// The client, for a separate publish/subscribe connection.
    pub fn client(&self) -> &Client {
        &self.client
    }

    pub fn close(&self) {
        self.enter(LinkState::Closed);
    }
}
