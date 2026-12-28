//! In-app confirm and prompt dialogs, used instead of the browser's own.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use wasm_bindgen::{JsCast, JsValue};
use web_sys::{Element, MouseEvent};

use crate::dom::{
    active_element, after, close_dialog, connected, create, doc, emit, esc, find, focus_quietly, html, on, rect,
    show_dialog, target_element, value_of, within,
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Stage {
    Open,
    /// Closing by choice: focus goes back to the control that opened it.
    Closing,
    /// Another dialog is taking over, so focus is left alone.
    Replacing,
    Closed,
}

#[derive(Clone, Copy)]
enum Event {
    Finish,
    Replace,
    Closed,
}

impl Stage {
    fn next(self, event: Event) -> Option<Self> {
        match (self, event) {
            (Self::Open, Event::Finish) => Some(Self::Closing),
            (Self::Open, Event::Replace) => Some(Self::Replacing),
            (Self::Closing | Self::Replacing, Event::Closed) => Some(Self::Closed),
            (Self::Open, Event::Closed) | (Self::Closing | Self::Replacing | Self::Closed, _) => None,
        }
    }
}

struct Dialog {
    element: Element,
    return_focus: Option<Element>,
    stage: Cell<Stage>,
    /// The submitted text, or `None` when cancelled.
    result: RefCell<Option<String>>,
    resolve: js_sys::Function,
}

thread_local! {
    static ACTIVE: RefCell<Option<Rc<Dialog>>> = const { RefCell::new(None) };
}

impl Dialog {
    fn send(&self, event: Event) -> bool {
        match self.stage.get().next(event) {
            Some(next) => {
                self.stage.set(next);
                true
            }
            None => false,
        }
    }

    fn finish(self: &Rc<Self>, event: Event, result: Option<String>) {
        if !self.send(event) {
            return;
        }
        *self.result.borrow_mut() = result;
        close_dialog(&self.element);
    }

    /// Runs on the native close event, whatever closed the dialog.
    fn closed(self: &Rc<Self>) {
        // Closed from outside this file: the same as cancelling.
        let _ = self.stage.get() == Stage::Open && self.send(Event::Finish);
        let restore = self.stage.get() == Stage::Closing;
        if !self.send(Event::Closed) {
            return;
        }
        ACTIVE.with_borrow_mut(|active| {
            if active.as_ref().is_some_and(|a| Rc::ptr_eq(a, self)) {
                *active = None;
            }
        });
        self.element.remove();
        if let Some(opener) = self.return_focus.clone().filter(|_| restore) {
            after(0, move || {
                if connected(&opener) && !opener.has_attribute("disabled") {
                    focus_quietly(&opener);
                }
            });
        }
        let value = self.result.take().map_or(JsValue::NULL, JsValue::from);
        let _ = self.resolve.call1(&JsValue::NULL, &value);
    }
}

struct Prompt {
    label: &'static str,
    placeholder: &'static str,
}

fn clicked_outside(event: &web_sys::Event, dialog: &Element) -> bool {
    let Some(e) = event.dyn_ref::<MouseEvent>() else { return false };
    let r = rect(dialog);
    let (x, y) = (f64::from(e.client_x()), f64::from(e.client_y()));
    target_element(event).is_some_and(|t| t.is_same_node(Some(dialog)))
        && (x < r.left() || x > r.right() || y < r.top() || y > r.bottom())
}

async fn open(title: &str, message: &str, confirm: &str, danger: bool, prompt: Option<Prompt>) -> Option<String> {
    if let Some(active) = ACTIVE.take() {
        active.finish(Event::Replace, None);
    }
    let element = create("dialog", "saved-dialog pb-action-dialog");
    element.set_id("pb-action-dialog");
    let _ = element.set_attribute("aria-labelledby", "pb-dialog-title");
    let _ = element.set_attribute("aria-describedby", "pb-dialog-desc");
    let field = prompt.as_ref().map_or_else(String::new, |p| {
        format!(
            r#"<label class="pb-dialog-field">
    <span>{}</span>
    <input type="text" name="value" value="" placeholder="{}" maxlength="500" autocomplete="off" required>
  </label>"#,
            esc(p.label),
            esc(p.placeholder)
        )
    });
    element.set_inner_html(&format!(
        r#"<header>
      <h2 id="pb-dialog-title">{}</h2>
      <button type="button" class="icon-button" data-dialog-cancel aria-label="Close dialog">✕</button>
    </header>
    <p id="pb-dialog-desc" class="pb-dialog-message">{}</p>
    <p class="saved-dialog-error" role="alert"></p>
    <form class="pb-dialog-form" novalidate>
      {field}
      <div class="pb-dialog-actions">
        <button type="button" class="button" data-dialog-cancel>Cancel</button>
        <button type="submit" class="button {}" data-dialog-confirm>{}</button>
      </div>
    </form>"#,
        esc(title),
        esc(message),
        if danger { "danger" } else { "primary" },
        esc(confirm)
    ));

    let mut resolve = None;
    let done = js_sys::Promise::new(&mut |r, _| resolve = Some(r));
    let dialog = Rc::new(Dialog {
        element: element.clone(),
        return_focus: active_element(),
        stage: Cell::new(Stage::Open),
        result: RefCell::new(None),
        resolve: resolve.expect("a promise hands out its resolver immediately"),
    });
    ACTIVE.set(Some(dialog.clone()));

    let d = dialog.clone();
    on(&element, "close", move |_| d.closed());
    let d = dialog.clone();
    on(&element, "cancel", move |e| {
        e.prevent_default();
        d.finish(Event::Finish, None);
    });
    let d = dialog.clone();
    on(&element, "click", move |e| {
        let cancel = target_element(&e).is_some_and(|t| within(&t, "[data-dialog-cancel]"));
        if cancel || clicked_outside(&e, &d.element) {
            d.finish(Event::Finish, None);
        }
    });
    let label = prompt.map(|p| p.label);
    let d = dialog;
    on(find(&element, "form")?.as_ref(), "submit", move |e| {
        e.prevent_default();
        let Some(label) = label else {
            d.finish(Event::Finish, Some(String::new()));
            return;
        };
        let Some(input) = find(&d.element, r#"input[name="value"]"#) else { return };
        let value = value_of(&input).trim().to_string();
        if value.is_empty() {
            if let Some(error) = find(&d.element, ".saved-dialog-error") {
                error.set_text_content(Some(&format!("Please enter {} before submitting.", label.to_lowercase())));
            }
            focus_quietly(&input);
        } else {
            d.finish(Event::Finish, Some(value));
        }
    });

    doc().body()?.append_child(&element).ok()?;
    show_dialog(&element);
    emit("gridiron:overlay");
    let first = if label.is_some() { r#"input[name="value"]"# } else { "[data-dialog-confirm]" };
    if let Some(first) = find(&element, first) {
        focus_quietly(html(&first));
    }
    wasm_bindgen_futures::JsFuture::from(done).await.ok()?.as_string()
}

pub async fn open_confirm_dialog(title: &str, message: &str, confirm: &str, danger: bool) -> bool {
    open(title, message, confirm, danger, None).await.is_some()
}

/// Asks for the reason behind a report. `None` when cancelled.
pub async fn open_prompt_dialog(title: &str, message: &str, placeholder: &'static str) -> Option<String> {
    open(title, message, "Submit report", false, Some(Prompt { label: "Reason for reporting", placeholder })).await
}

