//! API answers and how they are written: JSON, cache rules and gzip.

use std::io::Write;
use std::sync::LazyLock;

use axum::body::Body;
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::Response;
use flate2::write::GzEncoder;
use flate2::Compression;
use regex::Regex;
use serde_json::Value;

use crate::js;

/// Shorter answers are sent as they are.
const GZIP_FROM: usize = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Compress {
    WhenLong,
    Always,
}

#[derive(Debug)]
pub enum Reply {
    Json(u16, Value),
    /// JSON text that is already written. `immutable` answers may be cached for a year.
    Raw { status: u16, text: String, compress: Compress, immutable: bool },
}

pub fn accepts_gzip(headers: &HeaderMap) -> bool {
    static REFUSED: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\bgzip\s*;\s*q\s*=\s*0(?:\.0+)?(?:\s*,|\s*$)").expect("valid pattern")
    });
    let values: Vec<&str> =
        headers.get_all(header::ACCEPT_ENCODING).iter().filter_map(|v| v.to_str().ok()).collect();
    let accepted = values.join(", ");
    accepted.to_ascii_lowercase().contains("gzip") && !REFUSED.is_match(&accepted)
}

impl Reply {
    pub fn status(&self) -> u16 {
        match self {
            Self::Json(status, _) | Self::Raw { status, .. } => *status,
        }
    }

    pub async fn into_response(self, accepts_gzip: bool) -> Response {
        let status = self.status();
        let (text, compress, immutable) = match self {
            Self::Json(_, value) => (value.to_string(), Compress::WhenLong, false),
            Self::Raw { text, compress, immutable, .. } => (text, compress, immutable),
        };
        let gzip = accepts_gzip
            && status != 413
            && match compress {
                Compress::Always => true,
                Compress::WhenLong => text.len() >= GZIP_FROM && js::length(&text) >= GZIP_FROM,
            };
        let mut body = text.into_bytes();
        let mut encoded = false;
        if gzip {
            let plain = body.clone();
            // Compression is CPU work; a failure falls back to the plain answer.
            if let Ok(Ok(packed)) = tokio::task::spawn_blocking(move || pack(&plain)).await {
                body = packed;
                encoded = true;
            }
        }
        let mut response = Response::new(Body::empty());
        *response.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let headers = response.headers_mut();
        headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
        let cache = if immutable { "private, max-age=31536000, immutable" } else { "no-store" };
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
        if encoded {
            headers.insert(header::CONTENT_ENCODING, HeaderValue::from_static("gzip"));
            headers.insert(header::VARY, HeaderValue::from_static("Accept-Encoding"));
        }
        headers.insert(header::CONTENT_LENGTH, HeaderValue::from(body.len()));
        *response.body_mut() = Body::from(body);
        response
    }
}

fn pack(plain: &[u8]) -> std::io::Result<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(plain)?;
    encoder.finish()
}
