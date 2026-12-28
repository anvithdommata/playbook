//! Name ordering with the browser's own collation, the same order as `localeCompare`.

use std::cmp::Ordering;

use wasm_bindgen::JsValue;

pub struct Names {
    compare: js_sys::Function,
}

impl Names {
    pub fn new() -> Self {
        let collator = js_sys::Intl::Collator::new(&js_sys::Array::new(), &js_sys::Object::new());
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
