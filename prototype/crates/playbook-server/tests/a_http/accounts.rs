//! `identity.test.mjs` and the parts of `api-contract.test.mjs` that `rust-parity.mjs` cannot
//! reach: email codes, time passing, preview sign-in, overload and slow uploads.

use std::sync::atomic::{AtomicBool, Ordering};

use playbook_core::state_machines::ServerEvent;
use playbook_server::security::totp_code_at;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

use super::*;

const HOUR: i64 = 3_600_000;

fn now() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

impl Site {
    /// Signs in and returns the session token, or the refused status.
    async fn sign_in(&self, body: Value) -> Result<String, u16> {
        let answer = self.request("", "auth/login", Some(body)).send().await.unwrap();
        let status = answer.status().as_u16();
        cookie(&answer).ok_or(status)
    }

    async fn who(&self, token: &str) -> Value {
        self.call(token, "auth/me", None).await.1["user"]["email"].clone()
    }

    async fn run(&self, sql: &str) {
        self.db.execute(sql, &[]).await.unwrap();
    }
}

/// The session token an answer sets.
fn cookie(answer: &reqwest::Response) -> Option<String> {
    let set = answer.headers().get("set-cookie")?.to_str().unwrap();
    let token = set.strip_prefix("pb_session=")?.split(';').next()?;
    (!token.is_empty()).then(|| token.to_owned())
}

#[tokio::test]
async fn email_codes_and_mfa_protect_the_account() {
    let mut site = Site::open_with(&[("MFA_ENCRYPTION_KEY", &"ab".repeat(32))], offline()).await;
    let (email, first, second) = ("new@example.test", "InitialPassword123!", "ChangedPassword123!");
    let login = |password: &str, code: &str| json!({ "email": email, "password": password, "code": code });
    assert_eq!(site.post("", "auth/register", json!({ "email": email, "password": first, "role": "ADMIN" })).await.0, 202);
    assert_eq!(site.count("users WHERE email='new@example.test' AND role='USER' AND verified=0").await, 1);
    assert_eq!(site.sign_in(login(first, "")).await, Err(403));

    // The answer never says whether an account exists.
    let known = site.post("", "auth/request-verification", json!({ "email": email })).await;
    assert_eq!(known, site.post("", "auth/request-verification", json!({ "email": "nobody@example.test" })).await);
    assert_eq!(known.0, 202);
    let code = site.mail.recv().await.unwrap().token;
    assert!(site.mail.try_recv().is_err(), "one email");
    assert_eq!(site.count(&format!("identity_tokens WHERE hash='{}'", sha256_hex(&code))).await, 1);
    assert_eq!(site.count("identity_tokens").await, 1);
    let old = "cd".repeat(32);
    site.run(&format!("INSERT INTO identity_tokens SELECT '{}',owner,purpose,1 FROM identity_tokens", sha256_hex(&old))).await;
    for (token, status) in [(&old, 400), (&code, 200), (&code, 400)] {
        assert_eq!(site.post("", "auth/verify-email", json!({ "token": token })).await.0, status);
    }

    // A reset works once and signs every browser out.
    let before = site.sign_in(login(first, "")).await.unwrap();
    site.post("", "auth/request-reset", json!({ "email": email })).await;
    let reset = json!({ "token": site.mail.recv().await.unwrap().token, "password": second });
    assert_eq!(site.post("", "auth/reset-password", reset.clone()).await.0, 200);
    assert_eq!(site.post("", "auth/reset-password", reset).await.0, 400);
    assert_eq!(site.who(&before).await, Value::Null);
    assert_eq!(site.sign_in(login(first, "")).await, Err(401));
    let session = site.sign_in(login(second, "")).await.unwrap();

    let (_, started) = site.post(&session, "auth/mfa/start", json!({ "currentPassword": second })).await;
    let shown = started["secret"].as_str().unwrap();
    assert_eq!(site.count(&format!("mfa WHERE secret LIKE '%{shown}%'")).await, 0, "saved encrypted");
    let secret = data_encoding::BASE32_NOPAD.decode(shown.as_bytes()).unwrap();
    let step = now() / 30_000;
    let enable = |code: &str| json!({ "currentPassword": second, "code": code });
    assert_eq!(site.post(&session, "auth/mfa/enable", enable("invalid")).await.0, 401);
    let code = totp_code_at(&secret, step);
    assert_eq!(site.post(&session, "auth/mfa/enable", enable(&code)).await.0, 200);
    assert_eq!(site.who(&session).await, Value::Null, "turning MFA on signs out");
    assert_eq!(site.sign_in(login(second, "")).await, Err(401));
    assert_eq!(site.sign_in(login(second, &code)).await, Err(401), "the enrolment code is spent");
    let next = totp_code_at(&secret, step + 1);
    let session = site.sign_in(login(second, &next)).await.unwrap();
    assert_eq!(site.sign_in(login(second, &next)).await, Err(401), "a code works once");
    let change = json!({ "currentPassword": second, "password": first, "code": next });
    assert_eq!(site.post(&session, "auth/change-password", change.clone()).await.0, 401);
    site.run("UPDATE mfa SET last_step=-1").await;
    assert_eq!(site.post(&session, "auth/change-password", change).await.0, 200);
    assert_eq!(site.who(&session).await, Value::Null);
}

