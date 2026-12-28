//! Small helpers shared by the saved-league pages: JSON lookups that behave like
//! the property reads in the browser app, HTML building blocks, DOM shortcuts and
//! timers that cancel themselves when dropped.

use playbook_core::charts::escape_html;
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use web_sys::{Element, Event, HtmlButtonElement, HtmlElement, HtmlFormElement, HtmlInputElement, HtmlSelectElement, HtmlTextAreaElement};

use crate::api::{by_id, document, query_selector, window};

// --- JSON -----------------------------------------------------------------

static NULL: Value = Value::Null;

/// Reads JSON the way the page templates do: a missing field is empty, not an error.
pub trait Json {
    fn at(&self, path: &str) -> &Value;
    fn text(&self) -> String;
    /// A real, finite JSON number. Numeric strings do not count.
    fn num(&self) -> Option<f64>;
    fn yes(&self) -> bool;
    fn list(&self) -> &[Value];
    fn s(&self, path: &str) -> String {
        self.at(path).text()
    }
    /// Escaped text, ready to put into HTML.
    fn e(&self, path: &str) -> String {
        escape_html(&self.s(path))
    }
    fn n(&self, path: &str) -> Option<f64> {
        self.at(path).num()
    }
    fn has(&self, path: &str) -> bool {
        self.at(path).yes()
    }
}

impl Json for Value {
    fn at(&self, path: &str) -> &Value {
        path.split('.').fold(self, |v, key| match v {
            Value::Array(items) => key.parse::<usize>().ok().and_then(|i| items.get(i)).unwrap_or(&NULL),
            _ => v.get(key).unwrap_or(&NULL),
        })
    }

    fn text(&self) -> String {
        match self {
            Value::Null => String::new(),
            Value::String(s) => s.clone(),
            Value::Bool(b) => b.to_string(),
            Value::Number(n) => n.as_f64().map(num_text).unwrap_or_default(),
            other => other.to_string(),
        }
    }

    fn num(&self) -> Option<f64> {
        self.as_f64().filter(|n| n.is_finite())
    }

    fn yes(&self) -> bool {
        match self {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0),
            Value::String(s) => !s.is_empty(),
            Value::Array(_) | Value::Object(_) => true,
        }
    }

    fn list(&self) -> &[Value] {
        self.as_array().map(Vec::as_slice).unwrap_or(&[])
    }
}

/// `String(number)`: whole numbers have no decimal point.
pub fn num_text(n: f64) -> String {
    if n == 0.0 {
        "0".into()
    } else {
        format!("{n}")
    }
}

/// `Number(value)` for the string and number inputs the pages use.
pub fn to_number(v: &Value) -> f64 {
    match v {
        Value::String(s) if s.trim().is_empty() => 0.0,
        Value::String(s) => s.trim().parse().unwrap_or(f64::NAN),
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::Null => 0.0,
        Value::Bool(b) => f64::from(u8::from(*b)),
        Value::Array(_) | Value::Object(_) => f64::NAN,
    }
}

/// `number.toFixed(digits)`. Exact halves round away from zero, unlike Rust's formatter.
/// A whole number as an integer, so it is sent as `8` rather than `8.0`.
pub fn number(n: f64) -> Value {
    if n.fract() == 0.0 && n.abs() < 9e15 {
        json!(n as i64)
    } else {
        json!(n)
    }
}

/// `n.toLocaleString()`, with the visitor's own digit grouping.
pub fn grouped(n: f64) -> String {
    JsValue::from_f64(n).unchecked_ref::<js_sys::Object>().to_locale_string().into()
}

pub fn fixed(n: f64, digits: usize) -> String {
    if !n.is_finite() {
        return "NaN".into();
    }
    let magnitude = n.abs();
    let exact = format!("{magnitude:.80}");
    let tail = &exact[exact.find('.').unwrap_or(0) + 1 + digits..];
    let is_half = tail.starts_with('5') && tail[1..].bytes().all(|b| b == b'0');
    let rounded = if is_half { f64::from_bits(magnitude.to_bits() + 1) } else { magnitude };
    format!("{}{rounded:.digits$}", if n < 0.0 { "-" } else { "" })
}

/// One decimal, or an em dash when the value is missing.
pub fn points(v: Option<f64>) -> String {
    v.map_or_else(|| "—".into(), |n| fixed(n, 1))
}

pub fn esc(s: &str) -> String {
    escape_html(s)
}

pub fn parse_js(v: &JsValue) -> Value {
    js_sys::JSON::stringify(v)
        .ok()
        .and_then(|s| s.as_string())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null)
}

pub fn encode(s: &str) -> String {
    js_sys::encode_uri_component(s).into()
}

// --- Dates ----------------------------------------------------------------

