//! The model's readiness report: a fixed file owned by the server and checked before it is shown.

use std::collections::HashSet;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

use playbook_core::js::parse_date;
use serde_json::{json, Value};

/// The model project sits next to this repository; the server runs from `prototype/`.
const DEFAULT_DIR: &str = "../../NFL Predictions/communication";

#[derive(Debug, thiserror::Error)]
pub enum ReadinessError {
    #[error(transparent)]
    File(#[from] std::io::Error),
    #[error("Readiness file is not JSON")]
    Json(#[from] serde_json::Error),
    #[error("{0}")]
    Invalid(&'static str),
}

/// The slate a report must be about.
#[derive(Debug, Clone, PartialEq)]
pub struct Context {
    pub season: i64,
    pub week: i64,
    pub cutoff: String,
}

/// Where the report is, and whether a manifest or the built-in default chose it.
#[derive(Debug)]
pub enum Selection {
    Manifest { root: PathBuf, path: String, context: Context },
    Fallback { root: PathBuf },
}

impl Selection {
    fn parts(&self) -> (&Path, &str, Context) {
        match self {
            Self::Manifest { root, path, context } => (root, path, context.clone()),
            Self::Fallback { root } => (
                root,
                "full-catalog-readiness-20261029/week8.json",
                Context { season: 2026, week: 8, cutoff: "2026-10-29T23:00:00Z".into() },
            ),
        }
    }
}

fn read_json(file: &Path) -> Result<Value, ReadinessError> {
    let text = std::fs::read_to_string(file)?;
    Ok(serde_json::from_str(text.trim_start_matches('\u{feff}'))?)
}

/// `name` inside `root`, also after following links.
fn inside(root: &Path, name: &str) -> Result<PathBuf, ReadinessError> {
    let outside = ReadinessError::Invalid("Invalid artifact path");
    let mut file = root.to_path_buf();
    for part in Path::new(name).components() {
        match part {
            Component::Normal(part) => file.push(part),
            Component::CurDir => {}
            Component::ParentDir => {
                file.pop();
            }
            Component::RootDir | Component::Prefix(_) => return Err(outside),
        }
    }
    let is_inside = |path: &Path| path != root && path.starts_with(root);
    if !is_inside(&file) {
        return Err(outside);
    }
    let actual = file.canonicalize()?;
    if is_inside(&actual) { Ok(actual) } else { Err(outside) }
}

pub fn select_artifact(dir: Option<&Path>) -> Result<Selection, ReadinessError> {
    let root = dir.unwrap_or(Path::new(DEFAULT_DIR)).canonicalize()?;
    let manifest = match inside(&root, "latest.json") {
        Ok(file) => read_json(&file)?,
        Err(ReadinessError::File(e)) if e.kind() == ErrorKind::NotFound => {
            return Ok(Selection::Fallback { root });
        }
        Err(error) => return Err(error),
    };
    let invalid = || ReadinessError::Invalid("Invalid readiness manifest");
    if !crate::js::truthy(&manifest["schema"]) {
        return Err(invalid());
    }
    let context = Context {
        season: manifest["season"].as_i64().ok_or_else(invalid)?,
        week: manifest["week"].as_i64().filter(|w| (1..=18).contains(w)).ok_or_else(invalid)?,
        cutoff: manifest["cutoff"]
            .as_str()
            .filter(|cutoff| parse_date(cutoff).is_some())
            .ok_or_else(invalid)?
            .into(),
    };
    let path = manifest["path"].as_str().ok_or_else(invalid)?.to_string();
    Ok(Selection::Manifest { root, path, context })
}

pub fn validate(pack: &Value, context: &Context) -> Result<(), ReadinessError> {
    if pack["schema"] != "playbook.full-catalog-readiness.v1"
        || pack["season"] != context.season
        || pack["week"] != context.week
        || pack["cutoff"] != context.cutoff.as_str()
        || parse_date(&context.cutoff).is_none()
    {
        return Err(ReadinessError::Invalid("Readiness artifact context mismatch"));
    }
    let players = pack["players"]
        .as_array()
        .filter(|players| pack["summary"]["catalogRows"] == players.len())
        .ok_or(ReadinessError::Invalid("Readiness catalog invalid"))?;
    let mut ids = HashSet::new();
    for player in players {
        let id = player["id"].as_str().unwrap_or_default();
        let blocked = player["blockers"].as_array().is_some_and(|b| !b.is_empty());
        if id.is_empty() || !ids.insert(id) || player["modelReady"] != false || !blocked {
            return Err(ReadinessError::Invalid(
                "Invalid/duplicate readiness identity or unsupported ready claim",
            ));
        }
        if player["inference"]["output"].get("value").is_some_and(|value| !value.is_number()) {
            return Err(ReadinessError::Invalid("Invalid forecast value"));
        }
    }
    Ok(())
}

pub fn read_selected(selection: &Selection) -> Result<Value, ReadinessError> {
    let (root, path, context) = selection.parts();
    let pack = read_json(&inside(root, path)?)?;
    validate(&pack, &context)?;
    Ok(pack)
}

/// Status and body of `GET /api/admin/model-readiness`. File errors never reach the reader.
pub fn model_readiness(dir: Option<&Path>) -> (u16, Value) {
    let selection = select_artifact(dir);
    if let Some(mut pack) = selection.as_ref().ok().and_then(|s| read_selected(s).ok()) {
        pack["diagnosticSnapshot"] = json!(true);
        return (200, pack);
    }
    let mut body = json!({
        "error": "Model readiness snapshot is unavailable",
        "code": "MODEL_READINESS_ARTIFACT_UNAVAILABLE",
        "diagnosticSnapshot": true,
    });
    if let Ok(Selection::Manifest { context, .. }) = selection {
        body["season"] = json!(context.season);
        body["week"] = json!(context.week);
        body["cutoff"] = json!(context.cutoff);
    }
    (503, body)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../test-fixtures/readiness")
    }
    fn context() -> Context {
        Context { season: 2025, week: 9, cutoff: "2025-11-01T23:00:00Z".into() }
    }

    #[test]
    fn manifest_report_keeps_every_identity() {
        let selection = select_artifact(Some(&fixture())).unwrap();
        let pack = read_selected(&selection).unwrap();
        assert_eq!(pack["players"].as_array().unwrap().len(), 2);
        assert_ne!(pack["players"][0]["id"], pack["players"][1]["id"]);
        assert_eq!(pack["summary"]["outputAvailable"], 0);
        assert!(validate(&pack, &Context { week: 7, ..context() }).is_err());

        let (status, body) = model_readiness(Some(&fixture()));
        assert_eq!((status, &body["diagnosticSnapshot"], &body["week"]), (200, &json!(true), &json!(9)));
    }

    #[test]
    fn rejects_bad_reports() {
        let good = json!({"schema": "playbook.full-catalog-readiness.v1", "season": 2025, "week": 9,
            "cutoff": "2025-11-01T23:00:00Z", "summary": {"catalogRows": 2}, "players": [
            {"id": "a", "modelReady": false, "blockers": ["FEATURES_UNKNOWN"], "inference": {"output": {"value": 0}}},
            {"id": "b", "modelReady": false, "blockers": ["NO_OUTPUT"], "inference": {"output": null}}]});
        validate(&good, &context()).unwrap();
        for (path, value) in [
            ("/players/1/id", json!("a")),
            ("/week", json!(7)),
            ("/players/0/modelReady", json!(true)),
            ("/players/0/inference/output/value", Value::Null),
        ] {
            let mut bad = good.clone();
            *bad.pointer_mut(path).unwrap() = value;
            assert!(validate(&bad, &context()).is_err(), "{path}");
        }
    }

    #[test]
    fn stays_inside_its_folder_and_hides_file_errors() {
        let dir = std::env::temp_dir().join(format!("playbook-manifest-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let unavailable = json!({"error": "Model readiness snapshot is unavailable",
            "code": "MODEL_READINESS_ARTIFACT_UNAVAILABLE", "diagnosticSnapshot": true});
        let missing = read_selected(&select_artifact(Some(&dir)).unwrap()).unwrap_err();
        assert!(matches!(missing, ReadinessError::File(e) if e.kind() == ErrorKind::NotFound));
        assert_eq!(model_readiness(Some(&dir)), (503, unavailable.clone()));

        let manifest = |path: &str| {
            let manifest = json!({"schema": "v1", "path": path, "season": 2025, "week": 9,
                "cutoff": "2025-11-01T23:00:00Z"});
            std::fs::write(dir.join("latest.json"), manifest.to_string()).unwrap();
        };
        let absolute = std::env::temp_dir().join("private.json");
        for path in ["../private.json", absolute.to_str().unwrap()] {
            manifest(path);
            let error = read_selected(&select_artifact(Some(&dir)).unwrap()).unwrap_err();
            assert_eq!(error.to_string(), "Invalid artifact path");
        }
        manifest("gone.json");
        let mut with_context = unavailable.clone();
        with_context["season"] = json!(2025);
        with_context["week"] = json!(9);
        with_context["cutoff"] = json!("2025-11-01T23:00:00Z");
        assert_eq!(model_readiness(Some(&dir)), (503, with_context));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(model_readiness(Some(&dir)), (503, unavailable));
    }
}
