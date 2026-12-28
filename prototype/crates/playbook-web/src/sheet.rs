//! Phone bottom sheet behaviour for `<dialog class="saved-dialog">`: drag to
//! dismiss, tap on the backdrop, animated close and a locked page behind it.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use wasm_bindgen::JsCast;
use web_sys::{Element, Event, PointerEvent};

use crate::dom::{
    active_element, after, attr, class, close_dialog, closest, create, css_escape, data, dialog_open, doc, focus,
    has_class, html, media, motion_off, on, on_active, q, rect, root, same, style, target_element, unstyle,
    win, within,
};

const PHONE: &str = "(max-width:900px)";

/// One finger or mouse press on a sheet.
#[derive(Clone, Copy, PartialEq)]
struct Press {
    id: i32,
    start_y: f64,
    from_handle: bool,
}

/// Where the pointer was last seen and how fast it moves, in px per ms.
#[derive(Clone, Copy, PartialEq)]
struct Track {
    y: f64,
    at: f64,
    velocity: f64,
}

#[derive(Clone, Copy, PartialEq)]
enum Sheet {
    Idle,
    Pressed(Press, Track),
    Dragging(Press, Track),
    /// Springing back after a short drag.
    Settling,
    Closing,
}

enum Input {
    Press(Press, Track),
    Move(Track),
    Drag(Track),
    Release,
    Settled,
    Close,
    Closed,
}

impl Sheet {
    /// The next state, or `None` when the input makes no sense now.
    fn next(self, input: Input) -> Option<Self> {
        Some(match (self, input) {
            (_, Input::Closed) => Self::Idle,
            (Self::Idle | Self::Settling, Input::Press(p, t)) => Self::Pressed(p, t),
            (Self::Pressed(p, _), Input::Drag(t)) | (Self::Dragging(p, _), Input::Move(t)) => Self::Dragging(p, t),
            (Self::Pressed(..), Input::Release) => Self::Idle,
            (Self::Dragging(..), Input::Release) => Self::Settling,
            (Self::Settling, Input::Settled) => Self::Idle,
            (Self::Idle | Self::Pressed(..) | Self::Dragging(..) | Self::Settling, Input::Close) => Self::Closing,
            (Self::Closing, _)
            | (Self::Idle, _)
            | (Self::Pressed(..), _)
            | (Self::Dragging(..), _)
            | (Self::Settling, _) => return None,
        })
    }
}

type Machine = Rc<Cell<Sheet>>;

fn send(sheet: &Machine, input: Input) -> bool {
    match sheet.get().next(input) {
        Some(next) => {
            sheet.set(next);
            true
        }
        None => false,
    }
}

/// Scroll position of the page behind the sheet.
#[derive(Clone, Copy)]
enum PageScroll {
    Free,
    Locked(f64),
}

thread_local! {
    static PAGE_SCROLL: RefCell<PageScroll> = const { RefCell::new(PageScroll::Free) };
}

fn lock_scroll() {
    if let PageScroll::Locked(_) = PAGE_SCROLL.with_borrow(|s| *s) {
        return;
    }
    let y = win().scroll_y().unwrap_or(0.0);
    PAGE_SCROLL.replace(PageScroll::Locked(y));
    class(&root(), "op-scroll-locked", true);
    if let Some(body) = doc().body() {
        style(&body, "top", &format!("-{y}px"));
    }
}

fn unlock_scroll() {
    if let PageScroll::Locked(y) = PAGE_SCROLL.replace(PageScroll::Free) {
        class(&root(), "op-scroll-locked", false);
        if let Some(body) = doc().body() {
            unstyle(&body, "top");
        }
        win().scroll_to_with_x_and_y(0.0, y);
    }
}

fn animated() -> bool {
    media(PHONE) && !motion_off()
}

fn close_sheet(d: &Element, sheet: &Machine) {
    if !d.has_attribute("open") {
        return;
    }
    if !animated() {
        return close_dialog(d);
    }
    if !send(sheet, Input::Close) {
        return;
    }
    style(d, "transition", "transform .22s cubic-bezier(.4,0,1,1)");
    style(d, "transform", "translateY(105%)");
    let d = d.clone();
    after(210, move || close_dialog(&d));
}

fn track(event: &PointerEvent, last: Option<Track>) -> Track {
    let (y, at) = (f64::from(event.client_y()), event.time_stamp());
    let velocity = last.map_or(0.0, |l| (y - l.y) / (at - l.at).max(1.0));
    Track { y, at, velocity }
}

fn press(d: &Element, sheet: &Machine, event: &Event) {
    let (Some(target), Some(pointer)) = (target_element(event), event.dyn_ref::<PointerEvent>()) else { return };
    let skip = "input,select,textarea,button,a,[contenteditable],.table-scroll,canvas";
    if !media(PHONE) || pointer.button() > 0 || within(&target, skip) {
        return;
    }
    let from_handle = within(&target, ".op-sheet-handle,header");
    if !from_handle && d.scroll_top() > 0 {
        return;
    }
    let press = Press { id: pointer.pointer_id(), start_y: f64::from(pointer.client_y()), from_handle };
    send(sheet, Input::Press(press, track(pointer, None)));
}