fn date_of(v: &Value) -> Option<js_sys::Date> {
    let raw = match v {
        Value::Number(n) => JsValue::from_f64(n.as_f64()?),
        Value::String(s) => JsValue::from_str(s),
        _ => return None,
    };
    let date = js_sys::Date::new(&raw);
    date.get_time().is_finite().then_some(date)
}

fn locale(date: &js_sys::Date, options: &Value) -> String {
    let options = js_sys::JSON::parse(&options.to_string()).unwrap_or(JsValue::UNDEFINED);
    js_sys::Reflect::get(date, &"toLocaleString".into())
        .ok()
        .and_then(|f| f.dyn_into::<js_sys::Function>().ok())
        .and_then(|f| f.call2(date, &js_sys::Array::new(), &options).ok())
        .and_then(|s| s.as_string())
        .unwrap_or_default()
}

/// `new Date(value).toLocaleString()` in the visitor's own locale.
pub fn date_time(v: &Value) -> String {
    date_of(v).map_or_else(|| "Invalid Date".into(), |d| locale(&d, &json!({})))
}

pub fn date_time_with(v: &Value, options: &Value) -> String {
    date_of(v).map_or_else(|| "Invalid Date".into(), |d| locale(&d, options))
}

/// "Dec 28, 1:05 PM"
pub fn short_time(v: &Value) -> String {
    date_time_with(v, &json!({"month":"short","day":"numeric","hour":"numeric","minute":"2-digit"}))
}

/// Milliseconds for a timestamp or ISO string.
pub fn millis(v: &Value) -> Option<f64> {
    date_of(v).map(|d| d.get_time())
}

// --- HTML -----------------------------------------------------------------

pub fn each<T>(items: &[T], f: impl Fn(&T) -> String) -> String {
    items.iter().map(f).collect()
}

pub fn when(on: bool, html: impl Into<String>) -> String {
    if on {
        html.into()
    } else {
        String::new()
    }
}

pub fn banner(text: &str) -> String {
    format!("<div class=\"info-banner\">{}</div>", esc(text))
}

/// A required input with its label.
pub fn field(label: &str, name: &str, kind: &str, extra: &str) -> String {
    format!("<label>{label}<input name=\"{name}\" type=\"{kind}\" required {extra}></label>")
}

pub fn initials(name: &str) -> String {
    name.split(' ').filter_map(|part| part.chars().next()).take(2).collect()
}

pub fn portrait_url(id: &str) -> Option<String> {
    playbook_core::sample::has_local_portrait(id).then(|| format!("portraits/{id}.jpg"))
}

// --- DOM ------------------------------------------------------------------

pub fn find_all(root: &Element, selector: &str) -> Vec<Element> {
    root.query_selector_all(selector).map(|list| nodes(&list)).unwrap_or_default()
}

pub fn page_all(selector: &str) -> Vec<Element> {
    document()
        .and_then(|d| d.query_selector_all(selector).ok())
        .map(|list| nodes(&list))
        .unwrap_or_default()
}

fn nodes(list: &web_sys::NodeList) -> Vec<Element> {
    (0..list.length()).filter_map(|i| list.item(i)?.dyn_into().ok()).collect()
}

pub fn find(root: &Element, selector: &str) -> Option<Element> {
    root.query_selector(selector).ok().flatten()
}

pub fn closest(el: &Element, selector: &str) -> Option<Element> {
    el.closest(selector).ok().flatten()
}

/// `element.dataset.x`, addressed by its attribute name without `data-`.
pub fn data(el: &Element, name: &str) -> String {
    el.get_attribute(&format!("data-{name}")).unwrap_or_default()
}

pub fn set_text(id: &str, text: &str) {
    if let Some(el) = by_id(id) {
        el.set_text_content(Some(text));
    }
}

pub fn set_hidden(el: &Element, hidden: bool) {
    if let Some(el) = el.dyn_ref::<HtmlElement>() {
        el.set_hidden(hidden);
    }
}

pub fn focus(el: &Element) {
    if let Some(el) = el.dyn_ref::<HtmlElement>() {
        let _ = el.focus();
    }
}

pub fn focus_quietly(el: &Element) {
    if let Some(el) = el.dyn_ref::<HtmlElement>() {
        let options = web_sys::FocusOptions::new();
        options.set_prevent_scroll(true);
        let _ = el.focus_with_options(&options);
    }
}

pub fn scroll_to(el: &Element, block: &str, behavior: &str) {
    let options = js_sys::JSON::parse(&json!({"block": block, "behavior": behavior}).to_string());
    if let (Ok(options), Ok(f)) = (options, js_sys::Reflect::get(el, &"scrollIntoView".into())) {
        if let Some(f) = f.dyn_ref::<js_sys::Function>() {
            let _ = f.call1(el, &options);
        }
    }
}

