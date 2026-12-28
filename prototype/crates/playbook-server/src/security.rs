use std::time::Duration;

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use data_encoding::BASE32_NOPAD;
use hmac::{Hmac, Mac};
use rand::RngCore;
use scrypt::{scrypt, Params};
use serde::Serialize;
use sha1::Sha1;
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

use crate::config::{EmailDeliveryConfig, ServerConfig};

pub const DEV_USER_EMAIL: &str = "user@local.playbook";
pub const DEV_ADMIN_EMAIL: &str = "admin@local.playbook";
pub const SESSION_COOKIE_NAME: &str = "pb_session";
pub const SESSION_MAX_AGE_SECS: u64 = 28_800;

const SCRYPT_LOG_N: u8 = 14; // N = 16384 (Node crypto.scrypt default)
const SCRYPT_R: u32 = 8;
const SCRYPT_P: u32 = 1;
const SCRYPT_DKLEN: usize = 64;

/// Fixed dummy scrypt hash used when a user lookup misses so login timing stays uniform.
const DUMMY_PASSWORD_HASH: &str = "000102030405060708090a0b0c0d0e0f:00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";

type HmacSha1 = Hmac<Sha1>;

/// Returns lowercase hex SHA-256 digest of `input`.
pub fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

/// Generates `bytes` cryptographically random bytes encoded as lowercase hex.
pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buf);
    hex::encode(buf)
}

/// Validates password length policy (8..=128 UTF-16 units, as JavaScript counts them).
pub fn validate_password_length(password: &str) -> Result<(), &'static str> {
    let len = password.encode_utf16().count();
    if !(8..=128).contains(&len) {
        return Err("Use a password with 8–128 characters");
    }
    Ok(())
}

/// Hashes a password with scrypt (N=16384, r=8, p=1, dklen=64) and a 16-byte random hex salt.
/// Output format is `"<32-hex>:<128-hex>"`, 100% compatible with Node `crypto.scrypt`.
pub fn hash_password(password: &str) -> String {
    let salt = random_hex(16);
    derive_scrypt_formatted(password, &salt)
}

fn derive_scrypt_formatted(password: &str, salt_hex: &str) -> String {
    let params = Params::new(SCRYPT_LOG_N, SCRYPT_R, SCRYPT_P, SCRYPT_DKLEN)
        .expect("static scrypt params are valid");
    let mut output = [0u8; SCRYPT_DKLEN];
    scrypt(password.as_bytes(), salt_hex.as_bytes(), &params, &mut output)
        .expect("output length matches scrypt dklen");
    format!("{salt_hex}:{}", hex::encode(output))
}

/// Verifies `password` against an encoded `"<32-hex>:<128-hex>"` scrypt hash using constant-time equality.
pub fn verify_password(password: &str, encoded: &str) -> bool {
    let Some((salt, hash_hex)) = encoded.split_once(':') else {
        return false;
    };
    if salt.len() != 32 || hash_hex.len() != 128 {
        return false;
    }
    let Ok(expected) = hex::decode(hash_hex) else {
        return false;
    };
    if expected.len() != SCRYPT_DKLEN {
        return false;
    }
    let params = Params::new(SCRYPT_LOG_N, SCRYPT_R, SCRYPT_P, SCRYPT_DKLEN)
        .expect("static scrypt params are valid");
    let mut actual = [0u8; SCRYPT_DKLEN];
    if scrypt(password.as_bytes(), salt.as_bytes(), &params, &mut actual).is_err() {
        return false;
    }
    bool::from(actual.as_slice().ct_eq(expected.as_slice()))
}

/// Verifies `password` against an optional stored hash, performing a dummy scrypt derivation
/// when `encoded` is `None` so missing-user lookups do not leak via response timing.
pub fn verify_password_or_dummy(password: &str, encoded: Option<&str>) -> bool {
    match encoded {
        Some(hash) => verify_password(password, hash),
        None => {
            let _ = verify_password(password, DUMMY_PASSWORD_HASH);
            false
        }
    }
}

