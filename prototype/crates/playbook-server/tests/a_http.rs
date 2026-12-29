//! Requests over real connections: what a browser and a paired computer see. Every football
//! source is offline and the assistant is a fake paired computer.

use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use playbook_db::{Db, DbTarget, MigrationsMode};
use playbook_server::cache_feeds::{FetchError, Fetcher};
use playbook_server::routes::{App, Mailer};
use playbook_server::security::{sha256_hex, EmailMessage};
use playbook_server::{config::ServerConfig, create_app_with, server::serve};
use serde_json::{json, Value};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;
use tokio_tungstenite::{connect_async, tungstenite::Message, MaybeTlsStream, WebSocketStream};
use tokio_util::sync::{CancellationToken, DropGuard};

#[path = "a_http/accounts.rs"]
mod accounts;
#[path = "a_http/assistant.rs"]
mod assistant;
#[path = "a_http/leagues.rs"]
mod leagues;

type Computer = WebSocketStream<MaybeTlsStream<TcpStream>>;

struct Site {
    db: Db,
    origin: String,
    http: reqwest::Client,
    app: Arc<App>,
    mail: mpsc::UnboundedReceiver<EmailMessage>,
    _stop: DropGuard,
}

fn offline() -> Fetcher {
    Arc::new(|_, _| Box::pin(async { Err(FetchError::Failed("offline".into())) }))
}

impl Site {
    async fn open() -> Self {
        Self::open_with(&[], offline()).await
    }

    async fn open_with(settings: &[(&str, &str)], fetcher: Fetcher) -> Self {
        let db = Db::open(DbTarget::Memory, MigrationsMode::Auto).await.unwrap();
        for user in ["a", "b"] {
            add_person(&db, user, if user == "a" { "ADMIN" } else { "USER" }).await;
        }
        db.execute("INSERT INTO leagues(id,name,owner_id,code,settings) VALUES('l','League','a','CODE','{}')", &[]).await.unwrap();
        db.execute("INSERT INTO members(league_id,user_id,faab) VALUES('l','a',20),('l','b',20)", &[]).await.unwrap();
        Self::serve(db, settings, fetcher).await
    }