#[tokio::test]
async fn sessions_end_when_idle_and_after_eight_hours() {
    let site = Site::open().await;
    let register = json!({ "email": "jos\u{e9}@example.test", "password": "12345678" });
    site.post("", "auth/register", register.clone()).await;
    site.run("UPDATE users SET verified=1").await;
    let (one, two) = (site.sign_in(register.clone()).await.unwrap(), site.sign_in(register.clone()).await.unwrap());
    let seen = |token: &str, at: i64| {
        let sql = format!("UPDATE sessions SET last_seen={at} WHERE hash='{}'", sha256_hex(token));
        async { site.run(&{ sql }).await }
    };
    let stored = |token: &str| format!("sessions WHERE hash='{}' AND last_seen", sha256_hex(token));

    // Use is written down at most once a minute.
    let recent = now() - 50_000;
    seen(&one, recent).await;
    assert_eq!(site.who(&one).await, "jos\u{e9}@example.test");
    assert_eq!(site.count(&format!("{}={recent}", stored(&one))).await, 1);
    seen(&one, now() - 61_000).await;
    site.who(&one).await;
    assert_eq!(site.count(&format!("{}>{recent}", stored(&one))).await, 1);
    seen(&one, now() - 2 * HOUR - 1).await;
    assert_eq!(site.who(&one).await, Value::Null);

    let life = format!("sessions WHERE hash='{}' AND expires-created={}", sha256_hex(&two), 8 * HOUR);
    assert_eq!(site.count(&life).await, 1);
    site.run(&format!("UPDATE sessions SET expires={} WHERE hash='{}'", now() - 1, sha256_hex(&two))).await;
    assert_eq!(site.who(&two).await, Value::Null);

    // Signing out everywhere ends this person's sessions and nobody else's.
    let (one, two) = (site.sign_in(register.clone()).await.unwrap(), site.sign_in(register).await.unwrap());
    assert_eq!(site.post("", "auth/logout-all", json!({})).await.0, 401);
    assert_eq!(site.post(&one, "auth/logout-all", json!({})).await.0, 200);
    assert_eq!((site.who(&two).await, site.who("a").await), (Value::Null, json!("a@example.test")));
}

#[tokio::test]
async fn preview_sign_in_is_local_and_never_keeps_a_known_password() {
    let site = Site::open_with(&[("PLAYBOOK_DEV_PREVIEW_AUTH", "true"), ("ASSISTANT_HELPER", "false")], offline()).await;
    let known = json!({ "email": "admin@local.playbook", "password": "known-password" });
    assert_eq!(site.post("", "auth/register", known.clone()).await.0, 202);

    let body = json!({ "email": "nobody@example.test", "password": "wrong-password", "token": "bad" });
    for path in ["health", "trending", "football/public", "nothing", "players/bad!id/research"] {
        let answer = site.request("", path, None).send().await.unwrap();
        assert_eq!(cookie(&answer), None, "{path} is public");
    }
    for path in ["login", "logout", "logout-all", "request-verification", "verify-email", "request-reset", "reset-password"] {
        let answer = site.request("", &format!("auth/{path}"), Some(body.clone())).send().await.unwrap();
        assert_eq!(cookie(&answer), None, "{path} is public");
    }
    assert_eq!(site.count("users WHERE email='user@local.playbook'").await, 0);

    let visits = futures_util::future::join_all((0..3).map(|_| site.request("", "auth/me", None).send())).await;
    let tokens: Vec<_> = visits.iter().map(|a| cookie(a.as_ref().unwrap()).unwrap()).collect();
    assert_eq!(site.count("users WHERE email='user@local.playbook'").await, 1);
    let switched = site.request(&tokens[0], "auth/dev-switch", Some(json!({ "role": "ADMIN" }))).send().await.unwrap();
    let admin = cookie(&switched).unwrap();
    assert_eq!(site.who(&tokens[0]).await, "user@local.playbook", "the old cookie is replaced by a new visit");
    assert_eq!(site.call(&admin, "admin/overview", None).await.0, 200);
    assert_eq!(site.sign_in(known).await, Err(401), "the password chosen before is gone");
    assert_eq!(site.count("audit WHERE action='dev_role_switch' AND detail LIKE '%ADMIN%'").await, 1);
    let out = site.request(&admin, "auth/logout", Some(json!({}))).send().await.unwrap();
    assert!(out.headers()["set-cookie"].to_str().unwrap().contains("Max-Age=0"));
    assert_eq!(site.who(&admin).await, "user@local.playbook");
}

