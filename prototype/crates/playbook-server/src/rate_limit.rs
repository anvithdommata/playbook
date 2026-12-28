use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};

use axum::http::HeaderMap;

use crate::config::ServerConfig;
use crate::metrics_log::AppMetrics;
use crate::redis_link::RedisLink;
use crate::security::sha256_hex;

pub const DEFAULT_BUCKET_CAP: usize = 50_000;
const WINDOW_MS: i64 = 60_000;

/// Atomic 60-second fixed-window Lua script matching `backend/rate-limit.mjs`.
/// Checks the shared network flood limit before creating or incrementing a scoped bucket.
const REDIS_RATE_LIMIT_LUA: &str = r#"
local function hit(key)
  local n = redis.call('incr', key)
  if n == 1 then redis.call('expire', key, 60) end
  return n
end
if hit(KEYS[1]) > tonumber(ARGV[1]) then return 1 end
if hit(KEYS[2]) > tonumber(ARGV[2]) then return 2 end
return 0
"#;

/// Rate-limit enforcement scope.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RateLimitScope {
    Flood,
    Auth,
    Session,
    Network,
}

impl RateLimitScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Flood => "flood",
            Self::Auth => "auth",
            Self::Session => "session",
            Self::Network => "network",
        }
    }
}

/// Decision returned by `RateLimiter::check`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RateLimitDecision {
    Allowed,
    Denied(RateLimitScope),
}

/// Normalizes a raw IP address string for rate-limit bucketing:
/// - IPv4 returns canonical IPv4 (`a.b.c.d`)
/// - IPv4-mapped IPv6 (`::ffff:a.b.c.d`) unwraps to IPv4 (`a.b.c.d`)
/// - Other IPv6 addresses collapse to their `/64` prefix (`h0:h1:h2:h3`)
pub fn normalize_ip_str(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Strip optional IPv6 zone identifier (e.g. `fe80::1%eth0`).
    let without_zone = trimmed.split('%').next().unwrap_or(trimmed);
    let ip: IpAddr = without_zone.parse().ok()?;
    Some(normalize_ip_addr(ip))
}

fn normalize_ip_addr(ip: IpAddr) -> String {
    match ip {
        IpAddr::V4(v4) => v4.to_string(),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return v4.to_string();
            }
            let seg = v6.segments();
            format!("{:x}:{:x}:{:x}:{:x}", seg[0], seg[1], seg[2], seg[3])
        }
    }
}

/// Extracts and normalizes the client IP from trusted proxy headers (`x-real-ip`, last
/// `x-forwarded-for`) or the socket peer address.
pub fn normalize_client_ip(
    headers: &HeaderMap,
    peer_addr: Option<SocketAddr>,
    trust_proxy: bool,
) -> Option<String> {
    if trust_proxy {
        // x-real-ip wins when present. If it is not an address, use the socket, not x-forwarded-for.
        let forwarded = match headers.get("x-real-ip") {
            Some(value) => value.to_str().ok(),
            None => headers
                .get("x-forwarded-for")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.rsplit(',').next()),
        };
        if let Some(address) = forwarded.and_then(normalize_ip_str) {
            return Some(address);
        }
    }
    peer_addr.map(|addr| normalize_ip_addr(addr.ip()))
}

struct Bucket {
    count: u32,
    until_ms: i64,
}

struct BoundedWindowCounter {
    cap: usize,
    buckets: HashMap<String, Bucket>,
    order: VecDeque<(String, i64)>,
}

impl BoundedWindowCounter {
    fn new(cap: usize) -> Self {
        Self {
            cap,
            buckets: HashMap::new(),
            order: VecDeque::new(),
        }
    }

    fn hit(&mut self, key: &str, now_ms: i64, limit: u32) -> bool {
        let expired = self
            .buckets
            .get(key)
            .map(|b| b.until_ms <= now_ms)
            .unwrap_or(true);

        if expired {
            self.buckets.remove(key);
            while let Some((front_key, front_until)) = self.order.front() {
                if *front_until > now_ms {
                    break;
                }
                let expired_key = front_key.clone();
                let expired_until = *front_until;
                self.order.pop_front();
                if let Some(existing) = self.buckets.get(&expired_key) {
                    if existing.until_ms == expired_until {
                        self.buckets.remove(&expired_key);
                    }
                }
            }
            if self.buckets.len() >= self.cap {
                return true;
            }
            let until_ms = now_ms + WINDOW_MS;
            self.buckets.insert(
                key.to_string(),
                Bucket {
                    count: 1,
                    until_ms,
                },
            );
            self.order.push_back((key.to_string(), until_ms));
            return 1 > limit;
        }

        let bucket = self.buckets.get_mut(key).expect("bucket exists");
        bucket.count = bucket.count.saturating_add(1);
        bucket.count > limit
    }
}

