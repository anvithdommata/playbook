//! Browser helpers on top of `saved::util`: element handlers, microtasks,
//! animation frames, Web Animations and small HTML pieces.

use playbook_core::sample::{has_local_portrait, team_palette};
use serde_json::Value;
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{Document, Element, Event, HtmlElement, KeyboardEvent, Window};

pub use crate::api::{by_id, id_of};
pub use crate::saved::util::{
    active_element, closest, data, emit, esc, find, find_all, fixed, focus, focus_quietly, hash, on_document,
    on_document_capture, page_all, page_hidden, set_disabled, set_hidden, set_text, set_value, target_element,
    value_of, Timer,
};

pub fn win() -> Window {
    web_sys::window().expect("the app runs in a browser window")
}

pub fn doc() -> Document {
    win().document().expect("the app runs in a document")
}

pub fn root() -> HtmlElement {
    doc().document_element().expect("the document has a root").unchecked_into()
}

pub fn q(selector: &str) -> Option<Element> {
    doc().query_selector(selector).ok().flatten()
}

pub fn html(el: &Element) -> &HtmlElement {
    el.unchecked_ref()
}

pub fn text_of(el: &Element) -> String {
    el.text_content().unwrap_or_default()
}

pub fn attr(el: &Element, name: &str, value: &str) {
    let _ = el.set_attribute(name, value);
}

pub fn unattr(el: &Element, name: &str) {
    let _ = el.remove_attribute(name);
}

/// Writes text only when it changed, so screen readers and observers stay quiet.
pub fn sync_text(el: &Element, text: &str) {
    if text_of(el) != text {
        el.set_text_content(Some(text));
    }
}

pub fn class(el: &Element, name: &str, on: bool) {
    let _ = el.class_list().toggle_with_force(name, on);
}

pub fn has_class(el: &Element, name: &str) -> bool {
    el.class_list().contains(name)
}

pub fn style(el: &Element, name: &str, value: &str) {
    let _ = html(el).style().set_property(name, value);
}

pub fn unstyle(el: &Element, name: &str) {
    let _ = html(el).style().remove_property(name);
}

pub fn create(tag: &str, class: &str) -> Element {
    let el = doc().create_element(tag).expect("valid tag name");
    if !class.is_empty() {
        el.set_class_name(class);
    }
    el
}

pub fn before(el: &Element, position: &str, markup: &str) {
    let _ = el.insert_adjacent_html(position, markup);
}

pub fn within(el: &Element, selector: &str) -> bool {
    closest(el, selector).is_some()
}

pub fn contains(el: &Element, other: Option<&Element>) -> bool {
    other.is_some_and(|o| el.contains(Some(o)))
}

pub fn same(a: Option<&Element>, b: Option<&Element>) -> bool {
    matches!((a, b), (Some(a), Some(b)) if a.is_same_node(Some(b)))
}

pub fn css_escape(s: &str) -> String {
    web_sys::css::escape(s)
}

pub fn js_get(target: &JsValue, key: &str) -> JsValue {
    js_sys::Reflect::get(target, &key.into()).unwrap_or(JsValue::UNDEFINED)
}

pub fn js_call(target: &JsValue, method: &str, args: &js_sys::Array) -> Option<JsValue> {
    js_get(target, method).dyn_into::<js_sys::Function>().ok()?.apply(target, args).ok()
}

/// Attaches a handler that lives as long as its element.
pub fn on(target: &JsValue, name: &str, handler: impl Fn(Event) + 'static) {
    let callback = Closure::<dyn Fn(Event)>::new(handler).into_js_value();
    if let Some(target) = target.dyn_ref::<web_sys::EventTarget>() {
        let _ = target.add_event_listener_with_callback(name, callback.unchecked_ref());
    }
}

/// Like `on`, for listeners that must be able to cancel touch or pointer scrolling.
pub fn on_active(target: &JsValue, name: &str, handler: impl Fn(Event) + 'static) {
    let callback = Closure::<dyn Fn(Event)>::new(handler).into_js_value();
    if let Some(target) = target.dyn_ref::<web_sys::EventTarget>() {
        let options = web_sys::AddEventListenerOptions::new();
        options.set_passive(false);
        let _ = target.add_event_listener_with_callback_and_add_event_listener_options(
            name,
            callback.unchecked_ref(),
            &options,
        );
    }
}

