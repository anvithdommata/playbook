//! The built browser app.

use std::path::{Path, PathBuf};
use std::time::Instant;

use axum::body::Body;
use axum::http::{header, HeaderValue, Method, StatusCode};
use axum::response::Response;

use super::{empty, App};

pub async fn serve(app: &App, method: &Method, path: &str) -> Response {
    let start = Instant::now();
    let response = respond(app, method, path).await;
    let ms = start.elapsed().as_millis() as u64;
    if ms > 1000 {
        tracing::warn!(route = "static", status = response.status().as_u16(), ms, "http.slow");
    }
    response
}

async fn respond(app: &App, method: &Method, path: &str) -> Response {
    if !app.config.role.runs_web() {
        return empty(StatusCode::NOT_FOUND);
    }
    if !matches!(*method, Method::GET | Method::HEAD) {
        let mut response = empty(StatusCode::METHOD_NOT_ALLOWED);
        response.headers_mut().insert(header::ALLOW, HeaderValue::from_static("GET, HEAD"));
        return response;
    }
    let Some(decoded) = percent_decode(path) else {
        return not_found();
    };
    let decoded = if decoded == "/" { "/index.html" } else { &decoded };
    let file = match locate(&app.config.dist_dir, decoded) {
        Location::Inside(file) => file,
        Location::Outside => return empty(StatusCode::FORBIDDEN),
        Location::Unreadable => return not_found(),
    };
    let Ok(content) = tokio::fs::read(&file).await else {
        return not_found();
    };
    let mut response = Response::new(Body::empty());
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type(&file)));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(content.len()));
    if *method != Method::HEAD {
        *response.body_mut() = Body::from(content);
    }
    response
}

fn not_found() -> Response {
    let mut response = empty(StatusCode::NOT_FOUND);
    *response.body_mut() = Body::from("Not found");
    response
}

fn content_type(file: &Path) -> &'static str {
    match file.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html",
        Some("css") => "text/css",
        Some("js") => "text/javascript",
        // Browsers only stream-compile WebAssembly sent with this type.
        Some("wasm") => "application/wasm",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg") => "image/jpeg",
        Some("json") => "application/json",
        Some(_) | None => "application/octet-stream",
    }
}

/// `decodeURIComponent`: `None` for a bad escape or bad UTF-8.
fn percent_decode(path: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(path.len());
    let mut rest = path.as_bytes();
    while let Some((&first, tail)) = rest.split_first() {
        if first == b'%' {
            let hex = std::str::from_utf8(tail.get(..2)?).ok()?;
            if hex.starts_with('+') {
                return None;
            }
            bytes.push(u8::from_str_radix(hex, 16).ok()?);
            rest = &tail[2..];
        } else {
            bytes.push(first);
            rest = tail;
        }
    }
    String::from_utf8(bytes).ok()
}

#[derive(Debug, PartialEq, Eq)]
enum Location {
    Inside(PathBuf),
    /// The folder itself, or anything that is not in it.
    Outside,
    /// A name that cannot be a plain file.
    Unreadable,
}

/// Resolves a URL path by its text alone, before the disk is touched.
fn locate(root: &Path, path: &str) -> Location {
    let Ok(root) = std::path::absolute(root) else {
        return Location::Unreadable;
    };
    let mut steps: Vec<&str> = Vec::new();
    for step in path.split(|c| c == '/' || (cfg!(windows) && c == '\\')) {
        match step {
            "" | "." => {}
            ".." => {
                if steps.pop().is_none() {
                    return Location::Outside;
                }
            }
            // A drive, a Windows alternate stream or a NUL byte.
            name if name.contains('\0') || (cfg!(windows) && name.contains(':')) => {
                return Location::Unreadable;
            }
            name => steps.push(name),
        }
    }
    if steps.is_empty() {
        return Location::Outside;
    }
    Location::Inside(steps.iter().fold(root, |file, step| file.join(step)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_stay_inside_the_folder() {
        let root = std::path::absolute("dist").unwrap();
        assert_eq!(locate(&root, "/a/../b.js"), Location::Inside(root.join("b.js")));
        for outside in ["/", "/..", "/../Cargo.toml", "/a/../../x"] {
            assert_eq!(locate(&root, outside), Location::Outside, "{outside}");
        }
        assert_eq!(locate(&root, "/a\0b"), Location::Unreadable);
        if cfg!(windows) {
            assert_eq!(locate(&root, "/..\\Cargo.toml"), Location::Outside);
            assert_eq!(locate(&root, "/C:/Windows/win.ini"), Location::Unreadable);
        }
    }

    #[test]
    fn escapes_decode_like_the_browser() {
        assert_eq!(percent_decode("/a%20b"), Some("/a b".into()));
        assert_eq!(percent_decode("/%zz"), None);
        assert_eq!(percent_decode("/%ff"), None);
        assert_eq!(percent_decode("/%4"), None);
    }
}
