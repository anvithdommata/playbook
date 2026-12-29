use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

pub use playbook_core::state_machines::ProcessRole;
use thiserror::Error;

use crate::assistant_service::trace::LangsmithSettings;

/// Optional server-to-server email delivery bridge settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EmailDeliveryConfig {
    pub url: String,
    pub token: String,
}

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("failed to read env file {path}: {source}")]
    EnvFileIo {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("Invalid {key}: {detail}")]
    InvalidValue { key: &'static str, detail: String },
    #[error("Production requires {0}")]
    ProductionRequirement(String),
}

/// Complete server configuration loaded from environment (with optional `.env.local`).
#[derive(Debug, Clone)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    pub origin: String,
    pub role: ProcessRole,
    pub is_production: bool,
    pub secure_cookies: bool,
    pub dev_preview_auth: bool,
    pub allow_loopback_origins: bool,
    pub max_in_flight: usize,
    pub session_idle_ms: i64,
    /// `TRUST_PROXY` is `1` or `true`: use the proxy's client address for rate limits.
    pub trust_proxy: bool,
    /// Only `TRUST_PROXY=1` also accepts an incoming `X-Request-ID`.
    pub trust_request_id: bool,
    pub rate_limit_auth: u32,
    pub rate_limit_api: u32,
    pub rate_limit_flood: u32,
    pub worker_concurrency: usize,
    pub auto_stats: bool,
    pub metrics_port: Option<u16>,
    pub redis_url: Option<String>,
    pub database_url: Option<String>,
    pub database_path: Option<String>,
    pub forecast_dir: Option<PathBuf>,
    pub model_artifact_dir: Option<PathBuf>,
    pub mfa_key: Option<[u8; 32]>,
    pub email_delivery: Option<EmailDeliveryConfig>,
    pub helper_providers: Vec<String>,
    pub assistant_helper_enabled: bool,
    pub local_cli_providers_enabled: bool,
    /// `None` when the configured value is not a whole number from 1 to 32.
    pub cli_concurrent_limit: Option<usize>,
    pub langsmith: Option<LangsmithSettings>,
    pub dist_dir: PathBuf,
    pub data_dir: PathBuf,
}

/// Returns true if the host refers to a local loopback interface.
pub fn is_loopback_host(host: &str) -> bool {
    matches!(host, "127.0.0.1" | "localhost" | "::1" | "[::1]")
}

/// Loads key/value pairs from an optional `.env.local` file into process environment.
/// Missing files (`NotFound`) are ignored; existing environment variables are never overwritten.
pub fn load_env_local(path: &Path) -> Result<(), ConfigError> {
    let contents = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        Err(source) => {
            return Err(ConfigError::EnvFileIo {
                path: path.to_path_buf(),
                source,
            })
        }
    };

    for (key, value) in parse_dotenv(&contents) {
        if env::var_os(&key).is_none() {
            // Called during single-threaded startup before worker threads spawn.
            env::set_var(key, value);
        }
    }
    Ok(())
}

/// Parses `.env` content into ordered `(key, value)` pairs.
pub fn parse_dotenv(contents: &str) -> Vec<(String, String)> {
    let mut pairs = Vec::new();
    for raw_line in contents.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let line = line.strip_prefix("export ").map(str::trim).unwrap_or(line);
        let Some((raw_key, raw_val)) = line.split_once('=') else {
            continue;
        };
        let key = raw_key.trim();
        if key.is_empty() {
            continue;
        }
        let val = raw_val.trim();
        let unquoted = if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
            || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
        {
            &val[1..val.len() - 1]
        } else {
            val
        };
        pairs.push((key.to_string(), unquoted.to_string()));
    }
    pairs
}

impl ServerConfig {
    /// Loads optional `.env.local` from the current directory (or `env_file`) and constructs `ServerConfig`.
    pub fn load(env_file: Option<&Path>) -> Result<Self, ConfigError> {
        let path = env_file.unwrap_or_else(|| Path::new(".env.local"));
        load_env_local(path)?;
        Self::from_env()
    }