pub fn set_disabled(el: &Element, disabled: bool) {
    if let Some(b) = el.dyn_ref::<HtmlButtonElement>() {
        b.set_disabled(disabled);
    } else if let Some(i) = el.dyn_ref::<HtmlInputElement>() {
        i.set_disabled(disabled);
    } else if let Some(s) = el.dyn_ref::<HtmlSelectElement>() {
        s.set_disabled(disabled);
    }
}

pub fn value_of(el: &Element) -> String {
    if let Some(i) = el.dyn_ref::<HtmlInputElement>() {
        i.value()
    } else if let Some(s) = el.dyn_ref::<HtmlSelectElement>() {
        s.value()
    } else if let Some(t) = el.dyn_ref::<HtmlTextAreaElement>() {
        t.value()
    } else {
        String::new()
    }
}

pub fn set_value(el: &Element, value: &str) {
    if let Some(i) = el.dyn_ref::<HtmlInputElement>() {
        i.set_value(value);
    } else if let Some(s) = el.dyn_ref::<HtmlSelectElement>() {
        s.set_value(value);
    } else if let Some(t) = el.dyn_ref::<HtmlTextAreaElement>() {
        t.set_value(value);
    }
}

pub fn value_at(selector: &str) -> Option<String> {
    query_selector(selector).map(|el| value_of(&el))
}

pub fn active_element() -> Option<Element> {
    document()?.active_element()
}

pub fn page_hidden() -> bool {
    document().is_some_and(|d| d.hidden())
}

pub fn hash() -> String {
    window()
        .and_then(|w| w.location().hash().ok())
        .map(|h| h.trim_start_matches('#').to_string())
        .unwrap_or_default()
}

pub fn set_hash(hash: &str) {
    if let Some(w) = window() {
        let _ = w.location().set_hash(hash);
    }
}

/// `Object.fromEntries(new FormData(form))`
pub fn form_values(form: &HtmlFormElement) -> Value {
    web_sys::FormData::new_with_form(form)
        .ok()
        .and_then(|data| js_sys::Object::from_entries(&data).ok())
        .map(|entries| parse_js(&entries))
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}))
}

/// Every value of a repeated field, such as a multiple select.
pub fn form_list(form: &HtmlFormElement, name: &str) -> Value {
    let values = web_sys::FormData::new_with_form(form).map(|data| data.get_all(name)).unwrap_or_default();
    parse_js(&values)
}

/// `JSON.parse`, with the browser's own message when the text is not valid.
pub fn parse_json(text: &str) -> Result<Value, String> {
    match js_sys::JSON::parse(text) {
        Ok(_) => serde_json::from_str(text).map_err(|e| e.to_string()),
        Err(error) => Err(error.dyn_ref::<js_sys::Error>().map(|e| String::from(e.message())).unwrap_or_default()),
    }
}

/// Keeps a button disabled while its request runs.
pub struct Busy(Element);

impl Busy {
    pub fn new(button: &Element) -> Self {
        set_disabled(button, true);
        Self(button.clone())
    }

    pub fn form(form: &HtmlFormElement) -> Option<Self> {
        submit_button(form).as_ref().map(Self::new)
    }
}

impl Drop for Busy {
    fn drop(&mut self) {
        if self.0.is_connected() {
            set_disabled(&self.0, false);
        }
    }
}

/// The form's first button, which every form here uses to submit.
pub fn submit_button(form: &HtmlFormElement) -> Option<Element> {
    find(form, "button")
}

/// Sends a plain (detail-free) page event such as `gridiron:content`.
pub fn emit(name: &str) {
    if let (Some(doc), Ok(event)) = (document(), Event::new(name)) {
        let _ = doc.dispatch_event(&event);
    }
}

/// Adds a page-lifetime document listener. Call once at start-up only.
pub fn on_document(name: &str, handler: impl Fn(Event) + 'static) {
    listen(name, false, handler);
}

pub fn on_document_capture(name: &str, handler: impl Fn(Event) + 'static) {
    listen(name, true, handler);
}

fn listen(name: &str, capture: bool, handler: impl Fn(Event) + 'static) {
    let Some(doc) = document() else { return };
    let callback = Closure::<dyn Fn(Event)>::new(handler);
    let _ = doc.add_event_listener_with_callback_and_bool(name, callback.as_ref().unchecked_ref(), capture);
    callback.forget();
}

pub fn event_detail(event: &Event) -> Value {
    event.dyn_ref::<web_sys::CustomEvent>().map(|e| parse_js(&e.detail())).unwrap_or(Value::Null)
}

pub fn target_element(event: &Event) -> Option<Element> {
    event.target()?.dyn_into().ok()
}

// --- Timers ---------------------------------------------------------------

enum TimerKind {
    Once,
    Repeating,
}