#[tokio::test]
async fn limits_count_sign_ins_apart_from_reading() {
    let site = Site::open().await;
    for _ in 0..35 {
        assert_eq!(site.call("a", "auth/mfa/status", None).await.0, 200);
    }
    for _ in 0..30 {
        assert_eq!(site.post("", "auth/logout", json!({})).await.0, 200);
    }
    let (status, answer) = site.post("", "auth/logout", json!({})).await;
    assert_eq!((status, &answer["code"]), (429, &json!("RATE_LIMITED")));
    for _ in 0..240 {
        assert_eq!(site.call("b", "auth/me", None).await.0, 200);
    }
    assert_eq!(site.call("b", "auth/me", None).await.0, 429);
    assert_eq!(site.call("a", "auth/me", None).await.0, 200, "each session has its own count");
}

#[tokio::test]
async fn a_full_server_refuses_new_work_but_stays_healthy() {
    let open = Arc::new(tokio::sync::Semaphore::new(0));
    let asked = Arc::new(AtomicBool::new(false));
    let gate = (Arc::clone(&open), Arc::clone(&asked));
    let slow: Fetcher = Arc::new(move |_, _| {
        let (open, asked) = gate.clone();
        Box::pin(async move {
            asked.store(true, Ordering::Relaxed);
            let _pass = open.acquire().await.unwrap();
            Err(FetchError::Failed("offline".into()))
        })
    });
    let site = Site::open_with(&[("MAX_IN_FLIGHT", "1")], slow).await;
    let waiting = tokio::spawn(site.request("a", "football", None).send());
    while !asked.load(Ordering::Relaxed) {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let shed = site.request("a", "leagues", None).send().await.unwrap();
    assert_eq!((shed.status().as_u16(), shed.headers()["retry-after"].to_str().unwrap()), (503, "1"));
    assert_eq!(site.call("", "health", None).await.0, 200);
    open.add_permits(100);
    assert_eq!(waiting.await.unwrap().unwrap().status(), 503, "the feed is down, not the server");
    assert_eq!(site.call("a", "leagues", None).await.0, 200, "the place is free again");

    // A long answer is compressed only for a browser that accepts it.
    for (accept, packed) in [("gzip", true), ("gzip;q=0", false)] {
        let answer = site.request("a", "leagues/l/workspace", None).header("Accept-Encoding", accept).send().await.unwrap();
        assert_eq!(answer.headers().get("content-encoding").is_some(), packed, "{accept}");
        assert_eq!(answer.bytes().await.unwrap().starts_with(&[0x1f, 0x8b]), packed);
    }

    // While stopping, the load balancer is told to look elsewhere.
    site.app.advance(ServerEvent::Stop);
    assert_eq!((site.call("", "ready", None).await.0, site.call("", "live", None).await.0), (503, 200));
}

#[tokio::test]
async fn a_broken_database_answers_without_details() {
    let site = Site::open().await;
    site.db.close().await;
    let (status, answer) = site.post("", "auth/login", json!({ "email": "private@example.test", "password": "private-password" })).await;
    assert!((500..=503).contains(&status), "{status}");
    assert_eq!(answer["requestId"].as_str().unwrap().len(), 32);
    let text = answer.to_string().to_lowercase();
    assert!(!["private", "select", "sql", "users"].iter().any(|word| text.contains(word)), "{text}");
    let (status, health) = site.call("", "health", None).await;
    assert_eq!((status, &health["ok"]), (503, &json!(false)));
}

#[tokio::test]
async fn an_endless_upload_is_refused_at_once() {
    let site = Site::open().await;
    let mut socket = TcpStream::connect(site.origin.trim_start_matches("http://")).await.unwrap();
    let head = format!(
        "POST /api/auth/register HTTP/1.1\r\nHost: x\r\nOrigin: {}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n",
        site.origin
    );
    socket.write_all(head.as_bytes()).await.unwrap();
    let chunk = format!("11170\r\n{}\r\n", "a".repeat(0x11170));
    socket.write_all(chunk.as_bytes()).await.unwrap();
    let mut answer = vec![0; 2000];
    let read = tokio::time::timeout(Duration::from_secs(2), socket.read(&mut answer)).await.expect("an early answer").unwrap();
    let answer = String::from_utf8_lossy(&answer[..read]).to_lowercase();
    assert!(answer.starts_with("http/1.1 413") && answer.contains("connection: close"), "{answer}");
}
