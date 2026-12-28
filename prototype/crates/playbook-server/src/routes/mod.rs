//! HTTP dispatch: the checks every API request goes through, in order, then the route's handler.

mod account;
mod admin;
mod body;
mod identity;
mod league;
mod reply;
mod static_files;
mod upgrade;

use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, RwLock};
use std::time::Instant;

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderName, HeaderValue, Method, Request, StatusCode};
use axum::response::Response;
use chrono::Utc;
use playbook_core::state_machines::{RateLimitDecision, ServerEvent, ServerLifecycle};
use playbook_db::catalog::CatalogIndex;
use playbook_db::Db;
use regex::Regex;
use reqwest::Url;
use serde_json::{json, Value};
use tokio_util::sync::CancellationToken;

use crate::assistant_service::{AssistantError, AssistantService, AssistantUser};
use crate::cache_feeds::{http_fetcher, system_clock, FeedsOptions, FeedsService, Fetcher};
use crate::config::ServerConfig;
use crate::league_service::{ApiErr, LeagueService};
use crate::live_drafts::LiveDraftHub;
use crate::logging::{current_request_id, REQUEST_ID};
use crate::metrics_log::{extract_or_generate_request_id, normalize_route_for_metrics, AppMetrics};
use crate::rate_limit::RateLimiter;
use crate::redis_link::RedisLink;
use crate::security::{accepts_origin, parse_session_cookie, sha256_hex, EmailDeliveryClient, EmailMessage};
use crate::worker::WorkerSupervisor;

use body::RequestBody;
use reply::{Compress, Reply};

/// Where account emails go. Tests read them from the channel.
pub enum Mailer {
    Http(EmailDeliveryClient),
    Channel(tokio::sync::mpsc::UnboundedSender<EmailMessage>),
}

impl Mailer {
    async fn send(&self, message: &EmailMessage) -> Result<(), String> {
        match self {
            Self::Http(client) => client.send(message).await,
            Self::Channel(sender) => sender.send(message.clone()).map_err(|e| e.to_string()),
        }
    }
}

/// Everything a request needs.
pub struct App {
    pub config: Arc<ServerConfig>,
    pub db: Db,
    pub catalog: CatalogIndex,
    pub feeds: Arc<FeedsService>,
    pub service: Arc<LeagueService>,
    pub assistant: AssistantService,
    pub hub: LiveDraftHub,
    pub limiter: RateLimiter,
    pub metrics: Arc<AppMetrics>,
    pub redis: Option<RedisLink>,
    /// Absent for `ROLE=web`.
    pub worker: Option<Arc<WorkerSupervisor>>,
    pub mailer: Option<Arc<Mailer>>,
    lifecycle: RwLock<ServerLifecycle>,
    in_flight: AtomicUsize,
}

/// Builds the application for one database.
pub async fn create_app(config: ServerConfig, db: Db) -> Result<Arc<App>, ApiErr> {
    let mailer = match &config.email_delivery {
        Some(settings) => Some(Mailer::Http(EmailDeliveryClient::new(settings).map_err(ApiErr::internal)?)),
        None => None,
    };
    create_app_with(config, db, mailer, http_fetcher()).await
}

/// The app with its own way to send email and to read football sources.
pub async fn create_app_with(
    config: ServerConfig,
    db: Db,
    mailer: Option<Mailer>,
    fetcher: Fetcher,
) -> Result<Arc<App>, ApiErr> {
    let config = Arc::new(config);
    let metrics = AppMetrics::new();
    let redis = match &config.redis_url {
        Some(url) => Some(
            RedisLink::open(url, Arc::clone(&metrics)).map_err(|_| ApiErr::internal("Invalid REDIS_URL"))?,
        ),
        None => None,
    };
    let catalog = CatalogIndex::new(db.clone());
    catalog.refresh(true).await?;
    let feeds = Arc::new(FeedsService::with_options(FeedsOptions {
        data_dir: config.data_dir.clone(),
        fetcher,
        now: system_clock(),
        shared: redis.clone().map(|redis| (redis, Arc::clone(&metrics))),
    }));
    let hub = LiveDraftHub::new(config.redis_url.clone(), config.session_idle_ms);
    let service = Arc::new(LeagueService::new(
        db.clone(),
        catalog.clone(),
        hub.clone(),
        Arc::clone(&feeds),
        Arc::clone(&config),
    ));
    let worker = config.role.runs_worker().then(|| {
        Arc::new(WorkerSupervisor::new(Arc::clone(&service), Arc::clone(&metrics), Arc::clone(&config)))
    });
    Ok(Arc::new(App {
        assistant: AssistantService::new(db.clone(), catalog.clone(), Arc::clone(&feeds), (*config).clone(), redis.clone()),
        limiter: RateLimiter::new(&config, redis.clone(), Some(Arc::clone(&metrics))),
        config,
        db,
        catalog,
        feeds,
        service,
        hub,
        metrics,
        redis,
        worker,
        mailer: mailer.map(Arc::new),
        lifecycle: RwLock::new(ServerLifecycle::Running),
        in_flight: AtomicUsize::new(0),
    }))
}

