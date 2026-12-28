//! Signed-in routes that are not about one league, and the public football data.

use std::collections::HashMap;

use chrono::{Datelike, Utc};
use serde_json::{json, Value};

use super::reply::{Compress, Reply};
use super::{endpoint_not_found, Ctx, User};
use crate::cache_feeds::{read_prediction_catalog, CatalogPlayerRow, FeedError};
use crate::js;
use crate::league_service::ApiErr;

/// Public identities are limited to the two teams used by the sample workspace.
const SAMPLE_TEAMS: [&str; 2] = ["CAR", "GB"];
const PREVIEW_ACCOUNTS: [&str; 2] = ["user@local.playbook", "admin@local.playbook"];

pub(super) async fn handle(ctx: &mut Ctx, key: &str, user: &User) -> Result<Reply, ApiErr> {
    let service = std::sync::Arc::clone(&ctx.app.service);
    let value = match key {
        "GET /api/football" => ctx.app.feeds.get_football_feed().await.map_err(feed_failed)?,
        "GET /api/projections" => projections(ctx).await?,
        "GET /api/forecast" => return forecast(ctx).await,
        "GET /api/catalog" => service.get_catalog().await?,
        "GET /api/leagues" => service.list_leagues(&user.id).await?,
        "POST /api/leagues" => return create_league(ctx, user).await,
        "POST /api/leagues/join" => {
            let body = ctx.json_body().await?;
            service.join_league(&user.id, &js::string_or_empty(body.get("code"))).await?
        }
        "GET /api/sheets" => service.list_sheets(&user.id).await?,
        "POST /api/sheets" => save_sheet(ctx, user).await?,
        "GET /api/watchlist" => service.get_watchlist(&user.id).await?,
        "POST /api/watchlist" => {
            let body = ctx.json_body().await?;
            service.set_watchlist(&user.id, &body).await?
        }
        "GET /api/notifications" => service.get_notifications(&user.id).await?,
        "POST /api/notifications" => {
            let body = ctx.json_body().await?;
            service.update_notifications(&user.id, &body).await?
        }
        "GET /api/board-notes" => service.get_board_notes(&user.id).await?,
        "POST /api/board-notes" => {
            let body = ctx.json_body().await?;
            service.save_board_note(&user.id, &body).await?
        }
        key if key.contains(" /api/assistant") => assistant(ctx, key, user).await?,
        _ => return Err(endpoint_not_found()),
    };
    Ok(Reply::Json(200, value))
}

async fn assistant(ctx: &mut Ctx, key: &str, user: &User) -> Result<Value, ApiErr> {
    let app = std::sync::Arc::clone(&ctx.app);
    let owner = user.for_assistant();
    match key {
        "GET /api/assistant/status" => Ok(app.assistant.status(&owner).await?),
        "GET /api/assistant/providers" => Ok(app.assistant.providers(&owner).await?),
        "POST /api/assistant/providers/select" => {
            let body = ctx.json_body().await?;
            let result = app.assistant.select_provider(&owner, &body).await?;
            app.service
                .audit_db(&user.id, "assistant.provider.select", &result["active"], None)
                .await?;
            Ok(result)
        }
        "POST /api/assistant/providers/refresh" => {
            ctx.json_body().await?;
            Ok(app.assistant.refresh_providers(&owner).await?)
        }
        "POST /api/assistant/helper/code" | "POST /api/assistant/helper/remove" => {
            let helper = app.assistant.helper().ok_or_else(|| ApiErr::not_found("Helper disabled."))?;
            if PREVIEW_ACCOUNTS.contains(&user.email.as_str()) {
                return Err(ApiErr::forbidden("Use your personal account."));
            }
            let body = ctx.json_body().await?;
            if key.ends_with("/code") {
                return Ok(helper.issue_pairing_code(&user.id).await?);
            }
            let device = body
                .get("id")
                .and_then(Value::as_str)
                .ok_or_else(|| ApiErr::bad_request("Select a computer."))?;
            helper.remove_device(&user.id, device).await?;
            Ok(app.assistant.providers(&owner).await?)
        }
        "POST /api/assistant" => {
            let body = ctx.json_body().await?;
            Ok(app.assistant.answer(&owner, &body, &ctx.disconnected).await?)
        }
        _ => Err(endpoint_not_found()),
    }
}