    /// Reads configuration from the current process environment.
    pub fn from_env() -> Result<Self, ConfigError> {
        let map: HashMap<String, String> = env::vars().collect();
        Self::from_map(&map)
    }

    /// Constructs and validates `ServerConfig` from an explicit environment map (useful for tests).
    pub fn from_map(vars: &HashMap<String, String>) -> Result<Self, ConfigError> {
        let get = |k: &str| -> Option<String> {
            vars.get(k)
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
        };

        let host = get("HOST").unwrap_or_else(|| "127.0.0.1".to_string());
        let port = match get("PORT") {
            Some(raw) => raw.parse::<u16>().map_err(|_| ConfigError::InvalidValue {
                key: "PORT",
                detail: format!("invalid u16 port: {raw:?}"),
            })?,
            None => 4173,
        };

        let public_origin = get("PUBLIC_ORIGIN");
        let origin = public_origin
            .clone()
            .unwrap_or_else(|| format!("http://127.0.0.1:{port}"));

        let role = match get("ROLE") {
            Some(raw) => match raw.as_str() {
                "all" => ProcessRole::All,
                "web" => ProcessRole::Web,
                "worker" => ProcessRole::Worker,
                other => {
                    return Err(ConfigError::InvalidValue {
                        key: "ROLE",
                        detail: format!("expected all, web or worker, got {other:?}"),
                    })
                }
            },
            None => ProcessRole::All,
        };

        let is_production = get("NODE_ENV").as_deref() == Some("production");
        let secure_cookies = origin.starts_with("https://");
        let dev_preview_auth = !is_production
            && is_loopback_host(&host)
            && get("PLAYBOOK_DEV_PREVIEW_AUTH").as_deref() != Some("false");
        let allow_loopback_origins = !is_production && public_origin.is_none();

        let max_in_flight = parse_usize(&get("MAX_IN_FLIGHT"), "MAX_IN_FLIGHT", 128, 1, usize::MAX)?;
        let session_idle_ms = parse_i64_positive(&get("SESSION_IDLE_MS"), "SESSION_IDLE_MS", 7_200_000)?;
        let trust_proxy = matches!(get("TRUST_PROXY").as_deref(), Some("1" | "true"));
        let trust_request_id = get("TRUST_PROXY").as_deref() == Some("1");

        let rate_limit_auth = parse_u32_positive(&get("RATE_LIMIT_AUTH"), "RATE_LIMIT_AUTH", 30)?;
        let rate_limit_api = parse_u32_positive(&get("RATE_LIMIT_API"), "RATE_LIMIT_API", 240)?;
        let rate_limit_flood = parse_u32_positive(&get("RATE_LIMIT_FLOOD"), "RATE_LIMIT_FLOOD", 3000)?;

        let worker_concurrency =
            parse_usize(&get("WORKER_CONCURRENCY"), "WORKER_CONCURRENCY", 4, 1, usize::MAX)?.min(10_000);
        let auto_stats = get("AUTO_STATS").as_deref() != Some("false");

        let metrics_port = match get("METRICS_PORT") {
            Some(raw) => Some(raw.parse::<u16>().map_err(|_| ConfigError::InvalidValue {
                key: "METRICS_PORT",
                detail: format!("invalid u16 port: {raw:?}"),
            })?),
            None => None,
        };

        let redis_url = get("REDIS_URL");
        let database_url = get("DATABASE_URL");
        let database_path = get("DATABASE_PATH");
        let forecast_dir = get("FORECAST_DIR").map(PathBuf::from);
        // The model project sits beside this one.
        let model_artifact_dir = Some(
            get("MODEL_ARTIFACT_DIR")
                .map_or_else(|| PathBuf::from("../../NFL Predictions/communication"), PathBuf::from),
        );

        // A malformed key means "MFA is not configured", exactly as in the JS server.
        let mfa_key = get("MFA_ENCRYPTION_KEY").and_then(|raw| parse_mfa_key(&raw));

        let email_delivery = match (get("EMAIL_DELIVERY_URL"), get("EMAIL_DELIVERY_TOKEN")) {
            (Some(url), Some(token)) => {
                if !url.starts_with("https://") {
                    return Err(ConfigError::InvalidValue {
                        key: "EMAIL_DELIVERY_URL",
                        detail: "EMAIL_DELIVERY_URL must use HTTPS".to_string(),
                    });
                }
                Some(EmailDeliveryConfig { url, token })
            }
            _ => None,
        };

        let assistant_helper_enabled = get("ASSISTANT_HELPER").as_deref() == Some("true");
        let local_cli_providers_enabled = match get("PLAYBOOK_LOCAL_CLI_PROVIDERS").as_deref() {
            Some("false") => false,
            Some("true") => true,
            _ => !is_production,
        };
        // A bad value is reported when the assistant is asked, not at startup.
        let cli_concurrent_limit = match get("PLAYBOOK_ASSISTANT_CLI_CONCURRENT_LIMIT") {
            None => Some(8),
            Some(raw) => raw.parse::<usize>().ok().filter(|n| (1..=32).contains(n)),
        };
        let langsmith = (get("PLAYBOOK_LANGSMITH_TRACING").as_deref() == Some("true")).then(|| LangsmithSettings {
            project: get("PLAYBOOK_LANGSMITH_PROJECT").unwrap_or_else(|| "Playbook Assistant".into()),
            endpoint: get("LANGSMITH_ENDPOINT"),
            api_key: get("LANGSMITH_API_KEY"),
            workspace: get("LANGSMITH_WORKSPACE_ID"),
            config_file: get("LANGSMITH_CONFIG_FILE").map(PathBuf::from).or_else(|| {
                Some(PathBuf::from(get("HOME").or_else(|| get("USERPROFILE"))?).join(".langsmith/config.json"))
            }),
            profile: get("LANGSMITH_PROFILE"),
        });

        let dist_dir = get("DIST_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("dist"));
        let data_dir = get("DATA_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("data"));

        let cfg = Self {
            host,
            port,
            origin,
            role,
            is_production,
            secure_cookies,
            dev_preview_auth,
            allow_loopback_origins,
            max_in_flight,
            session_idle_ms,
            trust_proxy,
            trust_request_id,
            rate_limit_auth,
            rate_limit_api,
            rate_limit_flood,
            worker_concurrency,
            auto_stats,
            metrics_port,
            redis_url,
            database_url,
            database_path,
            forecast_dir,
            model_artifact_dir,
            mfa_key,
            email_delivery,
            helper_providers: vars.get("ASSISTANT_HELPER_PROVIDERS").map(String::as_str)
                .unwrap_or("claude,codex,agy").split(',').map(|s| s.trim().to_owned()).collect(),
            assistant_helper_enabled,
            local_cli_providers_enabled,
            cli_concurrent_limit,
            langsmith,
            dist_dir,
            data_dir,
        };

        cfg.validate()?;
        Ok(cfg)
    }

    /// Validates invariants, including production safety checks.
    pub fn validate(&self) -> Result<(), ConfigError> {
        if self.is_production {
            if !self.origin.starts_with("https://") {
                return Err(ConfigError::ProductionRequirement(
                    "an HTTPS PUBLIC_ORIGIN".to_string(),
                ));
            }
            match self.database_url.as_deref() {
                Some(url)
                    if url.starts_with("postgres://") || url.starts_with("postgresql://") => {}
                _ => {
                    return Err(ConfigError::ProductionRequirement(
                        "DATABASE_URL starting with postgres://".to_string(),
                    ));
                }
            }
        }
        Ok(())
    }
}

fn parse_usize(
    raw: &Option<String>,
    key: &'static str,
    default: usize,
    min: usize,
    max: usize,
) -> Result<usize, ConfigError> {
    let val = match raw {
        Some(s) => s.parse::<usize>().map_err(|_| ConfigError::InvalidValue {
            key,
            detail: format!("expected integer, got {s:?}"),
        })?,
        None => default,
    };
    if val < min || val > max {
        return Err(ConfigError::InvalidValue {
            key,
            detail: format!("must be in {min}..={max}, got {val}"),
        });
    }
    Ok(val)
}

fn parse_i64_positive(
    raw: &Option<String>,
    key: &'static str,
    default: i64,
) -> Result<i64, ConfigError> {
    let val = match raw {
        Some(s) => s.parse::<i64>().map_err(|_| ConfigError::InvalidValue {
            key,
            detail: format!("expected positive integer, got {s:?}"),
        })?,
        None => default,
    };
    if val <= 0 {
        return Err(ConfigError::InvalidValue {
            key,
            detail: format!("must be > 0, got {val}"),
        });
    }
    Ok(val)
}

fn parse_u32_positive(
    raw: &Option<String>,
    key: &'static str,
    default: u32,
) -> Result<u32, ConfigError> {
    let val = match raw {
        Some(s) => s.parse::<u32>().map_err(|_| ConfigError::InvalidValue {
            key,
            detail: format!("expected positive integer, got {s:?}"),
        })?,
        None => default,
    };
    if val == 0 {
        return Err(ConfigError::InvalidValue {
            key,
            detail: "must be > 0".to_string(),
        });
    }
    Ok(val)
}

fn parse_mfa_key(raw: &str) -> Option<[u8; 32]> {
    let mut key = [0u8; 32];
    hex::decode_to_slice(raw, &mut key).ok()?;
    Some(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_and_loopback_dev_preview() {
        let cfg = ServerConfig::from_map(&HashMap::new()).expect("default config should parse");
        assert_eq!(cfg.host, "127.0.0.1");
        assert_eq!(cfg.port, 4173);
        assert_eq!(cfg.origin, "http://127.0.0.1:4173");
        assert_eq!(cfg.role, ProcessRole::All);
        assert!(!cfg.is_production);
        assert!(!cfg.secure_cookies);
        assert!(cfg.dev_preview_auth);
        assert!(cfg.allow_loopback_origins);
        assert_eq!(cfg.max_in_flight, 128);
        assert_eq!(cfg.session_idle_ms, 7_200_000);
        assert_eq!(cfg.rate_limit_auth, 30);
        assert_eq!(cfg.rate_limit_api, 240);
        assert_eq!(cfg.rate_limit_flood, 3000);
        assert_eq!(cfg.worker_concurrency, 4);
        assert_eq!(cfg.cli_concurrent_limit, Some(8));
    }

    #[test]
    fn production_requires_https_and_postgres() {
        let mut vars = HashMap::new();
        vars.insert("NODE_ENV".into(), "production".into());
        assert!(ServerConfig::from_map(&vars).is_err());

        vars.insert("PUBLIC_ORIGIN".into(), "https://playbook.example".into());
        assert!(ServerConfig::from_map(&vars).is_err());

        vars.insert(
            "DATABASE_URL".into(),
            "postgres://user:pass@localhost/playbook".into(),
        );
        let cfg = ServerConfig::from_map(&vars).expect("valid production config");
        assert!(cfg.is_production);
        assert!(cfg.secure_cookies);
        assert!(!cfg.dev_preview_auth);
        assert!(!cfg.allow_loopback_origins);
    }

    #[test]
    fn parses_dotenv_lines() {
        let parsed = parse_dotenv(
            r#"
            # comment
            PORT=5000
            export HOST="0.0.0.0"
            EMPTY=
            SINGLE='hello'
            "#,
        );
        assert_eq!(
            parsed,
            vec![
                ("PORT".into(), "5000".into()),
                ("HOST".into(), "0.0.0.0".into()),
                ("EMPTY".into(), "".into()),
                ("SINGLE".into(), "hello".into()),
            ]
        );
    }
}