impl App {
    pub fn lifecycle(&self) -> ServerLifecycle {
        *self.lifecycle.read().unwrap_or_else(|e| e.into_inner())
    }

    /// Moves the server lifecycle. Returns false when the move is not allowed (a second stop).
    pub fn advance(&self, event: ServerEvent) -> bool {
        let mut state = self.lifecycle.write().unwrap_or_else(|e| e.into_inner());
        match state.transition(event) {
            Ok(next) => {
                *state = next;
                true
            }
            Err(_) => false,
        }
    }

    /// The shared preview identity must never own a personal helper.
    fn is_dev_preview(&self) -> bool {
        self.config.dev_preview_auth && !self.config.is_production && self.assistant.helper().is_none()
    }
}

#[derive(Debug, Clone)]
struct User {
    id: String,
    email: String,
    role: String,
    verified: bool,
}

impl User {
    fn to_json(&self) -> Value {
        json!({ "id": self.id, "email": self.email, "role": self.role, "verified": self.verified })
    }

    fn for_assistant(&self) -> AssistantUser {
        AssistantUser { id: self.id.clone(), email: self.email.clone(), role: self.role.clone() }
    }
}

/// One API request on its way through the checks and into a handler.
struct Ctx {
    app: Arc<App>,
    method: Method,
    route: String,
    url: Url,
    headers: HeaderMap,
    peer: Option<SocketAddr>,
    body: RequestBody,
    token: Option<String>,
    now: i64,
    user: Option<User>,
    /// Kept outside the reply because it is sent even when the handler then fails.
    set_cookie: Option<String>,
    /// Cancelled when the client disconnects.
    disconnected: CancellationToken,
}

impl Ctx {
    async fn json_body(&mut self) -> Result<Value, ApiErr> {
        self.body.json(&self.route).await
    }

    fn user(&self) -> Result<&User, ApiErr> {
        self.user.as_ref().ok_or_else(|| ApiErr::unauthorized("Sign in to use your account"))
    }

    fn query(&self, name: &str) -> Option<String> {
        self.url.query_pairs().find(|(key, _)| key == name).map(|(_, value)| value.into_owned())
    }
}

impl From<AssistantError> for ApiErr {
    fn from(error: AssistantError) -> Self {
        Self::new(error.status, error.code, error.message)
    }
}

fn endpoint_not_found() -> ApiErr {
    ApiErr::not_found("Endpoint not found")
}

static PLAYER_RESEARCH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^/api/players/([a-zA-Z0-9_-]{1,64})/research$").expect("valid pattern"));
static SHARED_STATS: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^/api/stats/(nfl-[0-9a-f-]{10,40})$").expect("valid pattern"));

/// `(league, action)` for `/api/leagues/<league>/<action>`.
fn league_action(route: &str) -> Option<(&str, &str)> {
    let (league, action) = route.strip_prefix("/api/leagues/")?.split_once('/')?;
    (!league.is_empty() && !action.is_empty() && !action.contains('/')).then_some((league, action))
}

