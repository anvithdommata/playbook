//! Accounts: registration, sign-in, sessions, email codes, passwords and authenticator setup.

use std::sync::{Arc, LazyLock};

use chrono::Utc;
use playbook_core::state_machines::{derive_mfa_state, MfaEvent, MfaState};
use playbook_db::transaction::DbTx;
use playbook_db::DbRow;
use regex::Regex;
use serde_json::{json, Value};
use uuid::Uuid;

use super::reply::Reply;
use super::{App, Ctx, User};
use crate::js;
use crate::league_service::{ApiErr, LeagueService};
use crate::security::{
    build_session_cookie, decrypt_mfa_secret, encode_base32_secret, encrypt_mfa_secret, generate_mfa_secret,
    hash_password, random_hex, sha256_hex, totp_uri, validate_password_length, verify_password,
    verify_password_or_dummy, verify_totp, EmailMessage,
};

const SESSION_MS: i64 = 8 * 3_600_000;
const CODE_MS: i64 = 30 * 60_000;
const NO_MFA_KEY: &str = "MFA encryption key is not configured";

fn now_ms() -> i64 {
    Utc::now().timestamp_millis()
}

pub(super) fn user_from_row(row: &DbRow) -> Result<User, ApiErr> {
    Ok(User {
        id: row.get_str("id")?.to_string(),
        email: row.get_str("email")?.to_string(),
        role: row.get_str("role")?.to_string(),
        verified: row.get_bool("verified")?,
    })
}

/// Password hashing takes tens of milliseconds, so it never runs on a request thread.
async fn hashed(password: String) -> Result<String, ApiErr> {
    tokio::task::spawn_blocking(move || hash_password(&password))
        .await
        .map_err(|_| ApiErr::internal("password hashing failed"))
}

async fn password_matches(password: String, encoded: Option<String>) -> Result<bool, ApiErr> {
    tokio::task::spawn_blocking(move || verify_password_or_dummy(&password, encoded.as_deref()))
        .await
        .map_err(|_| ApiErr::internal("password check failed"))
}

/// Routes under `/api/auth/`. `None` when the route is not one of them.
pub(super) async fn handle(ctx: &mut Ctx, key: &str) -> Result<Option<Reply>, ApiErr> {
    let reply = match key {
        "GET /api/auth/me" => account(ctx, ctx.user.as_ref()),
        "POST /api/auth/register" => register(ctx).await?,
        "POST /api/auth/login" => login(ctx).await?,
        "POST /api/auth/logout" => logout(ctx).await?,
        "POST /api/auth/logout-all" => logout_all(ctx).await?,
        "POST /api/auth/dev-switch" => switch_dev_role(ctx).await?,
        "POST /api/auth/request-verification" => request_code(ctx, "verify").await?,
        "POST /api/auth/request-reset" => request_code(ctx, "reset").await?,
        "POST /api/auth/verify-email" => verify_email(ctx).await?,
        "POST /api/auth/reset-password" => reset_password(ctx).await?,
        "GET /api/auth/mfa/status" => mfa_status(ctx).await?,
        "POST /api/auth/change-password" => change_password(ctx).await?,
        "POST /api/auth/mfa/start" => mfa_start(ctx).await?,
        "POST /api/auth/mfa/enable" => mfa_finish(ctx, MfaEvent::Enable).await?,
        "POST /api/auth/mfa/disable" => mfa_finish(ctx, MfaEvent::Disable).await?,
        _ => return Ok(None),
    };
    Ok(Some(reply))
}

fn account(ctx: &Ctx, user: Option<&User>) -> Reply {
    let mut value = json!({
        "user": user.map(User::to_json),
        "emailDelivery": ctx.app.mailer.is_some(),
    });
    if ctx.app.is_dev_preview() {
        value["devPreviewAuth"] = json!(true);
    }
    Reply::Json(200, value)
}

fn email_field(payload: &Value) -> String {
    js::string_or_empty(payload.get("email")).trim().to_lowercase()
}

