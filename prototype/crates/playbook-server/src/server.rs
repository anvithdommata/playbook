//! Accepts connections, runs requests to the end, and shuts down in order.

use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::body::Body;
use axum::http::Request;
use axum::response::Response;
use chrono::Utc;
use hyper::body::Incoming;
use hyper::service::service_fn;
use hyper_util::rt::{TokioIo, TokioTimer};
use playbook_core::state_machines::ServerEvent;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::metrics_log::{metrics_router, AvailabilityEvent, AvailabilityFlapTracker};
use crate::routes::{handle, App, Outcome};

const HEADERS_TIMEOUT: Duration = Duration::from_secs(10);
const MONITOR_EVERY: Duration = Duration::from_secs(2);
const FLAP_WINDOW_MS: i64 = 5_000;
/// Live-draft pages get this long to receive their "restarting" message.
const DRAFT_CLOSE_LIMIT: Duration = Duration::from_millis(1500);

/// The socket is closed without an answer.
#[derive(Debug, thiserror::Error)]
#[error("connection dropped")]
struct Dropped;

/// Serves until `stop` is cancelled, then finishes the work already started. Returns once no
/// request, job or live-draft connection is left; the database is still open.
pub async fn serve(app: Arc<App>, listener: TcpListener, metrics: Option<TcpListener>, stop: CancellationToken) {
    let (worker_stop, worker_stopped) = watch::channel(false);
    let jobs = match &app.worker {
        Some(worker) => worker.spawn_loops(worker_stopped),
        None => Vec::new(),
    };
    let monitor = tokio::spawn(monitor_connections(Arc::clone(&app)));
    let metrics_server = metrics.map(|listener| {
        let router = metrics_router(Arc::clone(&app.metrics));
        tokio::spawn(async move { axum::serve(listener, router).await })
    });

    let requests = TaskTracker::new();
    let connections = TaskTracker::new();
    loop {
        let accepted = tokio::select! {
            () = stop.cancelled() => break,
            accepted = listener.accept() => accepted,
        };
        // A failed accept is one client's problem (or a brief lack of file handles).
        let Ok((stream, peer)) = accepted else {
            tokio::time::sleep(Duration::from_millis(50)).await;
            continue;
        };
        let _ = stream.set_nodelay(true);
        let (app, requests, stop) = (Arc::clone(&app), requests.clone(), stop.clone());
        connections.spawn(async move {
            let service = service_fn(move |request: Request<Incoming>| {
                let (app, requests) = (Arc::clone(&app), requests.clone());
                async move { run(app, requests, request.map(Body::new), peer).await }
            });
            let connection = hyper::server::conn::http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(HEADERS_TIMEOUT)
                .serve_connection(TokioIo::new(stream), service)
                .with_upgrades();
            tokio::pin!(connection);
            // A connection error is the client hanging up or sending something that is not HTTP.
            tokio::select! {
                _ = connection.as_mut() => {}
                () = stop.cancelled() => {
                    connection.as_mut().graceful_shutdown();
                    let _ = connection.await;
                }
            }
        });
    }
    drop(listener);

    app.advance(ServerEvent::Stop);
    tracing::info!("server.stopping");
    monitor.abort();
    if let Some(server) = metrics_server {
        server.abort();
    }
    let _ = worker_stop.send(true);
    app.hub.shutdown();
    if let Some(helper) = app.assistant.helper() {
        helper.close();
    }
    connections.close();
    connections.wait().await;
    requests.close();
    requests.wait().await;
    for job in jobs {
        // A panicked job was already reported; there is nothing left to wait for.
        let _ = job.await;
    }
    let drafts_closed = async {
        while app.hub.active_connections() > 0 {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    };
    let _ = tokio::time::timeout(DRAFT_CLOSE_LIMIT, drafts_closed).await;
    if let Some(redis) = &app.redis {
        redis.close();
    }
}

/// Runs one request in its own task, so a client that hangs up cannot stop a half-done write.
async fn run(
    app: Arc<App>,
    requests: TaskTracker,
    request: Request<Body>,
    peer: std::net::SocketAddr,
) -> Result<Response, Dropped> {
    let disconnected = CancellationToken::new();
    let _hang_up = disconnected.clone().drop_guard();
    let task = requests.spawn(handle(app, request, Some(peer), disconnected));
    match task.await {
        Ok(Outcome::Respond(response)) => Ok(response),
        Ok(Outcome::Drop) => Err(Dropped),
        Err(_) => {
            tracing::error!("http.panicked");
            Err(Dropped)
        }
    }
}

fn report(event: Option<AvailabilityEvent>) {
    let Some(event) = event else {
        return;
    };
    let count = (event.collapsed_changes > 0).then_some(event.collapsed_changes);
    if event.up {
        tracing::info!(count, "database.recovered");
    } else {
        tracing::error!(count, "database.unavailable");
    }
}

async fn monitor_connections(app: Arc<App>) -> Infallible {
    let mut database = AvailabilityFlapTracker::new("database", FLAP_WINDOW_MS);
    let mut every = tokio::time::interval(MONITOR_EVERY);
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        every.tick().await;
        if !app.db.is_embedded() {
            let pool = app.db.pool_stats();
            app.metrics.set_db_pool_connections(
                pool.active as i64,
                pool.idle as i64,
                pool.waiting as i64,
                pool.max as i64,
            );
            // A full pool is busy, not down, and a probe would only wait in line.
            if pool.waiting == 0 && pool.active < pool.max {
                let up = app.db.probe().await.is_ok();
                report(database.record(up, Utc::now().timestamp_millis(), None));
            }
        }
        report(database.flush(Utc::now().timestamp_millis()));
    }
}
