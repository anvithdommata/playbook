//! "Trending on Sleeper": league-wide add and drop counts for the last day. It names
//! the source and fetch time, and never ranks players or claims anyone is available.

use std::cell::RefCell;

use serde_json::{json, Value};
use wasm_bindgen_futures::spawn_local;

use crate::api::{api_get_within, now_ms, query_selector};
use crate::dom::{before, esc, find, on_document, page_all, root, target_element, within};
use crate::hooks;
use crate::saved::util::{date_time_with, grouped, millis, to_number, Json};

const SLOT: &str = "[data-trending-slot]";
const FRESH_MS: f64 = 300_000.0;
const HEAD: &str =
    r#"<div class="pb-trend-head"><span class="eyebrow">Last 24 hours</span><h2>Trending on Sleeper</h2></div>"#;

#[derive(Debug, Clone, PartialEq)]
struct Counts {
    body: Value,
    loaded_at: f64,
}

/// The last good counts stay on screen while they reload or when a reload fails.
#[derive(Debug, Clone, PartialEq)]
enum Feed {
    Idle,
    Loading(Option<Counts>),
    Ready(Counts),
    Failed(Option<Counts>),
}

impl Feed {
    /// Loads on first use and again after five minutes. A failure waits for Retry.
    fn is_due(&self, now: f64) -> bool {
        match self {
            Self::Idle => true,
            Self::Ready(counts) => now - counts.loaded_at > FRESH_MS,
            Self::Loading(_) | Self::Failed(_) => false,
        }
    }

    fn load(&self) -> Option<Self> {
        match self {
            Self::Idle => Some(Self::Loading(None)),
            Self::Ready(counts) => Some(Self::Loading(Some(counts.clone()))),
            Self::Failed(last) => Some(Self::Loading(last.clone())),
            Self::Loading(_) => None,
        }
    }

    fn settle(&self, reply: Option<Value>, now: f64) -> Self {
        let Self::Loading(last) = self else { return self.clone() };
        match reply.filter(|b| b.at("adds").is_array() && b.at("drops").is_array()) {
            Some(body) => Self::Ready(Counts { body, loaded_at: now }),
            None => Self::Failed(last.clone()),
        }
    }

    fn counts(&self) -> Option<&Counts> {
        match self {
            Self::Idle => None,
            Self::Ready(counts) => Some(counts),
            Self::Loading(last) | Self::Failed(last) => last.as_ref(),
        }
    }
}

thread_local! {
    static FEED: RefCell<Feed> = const { RefCell::new(Feed::Idle) };
}

/// What the browser and the player pool supply, so drawing itself stays testable.
struct Shown {
    known: fn(&str) -> bool,
    time: fn(&Value) -> String,
    count: fn(f64) -> String,
}

