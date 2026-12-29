//! `/api/admin/*`. The caller has already been checked for the ADMIN role.

use std::sync::LazyLock;

use chrono::{SecondsFormat, Utc};
use playbook_db::Db;
use regex::Regex;
use serde_json::{json, Value};

use super::account::{slate, SlateKind};
use super::reply::Reply;
use super::{Ctx, User};
use crate::cache_feeds::{self, build_prediction_inputs, read_live_status, read_prediction_catalog};
use crate::js;
use crate::league_service::{ApiErr, LeagueService};

pub(super) async fn handle(ctx: &mut Ctx, key: &str, user: &User) -> Result<Option<Reply>, ApiErr> {
    let reply = match key {
        "GET /api/admin/live-status" => live_status(ctx).await,
        "GET /api/admin/model-readiness" => model_readiness(ctx)?,
        "GET /api/admin/prediction-inputs" => prediction_inputs(ctx).await?,
        "GET /api/admin/overview" => overview(&ctx.app.db).await?,
        "POST /api/admin/catalog" => {
            let body = ctx.json_body().await?;
            Reply::Json(201, ctx.app.service.import_catalog(&user.id, &body).await?)
        }
        "POST /api/admin/model-config" => save_model_config(ctx, user).await?,
        "POST /api/admin/simulate" => simulate(ctx, user).await?,
        _ => return Ok(None),
    };
    Ok(Some(reply))
}

async fn live_status(ctx: &Ctx) -> Reply {
    Reply::Json(200, read_live_status(&ctx.app.config.data_dir, ctx.now).await)
}

fn model_readiness(ctx: &Ctx) -> Result<Reply, ApiErr> {
    if ctx.url.query().is_some_and(|q| !q.is_empty()) {
        return Err(ApiErr::bad_request(
            "This diagnostic uses a fixed server-owned snapshot; query parameters are not supported",
        ));
    }
    let (status, body) = cache_feeds::model_readiness(ctx.app.config.model_artifact_dir.as_deref());
    Ok(Reply::Json(status, body))
}

async fn prediction_inputs(ctx: &Ctx) -> Result<Reply, ApiErr> {
    let slate = slate(ctx, SlateKind::Prediction).await?;
    let as_of = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    let catalog = read_prediction_catalog(&ctx.app.db).await?;
    let inputs =
        build_prediction_inputs(&catalog, slate.feed.as_ref(), slate.season, slate.week, &as_of, &as_of)
            .map_err(ApiErr::internal)?;
    Ok(Reply::Json(200, inputs))
}

async fn overview(db: &Db) -> Result<Reply, ApiErr> {
    let count = |sql: &'static str| async move {
        let row = db.query_one(sql, &[]).await?;
        Ok::<i64, ApiErr>(row.and_then(|row| row.get_opt_i64("n")).unwrap_or(0))
    };
    let list = |sql: &'static str, columns: [&'static str; 3]| async move {
        let rows = db.query_all(sql, &[]).await?;
        let pick = |row: &playbook_db::DbRow| {
            let field = |name: &str| (name.to_string(), row.get(name).cloned().unwrap_or(Value::Null));
            Value::Object(columns.iter().map(|name| field(name)).collect())
        };
        Ok::<Vec<Value>, ApiErr>(rows.iter().map(pick).collect())
    };
    Ok(Reply::Json(
        200,
        json!({
            "users": count("SELECT count(*) AS n FROM users").await?,
            "leagues": count("SELECT count(*) AS n FROM leagues").await?,
            "audit": list(
                "SELECT action, detail, created FROM audit ORDER BY id DESC LIMIT 30",
                ["action", "detail", "created"],
            ).await?,
            "configs": list(
                "SELECT version, config, created FROM model_configs ORDER BY id DESC LIMIT 10",
                ["version", "config", "created"],
            ).await?,
        }),
    ))
}

async fn save_model_config(ctx: &mut Ctx, user: &User) -> Result<Reply, ApiErr> {
    static VERSION: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[A-Za-z0-9._-]{1,60}$").expect("valid pattern"));
    let payload = ctx.json_body().await?;
    let version = js::string_or_empty(payload.get("version"));
    let notes = payload.get("notes").and_then(Value::as_str).filter(|notes| js::length(notes) <= 2000);
    let (true, Some(notes)) = (VERSION.is_match(&version), notes) else {
        return Err(ApiErr::bad_request("Provide a version and notes"));
    };
    let config = json!({ "notes": notes, "status": "DRAFT_NOT_TRAINED" }).to_string();
    let now = ctx.now;
    ctx.app
        .service
        .run_tx(None, |tx| {
            let (actor, version, config) = (user.id.clone(), version.clone(), config.clone());
            let detail = json!({ "version": payload["version"] });
            async move {
                let saved = tx
                    .query_one(
                        "SELECT 1 AS found FROM model_configs WHERE version=?",
                        &[version.as_str().into()],
                    )
                    .await?;
                if saved.is_some() {
                    return Err(ApiErr::conflict("Version already exists"));
                }
                tx.execute(
                    "INSERT INTO model_configs(actor,version,config,created) VALUES(?,?,?,?)",
                    &[actor.as_str().into(), version.as_str().into(), config.into(), now.into()],
                )
                .await?;
                LeagueService::audit_tx(&tx, &actor, "model.config.draft", &detail, None).await?;
                Ok(())
            }
        })
        .await?;
    Ok(Reply::Json(201, json!({ "status": "DRAFT_NOT_TRAINED" })))
}

async fn simulate(ctx: &mut Ctx, user: &User) -> Result<Reply, ApiErr> {
    let payload = ctx.json_body().await?;
    let teams = match payload.get("teams") {
        None | Some(Value::Null) => 12.0,
        Some(value) => js::number(value),
    };
    let teams = js::integer(teams, 2, 12).ok_or_else(|| ApiErr::bad_request("Use 2–12 teams"))?;
    Ok(Reply::Json(201, ctx.app.service.create_sandbox_league(&user.id, Some(teams)).await?))
}
