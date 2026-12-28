//! Live draft updates. A socket carries small events; any gap is fixed by reading the
//! full draft again. While the socket is down the draft is polled instead.

use std::cell::{Cell, RefCell};
use std::rc::{Rc, Weak};

use playbook_core::state_machines::{DraftWsEvent, DraftWsPhase};
use serde_json::{json, Value};
use wasm_bindgen::prelude::*;
use wasm_bindgen::JsCast;
use wasm_bindgen_futures::spawn_local;
use web_sys::{CloseEvent, MessageEvent, WebSocket};

use crate::api::{api_get, now_ms, window};

use super::util::{active_element, closest, encode, page_hidden, Json, Timer};

const POLL_MS: f64 = 5000.0;
const MAX_RETRY_MS: f64 = 30000.0;

#[derive(Debug, PartialEq)]
enum Applied {
    Same,
    Next(Value),
    /// Something was missed: read the whole draft again.
    Reload,
}

fn revision(state: &Value) -> f64 {
    state.n("draft.revision").unwrap_or(0.0)
}

fn apply_event(state: &Value, event: &Value) -> Applied {
    let current = revision(state);
    // Heartbeats carry only the revision saved in the database.
    if let Some(saved) = event.n("sync") {
        return if saved > current { Applied::Reload } else { Applied::Same };
    }
    let next = event.n("revision").unwrap_or(f64::NAN);
    if next <= current {
        return Applied::Same;
    }
    if next != current + 1.0 {
        return Applied::Reload;
    }
    let mut draft = if state.has("draft") {
        state.at("draft").clone()
    } else {
        json!({"teams": event.at("teams"), "rounds": event.at("rounds"), "clock": event.at("clock"), "picks": []})
    };
    let count = event.n("count").unwrap_or(-1.0);
    let mut picks = draft.at("picks").list().to_vec();
    if event.has("pick") {
        picks.push(event.at("pick").clone());
    } else {
        picks.truncate(count.max(0.0) as usize);
    }
    if picks.len() as f64 != count {
        return Applied::Reload;
    }
    draft["picks"] = Value::Array(picks);
    for key in ["status", "deadline", "revision"] {
        draft[key] = event.at(key).clone();
    }
    Applied::Next(json!({"draft": draft, "phase": event.at("phase"), "onClock": event.at("onClock")}))
}

/// Waits 1 s, 2 s, 4 s … up to 30 s, spread by ±50% so clients do not all return at once.
fn retry_delay(attempts: u32, spread: f64) -> f64 {
    let base = 1000.0 * 2f64.powi(attempts.saturating_sub(1).min(16) as i32);
    base.min(MAX_RETRY_MS) * (0.5 + spread)
}

/// An open socket. Dropping it removes its listeners and closes it.
struct Socket {
    ws: WebSocket,
    _on_message: Closure<dyn Fn(MessageEvent)>,
    _on_close: Closure<dyn Fn(CloseEvent)>,
}

