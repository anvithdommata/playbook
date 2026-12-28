//! `playbook-helper https://your-site` connects this computer's assistant CLI.
//! The subcommands are the operator tools that used to live in `scripts/`.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{CommandFactory, Parser, Subcommand};
use playbook_db::legacy_import::import_legacy_sqlite;
use playbook_db::migrations::migrate;
use playbook_db::{Db, DbTarget, MigrationsMode};
use playbook_helper::admin_ops::{self, AccountAction, BackupContents, NflData};
use playbook_helper::helper_client::run_helper;

#[derive(Parser)]
#[command(name = "playbook-helper", version, args_conflicts_with_subcommands = true)]
struct Cli {
    /// The HTTPS address of your Playbook site.
    site: Option<String>,
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Mark a local account's email as verified. Disabled in production.
    VerifyLocal { email: String },
    /// Give the site owner's verified account the ADMIN role.
    PromoteAdmin { email: String },
    /// Update the schema of the Postgres database in DATABASE_URL.
    Migrate,
    /// Save a checked snapshot of the embedded database. Stop the app first.
    Backup { source: PathBuf, new_file: PathBuf },
    /// Check a snapshot and copy it to a new database file.
    RestoreNew { file: PathBuf, new_database: PathBuf },
    /// Copy an old playbook.sqlite file into the current, empty database.
    ImportSqlite { old_file: PathBuf },
    /// Load the saved Sleeper player directory into the player catalog.
    SyncPlayerCatalog,
    /// Bring in shared NFL data now: a model forecast, or the stats of finished weeks.
    #[command(subcommand)]
    SyncNfl(NflData),
}

fn text(error: impl ToString) -> String {
    error.to_string()
}

async fn open() -> Result<Db, String> {
    let target = DbTarget::from_env().map_err(text)?;
    Db::open(target, MigrationsMode::Auto).await.map_err(text)
}

fn is_production() -> bool {
    std::env::var("NODE_ENV").is_ok_and(|v| v == "production")
}

async fn account(action: AccountAction, email: &str) -> Result<(), String> {
    let db = open().await?;
    let done = admin_ops::manage_account(&db, action, email, is_production(), admin_ops::owner_email).await;
    db.close().await;
    done?;
    println!("Account updated: {}", action.name());
    Ok(())
}

fn print_checked(contents: &BackupContents) {
    println!(
        "Snapshot checked: schema version {}, {} accounts. Keep backups private; they contain account and league data.",
        contents.version, contents.users
    );
}

async fn run(command: Command) -> Result<(), String> {
    match command {
        Command::VerifyLocal { email } => account(AccountAction::VerifyLocal, &email).await?,
        Command::PromoteAdmin { email } => account(AccountAction::PromoteAdmin, &email).await?,
        Command::Migrate => {
            let url = std::env::var("DATABASE_URL")
                .ok()
                .filter(|url| !url.is_empty())
                .ok_or("Set DATABASE_URL. The embedded local database updates itself.")?;
            let db = Db::open(DbTarget::PostgresUrl(url), MigrationsMode::None).await.map_err(text)?;
            let done = migrate(&db).await;
            db.close().await;
            done.map_err(text)?;
            println!("Database schema is current");
        }
        Command::Backup { source, new_file } => {
            print_checked(&admin_ops::backup_database(&source, &new_file).await?);
        }
        Command::RestoreNew { file, new_database } => {
            print_checked(&admin_ops::restore_to_new_database(&file, &new_database).await?);
        }
        Command::ImportSqlite { old_file } => {
            let db = open().await?;
            let rows = import_legacy_sqlite(&db, &old_file).await;
            db.close().await;
            println!("Imported {} rows", rows.map_err(text)?);
        }
        Command::SyncPlayerCatalog => {
            let folder = std::env::var("DATA_DIR").ok().filter(|d| !d.is_empty()).unwrap_or_else(|| "data".into());
            let file = Path::new(&folder).join("sleeper-player-map.json");
            let directory = std::fs::read_to_string(file).map_err(text)?;
            let directory = serde_json::from_str(&directory).map_err(text)?;
            let db = open().await?;
            let now = chrono::Utc::now().timestamp_millis();
            let done = admin_ops::sync_player_catalog(&db, &directory, "", now).await;
            db.close().await;
            println!("{}", done?);
        }
        Command::SyncNfl(data) => {
            let db = open().await?;
            let done = admin_ops::sync_nfl(&db, playbook_server::cache_feeds::http_fetcher(), &data, |line| println!("{line}")).await;
            db.close().await;
            done?;
        }
    }
    Ok(())
}

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    let done = match (cli.command, cli.site) {
        (Some(command), _) => run(command).await,
        (None, Some(site)) => run_helper(&site)
            .await
            .map_err(|_| "Check the HTTPS site, pairing code and private token file.".into()),
        (None, None) => Err(Cli::command().render_usage().to_string()),
    };
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