/// A browser timer. Dropping it cancels it.
pub struct Timer {
    id: i32,
    kind: TimerKind,
    _callback: Closure<dyn FnMut()>,
}

impl Timer {
    pub fn once(ms: f64, f: impl FnMut() + 'static) -> Option<Self> {
        Self::start(ms, TimerKind::Once, f)
    }

    pub fn every(ms: f64, f: impl FnMut() + 'static) -> Option<Self> {
        Self::start(ms, TimerKind::Repeating, f)
    }

    fn start(ms: f64, kind: TimerKind, f: impl FnMut() + 'static) -> Option<Self> {
        let callback = Closure::<dyn FnMut()>::new(f);
        let ms = ms.clamp(0.0, f64::from(i32::MAX)) as i32;
        let window = window()?;
        let target = callback.as_ref().unchecked_ref();
        let id = match kind {
            TimerKind::Once => window.set_timeout_with_callback_and_timeout_and_arguments_0(target, ms),
            TimerKind::Repeating => window.set_interval_with_callback_and_timeout_and_arguments_0(target, ms),
        }
        .ok()?;
        Some(Self { id, kind, _callback: callback })
    }
}

impl Drop for Timer {
    fn drop(&mut self) {
        if let Some(w) = window() {
            match self.kind {
                TimerKind::Once => w.clear_timeout_with_handle(self.id),
                TimerKind::Repeating => w.clear_interval_with_handle(self.id),
            }
        }
    }
}

pub async fn sleep(ms: i32) {
    let promise = js_sys::Promise::new(&mut |resolve, _| {
        if let Some(w) = window() {
            let _ = w.set_timeout_with_callback_and_timeout_and_arguments_0(&resolve, ms);
        }
    });
    let _ = wasm_bindgen_futures::JsFuture::from(promise).await;
}

/// Runs both futures at the same time and waits for both.
pub async fn join<A: 'static, B: 'static>(
    a: impl std::future::Future<Output = A> + 'static,
    b: impl std::future::Future<Output = B> + 'static,
) -> (A, B) {
    let (a, b) = (spawn(a), spawn(b));
    (a.await, b.await)
}

/// Starts a future now and returns a handle for its result.
pub fn spawn<T: 'static>(
    future: impl std::future::Future<Output = T> + 'static,
) -> impl std::future::Future<Output = T> {
    let slot = std::rc::Rc::new(std::cell::RefCell::new(None));
    let fill = slot.clone();
    let done = wasm_bindgen_futures::future_to_promise(async move {
        let value = future.await;
        *fill.borrow_mut() = Some(value);
        Ok(JsValue::UNDEFINED)
    });
    async move {
        let _ = wasm_bindgen_futures::JsFuture::from(done).await;
        let value = slot.borrow_mut().take();
        value.expect("a finished task stores its result")
    }
}

// --- Downloads ------------------------------------------------------------

#[wasm_bindgen]
extern "C" {
    type Blob;
    #[wasm_bindgen(constructor)]
    fn new(parts: &js_sys::Array, options: &JsValue) -> Blob;
    #[wasm_bindgen(js_namespace = URL, js_name = createObjectURL)]
    fn create_object_url(blob: &Blob) -> String;
}

pub fn download(filename: &str, mime: &str, text: &str) {
    let options = js_sys::JSON::parse(&json!({ "type": mime }).to_string()).unwrap_or(JsValue::UNDEFINED);
    let url = create_object_url(&Blob::new(&js_sys::Array::of1(&text.into()), &options));
    if let Some(link) = document().and_then(|d| d.create_element("a").ok()) {
        let _ = link.set_attribute("href", &url);
        let _ = link.set_attribute("download", filename);
        if let Some(link) = link.dyn_ref::<HtmlElement>() {
            link.click();
        }
    }
    let _ = web_sys::Url::revoke_object_url(&url);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_print_like_the_browser() {
        assert_eq!(fixed(12.25, 1), "12.3");
        assert_eq!(fixed(1.005, 2), "1.00");
        assert_eq!(fixed(2.5, 0), "3");
        assert_eq!(fixed(-0.25, 1), "-0.3");
        assert_eq!(fixed(-0.0, 1), "0.0");
        assert_eq!(num_text(12.0), "12");
        assert_eq!(num_text(1.5), "1.5");
        assert_eq!(points(None), "—");
    }

    #[test]
    fn missing_fields_read_as_empty() {
        let v = json!({"a": {"b": [1, "<x>"]}});
        assert_eq!(v.s("a.b.0"), "1");
        assert_eq!(v.e("a.b.1"), "&lt;x&gt;");
        assert_eq!(v.s("a.c.d"), "");
        assert!(!v.has("a.b.0.z"));
        assert!(to_number(&json!("x")).is_nan());
    }
}
