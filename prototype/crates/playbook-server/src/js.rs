//! JavaScript value rules the API's accepted input depends on (`Number()`, `String()`, `||`).

use serde_json::Value;

/// `Boolean(value)`.
pub fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `String(value)`.
pub fn string(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .map(|item| if item.is_null() { String::new() } else { string(item) })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

/// `String(value || '')`.
pub fn string_or_empty(value: Option<&Value>) -> String {
    value.filter(|v| truthy(v)).map(string).unwrap_or_default()
}

/// `Number(value)`; `NaN` when it is not a number.
pub fn number(value: &Value) -> f64 {
    match value {
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => number_str(s),
        Value::Array(_) | Value::Object(_) => number_str(&string(value)),
    }
}

/// `Number(text)`.
pub fn number_str(text: &str) -> f64 {
    let text = text.trim();
    if text.is_empty() {
        return 0.0;
    }
    for (prefix, radix) in [("0x", 16), ("0X", 16), ("0o", 8), ("0O", 8), ("0b", 2), ("0B", 2)] {
        if let Some(digits) = text.strip_prefix(prefix) {
            return match u64::from_str_radix(digits, radix) {
                Ok(n) if !digits.starts_with('+') => n as f64,
                _ => f64::NAN,
            };
        }
    }
    match text {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    // Rust also reads "inf" and "nan"; JavaScript does not.
    if text.bytes().any(|b| b.is_ascii_alphabetic() && !matches!(b, b'e' | b'E')) {
        return f64::NAN;
    }
    text.parse().unwrap_or(f64::NAN)
}

/// The integer inside `min..=max`, or `None`.
pub fn integer(value: f64, min: i64, max: i64) -> Option<i64> {
    (value.fract() == 0.0 && value >= min as f64 && value <= max as f64).then_some(value as i64)
}

/// `text.length`: UTF-16 units.
pub fn length(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Parses request JSON as `JSON.parse` does. `1.0` is the integer 1, and an unpaired surrogate
/// escape is accepted (it becomes the replacement character when stored).
pub fn parse_json(text: &str) -> Option<Value> {
    let mut value: Value = serde_json::from_str(text)
        .or_else(|_| serde_json::from_str(&replace_lone_surrogates(text)))
        .ok()?;
    whole_numbers(&mut value);
    Some(value)
}

fn whole_numbers(value: &mut Value) {
    match value {
        Value::Number(n) if n.is_f64() => {
            let f = n.as_f64().unwrap_or(f64::NAN);
            if f.fract() == 0.0 && f.abs() <= 9_007_199_254_740_991.0 {
                *value = Value::from(f as i64);
            }
        }
        Value::Array(items) => items.iter_mut().for_each(whole_numbers),
        Value::Object(map) => map.values_mut().for_each(whole_numbers),
        Value::Null | Value::Bool(_) | Value::Number(_) | Value::String(_) => {}
    }
}

fn replace_lone_surrogates(text: &str) -> String {
    let unit = |at: usize| {
        let hex = text.get(at..at + 6)?.strip_prefix("\\u")?;
        u16::from_str_radix(hex, 16).ok()
    };
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while let Some(c) = text[at..].chars().next() {
        let mut take = c.len_utf8();
        if c == '\\' {
            take = match (unit(at), unit(at + 6)) {
                (Some(0xD800..=0xDBFF), Some(0xDC00..=0xDFFF)) => 12,
                (Some(0xD800..=0xDFFF), _) => {
                    out.push_str("\\uFFFD");
                    at += 6;
                    continue;
                }
                (Some(_), _) => 6,
                (None, _) => 1 + text[at + 1..].chars().next().map_or(0, char::len_utf8),
            };
        }
        out.push_str(&text[at..at + take]);
        at += take;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn numbers_follow_javascript() {
        assert_eq!(number(&json!("")), 0.0);
        assert_eq!(number(&json!(" 12 ")), 12.0);
        assert_eq!(number(&json!("0x10")), 16.0);
        assert_eq!(number(&json!([7])), 7.0);
        assert_eq!(number(&json!("1e2")), 100.0);
        for bad in [json!("inf"), json!("NaN"), json!("12a"), json!({}), json!([1, 2])] {
            assert!(number(&bad).is_nan(), "{bad}");
        }
        assert_eq!(integer(3.0, 1, 5), Some(3));
        assert_eq!(integer(3.5, 1, 5), None);
        assert_eq!(integer(f64::NAN, 1, 5), None);
    }

    #[test]
    fn json_accepts_what_javascript_accepts() {
        assert_eq!(parse_json("{\"a\":1.0,\"b\":[2.5]}"), Some(json!({"a": 1, "b": [2.5]})));
        assert_eq!(parse_json(r#"{"a":"x\ud800y\\ud83d\ude00"}"#), None.or(parse_json(r#"{"a":"x\ufffdy\\ud83d\ufffd"}"#)));
        assert_eq!(parse_json(r#"{"a":"\ud83d\ude00"}"#), Some(json!({"a": "😀"})));
        assert_eq!(parse_json("{oops"), None);
    }
}
