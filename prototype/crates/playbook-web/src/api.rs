//! JSON client for `/api`, plus the shared document helpers. Errors carry the
//! server's machine-readable code, or one derived from the HTTP status.

use std::cell::Cell;
use std::fmt;

use serde_json::{json, Value};
use wasm_bindgen::JsCast;
use wasm_bindgen::JsValue;
use wasm_bindgen_futures::JsFuture;
use web_sys::{
    CustomEvent, CustomEventInit, Document, Element, Headers, HtmlElement, Request,
    RequestCredentials, RequestInit, Response, Window,
};

use crate::state::UserInfo;

// ---------------------------------------------------------------------------
// Error type
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiError {
    pub status: u16,
    pub body: Value,
    pub code: String,
    pub message: String,
    pub request_id: Option<String>,
}

impl ApiError {
    pub fn new(status: u16, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            status,
            code: code.into(),
            message: message.into(),
            request_id: None,
            body:Value::Null,
        }
    }

    pub fn is_conflict(&self) -> bool {
        self.code.starts_with("CONFLICT")
    }

    pub fn is_auth_required(&self) -> bool {
        self.code == "AUTH_REQUIRED" || self.status == 401
    }
}

impl fmt::Display for ApiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ApiError {}

pub fn status_to_code(status: u16) -> &'static str {
    match status {
        400 => "VALIDATION",
        401 => "AUTH_REQUIRED",
        403 => "FORBIDDEN",
        404 => "NOT_FOUND",
        409 => "CONFLICT",
        429 => "RATE_LIMITED",
        502 | 503 => "UNAVAILABLE",
        _ => "",
    }
}

// ---------------------------------------------------------------------------
// Auth response payload
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuthMeResponse {
    pub user: Option<UserInfo>,
    pub email_delivery: bool,
    pub dev_preview_auth: bool,
}

impl AuthMeResponse {
    pub fn from_value(value: &Value) -> Self {
        let user = value
            .get("user")
            .and_then(|u| {
                if u.is_null() {
                    None
                } else {
                    serde_json::from_value::<UserInfo>(u.clone()).ok()
                }
            });
        let email_delivery = value
            .get("emailDelivery")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let dev_preview_auth = value
            .get("devPreviewAuth")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        Self {
            user,
            email_delivery,
            dev_preview_auth,
        }
    }
}

// ---------------------------------------------------------------------------
// Core fetch wrapper
// ---------------------------------------------------------------------------

fn normalize_api_path(path: &str) -> String {
    if path.starts_with("http://") || path.starts_with("https://") || path.starts_with("/api") {
        path.to_string()
    } else if path.starts_with('/') {
        format!("/api{path}")
    } else {
        format!("/api/{path}")
    }
}

async fn api_request(
    path: &str,
    body: Option<&Value>,
    signal: Option<&web_sys::AbortSignal>,
) -> Result<Value, ApiError> {
    let win = window().ok_or_else(|| ApiError::new(0, "", "No browser window"))?;
    let url = normalize_api_path(path);

    let init = RequestInit::new();
    init.set_method(if body.is_some() { "POST" } else { "GET" });
    init.set_credentials(RequestCredentials::SameOrigin);
    init.set_signal(signal);
    if let Some(payload) = body {
        let headers = Headers::new().map_err(|e| ApiError::new(0, "", js_err_string(&e)))?;
        let _ = headers.set("Content-Type", "application/json");
        init.set_headers(&headers);
        init.set_body(&JsValue::from_str(&payload.to_string()));
    }

    let request = Request::new_with_str_and_init(&url, &init)
        .map_err(|e| ApiError::new(0, "", js_err_string(&e)))?;

    let resp_val = JsFuture::from(win.fetch_with_request(&request))
        .await
        .map_err(|e| ApiError::new(0, "", js_err_string(&e)))?;

    let resp: Response = resp_val
        .dyn_into()
        .map_err(|_| ApiError::new(0, "", "Unexpected fetch response type"))?;

    let status = resp.status();
    let header_req_id = resp
        .headers()
        .get("x-request-id")
        .ok()
        .flatten()
        .filter(|s| !s.is_empty());

    let text = match resp.text() {
        Ok(promise) => JsFuture::from(promise)
            .await
            .ok()
            .and_then(|v| v.as_string())
            .unwrap_or_default(),
        Err(_) => String::new(),
    };

    let parsed: Value = if text.trim().is_empty() {
        Value::Object(Default::default())
    } else {
        serde_json::from_str(&text).unwrap_or_else(|_| Value::Object(Default::default()))
    };

    if !resp.ok() {
        let message = parsed
            .get("error")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("Request failed")
            .to_string();
        let code = parsed
            .get("code")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| status_to_code(status))
            .to_string();
        let request_id = parsed
            .get("requestId")
            .or_else(|| parsed.get("request_id"))
            .and_then(Value::as_str)
            .map(ToString::to_string)
            .or(header_req_id);

        return Err(ApiError {
            body: parsed,
            status,
            code,
            message,
            request_id,
        });
    }

    Ok(parsed)
}

