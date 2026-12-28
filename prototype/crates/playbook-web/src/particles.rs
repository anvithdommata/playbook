//! Canvas particle football, opening brand reveal, hero headline rotator,
//! and landing sticky how-it-works step activation.
//!
//! Reference implementations:
//! - `prototype/src/home-particles.ts`
//! - `prototype/dist/logo-reveal.js`
//! - `prototype/src/workspace-motion.ts`
//! - `prototype/dist/overhaul.js`

use std::cell::RefCell;
use std::rc::Rc;

use wasm_bindgen::closure::Closure;
use wasm_bindgen::JsCast;
use wasm_bindgen::JsValue;
use web_sys::{
    CanvasRenderingContext2d, Element, HtmlCanvasElement, HtmlElement, IntersectionObserver,
    IntersectionObserverEntry, IntersectionObserverInit, MouseEvent, PointerEvent, ResizeObserver,
};

use crate::api::{document, window};

// ---------------------------------------------------------------------------
// Explicit animation loop lifecycle
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ParticlesLoopState {
    Unmounted,
    StaticPaused,
    Running { raf_id: i32 },
}

struct ParticlePoint {
    x: f64,
    y: f64,
    z: f64,
    seed: f64,
    dx: f64,
    dy: f64,
    vx: f64,
    vy: f64,
}

struct ParticlesInner {
    canvas: HtmlCanvasElement,
    ctx: CanvasRenderingContext2d,
    points: Vec<ParticlePoint>,
    width: f64,
    height: f64,
    visible: bool,
    dark_theme: bool,
    motion_off: bool,
    last_time: f64,
    pointer_x: f64,
    pointer_y: f64,
    pointer_active: bool,
    tilt_x: f64,
    tilt_y: f64,
    start_x: f64,
    start_y: f64,
    dragged: bool,
    loop_state: ParticlesLoopState,
    raf_closure: Option<Closure<dyn FnMut(f64)>>,
}

