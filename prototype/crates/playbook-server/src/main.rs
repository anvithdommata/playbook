//! The Playbook server: `playbook-server`, configured by environment variables and `.env.local`.

use std::path::Path;
use std::process::ExitCode;
use std::time::Duration;

use playbook_core::state_machines::ServerEvent;
use playbook_db::legacy_import::import_legacy_sqlite;
use playbook_db::{Db, DbTarget, MigrationsMode};
use playbook_server::config::ServerConfig;
use playbook_server::logging;
use playbook_server::routes::create_app;
use playbook_server::server::serve;
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

/// The process ends by itself this long after it is told to stop, whatever is still running.
const STOP_LIMIT: Duration = Duration::from_millis(13_500);

fn main() -> ExitCode {
    // Read before any thread starts: `.env.local` is copied into the environment.
    let config = match ServerConfig::load(None) {
        Ok(config) => config,
        Err(error) => {
            eprintln!("{error}");
            return ExitCode::FAILURE;
        }
    };
    logging::init(config.role.as_str());
    let runtime = match tokio::runtime::Builder::new_multi_thread().enable_all().build() {
        Ok(runtime) => runtime,
        Err(error) => {
            eprintln!("Cannot start: {error}");
            return ExitCode::FAILURE;
        }
    };
    let result = runtime.block_on(start(config));
    // Anything still running past this point has nothing left to save.
    runtime.shutdown_background();
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            // No request is running yet, so the message is safe and tells the owner what to fix.
            eprintln!("{message}");
            tracing::error!("server.start_failed");
            ExitCode::FAILURE
        }
    }
}

fn database_target(config: &ServerConfig) -> Result<DbTarget, playbook_db::DbError> {
    if let Some(url) = &config.database_url {
        return DbTarget::parse(url);
    }
    let file = Path::new(playbook_db::DEFAULT_SQLITE_PATH).file_name().expect("database filename");
    let folder = match &config.database_path {
        Some(path) if Path::new(path).is_dir() => Path::new(path),
        Some(path) => return DbTarget::parse(path),
        None => &config.data_dir,
    };
    Ok(DbTarget::SqliteFile(folder.join(file)))
}

async fn start(config: ServerConfig) -> Result<(), String> {
    let cannot_start = |error: &dyn std::fmt::Display| format!("Cannot start: {error}");
    let db = Db::open(database_target(&config).map_err(|e| cannot_start(&e))?, MigrationsMode::Auto).await.map_err(|e| cannot_start(&e))?;

    // First start on this database: bring the old local data across. The old file is only read.
    let old = config.data_dir.join("playbook.sqlite");
    if db.is_embedded() && config.database_path.is_none() && old.exists() {
        let users = db.query_one("SELECT 1 AS found FROM users LIMIT 1", &[]).await;
        if users.map_err(|e| cannot_start(&e))?.is_none() {
            let count = import_legacy_sqlite(&db, &old).await.map_err(|e| cannot_start(&e))?;
            tracing::info!(count = count as u64, "database.imported");
        }
    }

    let (host, port, role) = (config.host.clone(), config.port, config.role);
    let metrics_port = config.metrics_port;
    let app = create_app(config, db.clone()).await.map_err(|e| cannot_start(&e.message))?;
    let bare_host = host.trim_start_matches('[').trim_end_matches(']').to_string();
    let listener = TcpListener::bind((bare_host.as_str(), port)).await.map_err(|e| e.to_string())?;
    let metrics = match metrics_port {
        Some(port) => {
            Some(TcpListener::bind((bare_host.as_str(), port)).await.map_err(|e| e.to_string())?)
        }
        None => None,
    };
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    tracing::info!(port, "server.started");
    if role.runs_web() && role.runs_worker() {
        println!("Open http://{host}:{port}");
    }

    let stop = CancellationToken::new();
    tokio::spawn({
        let stop = stop.clone();
        async move {
            stop_signal().await;
            stop.cancel();
            tokio::time::sleep(STOP_LIMIT).await;
            std::process::exit(1);
        }
    });
    serve(std::sync::Arc::clone(&app), listener, metrics, stop).await;

    db.close().await;
    app.advance(ServerEvent::Close);
    tracing::info!("server.stopped");
    Ok(())
}

#[cfg(unix)]
async fn stop_signal() {
    use tokio::signal::unix::{signal, SignalKind};
    let terminate = async {
        match signal(SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            Err(_) => std::future::pending().await,
        }
    };
    tokio::select! {
        () = terminate => {}
        _ = tokio::signal::ctrl_c() => {}
    }
}

#[cfg(not(unix))]
async fn stop_signal() {
    if tokio::signal::ctrl_c().await.is_err() {
        std::future::pending::<()>().await;
    }
}