/// Fixed-window rate limiter supporting optional Redis atomic evaluation with bounded in-memory fallback.
#[derive(Clone)]
pub struct RateLimiter {
    auth_limit: u32,
    api_limit: u32,
    flood_limit: u32,
    trust_proxy: bool,
    redis: Option<RedisLink>,
    flood: Arc<Mutex<BoundedWindowCounter>>,
    scoped: Arc<Mutex<BoundedWindowCounter>>,
    metrics: Option<Arc<AppMetrics>>,
}

impl RateLimiter {
    pub fn new(
        config: &ServerConfig,
        redis: Option<RedisLink>,
        metrics: Option<Arc<AppMetrics>>,
    ) -> Self {
        Self::with_limits(
            config.rate_limit_auth,
            config.rate_limit_api,
            config.rate_limit_flood,
            config.trust_proxy,
            DEFAULT_BUCKET_CAP,
            redis,
            metrics,
        )
    }

    pub fn with_limits(
        auth_limit: u32,
        api_limit: u32,
        flood_limit: u32,
        trust_proxy: bool,
        bucket_cap: usize,
        redis: Option<RedisLink>,
        metrics: Option<Arc<AppMetrics>>,
    ) -> Self {
        Self {
            auth_limit,
            api_limit,
            flood_limit,
            trust_proxy,
            redis,
            flood: Arc::new(Mutex::new(BoundedWindowCounter::new(bucket_cap))),
            scoped: Arc::new(Mutex::new(BoundedWindowCounter::new(bucket_cap))),
            metrics,
        }
    }

    /// Evaluates flood and scoped (`auth` / `session` / `network`) rate limits for a request.
    pub async fn check(
        &self,
        method: &str,
        route: &str,
        headers: &HeaderMap,
        peer_addr: Option<SocketAddr>,
        session_token: Option<&str>,
        now_ms: i64,
    ) -> RateLimitDecision {
        let Some(client_net) = normalize_client_ip(headers, peer_addr, self.trust_proxy) else {
            self.record_denied(RateLimitScope::Network);
            return RateLimitDecision::Denied(RateLimitScope::Network);
        };

        let safe_auth_read = matches!(method, "GET" | "HEAD")
            && matches!(route, "/api/auth/me" | "/api/auth/mfa/status");
        let is_auth = route.starts_with("/api/auth/") && !safe_auth_read;

        let network_hash = sha256_hex(&client_net);
        let scope = if is_auth {
            RateLimitScope::Auth
        } else if session_token.is_some() {
            RateLimitScope::Session
        } else {
            RateLimitScope::Network
        };

        let id = match (scope, session_token) {
            (RateLimitScope::Session, Some(tok)) => sha256_hex(tok),
            _ => network_hash.clone(),
        };
        let scoped_key = format!("pb:limit:{}:{}", scope.as_str(), id);
        let flood_key = format!("pb:limit:flood:{network_hash}");
        let limit = if is_auth {
            self.auth_limit
        } else {
            self.api_limit
        };

        // Without Redis each server counts for itself.
        let decision_code = match &self.redis {
            Some(link) => {
                let mut command = redis::cmd("EVAL");
                command
                    .arg(REDIS_RATE_LIMIT_LUA)
                    .arg(2)
                    .arg(&flood_key)
                    .arg(&scoped_key)
                    .arg(self.flood_limit)
                    .arg(limit);
                link.run::<i32>(&command).await.ok()
            }
            None => None,
        };

        let code = decision_code.unwrap_or_else(|| {
            let flood_exceeded = self
                .flood
                .lock()
                .expect("flood mutex poisoned")
                .hit(&network_hash, now_ms, self.flood_limit);
            if flood_exceeded {
                return 1;
            }
            let scoped_exceeded = self
                .scoped
                .lock()
                .expect("scoped mutex poisoned")
                .hit(&scoped_key, now_ms, limit);
            if scoped_exceeded {
                2
            } else {
                0
            }
        });

        match code {
            0 => RateLimitDecision::Allowed,
            1 => {
                self.record_denied(RateLimitScope::Flood);
                RateLimitDecision::Denied(RateLimitScope::Flood)
            }
            _ => {
                self.record_denied(scope);
                RateLimitDecision::Denied(scope)
            }
        }
    }