impl ParticlesInner {
    fn rgb(&self) -> &'static str {
        if self.dark_theme {
            "245,245,240"
        } else {
            "18,18,18"
        }
    }

    fn resize(&mut self) {
        let rect = self.canvas.get_bounding_client_rect();
        self.width = rect.width().max(1.0);
        self.height = rect.height().max(1.0);
        let dpr = window()
            .map(|w| w.device_pixel_ratio().min(2.0).max(1.0))
            .unwrap_or(1.0);
        self.canvas.set_width((self.width * dpr).round() as u32);
        self.canvas.set_height((self.height * dpr).round() as u32);
        let _ = self.ctx.set_transform(dpr, 0.0, 0.0, dpr, 0.0, 0.0);
    }

    fn draw(&mut self, now_ms: f64) {
        let dt = if self.last_time <= 0.0 {
            1.0
        } else {
            ((now_ms - self.last_time) / 16.667).clamp(0.1, 2.0)
        };
        self.last_time = now_ms;

        self.ctx.clear_rect(0.0, 0.0, self.width, self.height);

        let motion = !self.motion_off;
        let radius = (self.width * 0.36).min(self.height * 0.39);
        let cx = self.width * 0.5;
        let cy = self.height * 0.49;

        let target_x = if self.pointer_active {
            (self.pointer_x - cx) / self.width
        } else {
            0.0
        };
        let target_y = if self.pointer_active {
            (self.pointer_y - cy) / self.height
        } else {
            0.0
        };

        self.tilt_x += (target_x - self.tilt_x) * 0.065 * dt;
        self.tilt_y += (target_y - self.tilt_y) * 0.065 * dt;

        let roll = if motion { self.tilt_y * 0.28 } else { 0.0 };
        let angle = -0.27 + if motion { self.tilt_x * 0.12 } else { 0.0 };
        let cr = roll.cos();
        let sr = roll.sin();
        let ca = angle.cos();
        let sa = angle.sin();
        let px = cx + if motion { self.tilt_x * 22.0 } else { 0.0 };
        let py = cy + if motion { self.tilt_y * 18.0 } else { 0.0 };
        let rgb = self.rgb();
        let damp = 0.84_f64.powf(dt);

        for p in &mut self.points {
            let y = p.y * cr - p.z * sr;
            let z = p.y * sr + p.z * cr;
            let sx = px + (p.x * ca - y * sa) * radius;
            let sy = py + (p.x * sa + y * ca) * radius;

            if motion {
                let dx = sx + p.dx - self.pointer_x;
                let dy = sy + p.dy - self.pointer_y;
                let d2 = dx * dx + dy * dy;
                if self.pointer_active && d2 < 110.0 * 110.0 {
                    let distance = d2.sqrt().max(1.0);
                    let depth_weight = if z > 0.0 { 1.0 } else { 0.35 };
                    let force = (1.0 - distance / 110.0) * 1.9 * depth_weight;
                    p.vx += (dx / distance) * force * dt;
                    p.vy += (dy / distance) * force * dt;
                }
                p.vx = (p.vx - p.dx * 0.028 * dt) * damp;
                p.vy = (p.vy - p.dy * 0.028 * dt) * damp;
                p.dx += p.vx * dt;
                p.dy += p.vy * dt;
            } else {
                p.dx = 0.0;
                p.dy = 0.0;
                p.vx = 0.0;
                p.vy = 0.0;
            }

            let front = (z / 0.64 + 1.0) * 0.5;
            let rim = (1.0 - (z.abs() / 0.64).min(1.0)).powi(4);
            let alpha = (0.09 + front * 0.31 + rim * 0.52).min(0.9);
            let dot = 0.55 + p.seed * 0.65 + if rim > 0.6 { 0.25 } else { 0.0 };

            self.ctx
                .set_fill_style_str(&format!("rgba({rgb},{alpha:.3})"));
            self.ctx.fill_rect(sx + p.dx, sy + p.dy, dot, dot);
        }

        let project = |x: f64, y: f64, z: f64| -> (f64, f64) {
            let yy = y * cr - z * sr;
            (
                px + (x * ca - yy * sa) * radius,
                py + (x * sa + yy * ca) * radius,
            )
        };

        // 61-point center seam
        self.ctx.set_stroke_style_str(&format!("rgba({rgb},0.88)"));
        self.ctx.set_line_width(1.4);
        self.ctx.begin_path();
        for i in 0..=60 {
            let x = -0.45 + (i as f64) * 0.015;
            let z = (1.0 - (x / 1.23).powi(2)).max(0.0).powf(0.72) * 0.64;
            let (qx, qy) = project(x, -0.07, z);
            if i == 0 {
                self.ctx.move_to(qx, qy);
            } else {
                self.ctx.line_to(qx, qy);
            }
        }
        self.ctx.stroke();

        // 8 cross-laces
        for i in 0..8 {
            let x = -0.36 + (i as f64) * 0.103;
            let z = (1.0 - (x / 1.23).powi(2)).max(0.0).powf(0.72) * 0.64;
            let (p0x, p0y) = project(x, -0.15, z);
            let (p1x, p1y) = project(x, 0.035, z);
            self.ctx.begin_path();
            self.ctx.move_to(p0x, p0y);
            self.ctx.line_to(p1x, p1y);
            self.ctx.stroke();
        }
    }

    fn cancel_raf(&mut self) {
        if let ParticlesLoopState::Running { raf_id } = self.loop_state {
            if let Some(win) = window() {
                let _ = win.cancel_animation_frame(raf_id);
            }
        }
    }
}

pub struct ParticlesHandle {
    inner: Rc<RefCell<ParticlesInner>>,
    cleanup: Option<Box<dyn FnOnce()>>,
}

impl ParticlesHandle {
    pub fn state(&self) -> ParticlesLoopState {
        self.inner.borrow().loop_state
    }

    pub fn set_theme(&self, dark_theme: bool) {
        let mut inner = self.inner.borrow_mut();
        inner.dark_theme = dark_theme;
        inner.draw(perf_now());
    }

    pub fn set_motion_off(&self, motion_off: bool) {
        {
            let mut inner = self.inner.borrow_mut();
            inner.motion_off = motion_off;
        }
        sync_particles_loop(&self.inner);
    }

    pub fn unmount(mut self) {
        if let Some(cleanup) = self.cleanup.take() {
            cleanup();
        }
    }
}