async fn register(ctx: &mut Ctx) -> Result<Reply, ApiErr> {
    static EMAIL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[^\s@]+@[^\s@]+\.[^\s@]+$").expect("valid pattern"));
    let payload = ctx.json_body().await?;
    let email = email_field(&payload);
    let password = js::string_or_empty(payload.get("password"));
    if !EMAIL.is_match(&email) || js::length(&email) > 254 {
        return Err(ApiErr::bad_request("Enter a valid email address"));
    }
    validate_password_length(&password).map_err(ApiErr::bad_request)?;
    let encoded = hashed(password).await?;
    ctx.app
        .db
        .execute(
            "INSERT INTO users(id,email,password,created) VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING",
            &[Uuid::new_v4().to_string().into(), email.into(), encoded.into(), ctx.now.into()],
        )
        .await?;
    let message = if ctx.app.mailer.is_some() {
        "Registration received. Request a verification code from Account to verify your email."
    } else {
        "Registration received. Email delivery is not configured; use the local verification command for test accounts."
    };
    Ok(Reply::Json(202, json!({ "message": message })))
}

async fn login(ctx: &mut Ctx) -> Result<Reply, ApiErr> {
    let app = Arc::clone(&ctx.app);
    let payload = ctx.json_body().await?;
    let email = email_field(&payload);
    let password = js::string_or_empty(payload.get("password"));
    if js::length(&password) > 128 {
        return Err(ApiErr::bad_request("Invalid password"));
    }
    let row = app.db.query_one("SELECT * FROM users WHERE email=?", &[email.into()]).await?;
    let encoded = match &row {
        Some(row) => Some(row.get_str("password")?.to_string()),
        None => None,
    };
    let matches = password_matches(password, encoded).await?;
    let Some(row) = row.filter(|_| matches) else {
        return Err(ApiErr::unauthorized("Email or password is incorrect"));
    };
    let user = user_from_row(&row)?;
    if !user.verified {
        return Err(ApiErr::forbidden(
            "Verify this local test account before signing in. Email delivery is not configured.",
        ));
    }
    let (code, owner) = (payload.get("code").cloned(), user.id.clone());
    let key = app.config.mfa_key;
    app.service
        .run_tx(None, |tx| {
            let (code, owner) = (code.clone(), owner.clone());
            async move { check_second_factor(&tx, key, &owner, code.as_ref(), Required::WhenEnabled).await }
        })
        .await?;
    if app.config.is_production && user.role == "ADMIN" && !mfa_enabled(&app, &user.id).await? {
        return Err(ApiErr::new(403, "ADMIN_MFA_REQUIRED", "Enroll ADMIN MFA before enabling production"));
    }
    issue_session(ctx, &user).await?;
    Ok(Reply::Json(200, json!({ "user": user.to_json() })))
}

/// Starts an eight-hour session and replaces the one the browser had.
pub(super) async fn issue_session(ctx: &mut Ctx, user: &User) -> Result<(), ApiErr> {
    let session = random_hex(32);
    let created = now_ms();
    let old = ctx.token.as_deref().map(sha256_hex);
    let (hash, owner) = (sha256_hex(&session), user.id.clone());
    ctx.app
        .service
        .run_tx(None, |tx| {
            let (old, hash, owner) = (old.clone(), hash.clone(), owner.clone());
            async move {
                if let Some(old) = old {
                    tx.execute("DELETE FROM sessions WHERE hash=?", &[old.into()]).await?;
                }
                tx.execute(
                    "INSERT INTO sessions(hash,user_id,expires,created,last_seen) VALUES(?,?,?,?,?)",
                    &[hash.into(), owner.into(), (created + SESSION_MS).into(), created.into(), created.into()],
                )
                .await?;
                Ok(())
            }
        })
        .await?;
    ctx.set_cookie = Some(build_session_cookie(&session, ctx.app.config.secure_cookies, false));
    Ok(())
}

fn clear_cookie(ctx: &mut Ctx) -> Reply {
    ctx.set_cookie = Some(build_session_cookie("", ctx.app.config.secure_cookies, true));
    Reply::Json(200, json!({ "ok": true }))
}

async fn logout(ctx: &mut Ctx) -> Result<Reply, ApiErr> {
    if let Some(token) = &ctx.token {
        ctx.app.db.execute("DELETE FROM sessions WHERE hash=?", &[sha256_hex(token).into()]).await?;
    }
    Ok(clear_cookie(ctx))
}