    fn record_denied(&self, scope: RateLimitScope) {
        if let Some(m) = &self.metrics {
            m.inc_rate_limited(scope.as_str());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use std::net::{Ipv4Addr, Ipv6Addr};

    #[test]
    fn normalizes_ipv4_ipv4_mapped_and_ipv6_64() {
        assert_eq!(normalize_ip_str("203.0.113.42").as_deref(), Some("203.0.113.42"));
        assert_eq!(
            normalize_ip_str("::ffff:192.0.2.128").as_deref(),
            Some("192.0.2.128")
        );
        assert_eq!(
            normalize_ip_str("::ffff:c000:0280").as_deref(),
            Some("192.0.2.128")
        );
        // Two hosts in the same IPv6 /64 collapse to the exact same prefix bucket.
        assert_eq!(
            normalize_ip_str("2001:0db8:85a3:0000:0000:8a2e:0370:7334").as_deref(),
            Some("2001:db8:85a3:0")
        );
        assert_eq!(
            normalize_ip_str("2001:db8:85a3::1").as_deref(),
            Some("2001:db8:85a3:0")
        );
        // Zone ID stripped
        assert_eq!(
            normalize_ip_str("fe80::1%eth0").as_deref(),
            Some("fe80:0:0:0")
        );
        assert_eq!(normalize_ip_str("not-an-ip"), None);
    }

    #[test]
    fn proxy_headers_only_used_when_trusted() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("198.51.100.1, 2001:db8:1:2::99"),
        );
        let peer = Some(SocketAddr::from((Ipv4Addr::new(127, 0, 0, 1), 12345)));

        assert_eq!(
            normalize_client_ip(&headers, peer, false).as_deref(),
            Some("127.0.0.1")
        );
        assert_eq!(
            normalize_client_ip(&headers, peer, true).as_deref(),
            Some("2001:db8:1:2")
        );

        headers.insert("x-real-ip", HeaderValue::from_static("::ffff:10.0.0.7"));
        assert_eq!(
            normalize_client_ip(&headers, peer, true).as_deref(),
            Some("10.0.0.7")
        );
    }

    #[tokio::test]
    async fn enforces_flood_first_and_scoped_limits() {
        let limiter = RateLimiter::with_limits(2, 3, 4, false, 100, None, None);
        let headers = HeaderMap::new();
        let peer = Some(SocketAddr::from((
            Ipv6Addr::new(0x2001, 0xdb8, 0x10, 0x20, 0, 0, 0, 1),
            5000,
        )));
        let now = 1_000_000;

        // Auth route limit is 2
        assert_eq!(
            limiter.check("POST", "/api/auth/login", &headers, peer, None, now).await,
            RateLimitDecision::Allowed
        );
        assert_eq!(
            limiter.check("POST", "/api/auth/login", &headers, peer, None, now).await,
            RateLimitDecision::Allowed
        );
        assert_eq!(
            limiter.check("POST", "/api/auth/login", &headers, peer, None, now).await,
            RateLimitDecision::Denied(RateLimitScope::Auth)
        );

        // Safe auth read uses session/network bucket, not auth bucket (total network hits now 4 -> allowed)
        assert_eq!(
            limiter
                .check("GET", "/api/auth/me", &headers, peer, Some("tok1"), now)
                .await,
            RateLimitDecision::Allowed
        );

        // 5th hit from same /64 triggers flood limit (4) even with a fresh session cookie!
        let peer_sibling = Some(SocketAddr::from((
            Ipv6Addr::new(0x2001, 0xdb8, 0x10, 0x20, 0, 0, 0, 99),
            5001,
        )));
        assert_eq!(
            limiter
                .check("GET", "/api/trending", &headers, peer_sibling, Some("tok2"), now)
                .await,
            RateLimitDecision::Denied(RateLimitScope::Flood)
        );
    }
}