impl Drop for ParticlesHandle {
    fn drop(&mut self) {
        if let Some(cleanup) = self.cleanup.take() {
            cleanup();
        }
    }
}

fn generate_football_points() -> Vec<ParticlePoint> {
    let mut points = Vec::with_capacity(6600);
    for i in 0..6600_usize {
        let axis = 1.0 - 2.0 * (i as f64 + 0.5) / 6600.0;
        let a = (i as f64) * 2.399_963_23;
        let r = (1.0 - axis * axis).max(0.0).powf(0.72) * 0.64;
        points.push(ParticlePoint {
            x: axis * 1.23,
            y: a.cos() * r,
            z: a.sin() * r,
            seed: ((i * 73) % 101) as f64 / 101.0,
            dx: 0.0,
            dy: 0.0,
            vx: 0.0,
            vy: 0.0,
        });
    }
    points
}

fn perf_now() -> f64 {
    window()
        .and_then(|w| w.performance())
        .map(|p| p.now())
        .unwrap_or_else(js_sys::Date::now)
}

fn sync_particles_loop(inner_rc: &Rc<RefCell<ParticlesInner>>) {
    let should_run = {
        let mut inner = inner_rc.borrow_mut();
        inner.cancel_raf();
        inner.last_time = 0.0;

        if !inner.canvas.is_connected() {
            inner.loop_state = ParticlesLoopState::Unmounted;
            inner.raf_closure = None;
            return;
        }

        let doc_hidden = document().map(|d| d.hidden()).unwrap_or(false);
        !inner.motion_off && !doc_hidden && inner.visible
    };

    if !should_run {
        let mut inner = inner_rc.borrow_mut();
        inner.loop_state = ParticlesLoopState::StaticPaused;
        inner.draw(perf_now());
        return;
    }

    let weak = Rc::downgrade(inner_rc);
    let cb = Closure::<dyn FnMut(f64)>::new(move |ts: f64| {
        let Some(rc) = weak.upgrade() else {
            return;
        };
        let mut inner = rc.borrow_mut();
        if !inner.canvas.is_connected() {
            inner.cancel_raf();
            inner.loop_state = ParticlesLoopState::Unmounted;
            inner.raf_closure = None;
            return;
        }
        let doc_hidden = document().map(|d| d.hidden()).unwrap_or(false);
        if inner.motion_off || doc_hidden || !inner.visible {
            inner.loop_state = ParticlesLoopState::StaticPaused;
            inner.draw(ts);
            return;
        }
        inner.draw(ts);
        if let (Some(win), Some(cb_ref)) = (window(), inner.raf_closure.as_ref()) {
            if let Ok(raf_id) = win.request_animation_frame(cb_ref.as_ref().unchecked_ref()) {
                inner.loop_state = ParticlesLoopState::Running { raf_id };
            } else {
                inner.loop_state = ParticlesLoopState::StaticPaused;
            }
        }
    });

    let mut inner = inner_rc.borrow_mut();
    if let Some(win) = window() {
        if let Ok(raf_id) = win.request_animation_frame(cb.as_ref().unchecked_ref()) {
            inner.loop_state = ParticlesLoopState::Running { raf_id };
            inner.raf_closure = Some(cb);
            return;
        }
    }
    inner.loop_state = ParticlesLoopState::StaticPaused;
}