fn row(p: &Value, rank: usize, sign: &str, shown: &Shown) -> String {
    let id = p.s("playbookId");
    let name = if !id.is_empty() && (shown.known)(&id) {
        format!(r#"<button type="button" class="player-name" data-detail="{}">{}</button>"#, esc(&id), p.e("name"))
    } else {
        format!("<span>{}</span>", p.e("name"))
    };
    let position = if p.has("position") { p.e("position") } else { "—".into() };
    format!(
        r#"<li><span class="pb-trend-rank">{rank}</span>{name}<span class="pb-trend-pos">{position}</span><span class="pb-trend-count">{sign}{}</span></li>"#,
        (shown.count)(to_number(p.at("count")))
    )
}

fn list(title: &str, rows: &[Value], sign: &str, shown: &Shown) -> String {
    let body = if rows.is_empty() {
        r#"<p class="source-note">Sleeper returned no players.</p>"#.into()
    } else {
        let rows: String = rows.iter().take(8).enumerate().map(|(i, p)| row(p, i + 1, sign, shown)).collect();
        format!("<ol>{rows}</ol>")
    };
    format!(r#"<div class="pb-trend-col"><h3>{title}</h3>{body}</div>"#)
}

fn html(feed: &Feed, shown: &Shown) -> String {
    let failed = matches!(feed, Feed::Failed(_));
    let Some(Counts { body, .. }) = feed.counts() else {
        return if failed {
            format!(r#"{HEAD}<p class="source-note">Sleeper trending data is unavailable right now. Nothing is shown in its place.</p><button type="button" class="button small" data-trending-retry>Retry</button>"#)
        } else {
            format!(r#"{HEAD}<p class="pb-shimmer-wrap"><span class="pb-shimmer-text">Loading Sleeper trends…</span></p>"#)
        };
    };
    let stale = if body.has("stale") || failed { " · <strong>Stale:</strong> the latest refresh failed" } else { "" };
    format!(
        r#"{HEAD}<div class="pb-trend-grid">{}{}</div><p class="source-note">{} add/drop counts across all Sleeper leagues · fetched {}{stale}. {}</p>"#,
        list("Most added", body.at("adds").list(), "+", shown),
        list("Most dropped", body.at("drops").list(), "−", shown),
        if body.has("provider") { body.e("provider") } else { "Sleeper".into() },
        esc(&(shown.time)(body.at("retrievedAt"))),
        body.e("note"),
    )
}

fn fetched(at: &Value) -> String {
    match millis(at) {
        Some(_) => date_time_with(at, &json!({"weekday": "short", "hour": "numeric", "minute": "2-digit"})),
        None => "time unavailable".into(),
    }
}

/// A name opens a card only for a player this app knows.
fn known(id: &str) -> bool {
    crate::sample_live::player(id).is_some()
}

fn paint() {
    thread_local! {
        static SHOWN: RefCell<String> = const { RefCell::new(String::new()) };
    }
    let slots = page_all(SLOT);
    if slots.is_empty() {
        return;
    }
    let next = FEED.with_borrow(|feed| html(feed, &Shown { known, time: fetched, count: grouped }));
    let changed = SHOWN.replace(next.clone()) != next;
    for slot in slots {
        if changed || slot.child_element_count() == 0 {
            slot.set_inner_html(&next);
            hooks::content_changed();
        }
    }
}

fn load() {
    let started = FEED.with_borrow_mut(|feed| feed.load().map(|next| *feed = next).is_some());
    if !started {
        return;
    }
    paint();
    spawn_local(async {
        let reply = api_get_within("/trending", 15_000).await.ok();
        FEED.with_borrow_mut(|feed| *feed = feed.settle(reply, now_ms()));
        paint();
    });
}

fn ensure() {
    let Some(content) = query_selector("#content") else { return };
    if root().get_attribute("data-page").as_deref() == Some("players") && find(&content, SLOT).is_none() {
        if let Some(table) = find(&content, ".table-panel") {
            let slot = r#"<section class="panel pb-trending" data-trending-slot aria-live="polite"></section>"#;
            before(&table, "afterend", slot);
        }
    }
    if find(&content, SLOT).is_none() {
        return;
    }
    paint();
    if FEED.with_borrow(|feed| feed.is_due(now_ms())) {
        load();
    }
}

pub fn start() {
    hooks::after_render(ensure);
    on_document("click", |e| {
        if target_element(&e).is_some_and(|t| within(&t, "[data-trending-retry]")) {
            load();
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draw(feed: &Feed) -> String {
        html(feed, &Shown { known: |id| id == "allen", time: |_| "Sun 1:00 PM".into(), count: |n| n.to_string() })
    }

    fn reply() -> Value {
        json!({"adds": [{"name": "Josh <Allen>", "position": "QB", "count": 1200, "playbookId": "allen"},
            {"name": "Someone Else", "count": 5, "playbookId": "nobody"}], "drops": [], "note": "Counts only."})
    }

    #[test]
    fn a_failed_first_load_offers_retry_and_shows_no_numbers() {
        let failed = Feed::Loading(None).settle(None, 0.0);
        let shown = draw(&failed);
        assert!(shown.contains("data-trending-retry") && !shown.contains("pb-trend-grid"));
        assert!(!failed.is_due(f64::MAX), "a failure waits for the visitor");
        assert_eq!(failed.load(), Some(Feed::Loading(None)));
    }

    #[test]
    fn a_failed_refresh_keeps_the_old_counts_marked_stale() {
        let ready = Feed::Loading(None).settle(Some(reply()), 1000.0);
        assert!(!ready.is_due(1000.0 + FRESH_MS) && ready.is_due(1001.0 + FRESH_MS));
        let failed = ready.load().unwrap().settle(None, 2000.0);
        let shown = draw(&failed);
        assert!(shown.contains("Stale:") && shown.contains("+1200"));
    }

    #[test]
    fn only_known_players_open_a_card_and_text_is_escaped() {
        let shown = draw(&Feed::Loading(None).settle(Some(reply()), 0.0));
        assert_eq!(shown.matches("data-detail=").count(), 1);
        assert!(shown.contains("Josh &lt;Allen&gt;") && shown.contains("<span>Someone Else</span>"));
        assert!(shown.contains("Sleeper returned no players."));
    }

    #[test]
    fn a_reply_without_both_lists_is_a_failure() {
        assert_eq!(Feed::Loading(None).settle(Some(json!({"adds": []})), 0.0), Feed::Failed(None));
    }
}