/// The value of the `Allow` header for a known route.
fn allowed_methods(route: &str, preview: bool) -> Option<&'static str> {
    if PLAYER_RESEARCH.is_match(route) || SHARED_STATS.is_match(route) {
        return Some("GET");
    }
    if let Some((_, action)) = league_action(route) {
        if let Some(allowed) = league::allowed_methods(action) {
            return Some(allowed);
        }
    }
    match route.strip_prefix("/api/")? {
        "health" | "live" | "ready" | "auth/me" | "auth/mfa/status" | "trending" | "football/public"
        | "football" | "catalog" | "admin/live-status" | "admin/model-readiness"
        | "admin/prediction-inputs" | "admin/overview" | "assistant/status" | "assistant/providers"
        | "projections" | "forecast" => Some("GET"),
        "auth/register" | "auth/login" | "auth/logout" | "auth/logout-all" | "auth/request-verification"
        | "auth/verify-email" | "auth/request-reset" | "auth/reset-password" | "auth/change-password"
        | "auth/mfa/start" | "auth/mfa/enable" | "auth/mfa/disable" | "assistant"
        | "assistant/providers/select" | "assistant/providers/refresh" | "assistant/helper/code"
        | "assistant/helper/remove" | "leagues/join" | "admin/catalog" | "admin/model-config"
        | "admin/simulate" => Some("POST"),
        "leagues" | "sheets" | "notifications" | "board-notes" | "watchlist" => Some("GET, POST"),
        "auth/dev-switch" if preview => Some("POST"),
        _ => None,
    }
}

/// What a request's connection should do.
pub enum Outcome {
    Respond(Response),
    /// Close the socket without an answer.
    Drop,
}

/// Handles one request from start to finish.
pub async fn handle(
    app: Arc<App>,
    request: Request<Body>,
    peer: Option<SocketAddr>,
    disconnected: CancellationToken,
) -> Outcome {
    let incoming = request.headers().get("x-request-id").and_then(|v| v.to_str().ok());
    let id = extract_or_generate_request_id(incoming, app.config.trust_request_id);
    REQUEST_ID
        .scope(id.clone(), async move {
            if app.config.role.runs_web() && upgrade::is_upgrade(request.headers()) {
                return upgrade::handle(&app, request, peer).await;
            }
            let base = Url::parse(&app.config.origin).ok();
            let target = request.uri().to_string();
            let url = base.and_then(|base| base.join(&target).ok());
            let mut response = match url {
                None => empty(StatusCode::BAD_REQUEST),
                Some(url) if url.path().starts_with("/api/") => {
                    api(app, request, url, peer, disconnected).await
                }
                Some(url) => static_files::serve(&app, request.method(), url.path()).await,
            };
            let headers = response.headers_mut();
            for (name, value) in [
                ("x-content-type-options", "nosniff"),
                ("referrer-policy", "same-origin"),
                ("x-frame-options", "SAMEORIGIN"),
                ("content-security-policy", "frame-ancestors 'self'"),
            ] {
                headers.insert(HeaderName::from_static(name), HeaderValue::from_static(value));
            }
            if let Ok(value) = HeaderValue::from_str(&id) {
                headers.insert(HeaderName::from_static("x-request-id"), value);
            }
            Outcome::Respond(response)
        })
        .await
}

fn empty(status: StatusCode) -> Response {
    let mut response = Response::new(Body::empty());
    *response.status_mut() = status;
    response
}

/// Holds one of the `MAX_IN_FLIGHT` places.
struct Slot(Arc<App>);

impl Slot {
    fn take(app: &Arc<App>) -> Option<Self> {
        let taken = app.in_flight.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |n| {
            (n < app.config.max_in_flight).then_some(n + 1)
        });
        taken.ok().map(|_| Self(Arc::clone(app)))
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        self.0.in_flight.fetch_sub(1, Ordering::SeqCst);
    }
}