/// Mounts the 6,600-point Fibonacci-sphere particle football onto `<canvas id="{canvas_id}">`.
///
/// Runs via `requestAnimationFrame` ONLY when `!motion_off && !document.hidden`; draws a
/// single static frame when motion is off, and cleans up automatically when unmounted or
/// removed from the DOM.
pub fn mount_particle_football(
    canvas_id: &str,
    dark_theme: bool,
    motion_off: bool,
) -> Option<ParticlesHandle> {
    let doc = document()?;
    let el = doc.get_element_by_id(canvas_id)?;
    let canvas: HtmlCanvasElement = el.dyn_into().ok()?;
    let ctx: CanvasRenderingContext2d = canvas
        .get_context("2d")
        .ok()
        .flatten()?
        .dyn_into()
        .ok()?;

    let inner = Rc::new(RefCell::new(ParticlesInner {
        canvas: canvas.clone(),
        ctx,
        points: generate_football_points(),
        width: 1.0,
        height: 1.0,
        visible: true,
        dark_theme,
        motion_off,
        last_time: 0.0,
        pointer_x: 0.0,
        pointer_y: 0.0,
        pointer_active: false,
        tilt_x: 0.0,
        tilt_y: 0.0,
        start_x: 0.0,
        start_y: 0.0,
        dragged: false,
        loop_state: ParticlesLoopState::StaticPaused,
        raf_closure: None,
    }));

    // Pointer move: update cursor position + drag threshold (>8px)
    let inner_move = Rc::clone(&inner);
    let on_move = Closure::<dyn FnMut(PointerEvent)>::new(move |e: PointerEvent| {
        let mut st = inner_move.borrow_mut();
        st.pointer_x = e.offset_x() as f64;
        st.pointer_y = e.offset_y() as f64;
        st.pointer_active = true;
        let dx = (e.client_x() as f64) - st.start_x;
        let dy = (e.client_y() as f64) - st.start_y;
        if dx.hypot(dy) > 8.0 {
            st.dragged = true;
        }
    });
    let _ = canvas.add_event_listener_with_callback("pointermove", on_move.as_ref().unchecked_ref());

    let inner_leave = Rc::clone(&inner);
    let on_leave = Closure::<dyn FnMut(PointerEvent)>::new(move |_e: PointerEvent| {
        inner_leave.borrow_mut().pointer_active = false;
    });
    let _ =
        canvas.add_event_listener_with_callback("pointerleave", on_leave.as_ref().unchecked_ref());

    let inner_down = Rc::clone(&inner);
    let on_down = Closure::<dyn FnMut(PointerEvent)>::new(move |e: PointerEvent| {
        let mut st = inner_down.borrow_mut();
        st.start_x = e.client_x() as f64;
        st.start_y = e.client_y() as f64;
        st.dragged = false;
    });
    let _ = canvas.add_event_listener_with_callback("pointerdown", on_down.as_ref().unchecked_ref());

    // Drag guard on parent element (>8px suppresses accidental click)
    let parent_el = canvas.parent_element();
    let inner_click = Rc::clone(&inner);
    let on_click = Closure::<dyn FnMut(MouseEvent)>::new(move |e: MouseEvent| {
        let mut st = inner_click.borrow_mut();
        if st.dragged && e.detail() > 0 {
            e.prevent_default();
        }
        st.dragged = false;
    });
    if let Some(ref p) = parent_el {
        let _ = p.add_event_listener_with_callback("click", on_click.as_ref().unchecked_ref());
    }

    // Visibility change listener
    let inner_vis = Rc::clone(&inner);
    let on_visibility = Closure::<dyn FnMut()>::new(move || {
        sync_particles_loop(&inner_vis);
    });
    let _ = doc.add_event_listener_with_callback(
        "visibilitychange",
        on_visibility.as_ref().unchecked_ref(),
    );

    // Theme change listener
    let inner_theme = Rc::clone(&inner);
    let on_theme = Closure::<dyn FnMut()>::new(move || {
        let is_dark = document()
            .and_then(|d| d.document_element())
            .and_then(|e| e.get_attribute("data-theme"))
            .map(|t| t != "light")
            .unwrap_or(true);
        let mut st = inner_theme.borrow_mut();
        st.dark_theme = is_dark;
        st.draw(perf_now());
    });
    let _ =
        doc.add_event_listener_with_callback("playbook:theme", on_theme.as_ref().unchecked_ref());

    // ResizeObserver
    let inner_resize = Rc::clone(&inner);
    let on_resize = Closure::<dyn FnMut(js_sys::Array)>::new(move |_entries: js_sys::Array| {
        let mut st = inner_resize.borrow_mut();
        st.resize();
        st.draw(perf_now());
    });
    let resize_observer = ResizeObserver::new(on_resize.as_ref().unchecked_ref()).ok();
    if let Some(ref ro) = resize_observer {
        ro.observe(&canvas);
    }

    // IntersectionObserver to pause off-screen
    let inner_io = Rc::clone(&inner);
    let on_io = Closure::<dyn FnMut(js_sys::Array)>::new(move |entries: js_sys::Array| {
        if let Some(entry) = entries
            .get(0)
            .dyn_into::<IntersectionObserverEntry>()
            .ok()
        {
            inner_io.borrow_mut().visible = entry.is_intersecting();
            sync_particles_loop(&inner_io);
        }
    });
    let intersection_observer = IntersectionObserver::new(on_io.as_ref().unchecked_ref()).ok();
    if let Some(ref io) = intersection_observer {
        io.observe(&canvas);
    }

    // Initial sizing & frame
    {
        let mut st = inner.borrow_mut();
        st.resize();
        st.draw(perf_now());
    }
    sync_particles_loop(&inner);

    let cleanup_inner = Rc::clone(&inner);
    let cleanup_canvas = canvas;
    let cleanup_doc = doc;
    let cleanup: Box<dyn FnOnce()> = Box::new(move || {
        {
            let mut st = cleanup_inner.borrow_mut();
            st.cancel_raf();
            st.loop_state = ParticlesLoopState::Unmounted;
            st.raf_closure = None;
        }
        if let Some(ro) = resize_observer {
            ro.disconnect();
        }
        if let Some(io) = intersection_observer {
            io.disconnect();
        }
        let _ = cleanup_canvas
            .remove_event_listener_with_callback("pointermove", on_move.as_ref().unchecked_ref());
        let _ = cleanup_canvas
            .remove_event_listener_with_callback("pointerleave", on_leave.as_ref().unchecked_ref());
        let _ = cleanup_canvas
            .remove_event_listener_with_callback("pointerdown", on_down.as_ref().unchecked_ref());
        if let Some(p) = parent_el {
            let _ = p.remove_event_listener_with_callback("click", on_click.as_ref().unchecked_ref());
        }
        let _ = cleanup_doc.remove_event_listener_with_callback(
            "visibilitychange",
            on_visibility.as_ref().unchecked_ref(),
        );
        let _ = cleanup_doc.remove_event_listener_with_callback(
            "playbook:theme",
            on_theme.as_ref().unchecked_ref(),
        );
        drop(on_move);
        drop(on_leave);
        drop(on_down);
        drop(on_click);
        drop(on_visibility);
        drop(on_theme);
        drop(on_resize);
        drop(on_io);
    });

    Some(ParticlesHandle {
        inner,
        cleanup: Some(cleanup),
    })
}

