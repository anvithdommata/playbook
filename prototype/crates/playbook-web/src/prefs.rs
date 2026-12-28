//! Theme and motion preferences, and the one-time opening reveal.

use crate::dom::{
    after, attr, class, create, doc, emit, js_call, js_get, media, motion_off, on_document, on_media, on_window,
    page_all, q, root, target_element, unattr, win, within,
};
use crate::state::{storage_get, storage_set};

const REDUCED: &str = "(prefers-reduced-motion: reduce)";
const REVEAL_KEY: &str = "playbook-opening-reveal";

fn is_menu_item(button: &web_sys::Element) -> bool {
    button.get_attribute("role").as_deref() == Some("menuitem")
}

pub fn light() -> bool {
    root().get_attribute("data-theme").as_deref() == Some("light")
}

pub fn sync_theme() {
    let light = light();
    for button in page_all("[data-theme-toggle]") {
        let text = match (is_menu_item(&button), light) {
            (true, true) => "Theme: Light",
            (true, false) => "Theme: Dark",
            (false, true) => "Dark",
            (false, false) => "Light",
        };
        button.set_text_content(Some(text));
        attr(&button, "aria-label", &format!("Switch to {} mode", if light { "dark" } else { "light" }));
    }
    if let Some(meta) = q(r#"meta[name="theme-color"]"#) {
        attr(&meta, "content", if light { "#f4f4f0" } else { "#0a0a0a" });
    }
}

fn toggle_theme() {
    let theme = if light() { "dark" } else { "light" };
    attr(&root(), "data-theme", theme);
    storage_set("playbook-theme", theme);
    sync_theme();
    emit("playbook:theme");
}

pub fn sync_motion_toggles() {
    let off = motion_off();
    let system = media(REDUCED);
    for button in page_all("[data-motion-toggle]") {
        let text = match (is_menu_item(&button), off) {
            (true, true) => "Motion: Off",
            (true, false) => "Motion: On",
            (false, true) => "Motion off",
            (false, false) => "Motion",
        };
        button.set_text_content(Some(text));
        attr(&button, "aria-pressed", if off { "false" } else { "true" });
        attr(&button, "aria-label", "Motion");
        if system {
            attr(&button, "title", "Motion disabled by system reduced-motion preference");
        } else {
            unattr(&button, "title");
        }
        class(&button, "is-off", off);
    }
}

/// Applies the preference and tells everything that animates.
fn set_motion(off: bool) {
    attr(&root(), "data-motion", if off { "off" } else { "on" });
    sync_motion_toggles();
    if motion_off() {
        let running = js_call(&doc(), "getAnimations", &js_sys::Array::new());
        for animation in running.iter().flat_map(|all| js_sys::Array::from(all).to_vec()) {
            js_call(&animation, "cancel", &js_sys::Array::new());
        }
    }
    emit("playbook:motion");
}

/// A brand reveal, once per tab session. Reloads, iframes and reduced motion never play it.
fn opening_reveal() {
    let Some(session) = win().session_storage().ok().flatten() else { return };
    let seen = session.get_item(REVEAL_KEY).ok().flatten().as_deref() == Some("seen");
    if session.set_item(REVEAL_KEY, "seen").is_err() || seen || motion_off() || framed() {
        return;
    }
    let entries = js_get(&win(), "performance");
    let navigation = js_call(&entries, "getEntriesByType", &js_sys::Array::of1(&"navigation".into()))
        .map(|list| js_sys::Array::from(&list).get(0));
    if navigation.is_some_and(|n| js_get(&n, "type").as_string().as_deref() == Some("reload")) {
        return;
    }
    let node = create("div", "brand-reveal");
    attr(&node, "aria-hidden", "true");
    node.set_inner_html(r#"<div class="brand-reveal-lockup"><svg class="brand-reveal-mark" viewBox="0 0 160 160" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><g class="brand-reveal-orbits"><path d="M80 22a58 58 0 0 1 58 58"/><path d="M130 110a58 58 0 0 1-100 0"/><path d="M22 80a58 58 0 0 1 29-50"/></g><g class="brand-reveal-streaks"><path d="M17 92C39 29 52 132 108 49s66 26 14 35"/><path d="M27 53c72 63 80-12 108 27"/></g><g class="brand-reveal-football" transform="rotate(-25 80 80)"><path class="brand-reveal-outline" d="M18 80Q80 4 142 80Q80 156 18 80Z"/><path class="brand-reveal-laces" d="M48 80h64M60 69v22M74 69v22M88 69v22M102 69v22"/></g></svg><span class="brand-reveal-word">Playbook</span></div>"#);
    if let Some(body) = doc().body() {
        let _ = body.append_child(&node);
    }
    let gone = node.clone();
    on_window("pagehide", move |_| gone.remove());
    after(1100, move || node.remove());
}

/// The page is showing inside the landing page's phone preview.
pub fn framed() -> bool {
    let top = win().top().ok().flatten();
    top.is_none_or(|top| !js_sys::Object::is(top.as_ref(), win().as_ref()))
}

pub fn start() {
    class(&root(), "in-frame", framed());
    attr(&root(), "data-theme", if storage_get("playbook-theme").as_deref()==Some("dark") {"dark"} else {"light"});
    let stored_off = || storage_get("pb-motion").as_deref() == Some("off");
    attr(&root(), "data-motion", if media(REDUCED) || stored_off() { "off" } else { "on" });
    on_media(REDUCED, move || set_motion(media(REDUCED) || stored_off()));
    on_document("click", |event| {
        let Some(target) = target_element(&event) else { return };
        if within(&target, "[data-theme-toggle]") {
            toggle_theme();
        }
        if within(&target, "[data-motion-toggle]") {
            let off = !motion_off();
            storage_set("pb-motion", if off { "off" } else { "on" });
            set_motion(media(REDUCED) || off);
        }
    });
    on_document("gridiron:render", |_| {
        sync_theme();
        sync_motion_toggles();
    });
    on_document("gridiron:platform-mounted", |_| sync_motion_toggles());
    sync_theme();
    sync_motion_toggles();
    opening_reveal();
}
