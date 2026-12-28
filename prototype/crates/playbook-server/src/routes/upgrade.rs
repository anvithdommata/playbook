//! WebSocket upgrades: `/ws` for live drafts and `/helper` for a person's own computer.

use std::net::SocketAddr;
use std::sync::Arc;

use axum::body::Body;
use axum::extract::{FromRequestParts, WebSocketUpgrade};
use axum::http::{header, HeaderMap, HeaderValue, Request, StatusCode};
use axum::response::Response;
use chrono::Utc;
use playbook_core::state_machines::WsGatewayState;
use reqwest::Url;

use super::{empty, App, Outcome};
use crate::rate_limit::RateLimitDecision;
use crate::security::{accepts_origin, parse_session_cookie, sha256_hex};

const MAX_CONNECTIONS: usize = 5000;
const MAX_PER_SESSION: usize = 5;
const MAX_MESSAGE: usize = 1024;

pub fn is_upgrade(headers: &HeaderMap) -> bool {
    headers.contains_key(header::UPGRADE)
        && headers
            .get_all(header::CONNECTION)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .any(|v| v.split(',').any(|part| part.trim().eq_ignore_ascii_case("upgrade")))
}

pub async fn handle(app: &Arc<App>, request: Request<Body>, peer: Option<SocketAddr>) -> Outcome {
    let target = request.uri().to_string();
    let url = Url::parse("http://localhost").ok().and_then(|base| base.join(&target).ok());
    let Some(url) = url else {
        return Outcome::Respond(reject(503));
    };
    if let Some(helper) = app.assistant.helper() {
        if url.path() == "/helper" {
            let headers = request.headers();
            let browser = headers.contains_key(header::ORIGIN) || headers.contains_key(header::COOKIE);
            if browser || target != "/helper" || !helper.is_ready() {
                return Outcome::Drop;
            }
            let now = Utc::now().timestamp_millis();
            let allowed =
                app.limiter.check("GET", "/api/auth/helper", headers, peer, None, now).await;
            if allowed != RateLimitDecision::Allowed {
                return Outcome::Drop;
            }
            let (mut parts, _) = request.into_parts();
            return Outcome::Respond(
                match WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
                    Ok(ws) => helper.accept(ws),
                    Err(rejection) => axum::response::IntoResponse::into_response(rejection),
                },
            );
        }
    }
    Outcome::Respond(match drafts(app, request, &url, peer).await {
        Ok(response) => response,
        Err(status) => reject(status),
    })
}

async fn drafts(
    app: &Arc<App>,
    request: Request<Body>,
    url: &Url,
    peer: Option<SocketAddr>,
) -> Result<Response, u16> {
    let headers = request.headers();
    let text = |name| headers.get(name).and_then(|v| v.to_str().ok());
    if url.path() != "/ws" || !accepts_origin(text(header::ORIGIN), &app.config) {
        return Err(403);
    }
    let ready = || app.hub.state() == WsGatewayState::Ready;
    if !ready() || app.hub.active_connections() >= MAX_CONNECTIONS {
        return Err(503);
    }
    let token = parse_session_cookie(text(header::COOKIE)).ok_or(401u16)?;
    let now = Utc::now().timestamp_millis();
    let decision =
        app.limiter.check(request.method().as_str(), "/ws", headers, peer, Some(&token), now).await;
    if decision != RateLimitDecision::Allowed {
        return Err(429);
    }
    let hash = sha256_hex(&token);
    let league = url
        .query_pairs()
        .find(|(key, _)| key == "league")
        .map(|(_, value)| value.into_owned())
        .filter(|league| !league.is_empty())
        .ok_or(403u16)?;
    app.hub
        .check_membership_revision(&app.db, &hash, &league)
        .await
        .map_err(|_| 503u16)?
        .ok_or(403u16)?;
    if app.hub.session_connections(&hash) >= MAX_PER_SESSION {
        return Err(429);
    }
    if !ready() {
        return Err(503);
    }
    let (mut parts, _) = request.into_parts();
    let ws = match WebSocketUpgrade::from_request_parts(&mut parts, &()).await {
        Ok(ws) => ws.max_message_size(MAX_MESSAGE).max_frame_size(MAX_MESSAGE),
        Err(rejection) => return Ok(axum::response::IntoResponse::into_response(rejection)),
    };
    let app = Arc::clone(app);
    Ok(ws.on_upgrade(move |socket| async move {
        app.hub
            .handle_ws_upgrade(socket, league, hash, app.db.clone(), Arc::clone(&app.metrics))
            .await;
    }))
}

fn reject(status: u16) -> Response {
    let mut response = empty(StatusCode::from_u16(status).unwrap_or(StatusCode::SERVICE_UNAVAILABLE));
    response.headers_mut().insert(header::CONNECTION, HeaderValue::from_static("close"));
    response.extensions_mut().insert(hyper::ext::ReasonPhrase::from_static(b"Rejected"));
    response
}