// ---------------------------------------------------------------------------
// Opening brand reveal (once per tab session)
// ---------------------------------------------------------------------------

const REVEAL_STORAGE_KEY: &str = "playbook-opening-reveal";
const REVEAL_SVG_HTML: &str = r#"<div class="brand-reveal-lockup"><svg class="brand-reveal-mark" viewBox="0 0 160 160" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><g class="brand-reveal-orbits"><path d="M80 22a58 58 0 0 1 58 58"/><path d="M130 110a58 58 0 0 1-100 0"/><path d="M22 80a58 58 0 0 1 29-50"/></g><g class="brand-reveal-streaks"><path d="M17 92C39 29 52 132 108 49s66 26 14 35"/><path d="M27 53c72 63 80-12 108 27"/></g><g class="brand-reveal-football" transform="rotate(-25 80 80)"><path class="brand-reveal-outline" d="M18 80Q80 4 142 80Q80 156 18 80Z"/><path class="brand-reveal-laces" d="M48 80h64M60 69v22M74 69v22M88 69v22M102 69v22"/></g></svg><span class="brand-reveal-word">Playbook</span></div>"#;

fn is_reload_navigation() -> bool {
    let Some(perf) = window().and_then(|w| w.performance()) else {
        return false;
    };
    let Ok(func) = js_sys::Reflect::get(&perf, &JsValue::from_str("getEntriesByType")) else {
        return false;
    };
    let Ok(func) = func.dyn_into::<js_sys::Function>() else {
        return false;
    };
    let Ok(entries) = func.call1(&perf, &JsValue::from_str("navigation")) else {
        return false;
    };
    let Ok(arr) = entries.dyn_into::<js_sys::Array>() else {
        return false;
    };
    let first = arr.get(0);
    if first.is_undefined() || first.is_null() {
        return false;
    }
    js_sys::Reflect::get(&first, &JsValue::from_str("type"))
        .ok()
        .and_then(|v| v.as_string())
        .as_deref()
        == Some("reload")
}