async fn api(
    app: Arc<App>,
    request: Request<Body>,
    url: Url,
    peer: Option<SocketAddr>,
    disconnected: CancellationToken,
) -> Response {
    let start = Instant::now();
    app.metrics.inc_http_in_flight();
    let (parts, body) = request.into_parts();
    let route = url.path().to_string();
    let preview = app.is_dev_preview();
    let allow = allowed_methods(&route, preview);
    let pattern = if allow.is_some() { route.clone() } else { "other".to_string() };
    let token = parts
        .headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| parse_session_cookie(Some(v)));
    let mut ctx = Ctx {
        app: Arc::clone(&app),
        method: parts.method,
        body: RequestBody::new(&parts.headers, body),
        headers: parts.headers,
        route,
        url,
        peer,
        token,
        now: Utc::now().timestamp_millis(),
        user: None,
        set_cookie: None,
        disconnected,
    };

    let mut slot = None;
    let result = dispatch(&mut ctx, allow, preview, &mut slot).await;
    let status = match &result {
        Ok(reply) => reply.status(),
        Err(error) => error.status,
    };
    // Read what the client is still sending, so it can read the answer.
    ctx.body.drain().await;

    let shed = matches!(&result, Err(error) if error.code == SHED);
    let accepts_gzip = reply::accepts_gzip(&ctx.headers);
    let reply = result.unwrap_or_else(error_reply);
    let mut response = reply.into_response(accepts_gzip).await;
    let headers = response.headers_mut();
    if let Some(cookie) = ctx.set_cookie.as_deref().and_then(|c| HeaderValue::from_str(c).ok()) {
        headers.insert(header::SET_COOKIE, cookie);
    }
    if status == 405 {
        headers.insert(header::ALLOW, HeaderValue::from_static(allow.unwrap_or("POST")));
    }
    if status == 413 {
        headers.insert(header::CONNECTION, HeaderValue::from_static("close"));
    }
    if shed {
        headers.insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
    }

    let took = start.elapsed();
    let ms = took.as_millis() as u64;
    let shown = normalize_route_for_metrics(&pattern);
    if status == 503 {
        if slot.is_some() || matches!(pattern.as_str(), "/api/health" | "/api/ready") {
            tracing::warn!(route = %shown, status, ms, "http.unavailable");
        }
    } else if status >= 500 {
        tracing::error!(route = %shown, status, ms, "http.failed");
    } else if ms > 1000 {
        tracing::warn!(route = %shown, status, ms, "http.slow");
    }
    app.metrics.dec_http_in_flight();
    app.metrics.observe_http_request(ctx.method.as_str(), &pattern, status, took);
    response
}

/// Internal marker for a request refused because the server is full.
const SHED: &str = "SHED";

fn error_reply(error: ApiErr) -> Reply {
    let mut value = match (error.status, error.code.as_str()) {
        // The cause of an unexpected failure is never shown.
        (500, _) => json!({ "error": "Request failed", "code": "INTERNAL" }),
        (_, SHED) => json!({ "error": error.message, "code": "UNAVAILABLE" }),
        (_, code) => json!({ "error": error.message, "code": code }),
    };
    if error.status >= 500 {
        if let Some(id) = current_request_id() {
            value["requestId"] = json!(id);
        }
    }
    Reply::Json(error.status, value)
}

async fn dispatch(
    ctx: &mut Ctx,
    allow: Option<&'static str>,
    preview: bool,
    slot: &mut Option<Slot>,
) -> Result<Reply, ApiErr> {
    let app = Arc::clone(&ctx.app);
    let route = ctx.route.clone();
    let probe = matches!(route.as_str(), "/api/health" | "/api/live" | "/api/ready");
    if !app.config.role.runs_web() && !probe {
        return Err(endpoint_not_found());
    }
    match allow {
        None if preview || route.starts_with("/api/leagues/") => return Err(endpoint_not_found()),
        Some(allowed) if !allowed.split(", ").any(|m| m == ctx.method.as_str()) => {
            return Err(ApiErr::method_not_allowed("Method not allowed"));
        }
        None | Some(_) => {}
    }
    if route == "/api/live" {
        return Ok(Reply::Json(200, json!({ "ok": true })));
    }
    if probe {
        return Ok(health(&app, &route).await);
    }

    match Slot::take(&app) {
        Some(taken) => *slot = Some(taken),
        None => {
            app.metrics.inc_http_shed();
            tracing::warn!(status = 503, "http.overload");
            return Err(ApiErr::new(503, SHED, "The service is busy. Try again shortly."));
        }
    }
    let reads = matches!(ctx.method, Method::GET | Method::HEAD);
    let header_text = |name: HeaderName| ctx.headers.get(name).and_then(|v| v.to_str().ok());
    if !reads {
        if !accepts_origin(header_text(header::ORIGIN), &app.config) {
            return Err(ApiErr::new(403, "ORIGIN_REJECTED", "Request origin rejected"));
        }
        if !header_text(header::CONTENT_TYPE).is_some_and(|v| v.starts_with("application/json")) {
            return Err(ApiErr::new(415, "UNSUPPORTED_MEDIA_TYPE", "JSON required"));
        }
    }
    let decision = app
        .limiter
        .check(ctx.method.as_str(), &route, &ctx.headers, ctx.peer, ctx.token.as_deref(), ctx.now)
        .await;
    if let RateLimitDecision::Denied(_) = decision {
        return Err(ApiErr::rate_limited("Too many requests. Try again shortly."));
    }
    if route.starts_with("/api/leagues") || route.starts_with("/api/assistant") || route == "/api/admin/catalog" {
        app.catalog.refresh(ctx.method == Method::POST).await?;
    }
    if let Some(found) = PLAYER_RESEARCH.captures(&route) {
        return account::player_research(ctx, &found[1]).await;
    }

    let key = format!("{} {route}", ctx.method);
    if !NO_SESSION.contains(&key.as_str()) {
        ctx.user = session_user(&app, ctx.token.as_deref(), ctx.now).await?;
    }
    if preview && ctx.user.is_none() && needs_session(&key, &route) {
        let user = identity::ensure_dev_preview_user(&app, "USER").await?;
        identity::issue_session(ctx, &user).await?;
        ctx.user = Some(user);
    }

    match key.as_str() {
        "GET /api/trending" => return account::trending(ctx).await,
        "GET /api/football/public" => return account::public_football(ctx).await,
        _ => {}
    }
    if let Some(reply) = identity::handle(ctx, &key).await? {
        return Ok(reply);
    }

    let user = ctx.user()?.clone();
    if route.starts_with("/api/admin") {
        if user.role != "ADMIN" {
            return Err(ApiErr::forbidden("ADMIN access required"));
        }
        if app.config.is_production && !identity::mfa_enabled(&app, &user.id).await? {
            return Err(ApiErr::new(403, "ADMIN_MFA_REQUIRED", "ADMIN MFA enrollment required"));
        }
        if let Some(reply) = admin::handle(ctx, &key, &user).await? {
            return Ok(reply);
        }
    }
    if let Some(found) = SHARED_STATS.captures(&route) {
        let stats = app.service.get_shared_stats(&found[1]).await?;
        return Ok(Reply::Raw { status: 200, text: stats.to_string(), compress: Compress::Always, immutable: true });
    }
    if let Some((league, action)) = league_action(&route) {
        return league::handle(ctx, &user, league, action).await;
    }
    account::handle(ctx, &key, &user).await
}