fn drag(d: &Element, sheet: &Machine, event: &Event) {
    let Some(pointer) = event.dyn_ref::<PointerEvent>() else { return };
    let (press, now) = match sheet.get() {
        Sheet::Pressed(p, last) if p.id == pointer.pointer_id() => {
            let dy = f64::from(pointer.client_y()) - p.start_y;
            if dy.abs() < 6.0 {
                return;
            }
            if dy < 0.0 && !p.from_handle {
                send(sheet, Input::Release);
                return;
            }
            let now = track(pointer, Some(last));
            send(sheet, Input::Drag(now));
            let _ = d.set_pointer_capture(p.id);
            style(d, "transition", "none");
            (p, now)
        }
        Sheet::Dragging(p, last) if p.id == pointer.pointer_id() => {
            let now = track(pointer, Some(last));
            send(sheet, Input::Move(now));
            (p, now)
        }
        Sheet::Idle | Sheet::Pressed(..) | Sheet::Dragging(..) | Sheet::Settling | Sheet::Closing => return,
    };
    let dy = now.y - press.start_y;
    // Pulling up stretches like rubber.
    let offset = if dy > 0.0 { dy } else { -(-dy).sqrt() * 2.0 };
    style(d, "transform", &format!("translateY({offset}px)"));
    event.prevent_default();
}

fn release(d: &Element, sheet: &Machine, event: &Event) {
    let Some(pointer) = event.dyn_ref::<PointerEvent>() else { return };
    match sheet.get() {
        Sheet::Pressed(p, _) if p.id == pointer.pointer_id() => {
            send(sheet, Input::Release);
        }
        Sheet::Dragging(p, last) if p.id == pointer.pointer_id() => {
            let dy = f64::from(pointer.client_y()) - p.start_y;
            if dy > (f64::from(html(d).offset_height()) * 0.3).min(140.0) || last.velocity > 0.6 {
                return close_sheet(d, sheet);
            }
            send(sheet, Input::Release);
            style(d, "transition", "transform .42s cubic-bezier(.2,1.35,.4,1)");
            unstyle(d, "transform");
            let (d, sheet) = (d.clone(), sheet.clone());
            after(430, move || {
                if send(&sheet, Input::Settled) {
                    unstyle(&d, "transition");
                }
            });
        }
        Sheet::Idle | Sheet::Pressed(..) | Sheet::Dragging(..) | Sheet::Settling | Sheet::Closing => {}
    }
}

fn enhance(d: &Element) {
    if d.has_attribute("data-sheet") {
        return;
    }
    attr(d, "data-sheet", "1");
    let handle = create("div", "op-sheet-handle");
    attr(&handle, "aria-hidden", "true");
    handle.set_inner_html("<span></span>");
    let _ = d.prepend_with_node_1(&handle);
    lock_scroll();

    let sheet: Machine = Rc::new(Cell::new(Sheet::Idle));
    let bind = |name: &str, handler: fn(&Element, &Machine, &Event)| {
        // The handler must not hold the dialog itself, or neither could be freed.
        let sheet = sheet.clone();
        on_active(d, name, move |event| {
            if let Some(d) = event.current_target().and_then(|t| t.dyn_into::<Element>().ok()) {
                handler(&d, &sheet, &event);
            }
        });
    };
    bind("close", |d, sheet, _| {
        send(sheet, Input::Closed);
        unstyle(d, "transition");
        unstyle(d, "transform");
        if !dialog_open() {
            unlock_scroll();
        }
    });
    bind("cancel", |d, sheet, event| {
        if animated() && !event.default_prevented() {
            event.prevent_default();
            close_sheet(d, sheet);
        }
    });
    bind("click", |d, sheet, event| {
        let outside = event.dyn_ref::<PointerEvent>().is_some_and(|p| f64::from(p.client_y()) < rect(d).top());
        if same(target_element(event).as_ref(), Some(d)) && media(PHONE) && outside {
            close_sheet(d, sheet);
        }
    });
    bind("pointerdown", press);
    bind("pointermove", drag);
    bind("pointerup", release);
    bind("pointercancel", release);
}

/// Selector for the button that is opening a sheet. The page may redraw it while
/// the sheet is open, and focus must then return to its replacement.
pub fn opener() -> Option<String> {
    let opener = closest(&active_element()?, "[data-detail],[data-native-info]")?;
    let name = if data(&opener, "detail").is_empty() { "native-info" } else { "detail" };
    Some(format!(r#"[data-{name}="{}"]"#, css_escape(&data(&opener, name))))
}

/// Call right after `dialog` opened, with the `opener` found before.
pub fn opened(dialog: &Element, opener: Option<String>) {
    if !has_class(dialog, "saved-dialog") {
        return;
    }
    enhance(dialog);
    let Some(selector) = opener else { return };
    let pending = Cell::new(Some(selector));
    on(dialog, "close", move |_| {
        let Some(selector) = pending.take() else { return };
        after(0, move || {
            let lost = active_element().is_none_or(|el| el.tag_name() == "BODY");
            if let Some(el) = lost.then(|| q(&selector)).flatten() {
                focus(&el);
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_sheet_never_reopens_while_closing() {
        let press = Press { id: 1, start_y: 0.0, from_handle: true };
        let at = Track { y: 0.0, at: 0.0, velocity: 0.0 };
        assert!(Sheet::Closing.next(Input::Press(press, at)).is_none());
        assert!(Sheet::Closing.next(Input::Close).is_none());
        assert!(Sheet::Closing.next(Input::Closed) == Some(Sheet::Idle));
        assert!(Sheet::Pressed(press, at).next(Input::Release) == Some(Sheet::Idle));
        assert!(Sheet::Dragging(press, at).next(Input::Release) == Some(Sheet::Settling));
    }
}