/// Runs the one-shot `.brand-reveal` SVG overlay once per tab session.
/// Skipped when `motion_off`, in iframes, on reload, or if already seen.
pub fn maybe_run_opening_reveal(motion_off: bool) {
    let Some(win) = window() else {
        return;
    };
    let Some(doc) = win.document() else {
        return;
    };
    let Ok(Some(storage)) = win.session_storage() else {
        return;
    };

    let already_seen = storage
        .get_item(REVEAL_STORAGE_KEY)
        .ok()
        .flatten()
        .as_deref()
        == Some("seen");
    let _ = storage.set_item(REVEAL_STORAGE_KEY, "seen");
    if already_seen || motion_off {
        return;
    }

    let in_frame = win
        .top()
        .ok()
        .flatten()
        .map(|top| !js_sys::Object::is(win.as_ref(), top.as_ref()))
        .unwrap_or(false);
    if in_frame || is_reload_navigation() {
        return;
    }

    let reduced = win
        .match_media("(prefers-reduced-motion: reduce)")
        .ok()
        .flatten()
        .map(|m| m.matches())
        .unwrap_or(false);
    if reduced {
        return;
    }

    let Some(body) = doc.body() else {
        return;
    };
    let Ok(node) = doc.create_element("div") else {
        return;
    };
    node.set_class_name("brand-reveal");
    let _ = node.set_attribute("aria-hidden", "true");
    node.set_inner_html(REVEAL_SVG_HTML);
    let _ = body.append_child(&node);

    let node_for_timer = node.clone();
    let remove_cb = Closure::once(move || {
        node_for_timer.remove();
    });
    let timer_id = win
        .set_timeout_with_callback_and_timeout_and_arguments_0(
            remove_cb.as_ref().unchecked_ref(),
            1100,
        )
        .unwrap_or(0);
    remove_cb.forget();

    let win_for_hide = win.clone();
    let pagehide_cb = Closure::once(move || {
        win_for_hide.clear_timeout_with_handle(timer_id);
        node.remove();
    });
    let _ = win.add_event_listener_with_callback("pagehide", pagehide_cb.as_ref().unchecked_ref());
    pagehide_cb.forget();
}

// ---------------------------------------------------------------------------
// Landing hero headline rotator (4500ms interval)
// ---------------------------------------------------------------------------

/// Mounts the rotating hero eyebrow on `.pb-rotator[data-lines]`.
/// Self-cleans its interval if the host leaves the DOM.
pub fn mount_landing_rotator(motion_off: bool) {
    let Some(win) = window() else {
        return;
    };
    let Some(doc) = win.document() else {
        return;
    };
    let Some(host) = doc
        .query_selector(".pb-rotator[data-lines]")
        .ok()
        .flatten()
    else {
        return;
    };
    let raw_lines = host.get_attribute("data-lines").unwrap_or_default();
    let Ok(lines) = serde_json::from_str::<Vec<String>>(&raw_lines) else {
        return;
    };
    if lines.len() < 2 {
        return;
    }
    let Some(span) = host.query_selector(".pb-rotator-text").ok().flatten() else {
        return;
    };

    if motion_off {
        let _ = span.class_list().remove_2("pb-flip-in", "pb-flip-out");
        span.set_text_content(Some(&lines[0]));
        return;
    }

    let index = Rc::new(RefCell::new(0_usize));
    let interval_id_cell = Rc::new(RefCell::new(0_i32));
    let interval_id_ref = Rc::clone(&interval_id_cell);
    let win_cb = win.clone();

    let tick = Closure::<dyn FnMut()>::new(move || {
        if !host.is_connected() || !span.is_connected() {
            let id = *interval_id_ref.borrow();
            if id != 0 {
                win_cb.clear_interval_with_handle(id);
            }
            return;
        }
        let doc_hidden = document().map(|d| d.hidden()).unwrap_or(false);
        if doc_hidden {
            return;
        }

        let _ = span.class_list().remove_1("pb-flip-in");
        let _ = span.class_list().add_1("pb-flip-out");

        let span_inner = span.clone();
        let lines_inner = lines.clone();
        let idx_inner = Rc::clone(&index);
        let swap = Closure::once(move || {
            if !span_inner.is_connected() {
                return;
            }
            let next = {
                let mut i = idx_inner.borrow_mut();
                *i = (*i + 1) % lines_inner.len();
                *i
            };
            span_inner.set_text_content(Some(&lines_inner[next]));
            let _ = span_inner.class_list().remove_1("pb-flip-out");
            let _ = span_inner.class_list().add_1("pb-flip-in");
        });
        let _ = win_cb.set_timeout_with_callback_and_timeout_and_arguments_0(
            swap.as_ref().unchecked_ref(),
            180,
        );
        swap.forget();
    });

    if let Ok(id) = win.set_interval_with_callback_and_timeout_and_arguments_0(
        tick.as_ref().unchecked_ref(),
        4500,
    ) {
        *interval_id_cell.borrow_mut() = id;
    }
    tick.forget();
}