impl Drop for Socket {
    fn drop(&mut self) {
        self.ws.set_onmessage(None);
        self.ws.set_onclose(None);
        let _ = self.ws.close();
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Reading {
    No,
    Yes,
}

pub struct Watcher {
    league: String,
    state: RefCell<Value>,
    phase: Cell<DraftWsPhase>,
    reading: Cell<Reading>,
    /// The newest revision we know exists.
    required: Cell<f64>,
    socket: RefCell<Option<Socket>>,
    connect_timer: RefCell<Option<Timer>>,
    clock_timer: RefCell<Option<Timer>>,
    poll_timer: RefCell<Option<Timer>>,
    mounted: Box<dyn Fn() -> bool>,
    render: Box<dyn Fn(&Value)>,
    error: Box<dyn Fn(&str)>,
}

impl Watcher {
    pub fn start(
        league: String,
        initial: Value,
        mounted: impl Fn() -> bool + 'static,
        render: impl Fn(&Value) + 'static,
        error: impl Fn(&str) + 'static,
    ) -> Rc<Self> {
        let watcher = Rc::new(Self {
            league,
            state: RefCell::new(initial),
            phase: Cell::new(DraftWsPhase::Connecting),
            reading: Cell::new(Reading::No),
            required: Cell::new(0.0),
            socket: RefCell::new(None),
            connect_timer: RefCell::new(None),
            clock_timer: RefCell::new(None),
            poll_timer: RefCell::new(None),
            mounted: Box::new(mounted),
            render: Box::new(render),
            error: Box::new(error),
        });
        // The caller puts the draft panel on the page after this returns.
        watcher.connect_in(0.0);
        let weak = Rc::downgrade(&watcher);
        watcher.poll_timer.replace(Timer::every(POLL_MS, move || with(&weak, Self::poll)));
        watcher
    }

    pub fn stop(&self) {
        self.step(DraftWsEvent::Stop);
        self.connect_timer.take();
        self.clock_timer.take();
        self.poll_timer.take();
        self.socket.take();
    }

    fn step(&self, event: DraftWsEvent) -> bool {
        let Ok(next) = self.phase.get().transition(event) else { return false };
        self.phase.set(next);
        true
    }

    fn stopped(&self) -> bool {
        self.phase.get() == DraftWsPhase::Stopped
    }

    fn show(self: &Rc<Self>, next: Value) {
        (self.render)(&next);
        let deadline = next.n("draft.deadline").filter(|d| *d != 0.0 && next.s("phase") == "ACTIVE");
        self.state.replace(next);
        let weak = Rc::downgrade(self);
        self.clock_timer.replace(deadline.and_then(|at| {
            Timer::once(at - now_ms(), move || {
                with(&weak, |w| {
                    let mut expired = w.state.borrow().clone();
                    expired["phase"] = json!("AWAITING_AUTOPICK");
                    w.show(expired);
                })
            })
        }));
    }

    fn reload(self: &Rc<Self>) {
        if self.reading.replace(Reading::Yes) == Reading::Yes {
            return;
        }
        let watcher = self.clone();
        spawn_local(async move {
            let result = api_get(&format!("/leagues/{}/draft-state", watcher.league)).await;
            watcher.reading.set(Reading::No);
            if watcher.stopped() {
                return;
            }
            match result {
                Ok(next) => {
                    let newer = revision(&next) >= revision(&watcher.state.borrow());
                    if newer {
                        watcher.show(next);
                    }
                }
                Err(e) => (watcher.error)(&e.message),
            }
            // Still behind: start a fresh connection rather than trust this one.
            if watcher.required.get() > revision(&watcher.state.borrow()) {
                if let Some(socket) = watcher.socket.borrow().as_ref() {
                    let _ = socket.ws.close();
                }
            }
        });
    }

    fn poll(self: &Rc<Self>) {
        if !(self.mounted)() {
            return self.stop();
        }
        let typing = active_element().is_some_and(|el| closest(&el, "#native-draft-state form").is_some());
        if self.phase.get() != DraftWsPhase::Connected && !page_hidden() && !typing {
            self.reload();
        }
    }

    fn connect_in(self: &Rc<Self>, ms: f64) {
        let weak = Rc::downgrade(self);
        self.connect_timer.replace(Timer::once(ms, move || with(&weak, Self::connect)));
    }

    fn connect(self: &Rc<Self>) {
        if !(self.mounted)() {
            return self.stop();
        }
        let state = self.state.borrow().clone();
        self.show(state);
        let Some(ws) = socket_url(&self.league).and_then(|url| WebSocket::new(&url).ok()) else { return self.disconnected() };
        let weak = Rc::downgrade(self);
        let on_message = Closure::<dyn Fn(MessageEvent)>::new(move |e: MessageEvent| {
            let event = e.data().as_string().and_then(|text| serde_json::from_str(&text).ok());
            if let Some(event) = event {
                with(&weak, |w| w.receive(&event));
            }
        });
        let weak = Rc::downgrade(self);
        let on_close = Closure::<dyn Fn(CloseEvent)>::new(move |_: CloseEvent| with(&weak, Self::disconnected));
        ws.set_onmessage(Some(on_message.as_ref().unchecked_ref()));
        ws.set_onclose(Some(on_close.as_ref().unchecked_ref()));
        self.socket.replace(Some(Socket { ws, _on_message: on_message, _on_close: on_close }));
    }

    fn receive(self: &Rc<Self>, event: &Value) {
        if !(self.mounted)() {
            return self.stop();
        }
        // The first message proves the connection works; later ones change nothing here.
        if self.phase.get() != DraftWsPhase::Connected {
            self.step(DraftWsEvent::Opened);
        }
        let applied = apply_event(&self.state.borrow(), event);
        match applied {
            Applied::Same => {}
            Applied::Next(next) => self.show(next),
            Applied::Reload => {
                let wanted = event.n("sync").or_else(|| event.n("revision")).unwrap_or(0.0);
                self.required.set(self.required.get().max(wanted));
                self.reload();
            }
        }
    }

    fn disconnected(self: &Rc<Self>) {
        if self.step(DraftWsEvent::Disconnected) {
            if let DraftWsPhase::Reconnecting { attempts } = self.phase.get() {
                self.connect_in(retry_delay(attempts, js_sys::Math::random()));
            }
        }
    }
}

fn with(weak: &Weak<Watcher>, f: impl FnOnce(&Rc<Watcher>)) {
    if let Some(watcher) = weak.upgrade().filter(|w| !w.stopped()) {
        f(&watcher);
    }
}

fn socket_url(league: &str) -> Option<String> {
    let location = window()?.location();
    let scheme = if location.protocol().ok()? == "https:" { "wss" } else { "ws" };
    Some(format!("{scheme}://{}/ws?league={}", location.host().ok()?, encode(league)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state(revision: u32, picks: usize) -> Value {
        json!({"draft": {"teams": ["a", "b"], "rounds": 2, "revision": revision, "status": "ACTIVE", "picks": vec![json!({"player": "x"}); picks]}, "phase": "ACTIVE", "onClock": "a"})
    }

    #[test]
    fn the_next_pick_is_added() {
        let event = json!({"revision": 3, "count": 2, "pick": {"player": "y"}, "status": "ACTIVE", "deadline": 9, "phase": "ACTIVE", "onClock": "b"});
        let Applied::Next(next) = apply_event(&state(2, 1), &event) else { panic!("expected a new state") };
        assert_eq!(next.s("draft.picks.1.player"), "y");
        assert_eq!((revision(&next), next.s("onClock")), (3.0, "b".into()));
    }

    #[test]
    fn undo_drops_the_last_pick() {
        let event = json!({"revision": 3, "count": 1, "status": "PAUSED", "phase": "PAUSED", "onClock": "a"});
        let Applied::Next(next) = apply_event(&state(2, 2), &event) else { panic!("expected a new state") };
        assert_eq!(next.at("draft.picks").list().len(), 1);
    }

    #[test]
    fn gaps_reload_and_old_events_are_ignored() {
        assert_eq!(apply_event(&state(2, 1), &json!({"revision": 2, "count": 1})), Applied::Same);
        assert_eq!(apply_event(&state(2, 1), &json!({"revision": 4, "count": 1})), Applied::Reload);
        assert_eq!(apply_event(&state(2, 1), &json!({"revision": 3, "count": 5, "pick": {}})), Applied::Reload);
        assert_eq!(apply_event(&state(2, 1), &json!({"sync": 2})), Applied::Same);
        assert_eq!(apply_event(&state(2, 1), &json!({"sync": 3})), Applied::Reload);
        assert_eq!(apply_event(&state(2, 1), &json!({})), Applied::Reload);
    }

    #[test]
    fn retries_back_off_to_thirty_seconds() {
        assert_eq!(retry_delay(1, 0.5), 1000.0);
        assert_eq!(retry_delay(3, 0.5), 4000.0);
        assert_eq!(retry_delay(50, 0.5), 30000.0);
        assert_eq!(retry_delay(1, 0.0), 500.0);
    }
}