async fn logout_all(ctx: &mut Ctx) -> Result<Reply, ApiErr> {
    if !ctx.app.is_dev_preview() {
        ctx.user()?;
    }
    ctx.json_body().await?;
    let db = &ctx.app.db;
    let target = match &ctx.user {
        Some(user) => Some(user.id.clone()),
        None => db
            .query_one("SELECT id FROM users WHERE email=?", &["user@local.playbook".into()])
            .await?
            .and_then(|row| row.get_opt_str("id").map(str::to_string)),
    };
    if let Some(id) = target {
        db.execute("DELETE FROM sessions WHERE user_id=?", &[id.as_str().into()]).await?;
        db.execute("DELETE FROM helper_devices WHERE user_id=?", &[id.as_str().into()]).await?;
    }
    Ok(clear_cookie(ctx))
}

// ---- Local preview accounts ----

pub(super) async fn ensure_dev_preview_user(app: &App, role: &str) -> Result<User, ApiErr> {
    let email = if role == "ADMIN" { "admin@local.playbook" } else { "user@local.playbook" };
    let load = || async {
        let row = app.db.query_one("SELECT * FROM users WHERE email=?", &[email.into()]).await?;
        row.as_ref().map(user_from_row).transpose()
    };
    if let Some(user) = load().await? {
        if user.role == role && user.verified {
            return Ok(user);
        }
    }
    let password = hashed(random_hex(32)).await?;
    app.db
        .execute(
            "INSERT INTO users(id,email,password,role,verified,created) VALUES(?,?,?,?,1,?) \
             ON CONFLICT(email) DO UPDATE SET role=excluded.role, verified=1, password=excluded.password",
            &[Uuid::new_v4().to_string().into(), email.into(), password.into(), role.into(), now_ms().into()],
        )
        .await?;
    load().await?.ok_or_else(|| ApiErr::internal("preview account missing after insert"))
}

async fn switch_dev_role(ctx: &mut Ctx) -> Result<Reply, ApiErr> {
    if !ctx.app.is_dev_preview() {
        return Err(ApiErr::not_found("Not found"));
    }
    let payload = ctx.json_body().await?;
    let role = match payload.get("role").and_then(Value::as_str) {
        Some(role @ ("ADMIN" | "USER")) => role,
        Some(_) | None => return Err(ApiErr::bad_request("Choose ADMIN or USER")),
    };
    let user = ensure_dev_preview_user(&ctx.app, role).await?;
    issue_session(ctx, &user).await?;
    let from = ctx.user.as_ref().map(|user| user.id.clone());
    ctx.app
        .service
        .audit_db(&user.id, "dev_role_switch", &json!({ "role": role, "from": from }), None)
        .await?;
    Ok(account(ctx, Some(&user)))
}

// ---- Email codes ----

async fn request_code(ctx: &mut Ctx, purpose: &'static str) -> Result<Reply, ApiErr> {
    let payload = ctx.json_body().await?;
    let app = Arc::clone(&ctx.app);
    let Some(mailer) = app.mailer.clone() else {
        return Err(ApiErr::unavailable(
            "Email delivery is not connected. Use the local test-account workflow.",
        ));
    };
    let email = payload.get("email").and_then(Value::as_str).unwrap_or("").trim().to_lowercase();
    if js::length(&email) > 254 || !email.contains('@') {
        return Err(ApiErr::bad_request("Enter a valid email"));
    }
    let row = app.db.query_one("SELECT * FROM users WHERE email=?", &[email.into()]).await?;
    let user = row.as_ref().map(user_from_row).transpose()?;
    if let Some(user) = user.filter(|user| purpose == "reset" || !user.verified) {
        let recent = app
            .db
            .query_one(
                "SELECT 1 AS found FROM identity_tokens WHERE owner=? AND purpose=? AND expires>?",
                &[user.id.as_str().into(), purpose.into(), (now_ms() + CODE_MS - 60_000).into()],
            )
            .await?;
        if recent.is_none() {
            send_code(&app, mailer, user, purpose).await?;
        }
    }
    Ok(Reply::Json(
        202,
        json!({ "message": "If the account is eligible, an email with a single-use code will arrive shortly." }),
    ))
}

