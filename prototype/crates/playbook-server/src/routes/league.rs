//! `/api/leagues/<league>/<action>`.

use axum::http::Method;
use serde_json::Value;

use super::reply::Reply;
use super::{endpoint_not_found, Ctx, User};
use crate::js;
use crate::league_service::ApiErr;

pub(super) fn allowed_methods(action: &str) -> Option<&'static str> {
    match action {
        "draft-state" | "season" | "season-export" | "reports" | "workspace" => Some("GET"),
        "claims" | "waiver-deadline" | "player-comments" | "messages" => Some("GET, POST"),
        "draft-start" | "draft-pick" | "draft-control" | "draft-queue" | "season-create" | "stat-import"
        | "stat-activate" | "playoffs" | "playoff-advance" | "season-archive" | "season-rollover"
        | "roster-adjust" | "resolve" | "message-report" | "report-resolve" | "block-member" | "lineup"
        | "week-lock" | "drop" | "message-delete" | "trades" | "trade-action" | "claim-cancel"
        | "claim-edit" | "roster-format" | "reserve-authorize" => Some("POST"),
        _ => None,
    }
}

pub(super) async fn handle(ctx: &mut Ctx, user: &User, league: &str, action: &str) -> Result<Reply, ApiErr> {
    // Outsiders learn nothing about a league, so membership comes before every other check.
    let member = ctx
        .app
        .db
        .query_one(
            "SELECT 1 AS found FROM members WHERE league_id=? AND user_id=?",
            &[league.into(), user.id.as_str().into()],
        )
        .await?;
    if member.is_none() {
        return Err(ApiErr::not_found("League not found"));
    }
    if ctx.method == Method::GET {
        return read(ctx, &user.id, league, action).await;
    }
    let body = ctx.json_body().await?;
    write(ctx, &user.id, league, action, &body).await
}

async fn read(ctx: &Ctx, user: &str, league: &str, action: &str) -> Result<Reply, ApiErr> {
    let service = &ctx.app.service;
    let mut value = match action {
        "draft-state" => service.draft_state(league, user).await?,
        "season" => service.season_view(league, user).await?,
        "season-export" => service.season_export(league, user).await?,
        "reports" => service.list_reports(league, user).await?,
        "claims" => service.list_claims(league, user).await?,
        "waiver-deadline" => service.get_waiver_deadline(league, user).await?,
        "workspace" => {
            let week = number_or(ctx.query("week"), 1.0);
            let week = js::integer(week, 1, 18).ok_or_else(|| ApiErr::bad_request("Week must be 1–18"))?;
            service.workspace_view(league, user, week).await?
        }
        "messages" => {
            const LAST: i64 = 9_007_199_254_740_991;
            let before = number_or(ctx.query("before"), LAST as f64);
            let before = js::integer(before, 1, LAST).ok_or_else(|| ApiErr::bad_request("Invalid message cursor"))?;
            service.list_messages(league, user, Some(before)).await?
        }
        "player-comments" => {
            let player = ctx.query("player").unwrap_or_default();
            if !ctx.app.catalog.has(&player) {
                return Err(ApiErr::bad_request("Choose a supported player"));
            }
            service.list_player_comments(league, user, &player).await?
        }
        _ => return Err(endpoint_not_found()),
    };
    // The league service carries the full rules. The browser exposes only two limits here,
    // keeping rosterLimit and reserveCountsTowardRosterLimit on the format itself.
    if matches!(action,"season"|"season-export"|"workspace") {
        if let Some(limits) = value.get_mut("limits").and_then(Value::as_object_mut) {
            limits.retain(|k,_| matches!(k.as_str(),"maxTeams"|"rosterSize"));
        }
    }
    if matches!(action,"season"|"season-export") {
        if let Some(games) = value.get_mut("schedule").and_then(Value::as_array_mut) {
            for game in games { game["league"] = Value::from(league); }
        }
    }
    if action == "workspace" {
        value["catalog"] = Value::Object(ctx.app.catalog.all().into_iter()
            .map(|p|(p.id,Value::String(p.position))).collect());
    }
    Ok(Reply::Json(200, value))
}

/// `Number(value || fallback)`.
fn number_or(value: Option<String>, fallback: f64) -> f64 {
    match value.as_deref() {
        None | Some("") => fallback,
        Some(text) => js::number_str(text),
    }
}

async fn write(ctx: &Ctx, user: &str, league: &str, action: &str, body: &Value) -> Result<Reply, ApiErr> {
    let service = &ctx.app.service;
    let work = async {
        Ok(match action {
            "roster-format" => service.set_roster_format(league, user, body).await?,
            "reserve-authorize" => service.authorize_reserve(league, user, body).await?,
            "draft-start" => service.draft_start(league, user, body).await?,
            "draft-pick" => service.draft_pick(league, user, body).await?,
            "draft-control" => service.draft_control(league, user, body).await?,
            "draft-queue" => service.draft_queue(league, user, body).await?,
            "season-create" => service.season_create(league, user, body).await?,
            "stat-import" => service.stat_import(league, user, body).await?,
            "stat-activate" => service.stat_activate(league, user, body).await?,
            "playoffs" => service.seed_playoffs(league, user, body).await?,
            "playoff-advance" => service.advance_playoffs(league, user).await?,
            "season-archive" => service.season_archive(league, user).await?,
            "season-rollover" => service.season_rollover(league, user, body).await?,
            "roster-adjust" => service.roster_adjust(league, user, body).await?,
            "resolve" => service.settle_waivers_as_manager(league, user).await?,
            "waiver-deadline" => service.set_waiver_deadline(league, user, body).await?,
            "claims" => service.submit_claim(league, user, body).await?,
            "claim-edit" => service.edit_claim(league, user, body).await?,
            "claim-cancel" => service.cancel_claim(league, user, body).await?,
            "lineup" => service.save_lineup(league, user, body).await?,
            "week-lock" => service.set_week_lock(league, user, body).await?,
            "drop" => service.drop_player(league, user, body).await?,
            "trades" => service.propose_trade(league, user, body).await?,
            "trade-action" => service.act_on_trade(league, user, body).await?,
            "messages" => service.post_message(league, user, body).await?,
            "message-delete" => service.delete_message(league, user, body).await?,
            "message-report" => service.report_message(league, user, body).await?,
            "report-resolve" => service.resolve_report(league, user, body).await?,
            "block-member" => service.block_member(league, user, body).await?,
            "player-comments" => service.post_player_comment(league, user, body).await?,
            _ => return Err(endpoint_not_found()),
        })
    };
    let value = match work.await {
        Err(error) if error.status == 400 => {
            service.check_access(league, user, action).await?;
            return Err(error);
        }
        done => done?,
    };
    let status = if matches!(action, "claims" | "player-comments") { 201 } else { 200 };
    // A person changed the job's inputs, so an earlier failure no longer counts against it.
    if let Some(worker) = &ctx.app.worker {
        match action {
            "draft-start" | "draft-pick" | "draft-control" => worker.clear_backoff("autopick", league),
            "resolve" | "waiver-deadline" => worker.clear_backoff("waiver", league),
            _ => {}
        }
    }
    Ok(Reply::Json(status, value))
}