/// Adds a page-lifetime window listener. Call once at start-up only.
pub fn on_window(name: &str, handler: impl Fn(Event) + 'static) {
    on(&win(), name, handler);
}

pub fn key_of(event: &Event) -> String {
    event.dyn_ref::<KeyboardEvent>().map(KeyboardEvent::key).unwrap_or_default()
}

pub fn microtask(f: impl FnOnce() + 'static) {
    win().queue_microtask(Closure::once_into_js(f).unchecked_ref());
}

pub fn after(ms: i32, f: impl FnOnce() + 'static) -> i32 {
    win()
        .set_timeout_with_callback_and_timeout_and_arguments_0(Closure::once_into_js(f).unchecked_ref(), ms)
        .unwrap_or(0)
}

pub fn frame(f: impl FnOnce(f64) + 'static) -> i32 {
    let callback = Closure::once_into_js(move |t: f64| f(t));
    win().request_animation_frame(callback.unchecked_ref()).unwrap_or(0)
}

pub fn media(query: &str) -> bool {
    win().match_media(query).ok().flatten().is_some_and(|m| m.matches())
}

/// Runs `handler` whenever a media query starts or stops matching. Start-up only.
pub fn on_media(query: &str, handler: impl Fn() + 'static) {
    if let Some(list) = win().match_media(query).ok().flatten() {
        on(&list, "change", move |_| handler());
        // The list must stay reachable or its listener is dropped with it.
        std::mem::forget(list);
    }
}

pub fn motion_off() -> bool {
    media("(prefers-reduced-motion: reduce)") || root().get_attribute("data-motion").as_deref() == Some("off")
}

pub const EASE: &str = "cubic-bezier(.22,1,.36,1)";

/// Starts a Web Animation. `frames` and `options` are the plain JSON the browser takes.
pub fn animate(el: &Element, frames: Value, options: Value) -> Option<web_sys::Animation> {
    let parse = |v: Value| js_sys::JSON::parse(&v.to_string()).unwrap_or(JsValue::UNDEFINED);
    js_call(el, "animate", &js_sys::Array::of2(&parse(frames), &parse(options)))?.dyn_into().ok()
}

pub fn rect(el: &Element) -> web_sys::DomRect {
    el.get_bounding_client_rect()
}

pub fn connected(el: &Element) -> bool {
    el.is_connected()
}

pub fn dialog_open() -> bool {
    q("dialog[open]").is_some()
}

/// Opens a modal `<dialog>`; an already open one is left as it is. Every
/// dialog opens here, so saved dialogs always get their phone sheet.
pub fn show_dialog(dialog: &Element) {
    if let Some(d) = dialog.dyn_ref::<web_sys::HtmlDialogElement>() {
        if !d.open() {
            let opener = crate::sheet::opener();
            let _ = d.show_modal();
            crate::sheet::opened(dialog, opener);
        }
    }
}

pub fn close_dialog(dialog: &Element) {
    if let Some(d) = dialog.dyn_ref::<web_sys::HtmlDialogElement>() {
        if d.open() {
            d.close();
        }
    }
}

pub fn initials(name: &str) -> String {
    name.split(' ').filter_map(|part| part.chars().next()).take(2).collect()
}

pub fn portrait_img(id: &str) -> String {
    if has_local_portrait(id) {
        format!(r#"<img src="portraits/{}.jpg" alt="" loading="lazy" onerror="this.remove()">"#, esc(id))
    } else {
        String::new()
    }
}

/// Primary, secondary and text colours of an NFL team.
pub fn palette(team: &str) -> (&'static str, &'static str, &'static str) {
    team_palette(team)
}

pub fn plural(n: usize) -> &'static str {
    if n == 1 {
        ""
    } else {
        "s"
    }
}

pub fn pick(on: bool, yes: &str, no: &str) -> String {
    if on { yes } else { no }.to_string()
}