async fn send_code(
    app: &Arc<App>,
    mailer: Arc<super::Mailer>,
    user: User,
    purpose: &'static str,
) -> Result<(), ApiErr> {
    let token = random_hex(32);
    let (hash, owner) = (sha256_hex(&token), user.id.clone());
    app.service
        .run_tx(Some(&format!("user:{}", user.id)), |tx| {
            let (hash, owner) = (hash.clone(), owner.clone());
            async move {
                tx.execute(
                    "DELETE FROM identity_tokens WHERE owner=? AND purpose=?",
                    &[owner.as_str().into(), purpose.into()],
                )
                .await?;
                tx.execute(
                    "INSERT INTO identity_tokens(hash,owner,purpose,expires) VALUES(?,?,?,?)",
                    &[hash.into(), owner.into(), purpose.into(), (now_ms() + CODE_MS).into()],
                )
                .await?;
                Ok(())
            }
        })
        .await?;
    let message = EmailMessage {
        to: user.email,
        purpose: purpose.to_string(),
        url: format!("{}/#account", app.config.origin),
        token,
    };
    // The answer must not depend on the mail provider's speed. After a restart the person asks again.
    let app = Arc::clone(app);
    tokio::spawn(async move {
        if mailer.send(&message).await.is_ok() {
            return;
        }
        let removed = app.db.execute("DELETE FROM identity_tokens WHERE hash=?", &[hash.into()]).await;
        let audited = app
            .service
            .audit_db("mail-worker", "email.delivery-failed", &json!({ "purpose": purpose }), None)
            .await;
        if removed.is_err() || audited.is_err() {
            tracing::error!("email.cleanup_failed");
        }
    });
    Ok(())
}

/// The owner and hash of a code that is still valid.
async fn find_code(app: &App, payload: &Value, purpose: &str) -> Result<(String, String), ApiErr> {
    let invalid = || ApiErr::bad_request("Invalid or expired code");
    let token = payload.get("token").and_then(Value::as_str).ok_or_else(invalid)?;
    if token.len() != 64 || !token.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
        return Err(invalid());
    }
    let hash = sha256_hex(token);
    let row = app
        .db
        .query_one(
            "SELECT owner FROM identity_tokens WHERE hash=? AND purpose=? AND expires>?",
            &[hash.as_str().into(), purpose.into(), now_ms().into()],
        )
        .await?
        .ok_or_else(invalid)?;
    Ok((row.get_str("owner")?.to_string(), hash))
}

async fn require_unused(tx: &DbTx, hash: &str) -> Result<(), ApiErr> {
    tx.query_one(
        "SELECT 1 AS found FROM identity_tokens WHERE hash=? AND expires>?",
        &[hash.into(), now_ms().into()],
    )
    .await?
    .map(|_| ())
    .ok_or_else(|| ApiErr::bad_request("Code already used or expired"))
}

async fn verify_email(ctx: &mut Ctx) -> Result<Reply, ApiErr> {
    let payload = ctx.json_body().await?;
    let (owner, hash) = find_code(&ctx.app, &payload, "verify").await?;
    ctx.app
        .service
        .run_tx(Some(&format!("user:{owner}")), |tx| {
            let (owner, hash) = (owner.clone(), hash.clone());
            async move {
                require_unused(&tx, &hash).await?;
                tx.execute("UPDATE users SET verified=1 WHERE id=?", &[owner.as_str().into()]).await?;
                tx.execute("DELETE FROM identity_tokens WHERE hash=?", &[hash.into()]).await?;
                LeagueService::audit_tx(&tx, &owner, "verify-email", &json!({}), None).await?;
                Ok(())
            }
        })
        .await?;
    Ok(Reply::Json(200, json!({ "ok": true, "message": "Email verified. You can sign in." })))
}

async fn reset_password(ctx: &mut Ctx) -> Result<Reply, ApiErr> {
    let payload = ctx.json_body().await?;
    let (owner, hash) = find_code(&ctx.app, &payload, "reset").await?;
    let encoded = new_password(&payload).await?;
    let (code, key) = (payload.get("code").cloned(), ctx.app.config.mfa_key);
    ctx.app
        .service
        .run_tx(Some(&format!("user:{owner}")), |tx| {
            let (owner, hash, encoded, code) = (owner.clone(), hash.clone(), encoded.clone(), code.clone());
            async move {
                require_unused(&tx, &hash).await?;
                check_second_factor(&tx, key, &owner, code.as_ref(), Required::WhenEnabled).await?;
                replace_password(&tx, &owner, &encoded).await?;
                LeagueService::audit_tx(&tx, &owner, "reset-password", &json!({}), None).await?;
                Ok(())
            }
        })
        .await?;
    Ok(Reply::Json(200, json!({ "ok": true, "message": "Password reset. Sign in again." })))
}