/// Extracts the hex session token from a `Cookie` header (`pb_session=<hex>`).
pub fn parse_session_cookie(cookie_header: Option<&str>) -> Option<String> {
    // The JS pattern: /(?:^|;\s*)pb_session=([a-f0-9]+)/. It takes the leading hex characters.
    let header = cookie_header?;
    header.split(';').enumerate().find_map(|(index, part)| {
        let part = if index == 0 { part } else { part.trim_start() };
        let value = part.strip_prefix("pb_session=")?;
        let end = value
            .find(|c: char| !matches!(c, '0'..='9' | 'a'..='f'))
            .unwrap_or(value.len());
        (end > 0).then(|| value[..end].to_string())
    })
}

/// Formats a `Set-Cookie` header value for the session cookie.
pub fn build_session_cookie(token: &str, secure: bool, clear: bool) -> String {
    let mut cookie = if clear {
        format!("{SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0")
    } else {
        format!(
            "{SESSION_COOKIE_NAME}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={SESSION_MAX_AGE_SECS}"
        )
    };
    if secure {
        cookie.push_str("; Secure");
    }
    cookie
}

/// Validates the HTTP `Origin` header against the configured origin (and loopback aliases in dev).
pub fn accepts_origin(origin_hdr: Option<&str>, config: &ServerConfig) -> bool {
    let Some(value) = origin_hdr else {
        return false;
    };
    if value == config.origin {
        return true;
    }
    if !config.allow_loopback_origins || config.is_production {
        return false;
    }
    let Some(port_suffix) = extract_loopback_http_port(&config.origin) else {
        return false;
    };
    let aliases = [
        format!("http://127.0.0.1{port_suffix}"),
        format!("http://localhost{port_suffix}"),
        format!("http://[::1]{port_suffix}"),
    ];
    aliases.iter().any(|alias| alias == value)
}

fn extract_loopback_http_port(origin: &str) -> Option<&str> {
    let rest = origin.strip_prefix("http://")?;
    let suffix = if let Some(s) = rest.strip_prefix("127.0.0.1") {
        s
    } else if let Some(s) = rest.strip_prefix("localhost") {
        s
    } else if let Some(s) = rest.strip_prefix("[::1]") {
        s
    } else {
        return None;
    };
    if suffix.is_empty() {
        return Some("");
    }
    let port_digits = suffix.strip_prefix(':')?;
    if !port_digits.is_empty() && port_digits.bytes().all(|b| b.is_ascii_digit()) {
        Some(suffix)
    } else {
        None
    }
}

/// Generates a 20-byte random TOTP secret.
pub fn generate_mfa_secret() -> Vec<u8> {
    let mut secret = vec![0u8; 20];
    rand::thread_rng().fill_bytes(&mut secret);
    secret
}

/// Encodes raw MFA secret bytes as unpadded uppercase Base32 (RFC 4648).
pub fn encode_base32_secret(secret: &[u8]) -> String {
    BASE32_NOPAD.encode(secret)
}

/// Encrypts an MFA secret using AES-256-GCM.
/// Wire format matches Node's `Buffer.concat([iv(12), tag(16), ciphertext]).toString('base64')`.
pub fn encrypt_mfa_secret(key: &[u8; 32], secret: &[u8]) -> Result<String, String> {
    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "invalid AES-256-GCM key".to_string())?;
    let mut iv = [0u8; 12];
    rand::thread_rng().fill_bytes(&mut iv);
    let nonce = Nonce::from_slice(&iv);

    // aes-gcm returns `ciphertext || tag(16)`. Reorder to `iv(12) || tag(16) || ciphertext`.
    let ct_and_tag = cipher
        .encrypt(nonce, secret)
        .map_err(|_| "MFA secret encryption failed".to_string())?;
    if ct_and_tag.len() < 16 {
        return Err("unexpected AES-GCM output length".to_string());
    }
    let split_idx = ct_and_tag.len() - 16;
    let (ciphertext, tag) = ct_and_tag.split_at(split_idx);

    let mut payload = Vec::with_capacity(12 + 16 + ciphertext.len());
    payload.extend_from_slice(&iv);
    payload.extend_from_slice(tag);
    payload.extend_from_slice(ciphertext);
    Ok(BASE64.encode(payload))
}