pub async fn api_get(path: &str) -> Result<Value, ApiError> {
    api_request(path, None, None).await
}

/// A GET that gives up after `ms` milliseconds.
pub async fn api_get_within(path: &str, ms: u32) -> Result<Value, ApiError> {
    api_request(path, None, Some(&web_sys::AbortSignal::timeout_with_u32(ms))).await
}

pub async fn api_post(path: &str, body: &Value) -> Result<Value, ApiError> {
    api_request(path, Some(body), None).await
}

// ---------------------------------------------------------------------------
// Sign-in state
// ---------------------------------------------------------------------------

pub async fn fetch_auth_me() -> Result<AuthMeResponse, ApiError> {
    match api_get("/api/auth/me").await {
        Ok(body) => Ok(AuthMeResponse::from_value(&body)),
        Err(err) if err.is_auth_required() => Ok(AuthMeResponse {
            user: None,
            email_delivery: false,
            dev_preview_auth: false,
        }),
        Err(err) => Err(err),
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RoleSwitch {
    Idle,
    Switching,
}

thread_local! {
    static ROLE_SWITCH: Cell<RoleSwitch> = const { Cell::new(RoleSwitch::Idle) };
}

pub fn dev_switch_busy() -> bool {
    ROLE_SWITCH.get() == RoleSwitch::Switching
}

/// Switches the local preview role and announces the new session. `source` names
/// the control that asked. `None` means another switch is still running.
pub async fn switch_dev_preview_role(role: &str, source: &str) -> Result<Option<AuthMeResponse>, ApiError> {
    if role != "ADMIN" && role != "USER" {
        return Err(ApiError::new(400, "VALIDATION", "Choose ADMIN or USER"));
    }
    if dev_switch_busy() {
        return Ok(None);
    }
    ROLE_SWITCH.set(RoleSwitch::Switching);
    let result = switch_role(role).await;
    let result = match result {
        Ok((session, failed)) => {
            announce_session(session.as_ref(), source);
            failed.map_or(Ok(session), Err)
        }
        Err(e) => Err(e),
    };
    ROLE_SWITCH.set(RoleSwitch::Idle);
    result
}

/// The new session. When it cannot be re-read, the switch reply stands in and
/// the read error comes along.
async fn switch_role(role: &str) -> Result<(Option<AuthMeResponse>, Option<ApiError>), ApiError> {
    let switched = api_post("/auth/dev-switch", &json!({ "role": role })).await?;
    Ok(match fetch_auth_me().await {
        Ok(session) => (Some(session), None),
        Err(e) => (switched.get("user").map(|_| AuthMeResponse::from_value(&switched)), Some(e)),
    })
}

fn announce_session(session: Option<&AuthMeResponse>, source: &str) {
    if let (Some(session), Some(link)) = (session, by_id("admin-link")) {
        let is_admin = session.user.as_ref().is_some_and(UserInfo::is_admin);
        link.unchecked_ref::<HtmlElement>().set_hidden(!is_admin);
    }
    let session = session.map(|s| {
        json!({ "user": s.user, "emailDelivery": s.email_delivery, "devPreviewAuth": s.dev_preview_auth })
    });
    dispatch_custom_event("playbook:auth-change", &json!({ "session": session, "source": source }));
}

// ---------------------------------------------------------------------------
// Browser / DOM helpers
// ---------------------------------------------------------------------------

pub fn now_ms() -> f64 {
    js_sys::Date::now()
}

pub fn window() -> Option<Window> {
    web_sys::window()
}

pub fn document() -> Option<Document> {
    window()?.document()
}

pub fn query_selector(selector: &str) -> Option<Element> {
    document()?.query_selector(selector).ok().flatten()
}

pub fn by_id(id: &str) -> Option<Element> {
    document()?.get_element_by_id(id)
}

/// An element's id. `el.id()` must not be used: for a form with a field named "id" the browser
/// returns that field instead of text, and reading it as text corrupts the WASM memory.
pub fn id_of(el: &Element) -> String {
    el.get_attribute("id").unwrap_or_default()
}

pub fn dispatch_custom_event(name: &str, detail: &Value) {
    let Some(doc) = document() else {
        return;
    };
    let init = CustomEventInit::new();
    if let Ok(js_detail) = js_sys::JSON::parse(&detail.to_string()) {
        init.set_detail(&js_detail);
    }
    if let Ok(event) = CustomEvent::new_with_event_init_dict(name, &init) {
        let _ = doc.dispatch_event(&event);
    }
}

fn js_err_string(val: &JsValue) -> String {
    val.as_string()
        .or_else(|| {
            js_sys::Reflect::get(val, &JsValue::from_str("message"))
                .ok()
                .and_then(|m| m.as_string())
        })
        .unwrap_or_else(|| "Request failed".to_string())
}