async fn new_password(payload: &Value) -> Result<String, ApiErr> {
    let password = payload.get("password").and_then(Value::as_str).unwrap_or("");
    validate_password_length(password).map_err(ApiErr::bad_request)?;
    hashed(password.to_string()).await
}

/// Saves the password and signs the account out everywhere.
async fn replace_password(tx: &DbTx, owner: &str, encoded: &str) -> Result<(), ApiErr> {
    tx.execute("UPDATE users SET password=? WHERE id=?", &[encoded.into(), owner.into()]).await?;
    tx.execute("DELETE FROM sessions WHERE user_id=?", &[owner.into()]).await?;
    tx.execute("DELETE FROM helper_devices WHERE user_id=?", &[owner.into()]).await?;
    tx.execute("DELETE FROM identity_tokens WHERE owner=?", &[owner.into()]).await?;
    Ok(())
}

// ---- Password change and authenticator ----

fn signed_in(ctx: &Ctx) -> Result<User, ApiErr> {
    ctx.user.clone().ok_or_else(|| ApiErr::unauthorized("Sign in to manage account security"))
}

/// The signed-in account and the request, after the current password is confirmed.
async fn confirm_password(ctx: &mut Ctx) -> Result<(User, Value), ApiErr> {
    let user = signed_in(ctx)?;
    let payload = ctx.json_body().await?;
    let incorrect = || ApiErr::unauthorized("Current password is incorrect");
    let current = payload
        .get("currentPassword")
        .and_then(Value::as_str)
        .filter(|p| js::length(p) <= 128)
        .ok_or_else(incorrect)?
        .to_string();
    let row = ctx
        .app
        .db
        .query_one("SELECT password FROM users WHERE id=?", &[user.id.as_str().into()])
        .await?
        .ok_or_else(incorrect)?;
    let encoded = row.get_str("password")?.to_string();
    let matches = tokio::task::spawn_blocking(move || verify_password(&current, &encoded))
        .await
        .map_err(|_| ApiErr::internal("password check failed"))?;
    if !matches {
        return Err(incorrect());
    }
    Ok((user, payload))
}

async fn change_password(ctx: &mut Ctx) -> Result<Reply, ApiErr> {
    let (user, payload) = confirm_password(ctx).await?;
    let encoded = new_password(&payload).await?;
    let (code, key) = (payload.get("code").cloned(), ctx.app.config.mfa_key);
    ctx.app
        .service
        .run_tx(Some(&format!("user:{}", user.id)), |tx| {
            let (owner, encoded, code) = (user.id.clone(), encoded.clone(), code.clone());
            async move {
                check_second_factor(&tx, key, &owner, code.as_ref(), Required::WhenEnabled).await?;
                replace_password(&tx, &owner, &encoded).await?;
                LeagueService::audit_tx(&tx, &owner, "password.change", &json!({}), None).await?;
                Ok(())
            }
        })
        .await?;
    Ok(Reply::Json(200, json!({ "ok": true, "message": "Password changed. All sessions were signed out." })))
}

pub(super) async fn mfa_enabled(app: &App, owner: &str) -> Result<bool, ApiErr> {
    let row = app
        .db
        .query_one("SELECT 1 AS found FROM mfa WHERE owner=? AND enabled=1", &[owner.into()])
        .await?;
    Ok(row.is_some())
}

async fn mfa_status(ctx: &Ctx) -> Result<Reply, ApiErr> {
    let user = signed_in(ctx)?;
    Ok(Reply::Json(
        200,
        json!({
            "configured": ctx.app.config.mfa_key.is_some(),
            "enabled": mfa_enabled(&ctx.app, &user.id).await?,
            "emailDelivery": ctx.app.mailer.is_some(),
        }),
    ))
}

async fn mfa_state(tx: &DbTx, owner: &str) -> Result<MfaState, ApiErr> {
    let row = tx.query_one("SELECT enabled FROM mfa WHERE owner=?", &[owner.into()]).await?;
    let enabled = match &row {
        Some(row) => row.get_bool("enabled")?,
        None => false,
    };
    Ok(derive_mfa_state(row.is_some(), enabled))
}

