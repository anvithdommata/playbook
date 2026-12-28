//! NFL scoreboard and news below the saved-league pages.

use std::cell::{Cell, RefCell};

use serde_json::Value;
use wasm_bindgen_futures::spawn_local;
use web_sys::Element;

use crate::api::{api_get, by_id, document};

use super::util::*;

const LIVE_REFRESH_MS: f64 = 60000.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Idle,
    Loading,
    Ready,
    Refreshing,
    Failed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Event {
    Load,
    Refresh,
    Loaded,
    Fail,
    Reset,
}

impl Phase {
    /// `None` when the event does not apply now.
    fn next(self, event: Event) -> Option<Self> {
        match (self, event) {
            (_, Event::Reset) => Some(Self::Idle),
            (Self::Idle | Self::Failed, Event::Load) => Some(Self::Loading),
            (Self::Ready, Event::Refresh) => Some(Self::Refreshing),
            (Self::Loading | Self::Refreshing, Event::Loaded) => Some(Self::Ready),
            (Self::Loading | Self::Refreshing, Event::Fail) => Some(Self::Failed),
            (Self::Loading | Self::Ready | Self::Refreshing, Event::Load)
            | (Self::Idle | Self::Loading | Self::Refreshing | Self::Failed, Event::Refresh)
            | (Self::Idle | Self::Ready | Self::Failed, Event::Loaded | Event::Fail) => None,
        }
    }
}

thread_local! {
    static PHASE: Cell<Phase> = const { Cell::new(Phase::Idle) };
    /// Goes up when the page changes, so a late answer for the old page is dropped.
    static PAGE: Cell<u32> = const { Cell::new(0) };
    static TIMER: RefCell<Option<Timer>> = const { RefCell::new(None) };
}

fn step(event: Event) -> bool {
    let next = PHASE.get().next(event);
    if let Some(next) = next {
        PHASE.set(next);
    }
    next.is_some()
}

/// The page is being replaced.
pub fn reset() {
    TIMER.take();
    PAGE.set(PAGE.get() + 1);
    step(Event::Reset);
}

pub fn on_page_mounted() {
    if by_id("football-panel").is_none() {
        mount();
    }
}

pub fn on_visible() {
    if by_id("saved-dialog").is_none() {
        mount();
    }
}

fn mount() {
    TIMER.take();
    let Some(body) = by_id("saved-page-body") else { return };
    if by_id("football-panel").is_none() {
        let Some(panel) = document().and_then(|d| d.create_element("section").ok()) else { return };
        panel.set_id("football-panel");
        panel.set_class_name("panel football-panel");
        let _ = body.append_child(&panel);
        PAGE.set(PAGE.get() + 1);
        step(Event::Reset);
    }
    update();
}

pub fn on_click(target: &Element) {
    if closest(target, "#football-panel button").is_some() {
        update();
    }
}

fn update() {
    TIMER.take();
    let Some(panel) = by_id("football-panel") else { return };
    let event = if PHASE.get() == Phase::Ready { Event::Refresh } else { Event::Load };
    if !step(event) {
        return;
    }
    if PHASE.get() == Phase::Loading {
        panel.set_inner_html("<h2>NFL scoreboard</h2><p>Loading schedule and provider scores…</p>");
    }
    let page = PAGE.get();
    spawn_local(async move {
        let result = api_get("/football").await;
        if PAGE.get() != page {
            return;
        }
        if !panel.is_connected() {
            step(Event::Reset);
            return;
        }
        match result {
            Ok(feed) => {
                panel.set_inner_html(&feed_html(&feed));
                step(Event::Loaded);
                if feed.at("games").list().iter().any(|g| g.s("state") == "in") {
                    TIMER.set(Timer::once(LIVE_REFRESH_MS, || {
                        if !page_hidden() {
                            update();
                        }
                    }));
                }
            }
            Err(e) => {
                panel.set_inner_html(&format!(
                    r#"<h2>NFL scoreboard unavailable</h2><p>{}</p><button class="button">Retry</button>"#,
                    esc(&e.message)
                ));
                step(Event::Fail);
            }
        }
    });
}

fn time(v: &Value) -> String {
    if v.is_string() && millis(v).is_some() { esc(&date_time(v)) } else { "Time unavailable".into() }
}

fn feed_html(feed: &Value) -> String {
    let games = each(feed.at("games").list(), |g| {
        let teams: Vec<String> = g
            .at("teams")
            .list()
            .iter()
            .map(|t| format!("{} {}", t.e("team"), if t.at("score").is_null() { "—".into() } else { t.e("score") }))
            .collect();
        format!(
            "<article><small>{}</small><h3>{}</h3><p>{}</p></article>",
            g.e("detail"),
            teams.join(" &nbsp; / &nbsp; "),
            time(g.at("kickoff"))
        )
    });
    let articles = feed.at("articles").list();
    let news = each(&articles[..articles.len().min(5)], |a| {
        let url = a.s("url");
        let headline = if url.starts_with("https://") || url.starts_with("http://") {
            format!(r#"<a href="{}" target="_blank" rel="noopener noreferrer">{}</a>"#, esc(&url), a.e("headline"))
        } else {
            a.e("headline")
        };
        format!("<li>{headline}<time>{}</time></li>", time(a.at("published")))
    });
    format!(
        r#"<div class="saved-section-heading"><h2>NFL scoreboard · Week {}</h2><button class="button small" data-football-refresh>Refresh NFL feed</button></div><div class="football-games">{}</div>{}<p class="source-note">ESPN NFL scoreboard and news · fetched {}{}. NFL game scores are separate from finalized fantasy scoring. Refreshes every minute during live games while this tab is visible.</p>"#,
        feed.e("week"),
        if games.is_empty() { "<p>No games returned by the schedule source.</p>".into() } else { games },
        when(
            !news.is_empty(),
            format!(r#"<h3 class="football-news-title">Latest NFL news</h3><ul class="football-news">{news}</ul>"#)
        ),
        time(feed.at("retrievedAt")),
        when(feed.has("stale"), format!(" · STALE: {}", feed.e("error")))
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_running_request_blocks_another() {
        assert_eq!(Phase::Idle.next(Event::Load), Some(Phase::Loading));
        assert_eq!(Phase::Loading.next(Event::Load), None);
        assert_eq!(Phase::Loading.next(Event::Loaded), Some(Phase::Ready));
        assert_eq!(Phase::Ready.next(Event::Refresh), Some(Phase::Refreshing));
        assert_eq!(Phase::Refreshing.next(Event::Fail), Some(Phase::Failed));
        assert_eq!(Phase::Failed.next(Event::Load), Some(Phase::Loading));
        assert_eq!(Phase::Idle.next(Event::Loaded), None);
    }
}