/// Decrypts an MFA secret encoded as `base64(iv(12) || tag(16) || ciphertext)`.
pub fn decrypt_mfa_secret(key: &[u8; 32], encoded: &str) -> Result<Vec<u8>, String> {
    let bytes = BASE64
        .decode(encoded.as_bytes())
        .map_err(|_| "invalid base64 MFA payload".to_string())?;
    if bytes.len() < 28 {
        return Err("MFA payload too short".to_string());
    }
    let iv = &bytes[0..12];
    let tag = &bytes[12..28];
    let ciphertext = &bytes[28..];

    let mut ct_and_tag = Vec::with_capacity(ciphertext.len() + 16);
    ct_and_tag.extend_from_slice(ciphertext);
    ct_and_tag.extend_from_slice(tag);

    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "invalid AES-256-GCM key".to_string())?;
    cipher
        .decrypt(Nonce::from_slice(iv), ct_and_tag.as_slice())
        .map_err(|_| "MFA secret decryption failed".to_string())
}

/// Builds an `otpauth://` provisioning URI for authenticator apps.
pub fn totp_uri(email: &str, secret: &[u8]) -> String {
    let encoded_secret = encode_base32_secret(secret);
    let encoded_email = percent_encode_uri_component(email);
    format!(
        "otpauth://totp/Playbook:{encoded_email}?secret={encoded_secret}&issuer=Playbook&algorithm=SHA1&digits=6&period=30"
    )
}

fn percent_encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.bytes() {
        let unreserved = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')');
        if unreserved {
            out.push(byte as char);
        } else {
            out.push('%');
            out.push_str(&format!("{byte:02X}"));
        }
    }
    out
}

/// Computes the 6-digit RFC 6238 TOTP code (HMAC-SHA1) for a specific 30-second time step.
pub fn totp_code_at(secret: &[u8], step: i64) -> String {
    let counter = (step as u64).to_be_bytes();
    let mut mac = <HmacSha1 as Mac>::new_from_slice(secret).expect("HMAC-SHA1 accepts any key size");
    mac.update(&counter);
    let digest = mac.finalize().into_bytes();
    let offset = (digest[digest.len() - 1] & 0x0f) as usize;
    let binary = u32::from_be_bytes([
        digest[offset],
        digest[offset + 1],
        digest[offset + 2],
        digest[offset + 3],
    ]) & 0x7fff_ffff;
    format!("{:06}", binary % 1_000_000)
}

/// Verifies a 6-digit TOTP code across `[step-1, step, step+1]` with replay protection (`step > last_step`)
/// and constant-time comparison. Returns the matched step on success.
pub fn verify_totp(secret: &[u8], code: &str, now_ms: i64, last_step: i64) -> Option<i64> {
    if code.len() != 6 || !code.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let current_step = now_ms.div_euclid(30_000);
    let mut accepted: Option<i64> = None;
    for candidate_step in [current_step - 1, current_step, current_step + 1] {
        if candidate_step <= last_step {
            continue;
        }
        let expected = totp_code_at(secret, candidate_step);
        if bool::from(expected.as_bytes().ct_eq(code.as_bytes())) {
            accepted = Some(candidate_step);
        }
    }
    accepted
}

/// Outbound payload for the optional server-to-server email delivery bridge.
#[derive(Debug, Clone, Serialize)]
pub struct EmailMessage {
    pub to: String,
    pub purpose: String,
    pub url: String,
    pub token: String,
}

/// HTTPS-only, redirect-free HTTP client for the optional email delivery bridge.
#[derive(Debug, Clone)]
pub struct EmailDeliveryClient {
    url: String,
    token: String,
    client: reqwest::Client,
}

