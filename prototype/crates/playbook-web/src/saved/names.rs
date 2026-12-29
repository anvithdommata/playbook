//! Name ordering with the browser's own collation, the same order as `localeCompare`.

use std::cmp::Ordering;

use wasm_bindgen::JsValue;

/// Orders text the way `localeCompare` does.
pub struct Names {
    compare: js_sys::Function,
}

impl Default for Names {
    fn default() -> Self {
        Self::with(&js_sys::Object::new())
    }
}

impl Names {
    /// Orders digits by value, so "Week 9" comes before "Week 10".
    pub fn numeric() -> Self {
        let options = js_sys::Object::new();
        let _ = js_sys::Reflect::set(&options, &"numeric".into(), &JsValue::TRUE);
        Self::with(&options)
    }

    fn with(options: &js_sys::Object) -> Self {
        let collator = js_sys::Intl::Collator::new(&js_sys::Array::new(), options);
        Self { compare: collator.compare() }
    }

    pub fn key(&self, name: &str) -> JsValue {
        JsValue::from_str(name)
    }

    pub fn compare(&self, a: &JsValue, b: &JsValue) -> Ordering {
        let order = self.compare.call2(&JsValue::UNDEFINED, a, b).ok().and_then(|n| n.as_f64()).unwrap_or(0.0);
        order.partial_cmp(&0.0).unwrap_or(Ordering::Equal)
    }

    pub fn sort_by(&self, items: &mut [serde_json::Value], field: &str) {
        items.sort_by(|a, b| {
            let key = |v| self.key(&super::util::Json::s(v, field));
            self.compare(&key(a), &key(b))
        });
    }
}
