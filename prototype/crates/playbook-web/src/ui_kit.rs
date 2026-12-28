//! Small behaviours laid over existing markup: the undo toast, loading text,
//! count-up values and arrow keys in segmented buttons.

use std::cell::RefCell;
use std::rc::Rc;

use web_sys::Element;

use crate::dom::{
    active_element, attr, by_id, class, closest, create, data, doc, find, find_all, fixed, focus, frame,
    key_of, on, on_document, page_all, q, same, target_element, text_of, Timer,
};
use crate::hooks::after_render;

type Undo = Rc<dyn Fn() -> bool>;

/// The undo toast on screen. Dropping it cancels its timer.
struct Offer {
    undo: Undo,
    _hide: Option<Timer>,
}

thread_local! {
    static OFFER: RefCell<Option<Offer>> = const { RefCell::new(None) };
}

fn hide_toast() {
    OFFER.take();
    if let Some(toast) = q(".op-toast") {
        class(&toast, "is-on", false);
    }
}

fn toast_element() -> Element {
    if let Some(toast) = q(".op-toast") {
        return toast;
    }
    let toast = create("div", "op-toast");
    attr(&toast, "role", "status");
    attr(&toast, "aria-live", "polite");
    on(&toast, "click", |event| {
        let pressed = target_element(&event).is_some_and(|t| closest(&t, "button").is_some());
        let undo = OFFER.with_borrow(|o| o.as_ref().map(|o| o.undo.clone())).filter(|_| pressed);
        let Some(undo) = undo else { return };
        let undone = undo();
        hide_toast();
        if let Some(text) = q(".op-toast span").filter(|_| !undone) {
            text.set_text_content(Some("Undo no longer available"));
        }
    });
    if let Some(body) = doc().body() {
        let _ = body.append_child(&toast);
    }
    toast
}

/// Shows `message` with an Undo button for six seconds. `undo` returns false
/// when the change can no longer be taken back.
pub fn offer_undo(message: &str, undo: impl Fn() -> bool + 'static) {
    let toast = toast_element();
    toast.set_inner_html(r#"<span></span><button type="button">Undo</button>"#);
    if let Some(text) = find(&toast, "span") {
        text.set_text_content(Some(message));
    }
    frame(move |_| class(&toast, "is-on", true));
    OFFER.set(Some(Offer { undo: Rc::new(undo), _hide: Timer::once(6000.0, hide_toast) }));
}

/// "Loading…" paragraphs shimmer while a page fetches.
fn loading_text() {
    let Some(page) = by_id("platform-page") else { return };
    let Some(only) = page.first_element_child().filter(|_| page.child_element_count() == 1) else { return };
    let text = text_of(&page).trim().to_string();
    if only.tag_name() != "P" || !text.to_lowercase().starts_with("loading") || find(&page, ".pb-shimmer-text").is_some() {
        return;
    }
    class(&only, "op-loading-text", true);
    class(&only, "pb-shimmer-wrap", true);
    only.set_inner_html(r#"<span class="pb-shimmer-text"></span>"#);
    if let Some(span) = find(&only, "span") {
        span.set_text_content(Some(&text));
    }
}

fn show_counts() {
    for el in page_all("[data-countup]:not([data-counted])") {
        attr(&el, "data-counted", "1");
        let digits = data(&el, "decimals").parse().unwrap_or(0);
        if let Ok(value) = data(&el, "countup").trim().parse::<f64>() {
            el.set_text_content(Some(&fixed(value, digits)));
        }
    }
}

/// Left and right arrows move between the buttons of a segmented group.
fn segment_keys(event: &web_sys::Event) {
    let step = match key_of(event).as_str() {
        "ArrowLeft" => -1,
        "ArrowRight" => 1,
        _ => return,
    };
    let groups = ".tabs[role=group],.op-seg[role=group],.op-role-switch[role=group]";
    let Some(group) = target_element(event).and_then(|t| closest(&t, groups)) else { return };
    let items = find_all(&group, "button:not(:disabled)");
    let Some(at) = items.iter().position(|b| same(Some(b), active_element().as_ref())) else { return };
    event.prevent_default();
    let next = (at as i32 + step).rem_euclid(items.len() as i32);
    focus(&items[next as usize]);
}

pub fn start() {
    after_render(loading_text);
    after_render(|| {
        frame(|_| show_counts());
    });
    on_document("keydown", |event| segment_keys(&event));

}