impl EmailDeliveryClient {
    pub fn new(config: &EmailDeliveryConfig) -> Result<Self, String> {
        if !config.url.starts_with("https://") {
            return Err("EMAIL_DELIVERY_URL must use HTTPS".to_string());
        }
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(10))
            .build()
            .map_err(|e| format!("failed to build email delivery client: {e}"))?;
        Ok(Self {
            url: config.url.clone(),
            token: config.token.clone(),
            client,
        })
    }

    pub async fn send(&self, message: &EmailMessage) -> Result<(), String> {
        let resp = self
            .client
            .post(&self.url)
            .bearer_auth(&self.token)
            .json(message)
            .send()
            .await
            .map_err(|e| format!("email bridge request failed: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("email bridge rejected delivery with {}", resp.status()));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn scrypt_format_and_verify() {
        let encoded = hash_password("correct-horse-battery-staple");
        let (salt, digest) = encoded.split_once(':').expect("salt:hash format");
        assert_eq!(salt.len(), 32);
        assert_eq!(digest.len(), 128);
        assert!(salt.bytes().all(|b| b.is_ascii_hexdigit()));
        assert!(digest.bytes().all(|b| b.is_ascii_hexdigit()));

        assert!(verify_password("correct-horse-battery-staple", &encoded));
        assert!(!verify_password("wrong-password", &encoded));
        assert!(!verify_password("correct-horse-battery-staple", "badformat"));
        assert!(!verify_password_or_dummy("any-password", None));
        assert!(verify_password_or_dummy(
            "correct-horse-battery-staple",
            Some(&encoded)
        ));
    }

    #[test]
    fn aes_gcm_mfa_roundtrip_and_tamper_detection() {
        let key = [0x42u8; 32];
        let secret = generate_mfa_secret();
        assert_eq!(secret.len(), 20);

        let encrypted = encrypt_mfa_secret(&key, &secret).expect("encrypt should succeed");
        let raw = BASE64.decode(encrypted.as_bytes()).expect("valid base64");
        // 12B IV + 16B Tag + 20B ciphertext
        assert_eq!(raw.len(), 12 + 16 + 20);

        let decrypted = decrypt_mfa_secret(&key, &encrypted).expect("decrypt should succeed");
        assert_eq!(decrypted, secret);

        // Tamper with auth tag byte -> must fail authentication
        let mut tampered = raw.clone();
        tampered[15] ^= 0xff;
        assert!(decrypt_mfa_secret(&key, &BASE64.encode(tampered)).is_err());

        // Wrong key -> must fail
        let wrong_key = [0x24u8; 32];
        assert!(decrypt_mfa_secret(&wrong_key, &encrypted).is_err());
    }

    #[test]
    fn totp_rfc6238_window_and_replay_protection() {
        // RFC 6238 test secret: "12345678901234567890"
        let secret = b"12345678901234567890";
        // At t = 59s -> step = 1 -> RFC 6238 SHA1 8-digit is 94287082, 6-digit is 287082
        assert_eq!(totp_code_at(secret, 1), "287082");

        let now_ms = 59_000;
        let step = verify_totp(secret, "287082", now_ms, -1).expect("valid code should pass");
        assert_eq!(step, 1);

        // Replay of the same step must be rejected
        assert_eq!(verify_totp(secret, "287082", now_ms, step), None);

        // Adjacent step +1 (step = 2) within window should succeed if > last_step
        let next_code = totp_code_at(secret, 2);
        assert_eq!(verify_totp(secret, &next_code, now_ms, step), Some(2));

        // URI formatting
        let uri = totp_uri("user+test@example.com", secret);
        assert!(uri.starts_with("otpauth://totp/Playbook:user%2Btest%40example.com?secret="));
        assert!(uri.ends_with("&issuer=Playbook&algorithm=SHA1&digits=6&period=30"));
    }

    #[test]
    fn session_cookie_and_origin_checks() {
        let cookie = build_session_cookie("abcdef0123456789", true, false);
        assert!(cookie.contains("pb_session=abcdef0123456789"));
        assert!(cookie.contains("HttpOnly"));
        assert!(cookie.contains("SameSite=Strict"));
        assert!(cookie.contains("Max-Age=28800"));
        assert!(cookie.contains("Secure"));

        let cleared = build_session_cookie("", false, true);
        assert!(cleared.contains("Max-Age=0"));
        assert!(!cleared.contains("Secure"));

        assert_eq!(
            parse_session_cookie(Some("other=1; pb_session=deadbeef01; foo=bar")),
            Some("deadbeef01".to_string())
        );
        assert_eq!(parse_session_cookie(Some("pb_session=NOTHEX")), None);

        let cfg = ServerConfig::from_map(&HashMap::new()).unwrap();
        assert!(accepts_origin(Some("http://127.0.0.1:4173"), &cfg));
        assert!(accepts_origin(Some("http://localhost:4173"), &cfg));
        assert!(accepts_origin(Some("http://[::1]:4173"), &cfg));
        assert!(!accepts_origin(Some("http://localhost:9999"), &cfg));
        assert!(!accepts_origin(Some("https://evil.example"), &cfg));
    }
}
