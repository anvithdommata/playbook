//! One post-render pipeline. Anything that writes page content announces it, and
//! every registered hook then runs once, before paint. Hooks must be safe to
//! repeat; when a hook changes content itself the pass repeats, at most three times.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use crate::dom::{after, emit, microtask, on_document, on_document_capture, on_window};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Pipeline {
    Idle,
    Queued,
    Running,
    /// A hook changed content while running, so another pass is due.
    RunningDirty,
}

thread_local! {
    static PIPELINE: Cell<Pipeline> = const { Cell::new(Pipeline::Idle) };
    static HOOKS: RefCell<Vec<Rc<dyn Fn()>>> = const { RefCell::new(Vec::new()) };
}

pub fn content_changed() {
    match PIPELINE.get() {
        Pipeline::Idle => {
            PIPELINE.set(Pipeline::Queued);
            microtask(run);
        }
        Pipeline::Running => PIPELINE.set(Pipeline::RunningDirty),
        Pipeline::Queued | Pipeline::RunningDirty => {}
    }
}

/// Registers a hook for the life of the page.
pub fn after_render(hook: impl Fn() + 'static) {
    HOOKS.with_borrow_mut(|hooks| hooks.push(Rc::new(hook)));
    content_changed();
}

fn run() {
    let hooks = HOOKS.with_borrow(Clone::clone);
    for _ in 0..3 {
        PIPELINE.set(Pipeline::Running);
        for hook in &hooks {
            hook();
        }
        if PIPELINE.get() == Pipeline::Running {
            break;
        }
    }
    PIPELINE.set(Pipeline::Idle);
    emit("playbook:after-render");
}

pub fn start() {
    for name in ["gridiron:render", "gridiron:platform-mounted", "gridiron:content"] {
        on_document(name, |_| content_changed());
    }
    on_window("hashchange", |_| content_changed());
    // In-place updates made by page handlers settle before the next task.
    for name in ["click", "change", "submit"] {
        on_document_capture(name, |_| {
            after(0, content_changed);
        });
    }
}
