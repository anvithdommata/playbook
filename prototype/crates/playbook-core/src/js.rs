//! JavaScript number and string rules that the app's displayed values depend on.

use chrono::{DateTime, NaiveDate};
use regex::Regex;
use std::cmp::Ordering;
use unicode_normalization::UnicodeNormalization;

/// `Math.round`: halves go toward positive infinity. Never returns negative zero.
pub fn round(v: f64) -> f64 {
    let floor = v.floor();
    let rounded = if v - floor >= 0.5 { floor + 1.0 } else { floor };
    rounded + 0.0
}

/// `Math.round(v * 10) / 10`.
pub fn round1(v: f64) -> f64 {
    round(v * 10.0) / 10.0
}

/// `Math.round(v * 100) / 100`.
pub fn round2(v: f64) -> f64 {
    round(v * 100.0) / 100.0
}

/// `Number.prototype.toFixed`: an exact half rounds away from zero (`8.25` is `"8.3"`), while
/// Rust's `{:.1}` rounds it to the even digit (`"8.2"`).
pub fn to_fixed(v: f64, digits: usize) -> String {
    if !v.is_finite() || v.abs() >= 1e21 {
        return number_to_string(v);
    }
    let magnitude = v.abs();
    // A value exactly halfway between two outputs has a fraction of odd / 2^(digits + 1).
    let scaled = magnitude * 2f64.powi(digits as i32 + 1);
    let halfway = scaled.fract() == 0.0 && format!("{magnitude:.*}", digits + 1).ends_with('5');
    let shown = if halfway {
        magnitude.next_up()
    } else {
        magnitude
    };
    let sign = if v < 0.0 { "-" } else { "" };
    format!("{sign}{shown:.digits$}")
}

/// `Number(value.toFixed(digits))`.
pub fn fixed(v: f64, digits: usize) -> f64 {
    to_fixed(v, digits).parse().unwrap_or(f64::NAN)
}

/// `String(number)`.
pub fn number_to_string(v: f64) -> String {
    if v.is_nan() {
        return "NaN".into();
    }
    if v.is_infinite() {
        return if v > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if v == 0.0 {
        return "0".into();
    }
    if (1e-6..1e21).contains(&v.abs()) {
        return format!("{v}");
    }
    let exp = format!("{v:e}");
    if exp.contains("e-") {
        exp
    } else {
        exp.replace('e', "e+")
    }
}

/// `Number(string)`; `NaN` when the text is not a number.
pub fn to_number(text: &str) -> f64 {
    let t = trim(text);
    if t.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [
        ("0x", 16),
        ("0X", 16),
        ("0o", 8),
        ("0O", 8),
        ("0b", 2),
        ("0B", 2),
    ] {
        if let Some(digits) = t.strip_prefix(prefix) {
            if digits.is_empty() {
                return f64::NAN;
            }
            return digits
                .chars()
                .try_fold(0.0, |acc, c| {
                    c.to_digit(radix)
                        .map(|d| acc * f64::from(radix) + f64::from(d))
                })
                .unwrap_or(f64::NAN);
        }
    }
    match t {
        "Infinity" | "+Infinity" => f64::INFINITY,
        "-Infinity" => f64::NEG_INFINITY,
        _ if t
            .bytes()
            .all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b)) =>
        {
            t.parse().unwrap_or(f64::NAN)
        }
        _ => f64::NAN,
    }
}

/// `Date.parse` for the ISO formats the app's feeds use, in epoch milliseconds.
pub fn parse_date(text: &str) -> Option<i64> {
    if let Ok(at) = DateTime::parse_from_rfc3339(text) {
        return Some(at.timestamp_millis());
    }
    if let Ok(at) = DateTime::parse_from_str(text, "%Y-%m-%dT%H:%M%#z") {
        return Some(at.timestamp_millis());
    }
    NaiveDate::parse_from_str(text, "%Y-%m-%d")
        .ok()?
        .and_hms_opt(0, 0, 0)
        .map(|at| at.and_utc().timestamp_millis())
}

/// Characters matched by `\s` and removed by `trim()`.
pub fn is_space(c: char) -> bool {
    c == '\u{feff}' || (c.is_whitespace() && c != '\u{85}')
}

pub fn trim(text: &str) -> &str {
    text.trim_matches(is_space)
}

/// `text.length`.
pub fn len(text: &str) -> usize {
    text.encode_utf16().count()
}

/// `text.slice(0, max)`. A character split in half by the limit is dropped.
pub fn truncate(text: &str, max: usize) -> &str {
    let mut used = 0;
    for (at, c) in text.char_indices() {
        used += c.len_utf16();
        if used > max {
            return &text[..at];
        }
    }
    text
}

/// `text.toLowerCase().normalize('NFD')` without the combining accents U+0300 to U+036F.
pub fn fold(text: &str) -> String {
    text.to_lowercase()
        .nfd()
        .filter(|c| !('\u{300}'..='\u{36f}').contains(c))
        .collect()
}

/// Compiles a JavaScript regular expression: `\b \w \d` are ASCII only, `\s` and `.` use the
/// JavaScript character sets. Lookaround and backreferences are not supported.
pub fn regex(pattern: &str) -> Regex {
    let mut out = String::with_capacity(pattern.len() * 2);
    let mut chars = pattern.chars();
    let mut in_class = false;
    while let Some(c) = chars.next() {
        match c {
            '\\' => match chars.next() {
                Some('b') => out.push_str(r"(?-u:\b)"),
                Some('w') if in_class => out.push_str("0-9A-Za-z_"),
                Some('w') => out.push_str("[0-9A-Za-z_]"),
                Some('d') if in_class => out.push_str("0-9"),
                Some('d') => out.push_str("[0-9]"),
                Some('s') => out.push_str(r"[[\s--\x{85}]\x{feff}]"),
                Some('/') => out.push('/'),
                Some(other) => {
                    out.push('\\');
                    out.push(other);
                }
                None => out.push('\\'),
            },
            '[' if !in_class => {
                in_class = true;
                out.push(c);
            }
            ']' => {
                in_class = false;
                out.push(c);
            }
            '.' if !in_class => out.push_str(r"[^\n\r\x{2028}\x{2029}]"),
            _ => out.push(c),
        }
    }
    Regex::new(&out).unwrap_or_else(|e| panic!("invalid pattern {pattern}: {e}"))
}

/// `a.localeCompare(b)` for text made of ASCII and accented Latin letters: letters compare without
/// accents or case first, then accents, then lowercase before uppercase.
pub fn locale_compare(a: &str, b: &str) -> Ordering {
    // The order browsers use for ASCII characters that are not letters.
    const ORDER: &str = "\t\n\u{b}\u{c}\r _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789";
    let base = |text: &str| -> Vec<u32> {
        fold(text)
            .chars()
            .filter(|c| !c.is_control() || ORDER.contains(*c))
            .map(|c| match ORDER.find(c) {
                Some(at) => at as u32,
                None => 1000 + c as u32,
            })
            .collect()
    };
    let accents = |text: &str| text.to_lowercase().nfd().collect::<String>();
    let case = |text: &str| text.chars().map(char::is_uppercase).collect::<Vec<_>>();
    base(a)
        .cmp(&base(b))
        .then_with(|| accents(a).cmp(&accents(b)))
        .then_with(|| case(a).cmp(&case(b)))
}