/// A feed that cannot be read is an unexpected failure on these routes, as it was before.
fn feed_failed(error: FeedError) -> ApiErr {
    ApiErr::internal(error.to_string())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum SlateKind {
    Viewing,
    Prediction,
}

pub(super) struct Slate {
    pub season: i64,
    pub week: i64,
    pub feed: Option<Value>,
}

/// The season and week asked for. What is missing comes from the live football feed.
pub(super) async fn slate(ctx: &Ctx, kind: SlateKind) -> Result<Slate, ApiErr> {
    let (last_season, message) = match kind {
        SlateKind::Viewing => (i64::from(Utc::now().year()), "Choose a valid regular-season year and week"),
        SlateKind::Prediction => (2100, "Choose a regular-season year and week"),
    };
    let asked = |name: &str, first: i64, last: i64| match ctx.query(name) {
        None => Ok(None),
        Some(text) => js::integer(js::number_str(&text), first, last)
            .map(Some)
            .ok_or_else(|| ApiErr::bad_request(message)),
    };
    let season = asked("season", 2000, last_season)?;
    let week = asked("week", 1, 18)?;
    if let (SlateKind::Viewing, Some(season), Some(week)) = (kind, season, week) {
        return Ok(Slate { season, week, feed: None });
    }
    let feed = ctx.app.feeds.get_football_feed().await.ok();
    let from_feed = |name: &str, first: i64, last: i64| {
        feed.as_ref()
            .and_then(|feed| feed.get(name))
            .and_then(|value| js::integer(js::number(value), first, last))
            .ok_or_else(|| ApiErr::unavailable("Football feed is unavailable"))
    };
    let season = season.map_or_else(|| from_feed("season", 2000, last_season), Ok)?;
    let week = week.map_or_else(|| from_feed("week", 1, 18), Ok)?;
    Ok(Slate { season, week, feed })
}

pub(super) async fn player_research(ctx: &Ctx, player: &str) -> Result<Reply, ApiErr> {
    if ctx.url.query_pairs().any(|(key, _)| key != "season" && key != "week") {
        return Err(ApiErr::bad_request("Only season and week are supported"));
    }
    let slate = slate(ctx, SlateKind::Viewing).await?;
    let text = |value: &Value| value.as_str().map(str::to_string);
    let catalog: Vec<CatalogPlayerRow> = read_prediction_catalog(&ctx.app.db)
        .await?
        .iter()
        .map(|p| CatalogPlayerRow {
            id: js::string_or_empty(p.get("id")),
            name: js::string_or_empty(p.get("name")),
            position: js::string_or_empty(p.get("position")),
            team: js::string_or_empty(p.get("team")),
            sleeper: text(&p["sleeperId"]),
            espn: text(&p["espnId"]),
        })
        .collect();
    let research = ctx
        .app
        .feeds
        .get_player_research(player, slate.season as i32, slate.week as i32, &catalog)
        .await?;
    Ok(Reply::Json(200, research))
}

pub(super) async fn trending(ctx: &Ctx) -> Result<Reply, ApiErr> {
    let mut trends = ctx
        .app
        .feeds
        .get_trending()
        .await
        .map_err(|_| ApiErr::unavailable("Sleeper trending data is unavailable right now."))?;
    let players = read_prediction_catalog(&ctx.app.db).await?;
    // Set only when the Sleeper ID matches a Playbook player, so the page can open that card.
    let by_sleeper: HashMap<&str, &str> = players
        .iter()
        .filter_map(|p| Some((p["sleeperId"].as_str().filter(|id| !id.is_empty())?, p["id"].as_str()?)))
        .collect();
    for list in ["adds", "drops"] {
        for row in trends[list].as_array_mut().into_iter().flatten() {
            let id = js::string(&row["id"]);
            row["playbookId"] = json!(by_sleeper.get(id.as_str()));
        }
    }
    if let Some(fields) = trends.as_object_mut() {
        fields.remove("time");
    }
    Ok(Reply::Json(200, trends))
}

pub(super) async fn public_football(ctx: &Ctx) -> Result<Reply, ApiErr> {
    let mut feed = ctx.app.feeds.get_football_feed().await.map_err(feed_failed)?;
    let identities: Vec<Value> = read_prediction_catalog(&ctx.app.db)
        .await?
        .iter()
        .filter(|p| p["team"].as_str().is_some_and(|team| SAMPLE_TEAMS.contains(&team)))
        .map(|p| json!({ "id": p["id"], "sleeperId": p["sleeperId"], "position": p["position"], "team": p["team"] }))
        .collect();
    feed["identities"] = json!(identities);
    Ok(Reply::Json(200, feed))
}

async fn projections(ctx: &Ctx) -> Result<Value, ApiErr> {
    let missing = || ApiErr::unavailable("Projection snapshot not connected");
    let file = ctx.app.config.data_dir.join("projection-snapshot.json");
    let text = tokio::fs::read_to_string(file).await.map_err(|_| missing())?;
    serde_json::from_str(&text).map_err(|_| missing())
}

async fn forecast(ctx: &Ctx) -> Result<Reply, ApiErr> {
    let slate = slate(ctx, SlateKind::Viewing).await?;
    Ok(match ctx.app.service.get_forecast(Some(slate.season), Some(slate.week)).await? {
        None => Reply::Json(200, Value::Null),
        Some(found) => Reply::Raw {
            status: 200,
            text: found.to_string(),
            compress: Compress::Always,
            immutable: false,
        },
    })
}

async fn create_league(ctx: &mut Ctx, user: &User) -> Result<Reply, ApiErr> {
    let payload = ctx.json_body().await?;
    let name = js::string_or_empty(payload.get("name")).trim().to_string();
    if !(3..=80).contains(&js::length(&name)) {
        return Err(ApiErr::bad_request("League name must have 3–80 characters"));
    }
    let faab = match payload.get("faab") {
        None | Some(Value::Null) => 100.0,
        Some(value) => js::number(value),
    };
    let faab =
        js::integer(faab, 0, 10_000).ok_or_else(|| ApiErr::bad_request("FAAB budget must be 0–10000"))?;
    Ok(Reply::Json(201, ctx.app.service.create_league(&user.id, &name, Some(faab)).await?))
}

async fn save_sheet(ctx: &mut Ctx, user: &User) -> Result<Value, ApiErr> {
    let payload = ctx.json_body().await?;
    let invalid = || ApiErr::bad_request("Invalid cheat sheet");
    let name = payload
        .get("name")
        .and_then(Value::as_str)
        .filter(|name| (1..=60).contains(&js::length(name)))
        .ok_or_else(invalid)?;
    let players = payload
        .get("players")
        .and_then(Value::as_array)
        .filter(|players| players.len() <= 1000)
        .ok_or_else(invalid)?
        .iter()
        .map(|player| player.as_str().filter(|p| js::length(p) <= 60).map(str::to_string))
        .collect::<Option<Vec<String>>>()
        .ok_or_else(invalid)?;
    ctx.app.service.save_sheet(&user.id, name, players).await
}
