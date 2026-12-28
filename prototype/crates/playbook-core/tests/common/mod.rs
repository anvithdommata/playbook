use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::{json, Value};

pub fn fixture(name: &str) -> Value {
    let path = format!("{}/tests/fixtures/{name}.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}")))
        .unwrap()
}

/// Same JSON, treating `3` and `3.0` as equal because JavaScript has one number type.
pub fn same(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => x.as_f64() == y.as_f64(),
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|w| same(v, w)))
        }
        _ => a == b,
    }
}

/// Recomputes every case of a group and reports all differences at once.
#[track_caller]
pub fn check(fixture: &Value, group: &str, mut rust: impl FnMut(&Value) -> Value) {
    let cases = fixture[group]
        .as_array()
        .unwrap_or_else(|| panic!("no group {group}"));
    assert!(!cases.is_empty(), "{group} has no cases");
    let mut wrong = Vec::new();
    for case in cases {
        let got = rust(case);
        if !same(&got, case) {
            let differs = |k: &&String| !same(&got[*k], &case[*k]);
            let keys: Vec<_> = case.as_object().unwrap().keys().filter(differs).collect();
            let only = |v: &Value| {
                keys.iter()
                    .map(|k| format!("{k}={}", v[*k]))
                    .collect::<String>()
            };
            wrong.push(format!(
                "  js   {}\n  rust {}\n  case {case}",
                only(case),
                only(&got)
            ));
        }
    }
    let shown: Vec<String> = wrong
        .iter()
        .take(4)
        .map(|w| w.chars().take(1500).collect())
        .collect();
    assert!(
        wrong.is_empty(),
        "{group}: {} of {} differ\n{}",
        wrong.len(),
        cases.len(),
        shown.join("\n")
    );
}

/// Like `check`, comparing only the saved answer in `field`.
#[track_caller]
pub fn check_field(
    fixture: &Value,
    group: &str,
    field: &str,
    mut rust: impl FnMut(&Value) -> Value,
) {
    check(fixture, group, |case| {
        let mut out = case.clone();
        out[field] = rust(case);
        out
    });
}

pub fn text(v: &Value) -> &str {
    v.as_str()
        .unwrap_or_else(|| panic!("expected text, got {v}"))
}

/// Reads a number, including the words the exporter writes for NaN and infinities.
pub fn num(v: &Value) -> f64 {
    v.as_f64()
        .unwrap_or_else(|| playbook_core::js::to_number(text(v)))
}

pub fn show(v: f64) -> Value {
    if v.is_finite() {
        json!(v)
    } else {
        json!(playbook_core::js::number_to_string(v))
    }
}

pub fn parse<T: DeserializeOwned>(v: &Value) -> T {
    serde_json::from_value(v.clone()).unwrap_or_else(|e| panic!("{e}: {v}"))
}

pub fn strings(v: &Value) -> Vec<String> {
    parse(v)
}

pub fn outcome<T: Serialize>(r: Result<T, String>) -> Value {
    match r {
        Ok(v) => json!({ "ok": v }),
        Err(e) => json!({ "error": e }),
    }
}