// ---------------------------------------------------------------------------
// Landing 3-step sticky scroll activation (.ld-how / .ld-stage / .ld-step)
// ---------------------------------------------------------------------------

/// Activates the 3-step sticky "How it works" showcase on `.ld-how`.
pub fn mount_how_it_works_steps(motion_off: bool) {
    let Some(doc) = document() else {
        return;
    };
    let Some(how) = doc.query_selector(".ld-how").ok().flatten() else {
        return;
    };
    if how.get_attribute("data-pb").is_some() {
        return;
    }
    let _ = how.set_attribute("data-pb", "1");

    let Some(stage) = how.query_selector(".ld-stage").ok().flatten() else {
        return;
    };
    let Ok(node_list) = how.query_selector_all(".ld-step") else {
        return;
    };
    let mut steps: Vec<Element> = Vec::with_capacity(node_list.length() as usize);
    for i in 0..node_list.length() {
        if let Some(el) = node_list.get(i).and_then(|n| n.dyn_into::<Element>().ok()) {
            steps.push(el);
        }
    }
    if steps.is_empty() {
        return;
    }

    let activate = |active_idx: usize, stage: &Element, steps: &[Element]| {
        if let Some(html) = stage.dyn_ref::<HtmlElement>() {
            let _ = html.dataset().set("active", &active_idx.to_string());
        } else {
            let _ = stage.set_attribute("data-active", &active_idx.to_string());
        }
        for (idx, step) in steps.iter().enumerate() {
            let _ = step.class_list().toggle_with_force("is-active", idx == active_idx);
        }
    };

    activate(0, &stage, &steps);

    if motion_off {
        for step in &steps {
            let _ = step.class_list().add_1("is-active");
        }
        let _ = stage.set_attribute("data-active", "2");
        return;
    }

    let _ = how.class_list().add_1("ld-js");

    let steps_cb = steps.clone();
    let stage_cb = stage.clone();
    let cb = Closure::<dyn FnMut(js_sys::Array)>::new(move |entries: js_sys::Array| {
        for i in 0..entries.length() {
            let Ok(entry) = entries.get(i).dyn_into::<IntersectionObserverEntry>() else {
                continue;
            };
            if !entry.is_intersecting() {
                continue;
            }
            let target = entry.target();
            if let Some(pos) = steps_cb.iter().position(|s| s == &target) {
                if let Some(html) = stage_cb.dyn_ref::<HtmlElement>() {
                    let _ = html.dataset().set("active", &pos.to_string());
                } else {
                    let _ = stage_cb.set_attribute("data-active", &pos.to_string());
                }
                for (idx, step) in steps_cb.iter().enumerate() {
                    let _ = step.class_list().toggle_with_force("is-active", idx == pos);
                }
            }
        }
    });

    let opts = IntersectionObserverInit::new();
    opts.set_root_margin("-45% 0px -45% 0px");
    if let Ok(observer) =
        IntersectionObserver::new_with_options(cb.as_ref().unchecked_ref(), &opts)
    {
        for step in &steps {
            observer.observe(step);
        }
        // Keep observer & callback alive for the page lifecycle.
        std::mem::forget(observer);
        cb.forget();
    }
}
