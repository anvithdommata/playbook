//! What leaves the site when tracing is on, and what happens without a connected AI.

use std::sync::Mutex;

use axum::{body::Bytes, extract::State, http::HeaderMap, http::Method, http::Uri, Router};

use super::*;

type Traces = Arc<Mutex<Vec<(String, String, Value)>>>;

/// A stand-in for LangSmith that writes down every request.
async fn langsmith() -> (String, Traces) {
    let traces = Traces::default();
    let keep = |State(traces): State<Traces>, method: Method, uri: Uri, headers: HeaderMap, body: Bytes| async move {
        let key = headers["x-api-key"].to_str().unwrap().to_owned();
        traces.lock().unwrap().push((format!("{method} {uri}"), key, serde_json::from_slice(&body).unwrap()));
    };
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let router = Router::new().fallback(keep).with_state(Arc::clone(&traces));
    tokio::spawn(async move { axum::serve(listener, router).await });
    (address, traces)
}

/// `assistant-tracing.test.mjs`.
#[tokio::test]
async fn traces_hold_counts_and_status_only() {
    let (address, traces) = langsmith().await;
    let on = [
        ("PLAYBOOK_LANGSMITH_TRACING", "true"),
        ("LANGSMITH_ENDPOINT", &address),
        ("LANGSMITH_API_KEY", "trace-key"),
    ];
    let site = Site::open_with(&on, offline()).await;
    site.db.execute("UPDATE leagues SET name='private league'", &[]).await.unwrap();
    let mut computer = site.pair().await;
    let question = "Explain Playbook projections for Josh Allen, private question";
    let replies = [
        json!({ "type": "answer", "text": "private answer" }),
        json!({ "type": "failed", "message": "private raw error" }),
        json!({ "type": "answer", "text": "" }),
    ];
    let mut statuses = Vec::new();
    for mut reply in replies {
        let answer = site.ask(json!({ "question": question, "leagueId": "l" }));
        let run = hear(&mut computer).await;
        assert!(run["user"].as_str().unwrap().contains("private question"));
        reply["id"] = run["id"].clone();
        say(&mut computer, reply).await;
        statuses.push(answer.await.unwrap().0);
    }
    assert_eq!(statuses[0], 200);
    let traces = traces.lock().unwrap();
    assert_eq!(traces.len(), 6, "a start and an end for each question");
    assert!(traces.iter().all(|t| t.1 == "trace-key"));
    let text = format!("{traces:?}");
    for secret in ["private", "Josh", "Allen", "allen", "Evidence JSON", "example.test", "CODE", "untrusted"] {
        assert!(!text.contains(secret), "{secret} left the site: {text}");
    }
    let (start, end) = (&traces[0].2, &traces[1].2);
    assert_eq!(traces[0].0, "POST /runs");
    assert_eq!(traces[1].0, format!("PATCH /runs/{}", start["id"].as_str().unwrap()));
    assert_eq!(start["session_name"], "Playbook Assistant");
    assert_eq!(start["inputs"]["questionChars"], question.len());
    assert_eq!(start["inputs"]["hasLeague"], true);
    assert_eq!(start["inputs"]["tools"][0], "get_league_context");
    assert_eq!(start["extra"]["metadata"]["privacy"], "metadata-only");
    assert_eq!(
        end["outputs"],
        json!({ "status": "success", "statusCode": null, "inputTokens": 0, "outputTokens": 0, "answerChars": 14 })
    );
    for (trace, status) in [(&traces[3].2, statuses[1]), (&traces[5].2, statuses[2])] {
        assert!(status >= 500);
        assert_eq!((&trace["outputs"]["status"], &trace["outputs"]["statusCode"]), (&json!("error"), &json!(status)));
        assert_eq!(trace["error"], format!("Assistant error ({status})"));
    }
}

#[tokio::test]
async fn a_tracing_failure_never_fails_the_answer() {
    let on = [
        ("PLAYBOOK_LANGSMITH_TRACING", "true"),
        ("LANGSMITH_ENDPOINT", "http://127.0.0.1:1"),
        ("LANGSMITH_API_KEY", "trace-key"),
    ];
    let site = Site::open_with(&on, offline()).await;
    let mut computer = site.pair().await;
    let answer = site.ask(json!({ "question": "Explain Playbook projections" }));
    let run = hear(&mut computer).await;
    say(&mut computer, json!({ "type": "answer", "id": run["id"], "text": "Fine." })).await;
    let (status, answer) = answer.await.unwrap();
    assert_eq!((status, &answer["answer"]), (200, &json!("Fine.")));
}

/// Choices saved by older versions are ignored and kept as they are.
#[tokio::test]
async fn without_an_ai_only_free_answers_work() {
    let site = Site::open_with(&[("ASSISTANT_HELPER", "false")], offline()).await;
    site.db.execute("INSERT INTO assistant_credentials VALUES('a','openrouter','auto','sealed','1234','oauth',10)", &[]).await.unwrap();
    for mode in ["langchain", "byom"] {
        site.db.execute("DELETE FROM assistant_preferences", &[]).await.unwrap();
        site.db.execute("INSERT INTO assistant_preferences VALUES('a',?,NULL,NULL,NULL,12)", &[mode.into()]).await.unwrap();
        let (_, status) = site.call("a", "assistant/status", None).await;
        assert_eq!((&status["mode"], &status["configured"], &status["provider"]), (&json!("none"), &json!(false), &json!(null)));
        for (choice, refused) in [(json!({ "mode": mode }), 400), (json!({ "mode": "cli", "provider": "codex" }), 403)] {
            assert_eq!(site.post("a", "assistant/providers/select", choice).await.0, refused);
        }
        let (status, answer) = site.post("a", "assistant", json!({ "question": "Explain Playbook projections" })).await;
        assert_eq!((status, &answer["code"]), (409, &json!("NO_AI_CONNECTED")));
        assert_eq!(site.count(&format!("assistant_preferences WHERE mode='{mode}' AND updated=12")).await, 1);
    }
    assert_eq!(site.count("assistant_credentials WHERE secret='sealed'").await, 1);
    for (question, task, mode) in [("What can you do?", "help", "capabilities"), ("Write Python code for NFL trades", "", "scope_refusal")] {
        let mut body = json!({ "question": question });
        if !task.is_empty() {
            body["task"] = json!(task);
        }
        assert_eq!(site.post("a", "assistant", body).await.1["mode"], mode);
    }
}

/// `assistant-helper.test.mjs`: a paired computer belongs to one person and can be forgotten.
#[tokio::test]
async fn a_paired_computer_belongs_to_one_person() {
    let site = Site::open().await;
    let mut computer = site.pair().await;
    assert_eq!(site.call("b", "assistant/providers", None).await.1["devices"], json!([]));
    let (status, _) = site.post("b", "assistant", json!({ "question": "Explain Playbook projections" })).await;
    assert_eq!(status, 409);
    assert_eq!(site.post("a", "auth/logout-all", json!({})).await.0, 200);
    assert_eq!(site.count("helper_devices").await, 0);
    drop(computer.close(None).await);
}
