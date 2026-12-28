//! Scroll-driven presentation: panels below the fold rise in once per page visit, and
//! the landing page's how-it-works steps follow the scroll position.

use std::cell::{Cell, RefCell};

use js_sys::Array;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{Element, IntersectionObserver, IntersectionObserverEntry, IntersectionObserverInit};

use crate::api::now_ms;
use crate::dom::{
    after, attr, class, find, find_all, has_class, motion_off, on_window, page_all, q, rect, root, style, unstyle, win,
    within, Timer,
};
use crate::hooks;

const REVEAL: &str = ".op-stat,.platform-card,.panel,.home-feature,.pb-reveal,.op-scoreboard,.ld-tile,.nfl-roster-row,.nfl-duel-row,.nfl-section-title,.nfl-bench";
/// How long after a page opens its content may still be hidden for a reveal.
const WINDOW_MS: f64 = 2500.0;
/// Lets the page settle before anything is measured.
const SETTLE_MS: f64 = 400.0;

/// Reports elements that come into view, until dropped.
struct Sight {
    observer: IntersectionObserver,
    _callback: Closure<dyn FnMut(Array, IntersectionObserver)>,
}

impl Sight {
    fn new(margin: &str, threshold: f64, mut seen: impl FnMut(Vec<Element>, &IntersectionObserver) + 'static) -> Option<Self> {
        let callback = Closure::<dyn FnMut(Array, IntersectionObserver)>::new(move |entries: Array, observer| {
            let entries = entries.iter().map(JsCast::unchecked_into::<IntersectionObserverEntry>);
            seen(entries.filter(|e| e.is_intersecting()).map(|e| e.target()).collect(), &observer);
        });
        let options = IntersectionObserverInit::new();
        options.set_root_margin(margin);
        options.set_threshold(&threshold.into());
        let observer = IntersectionObserver::new_with_options(callback.as_ref().unchecked_ref(), &options).ok()?;
        Some(Self { observer, _callback: callback })
    }
}

impl Drop for Sight {
    fn drop(&mut self) {
        self.observer.disconnect();
    }
}

thread_local! {
    static ARMED_UNTIL: Cell<f64> = const { Cell::new(0.0) };
    static SETTLE: RefCell<Option<Timer>> = const { RefCell::new(None) };
    static PANELS: RefCell<Option<Sight>> = const { RefCell::new(None) };
    /// Present only while the landing page is open.
    static STEPS: RefCell<Option<Sight>> = const { RefCell::new(None) };
}

/// Starts a page visit. Later redraws of the same page never hide content.
fn arm() {
    ARMED_UNTIL.set(now_ms() + WINDOW_MS);
    PANELS.set(Sight::new("0px 0px -8% 0px", 0.08, |seen, observer| {
        for (i, el) in seen.into_iter().enumerate() {
            observer.unobserve(&el);
            style(&el, "transition-delay", &format!("{}ms", i.min(5) * 70));
            class(&el, "pb-rv-in", true);
            after(900, move || show(&el));
        }
    }));
}

fn show(el: &Element) {
    class(el, "pb-rv", false);
    class(el, "pb-rv-in", false);
    unstyle(el, "transition-delay");
}

fn hide_below_fold() {
    if motion_off() || now_ms() > ARMED_UNTIL.get() || has_class(&root(), "in-frame") {
        return;
    }
    let fold = win().inner_height().ok().and_then(|h| h.as_f64()).unwrap_or(0.0);
    PANELS.with_borrow(|panels| {
        let Some(panels) = panels else { return };
        for el in page_all(REVEAL) {
            if el.has_attribute("data-rv") {
                continue;
            }
            attr(&el, "data-rv", "1");
            let place = rect(&el);
            if place.top() >= fold && place.height() > 0.0 && !within(&el, "dialog") && !within(&el, ".pb-rv") {
                class(&el, "pb-rv", true);
                panels.observer.observe(&el);
            }
        }
    });
}

fn follow_steps() {
    let Some(how) = q(".ld-how") else {
        STEPS.set(None);
        return;
    };
    if how.has_attribute("data-pb") {
        return;
    }
    let Some(stage) = find(&how, ".ld-stage") else { return };
    attr(&how, "data-pb", "1");
    let steps = find_all(&how, ".ld-step");
    if motion_off() {
        attr(&stage, "data-active", "2");
        steps.iter().for_each(|step| class(step, "is-active", true));
        return;
    }
    let activate = |steps: &[Element], stage: &Element, active: usize| {
        attr(stage, "data-active", &active.to_string());
        steps.iter().enumerate().for_each(|(i, step)| class(step, "is-active", i == active));
    };
    activate(&steps, &stage, 0);
    class(&how, "ld-js", true);
    let watched = steps.clone();
    let sight = Sight::new("-45% 0px -45% 0px", 0.0, move |seen, _| {
        for step in seen {
            if let Some(i) = steps.iter().position(|s| *s == step) {
                activate(&steps, &stage, i);
            }
        }
    });
    if let Some(sight) = &sight {
        watched.iter().for_each(|step| sight.observer.observe(step));
    }
    STEPS.set(sight);
}

pub fn start() {
    arm();
    on_window("hashchange", |_| arm());
    hooks::after_render(|| {
        follow_steps();
        if now_ms() <= ARMED_UNTIL.get() {
            SETTLE.set(Timer::once(SETTLE_MS, hide_below_fold));
        }
    });
}