async fn mfa_start(ctx: &mut Ctx) -> Result<Reply, ApiErr> {
    let (user, _) = confirm_password(ctx).await?;
    let key = ctx.app.config.mfa_key.ok_or_else(|| ApiErr::unavailable(NO_MFA_KEY))?;
    let secret = generate_mfa_secret();
    let encrypted = encrypt_mfa_secret(&key, &secret).map_err(ApiErr::internal)?;
    ctx.app
        .service
        .run_tx(Some(&format!("user:{}", user.id)), |tx| {
            let (owner, encrypted) = (user.id.clone(), encrypted.clone());
            async move {
                mfa_state(&tx, &owner)
                    .await?
                    .transition_with(MfaEvent::Start, Some("MFA is already enabled"), None)?;
                tx.execute(
                    "INSERT INTO mfa(owner,secret) VALUES(?,?) \
                     ON CONFLICT(owner) DO UPDATE SET secret=excluded.secret, last_step=-1",
                    &[owner.into(), encrypted.into()],
                )
                .await?;
                Ok(())
            }
        })
        .await?;
    Ok(Reply::Json(
        200,
        json!({ "secret": encode_base32_secret(&secret), "uri": totp_uri(&user.email, &secret) }),
    ))
}

/// Turns the authenticator on or off. Both need a fresh code and end every session.
async fn mfa_finish(ctx: &mut Ctx, event: MfaEvent) -> Result<Reply, ApiErr> {
    let (user, payload) = confirm_password(ctx).await?;
    let key = ctx.app.config.mfa_key.ok_or_else(|| ApiErr::unavailable(NO_MFA_KEY))?;
    let code = payload.get("code").cloned();
    ctx.app
        .service
        .run_tx(Some(&format!("user:{}", user.id)), |tx| {
            let (owner, code) = (user.id.clone(), code.clone());
            async move {
                let current = mfa_state(&tx, &owner).await?;
                let refused = match (event, current) {
                    (MfaEvent::Disable, _) => "MFA is not enabled",
                    (_, MfaState::Enabled) => "MFA is already enabled",
                    (_, MfaState::Disabled | MfaState::Pending) => "Start authenticator setup first",
                };
                let next = current.transition_with(event, Some(refused), None)?;
                check_second_factor(&tx, Some(key), &owner, code.as_ref(), Required::Always).await?;
                let (sql, action) = if next == MfaState::Enabled {
                    ("UPDATE mfa SET enabled=1 WHERE owner=?", "mfa/enable")
                } else {
                    ("DELETE FROM mfa WHERE owner=?", "mfa/disable")
                };
                tx.execute(sql, &[owner.as_str().into()]).await?;
                tx.execute("DELETE FROM sessions WHERE user_id=?", &[owner.as_str().into()]).await?;
                LeagueService::audit_tx(&tx, &owner, action, &json!({}), None).await?;
                Ok(())
            }
        })
        .await?;
    Ok(Reply::Json(200, json!({ "ok": true, "message": "Authenticator setting changed. Sign in again." })))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Required {
    /// Only accounts that turned the authenticator on.
    WhenEnabled,
    Always,
}

async fn check_second_factor(
    tx: &DbTx,
    key: Option<[u8; 32]>,
    owner: &str,
    code: Option<&Value>,
    required: Required,
) -> Result<(), ApiErr> {
    let row = tx.query_one("SELECT * FROM mfa WHERE owner=?", &[owner.into()]).await?;
    let enabled = match &row {
        Some(row) => row.get_bool("enabled")?,
        None => false,
    };
    if !enabled && required == Required::WhenEnabled {
        return Ok(());
    }
    let code = code
        .and_then(Value::as_str)
        .filter(|code| code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()));
    let (Some(row), Some(code)) = (row, code) else {
        return Err(ApiErr::unauthorized("Enter a valid authenticator code"));
    };
    let key = key.ok_or_else(|| ApiErr::unavailable(NO_MFA_KEY))?;
    let secret = decrypt_mfa_secret(&key, row.get_str("secret")?).map_err(ApiErr::internal)?;
    let refused = || ApiErr::unauthorized("Authenticator code is incorrect, expired or already used");
    let step = verify_totp(&secret, code, now_ms(), row.get_i64("last_step")?).ok_or_else(refused)?;
    // Only one request can use a code, even if two arrive together.
    let used = tx
        .execute(
            "UPDATE mfa SET last_step=? WHERE owner=? AND last_step<?",
            &[step.into(), owner.into(), step.into()],
        )
        .await?;
    if used == 0 {
        return Err(refused());
    }
    Ok(())
}
