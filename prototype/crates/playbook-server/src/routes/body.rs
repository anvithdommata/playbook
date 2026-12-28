//! Reads a request body once, with the size limit and errors the API promises.

use std::sync::{Mutex, PoisonError};
use std::time::Duration;

use axum::body::{Body, HttpBody};
use axum::http::{header, HeaderMap};
use http_body_util::BodyExt;
use serde_json::{Map, Value};

use crate::js;
use crate::league_service::ApiErr;

const LIMIT: usize = 65_536;
/// Player catalogs and stat files.
const IMPORT_LIMIT: usize = 524_288;
const READ_TIMEOUT: Duration = Duration::from_secs(15);
const DRAIN_TIMEOUT: Duration = Duration::from_millis(250);

pub struct RequestBody {
    declared: Option<f64>,
    /// `Body` is not `Sync`; the lock makes the request shareable and is never contended.
    body: Mutex<Body>,
}

impl RequestBody {
    pub fn new(headers: &HeaderMap, body: Body) -> Self {
        let declared = headers
            .get(header::CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .map(js::number_str);
        Self { declared, body: Mutex::new(body) }
    }

    /// The body as a JSON object. An empty body is `{}`.
    pub async fn json(&mut self, route: &str) -> Result<Value, ApiErr> {
        let limit = if route == "/api/admin/catalog" || route.ends_with("/stat-import") {
            IMPORT_LIMIT
        } else {
            LIMIT
        };
        let too_large = || ApiErr::new(413, "PAYLOAD_TOO_LARGE", "Request too large");
        if self.declared.is_some_and(|length| length > limit as f64) {
            return Err(too_large());
        }
        let body = self.body.get_mut().unwrap_or_else(PoisonError::into_inner);
        let mut bytes = Vec::new();
        let read = async {
            while let Some(frame) = body.frame().await {
                let frame = frame.map_err(|_| ApiErr::bad_request("Request aborted"))?;
                if let Some(data) = frame.data_ref() {
                    if bytes.len() + data.len() > limit {
                        return Err(too_large());
                    }
                    bytes.extend_from_slice(data);
                }
            }
            Ok(())
        };
        tokio::time::timeout(READ_TIMEOUT, read)
            .await
            .map_err(|_| ApiErr::new(408, "REQUEST_TIMEOUT", "Request timed out"))??;

        let text = String::from_utf8_lossy(&bytes);
        if text.is_empty() {
            return Ok(Value::Object(Map::new()));
        }
        match js::parse_json(&text) {
            None => Err(ApiErr::new(400, "INVALID_JSON", "Invalid JSON")),
            Some(value) if value.is_object() => Ok(value),
            Some(_) => Err(ApiErr::bad_request("JSON object required")),
        }
    }

    /// Discards what is left for a moment. Closing a socket with unread data resets it, and the
    /// client would lose the answer.
    pub async fn drain(&mut self) {
        let body = self.body.get_mut().unwrap_or_else(PoisonError::into_inner);
        if body.is_end_stream() {
            return;
        }
        let rest = async { while let Some(Ok(_)) = body.frame().await {} };
        // A client that is still sending after this is cut off.
        let _ = tokio::time::timeout(DRAIN_TIMEOUT, rest).await;
    }
}