/// Routes that never look at who is signed in.
const NO_SESSION: [&str; 9] = [
    "GET /api/trending",
    "GET /api/football/public",
    "POST /api/auth/register",
    "POST /api/auth/login",
    "POST /api/auth/logout",
    "POST /api/auth/request-verification",
    "POST /api/auth/verify-email",
    "POST /api/auth/request-reset",
    "POST /api/auth/reset-password",
];

fn needs_session(key: &str, route: &str) -> bool {
    if route.starts_with("/api/auth/") {
        return matches!(route, "/api/auth/me" | "/api/auth/change-password")
            || route.starts_with("/api/auth/mfa/");
    }
    !NO_SESSION.contains(&key)
}

async fn session_user(app: &App, token: Option<&str>, now: i64) -> Result<Option<User>, ApiErr> {
    let Some(token) = token else {
        return Ok(None);
    };
    let hash = sha256_hex(token);
    let row = app
        .db
        .query_one(
            "SELECT u.id, u.email, u.role, u.verified, s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id \
             WHERE s.hash=? AND s.expires>? AND (s.last_seen IS NULL OR s.last_seen>?)",
            &[hash.as_str().into(), now.into(), (now - app.config.session_idle_ms).into()],
        )
        .await?;
    let Some(row) = row else {
        return Ok(None);
    };
    if row.get_opt_i64("last_seen").is_none_or(|seen| now - seen >= 60_000) {
        app.db
            .execute("UPDATE sessions SET last_seen=? WHERE hash=?", &[now.into(), hash.as_str().into()])
            .await?;
    }
    Ok(Some(identity::user_from_row(&row)?))
}

async fn health(app: &App, route: &str) -> Reply {
    let running = || app.lifecycle() == ServerLifecycle::Running;
    let ok = running() && app.db.query_one("SELECT 1 AS ok", &[]).await.is_ok() && running();
    if route == "/api/ready" {
        return Reply::Json(if ok { 200 } else { 503 }, json!({ "ok": ok }));
    }
    let (last_tick, worker_ok) = match &app.worker {
        None => (None, true),
        Some(worker) => (worker.last_tick_at(), worker.is_healthy(Utc::now().timestamp_millis())),
    };
    let ok = ok && worker_ok;
    Reply::Json(
        if ok { 200 } else { 503 },
        json!({
            "ok": ok,
            "storage": app.db.storage_label(),
            "worker": { "lastTickAt": last_tick, "ok": worker_ok },
        }),
    )
}