    /// A site on a database that is already filled.
    async fn serve(db: Db, settings: &[(&str, &str)], fetcher: Fetcher) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let folder = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&folder).unwrap();
        let archived = json!({ "season": 2025, "week": 1, "issuedAt": "2025-09-01T00:00:00Z", "players": [
            { "id": "allen", "name": "Josh Allen", "position": "QB", "team": "BUF", "playbook": 11.5, "sleeper": 12 },
        ] });
        std::fs::write(folder.join("projection-snapshot.json"), archived.to_string()).unwrap();
        let set = [
            ("ROLE", "web"),
            ("PUBLIC_ORIGIN", &origin),
            ("DATA_DIR", folder.to_str().unwrap()),
            ("ASSISTANT_HELPER", "true"),
            ("ASSISTANT_HELPER_PROVIDERS", "codex"),
            ("PLAYBOOK_LOCAL_CLI_PROVIDERS", "false"),
        ];
        let set = set.iter().chain(settings).map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let (outbox, mail) = mpsc::unbounded_channel();
        let config = ServerConfig::from_map(&set).unwrap();
        let app = create_app_with(config, db.clone(), Some(Mailer::Channel(outbox)), fetcher).await.unwrap();
        let stop = CancellationToken::new();
        tokio::spawn(serve(Arc::clone(&app), listener, None, stop.clone()));
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        Self { db, origin, http, app, mail, _stop: stop.drop_guard() }
    }

    fn request(&self, user: &str, path: &str, body: Option<Value>) -> reqwest::RequestBuilder {
        let url = format!("{}/api/{path}", self.origin);
        let request = match body {
            Some(body) => self.http.post(url).header("Origin", &self.origin).json(&body),
            None => self.http.get(url),
        };
        request.header("Cookie", format!("pb_session={user}"))
    }

    async fn call(&self, user: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        let answer = self.request(user, path, body).send().await.unwrap();
        (answer.status().as_u16(), answer.json().await.unwrap_or(Value::Null))
    }

    async fn post(&self, user: &str, path: &str, body: Value) -> (u16, Value) {
        self.call(user, path, Some(body)).await
    }

    async fn count(&self, from: &str) -> i64 {
        let row = self.db.query_one(&format!("SELECT count(*) n FROM {from}"), &[]).await.unwrap().unwrap();
        row.get_i64("n").unwrap()
    }

    /// Pairs a computer for user `a` and chooses its provider.
    async fn pair(&self) -> Computer {
        let (_, pairing) = self.post("a", "assistant/helper/code", json!({})).await;
        let (mut computer, _) = connect_async(self.origin.replace("http", "ws") + "/helper").await.unwrap();
        say(&mut computer, json!({ "code": pairing["code"] })).await;
        assert_eq!(hear(&mut computer).await["type"], "ready");
        let health = json!([{ "id": "codex", "installed": true, "usable": true, "version": "1.2.3" }]);
        say(&mut computer, json!({ "type": "health", "health": health })).await;
        for _ in 0..100 {
            let choice = json!({ "mode": "cli", "provider": "codex" });
            if self.post("a", "assistant/providers/select", choice).await.0 == 200 {
                return computer;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("the computer never became usable");
    }

    /// Asks a question in the background, as a browser tab would.
    fn ask(&self, body: Value) -> tokio::task::JoinHandle<(u16, Value)> {
        let request = self.request("a", "assistant", Some(body));
        tokio::spawn(async move {
            let answer = request.send().await.unwrap();
            (answer.status().as_u16(), answer.json().await.unwrap())
        })
    }
}

/// Adds a verified account whose session cookie is its ID.
async fn add_person(db: &Db, user: &str, role: &str) {
    db.execute("INSERT INTO users VALUES(?,?,'x',?,1,0)", &[user.into(), format!("{user}@example.test").into(), role.into()])
        .await
        .unwrap();
    let hash = sha256_hex(user);
    db.execute("INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,9000000000000)", &[hash.into(), user.into()])
        .await
        .unwrap();
}

async fn say(computer: &mut Computer, message: Value) {
    computer.send(Message::text(message.to_string())).await.unwrap();
}

async fn hear(computer: &mut Computer) -> Value {
    loop {
        let next = tokio::time::timeout(Duration::from_secs(5), computer.next()).await.expect("a message");
        if let Message::Text(text) = next.unwrap().unwrap() {
            return serde_json::from_str(&text).unwrap();
        }
    }
}

/// The evidence JSON inside a prompt.
fn evidence(run: &Value) -> Value {
    let prompt = run["user"].as_str().unwrap();
    serde_json::from_str(prompt.lines().find(|line| line.starts_with('{')).unwrap()).unwrap()
}

#[tokio::test]
async fn closing_the_tab_stops_the_command_and_frees_the_person() {
    let site = Site::open().await;
    let mut computer = site.pair().await;
    let question = json!({ "question": "How should I draft?", "task": "predraft" });

    let tab = site.ask(question.clone());
    let run = hear(&mut computer).await;
    assert_eq!(run["type"], "run");
    assert_eq!(site.post("a", "assistant", question.clone()).await.0, 429, "one question at a time");
    tab.abort();
    assert_eq!(hear(&mut computer).await, json!({ "type": "cancel", "id": run["id"] }));
    say(&mut computer, json!({ "type": "failed", "id": run["id"] })).await;
    for _ in 0..100 {
        if site.count("helper_requests").await == 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(site.count("helper_requests").await, 0);

    let tab = site.ask(question.clone());
    let run = hear(&mut computer).await;
    say(&mut computer, json!({ "type": "answer", "id": run["id"], "text": "Tiers." })).await;
    let (status, answer) = tab.await.unwrap();
    assert_eq!((status, &answer["answer"]), (200, &json!("Tiers.")));

    let tab = site.ask(question);
    hear(&mut computer).await;
    drop(computer);
    assert_eq!(tab.await.unwrap().0, 503, "the computer went away");
}

#[tokio::test]
async fn an_imported_forecast_reaches_the_assistant() {
    let site = Site::open().await;
    let points = json!({ "allen": { "points": 24.5, "injury": null }, "cook": { "points": 9.25 },
        "bigsby": { "points": 14.0 }, "gibbs": { "points": null } });
    site.db
        .execute("INSERT INTO forecasts VALUES('f',2026,2,1788220800000,'{}',?,1)", &[points.to_string().into()])
        .await
        .unwrap();
    for sql in [
        "INSERT INTO ownership VALUES('l','cook','a'),('l','bigsby','a')",
        "INSERT INTO seasons(league,year,weeks,teams) VALUES('l',2026,14,'[]')",
        "INSERT INTO lineups VALUES('l','a',2,'cook','RB1')",
    ] {
        site.db.execute(sql, &[]).await.unwrap();
    }
    let mut computer = site.pair().await;
    let tab = site.ask(json!({ "question": "Who should I start?", "task": "roster", "leagueId": "l", "week": 2 }));
    let run = hear(&mut computer).await;
    say(&mut computer, json!({ "type": "answer", "id": run["id"], "text": "Tank Bigsby." })).await;
    let (status, answer) = tab.await.unwrap();
    assert_eq!(status, 200, "{answer}");
    let shown = evidence(&run);
    let names: Vec<&str> = shown["players"].as_array().unwrap().iter().filter_map(|p| p["name"].as_str()).collect();
    assert_eq!(names, ["Josh Allen", "Tank Bigsby", "James Cook"], "players without points are left out");
    assert_eq!((&shown["status"], &shown["week"], &shown["issuedAt"]), (&json!("model forecast"), &json!(2), &json!("2026-09-01T00:00:00.000Z")));
    assert_eq!(shown["league"]["emptySlots"], json!(["QB", "RB2", "WR1", "WR2", "TE", "FLEX"]));
    assert_eq!(shown["league"]["scoring"]["weights"]["passYards"], 0.04);
    assert_eq!(answer["decision"]["reasons"][0].as_str().unwrap().split('.').next(), Some("Tank Bigsby for James Cook: +4"));
    assert_eq!(answer["decision"]["source"]["matchingLeagueWeek"], true);
    assert_eq!(answer["chart"]["title"], "Your starters · saved projection");

    // Another week has no matching forecast, and the archived example still answers Sleeper questions.
    let tab = site.ask(json!({ "question": "Who should I start?", "task": "roster", "leagueId": "l", "week": 3 }));
    let run = hear(&mut computer).await;
    say(&mut computer, json!({ "type": "answer", "id": run["id"], "text": "No forecast." })).await;
    assert_eq!(tab.await.unwrap().1["decision"]["reasons"][0], "Forecast season/week does not match this league week.");
    let tab = site.ask(json!({ "question": "Show projections", "task": "projections", "source": "sleeper" }));
    let run = hear(&mut computer).await;
    say(&mut computer, json!({ "type": "answer", "id": run["id"], "text": "12." })).await;
    assert_eq!(tab.await.unwrap().1["source"]["season"], 2025);
    let shown = evidence(&run);
    assert_eq!(shown["toolResults"][0]["result"]["players"][0]["points"], 12.0);

    for ids in [json!(["allen"]), json!(["allen", "allen"])] {
        let (status, answer) = site.post("a", "assistant", json!({ "question": "Who?", "task": "compare", "playerIds": ids })).await;
        assert_eq!((status, &answer["error"]), (400, &json!("Choose two distinct covered players")));
    }
}

#[tokio::test]
async fn access_is_checked_before_fields() {
    let site = Site::open().await;
    for action in ["roster-format", "reserve-authorize", "week-lock", "roster-adjust", "waiver-deadline", "season-create", "report-resolve", "stat-import"] {
        assert_eq!(site.post("b", &format!("leagues/l/{action}"), json!({})).await.0, 403, "{action}");
    }
    assert_eq!(site.post("b", "leagues/l/draft-control", json!({})).await.1["error"], "Draft not started");
    assert_eq!(site.post("a", "leagues/l/week-lock", json!({})).await.0, 400, "a manager hears about the fields");
    site.db.execute("INSERT INTO seasons(league,year,weeks,teams) VALUES('l',2026,14,'[]')", &[]).await.unwrap();
    let import = |week: i64| json!({ "week": week, "rows": [] });
    let said = |answer: (u16, Value)| (answer.0, answer.1["error"].as_str().unwrap_or_default().to_string());
    assert_eq!(said(site.post("a", "leagues/l/stat-import", import(1)).await), (409, "No matchups scheduled for this week".into()));
    assert_eq!(said(site.post("a", "leagues/l/season-create", json!({})).await), (409, "Season already exists".into()));
    site.db.execute("UPDATE seasons SET archived=1", &[]).await.unwrap();
    for action in ["claims", "lineup", "trades", "week-lock", "roster-format", "reserve-authorize"] {
        let (status, answer) = site.post("b", &format!("leagues/l/{action}"), json!({})).await;
        assert_eq!((status, &answer["code"]), (409, &json!("CONFLICT_LOCKED")), "{action}");
    }
}

#[tokio::test]
async fn answers_keep_their_shape() {
    let site = Site::open().await;
    let (status, answer) = site.call("a", "football", None).await;
    assert_eq!((status, &answer["error"]), (503, &json!("Football sources unavailable. Retry later.")));
    let (status, answer) = site.call("a", "leagues/l/workspace?week=19", None).await;
    assert_eq!((status, &answer["error"]), (400, &json!("Week must be 1–18")));

    assert_eq!(site.post("a", "admin/model-config", json!({ "version": 5, "notes": "" })).await.0, 201);
    let row = site.db.query_one("SELECT detail FROM audit WHERE action='model.config.draft'", &[]).await.unwrap().unwrap();
    assert_eq!(row.get_str("detail").unwrap(), r#"{"version":5}"#);

    site.db.execute("INSERT INTO seasons(league,year,weeks,teams,archived) VALUES('l',2026,1,'[\"a\",\"b\"]',1)", &[]).await.unwrap();
    site.db.execute("INSERT INTO matchups(league,week,home,away,stage) VALUES('l',1,'a','b','REGULAR')", &[]).await.unwrap();
    site.db.execute("INSERT INTO leagues(id,name,owner_id,code,settings) VALUES('n','Next','a','NEXT','{}')", &[]).await.unwrap();
    site.db.execute("INSERT INTO season_rollovers(previous,next) VALUES('l','n')", &[]).await.unwrap();
    for path in ["season", "season-export"] {
        let (status, season) = site.call("a", &format!("leagues/l/{path}"), None).await;
        assert_eq!((status, &season["phase"]), (200, &json!("ARCHIVED")), "{path}");
        assert_eq!(season["limits"], json!({ "maxTeams": 12, "rosterSize": 16 }), "{path}");
        assert_eq!(season["schedule"][0]["league"], "l", "{path}");
    }
}
