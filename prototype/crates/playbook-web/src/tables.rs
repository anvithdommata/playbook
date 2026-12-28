//! Table tools for every plain data table: sort, filter, paging, column order and
//! visibility, and CSV export. Rows are only reordered or hidden, never rewritten,
//! so official ranks stay as supplied.
//!
//! Each table keeps its state here and shares one set of document listeners. A
//! table that left the page is dropped on the next render.

use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::HashMap;

use js_sys::Array;
use playbook_core::js::to_number;
use serde_json::{json, Value};
use wasm_bindgen::{JsCast, JsValue};
use web_sys::{Element, Event, HtmlElement, HtmlInputElement};

use crate::dom::{
    active_element, attr, class, closest, contains, create, data, esc, find, find_all, focus_quietly, hash,
    js_call, js_get, on_document, on_document_capture, on_window, page_all, set_disabled, set_hidden, set_value, sync_text,
    target_element, text_of, value_of, within,
};
use crate::hooks;
use crate::saved::names::Names;
use crate::saved::util::{download, Json};
use crate::state::{storage_get_json, storage_set_json};

const ALL_ROWS: usize = 9999;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Sort {
    column: usize,
    desc: bool,
}

/// Column order and hidden columns, remembered per table in the browser.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Layout {
    order: Vec<usize>,
    hidden: Vec<usize>,
}

impl Layout {
    fn new(columns: usize) -> Self {
        Self { order: (0..columns).collect(), hidden: Vec::new() }
    }

    /// A stored layout is used only when it names every column exactly once.
    fn restore(stored: Option<&Value>, columns: usize) -> Self {
        let read = |key: &str| -> Vec<usize> {
            let list = stored.map(|s| s.at(key).list()).unwrap_or_default();
            list.iter().filter_map(|v| usize::try_from(v.as_u64()?).ok()).collect()
        };
        let order = read("order");
        let mut sorted = order.clone();
        sorted.sort_unstable();
        if sorted != (0..columns).collect::<Vec<_>>() {
            return Self::new(columns);
        }
        let mut hidden = read("hidden");
        hidden.retain(|c| *c < columns);
        if hidden.len() >= columns {
            hidden.clear();
        }
        Self { order, hidden }
    }

    fn visible(&self) -> Vec<usize> {
        self.order.iter().copied().filter(|c| !self.hidden.contains(c)).collect()
    }

    /// Moves a column one step. False at the edge.
    fn step(&mut self, column: usize, right: bool) -> bool {
        let Some(at) = self.order.iter().position(|c| *c == column) else { return false };
        let to = if right { at + 1 } else { at.wrapping_sub(1) };
        if to >= self.order.len() {
            return false;
        }
        self.order.swap(at, to);
        true
    }

    /// Puts one column where another one is, as dropping a header does.
    fn drop_on(&mut self, column: usize, target: usize) -> bool {
        if column == target || !self.order.contains(&column) || !self.order.contains(&target) {
            return false;
        }
        self.order.retain(|c| *c != column);
        let at = self.order.iter().position(|c| *c == target).unwrap_or(0);
        self.order.insert(at, column);
        true
    }

    /// Shows or hides a column. The last visible column cannot be hidden.
    fn show(&mut self, column: usize, on: bool) -> bool {
        if on {
            self.hidden.retain(|c| *c != column);
        } else if self.hidden.len() + 1 >= self.order.len() {
            return false;
        } else if !self.hidden.contains(&column) {
            self.hidden.push(column);
        }
        true
    }
}

struct Row {
    el: Element,
    cells: Vec<Element>,
}

impl Row {
    fn value(&self, column: usize) -> String {
        let cell = &self.cells[column];
        let text = find(cell, ".player-name").map(|n| text_of(&n)).filter(|t| !t.is_empty());
        text.unwrap_or_else(|| text_of(cell)).trim().to_string()
    }
}

struct Table {
    table: Element,
    tools: Element,
    footer: Element,
    key: String,
    labels: Vec<String>,
    headers: Vec<Element>,
    rows: Vec<Row>,
    layout: Layout,
    /// Column order currently in the document.
    drawn: Option<Vec<usize>>,
    query: String,
    filter_column: Option<usize>,
    filter_value: String,
    default_sort: Option<Sort>,
    sort: Option<Sort>,
    page: usize,
    page_size: usize,
}

thread_local! {
    static TABLES: RefCell<Vec<Table>> = const { RefCell::new(Vec::new()) };
    /// Sorts chosen on this page visit, so a redrawn table keeps them.
    static SORTS: RefCell<HashMap<String, Sort>> = RefCell::new(HashMap::new());
    static NAMES: Names = Names::numeric();
}

// --- Pure rules -----------------------------------------------------------

/// Reads "$1,250", "+3.4" and the first half of "7–2" as numbers.
fn numeric(text: &str) -> Option<f64> {
    let plain: String = text.chars().filter(|c| !matches!(c, '$' | ',' | '+')).collect();
    let n = to_number(plain.split('–').next().unwrap_or(""));
    n.is_finite().then_some(n)
}

/// Numbers sort by value; anything else by the visitor's own text order.
fn compare(a: &str, b: &str, by_text: impl Fn(&str, &str) -> Ordering) -> Ordering {
    match (numeric(a), numeric(b)) {
        (Some(x), Some(y)) if !a.is_empty() && !b.is_empty() => x.total_cmp(&y),
        _ => by_text(a, b),
    }
}

/// Quotes a CSV cell. Text a spreadsheet would run as a formula gets a leading quote mark.
fn quote(text: &str) -> String {
    let guard = if text.starts_with(['=', '+', '@', '-']) { "'" } else { "" };
    format!("\"{guard}{}\"", text.replace('"', "\"\""))
}

fn label_of(header: &str, index: usize) -> String {
    let plain: String = header.trim().chars().filter(|c| !matches!(c, '↕' | '↓' | '↑')).collect();
    match plain.trim() {
        "" => format!("Column {}", index + 1),
        text => text.to_string(),
    }
}

// --- Drawing --------------------------------------------------------------

impl Table {
    /// Row indexes that pass the filters, in sorted order.
    fn current(&self) -> Vec<usize> {
        let keep = |row: &Row| {
            let text = || row.el.dyn_ref::<HtmlElement>().map(HtmlElement::inner_text).unwrap_or_default().to_lowercase();
            (self.query.is_empty() || text().contains(&self.query))
                && self.filter_column.is_none_or(|c| row.value(c).to_lowercase().contains(&self.filter_value))
        };
        let mut list: Vec<usize> = (0..self.rows.len()).filter(|&i| keep(&self.rows[i])).collect();
        if let Some(sort) = self.sort {
            let values: Vec<String> = self.rows.iter().map(|r| r.value(sort.column)).collect();
            NAMES.with(|names| {
                let by_text = |a: &str, b: &str| names.compare(&names.key(a), &names.key(b));
                list.sort_by(|&a, &b| {
                    let order = compare(&values[a], &values[b], by_text);
                    if sort.desc { order.reverse() } else { order }
                });
            });
        }
        list
    }

    fn draw(&mut self) {
        let focused = active_element().filter(|el| contains(&self.table, Some(el)));
        let list = self.current();
        let pages = list.len().div_ceil(self.page_size).max(1);
        self.page = self.page.min(pages - 1);

        let moved = self.drawn.as_ref() != Some(&self.layout.order);
        let sorted = |c: usize| self.sort.filter(|s| s.column == c);
        let head = self.headers[0].parent_element();
        for &c in &self.layout.order {
            let header = &self.headers[c];
            if let Some(head) = head.as_ref().filter(|_| moved) {
                let _ = head.append_child(header);
            }
            let (state, arrow) = match sorted(c) {
                Some(Sort { desc: true, .. }) => ("descending", "↓"),
                Some(Sort { desc: false, .. }) => ("ascending", "↑"),
                None => ("none", "↕"),
            };
            set_hidden(header, self.layout.hidden.contains(&c));
            attr(header, "aria-sort", state);
            class(header, "sorted-column", sorted(c).is_some());
            if let Some(button) = find(header, "button") {
                sync_text(&button, &format!("{} {arrow}", self.labels[c]));
            }
        }
        for row in &self.rows {
            for &c in &self.layout.order {
                let cell = &row.cells[c];
                if moved {
                    let _ = row.el.append_child(cell);
                }
                set_hidden(cell, self.layout.hidden.contains(&c));
                class(cell, "sorted-column", sorted(c).is_some());
            }
        }
        self.drawn = Some(self.layout.order.clone());

        let shown: Array = list.iter().skip(self.page * self.page_size).take(self.page_size).map(|&i| &self.rows[i].el).collect();
        if let Some(body) = find(&self.table, "tbody") {
            body.replace_children_with_node(&shown);
        }
        if let Some(el) = focused.filter(|el| el.is_connected() && active_element().as_ref() != Some(el)) {
            focus_quietly(&el);
        }
        if let Some(status) = find(&self.footer, "span") {
            let text = format!("{} of {} rows · Page {} of {pages}", list.len(), self.rows.len(), self.page + 1);
            sync_text(&status, &text);
        }
        for (name, off) in [("prev", self.page == 0), ("next", self.page + 1 >= pages)] {
            if let Some(button) = find(&self.footer, &format!("[data-{name}]")) {
                set_disabled(&button, off);
            }
        }
        storage_set_json(&self.key, &json!({"order": self.layout.order, "hidden": self.layout.hidden}));
    }

    fn csv(&self) -> String {
        let columns = self.layout.visible();
        let line = |cell: &dyn Fn(usize) -> String| columns.iter().map(|&c| quote(&cell(c))).collect::<Vec<_>>().join(",");
        let mut lines = vec![line(&|c| self.labels[c].clone())];
        lines.extend(self.current().into_iter().map(|i| line(&|c| self.rows[i].value(c))));
        lines.join("\n")
    }

    fn sort_by(&mut self, column: usize) {
        let desc = self.sort.is_some_and(|s| s.column == column && !s.desc);
        let sort = Sort { column, desc };
        self.sort = Some(sort);
        SORTS.with_borrow_mut(|all| all.insert(self.key.clone(), sort));
        self.page = 0;
    }

    fn reset(&mut self) {
        self.query.clear();
        self.filter_value.clear();
        self.filter_column = None;
        self.sort = self.default_sort;
        self.page = 0;
        self.layout = Layout::new(self.headers.len());
        SORTS.with_borrow_mut(|all| all.remove(&self.key));
        for input in find_all(&self.tools, "input:not([type=checkbox])") {
            set_value(&input, "");
        }
        if let Some(select) = find(&self.tools, "[data-filter-column]") {
            set_value(&select, "-1");
        }
        for check in find_all(&self.tools, "[data-visible]") {
            check_box(&check, true);
        }
    }

    fn owns(&self, el: &Element) -> bool {
        [&self.table, &self.tools, &self.footer].iter().any(|part| part.contains(Some(el)))
    }
}

fn check_box(el: &Element, on: bool) {
    if let Some(input) = el.dyn_ref::<HtmlInputElement>() {
        input.set_checked(on);
    }
}

fn tools_html(labels: &[String], layout: &Layout) -> String {
    let choices: String = labels.iter().enumerate().map(|(i, l)| format!(r#"<option value="{i}">{}</option>"#, esc(l))).collect();
    let columns: String = labels
        .iter()
        .enumerate()
        .map(|(i, l)| {
            let l = esc(l);
            let checked = if layout.hidden.contains(&i) { "" } else { "checked" };
            format!(
                r#"<div><label><input type="checkbox" data-visible="{i}" {checked}>{l}</label><button type="button" data-move="{i}" data-direction="-1" aria-label="Move {l} column left">←</button><button type="button" data-move="{i}" data-direction="1" aria-label="Move {l} column right">→</button></div>"#
            )
        })
        .collect();
    // The Players page has its own search box.
    let search = if hash() == "players" { "hidden" } else { "" };
    format!(
        r#"<summary>Table tools</summary><div class="interactive-toolbar"><label {search}>Filter rows<input type="search" data-filter-rows aria-label="Filter table rows" placeholder="Search this table…"></label><label>Filter column<select data-filter-column aria-label="Filter table column"><option value="-1">All columns</option>{choices}</select></label><label>Value<input data-filter-value aria-label="Column filter value" placeholder="Contains…"></label><label>Rows<select data-page-size aria-label="Rows per page"><option>10</option><option selected>25</option><option>50</option><option value="{ALL_ROWS}">All</option></select></label><details class="column-options"><summary>Columns</summary><div>{columns}</div></details><button type="button" data-reset>Reset</button><button type="button" data-export>Export CSV</button></div>"#
    )
}

fn enhance(table: &Element, index: usize) -> Option<Table> {
    let head = find(table, "thead tr")?;
    find(table, "tbody")?;
    attr(table, "data-interactive", "true");
    let cells = |row: &Element| -> Vec<Element> {
        find_all(row, ":scope > *")
    };
    let headers = cells(&head);
    let rows: Vec<Row> = find_all(table, "tbody:first-of-type > tr").into_iter().map(|el| Row { cells: cells(&el), el }).collect();
    if headers.is_empty() || rows.is_empty() || rows.iter().any(|r| r.cells.len() != headers.len()) {
        return None;
    }
    let labels: Vec<String> = headers.iter().enumerate().map(|(i, h)| label_of(&text_of(h), i)).collect();
    let page = hash();
    let key = format!("pb-columns-{}-{index}-{}", if page.is_empty() { page } else { format!("#{page}") }, labels.join("|"));
    let layout = Layout::restore(storage_get_json::<Value>(&key).as_ref(), headers.len());

    let supplied = headers.iter().enumerate().find_map(|(column, h)| match h.get_attribute("aria-sort").as_deref() {
        Some("ascending") => Some(Sort { column, desc: false }),
        Some("descending") => Some(Sort { column, desc: true }),
        _ => None,
    });
    let default_sort = supplied.or_else(|| (hash() == "standings").then_some(Sort { column: 0, desc: false }));
    let sort = SORTS.with_borrow(|all| all.get(&key).copied()).or(default_sort);

    for (header, label) in headers.iter().zip(&labels) {
        if find(header, "button").is_none() {
            header.set_inner_html(&format!(r#"<button type="button" class="column-sort">{} ↕</button>"#, esc(label)));
        }
        attr(header, "draggable", "true");
    }

    let tools = create("details", "table-tools-toggle");
    tools.set_inner_html(&tools_html(&labels, &layout));
    let footer = create("div", "interactive-footer");
    footer.set_inner_html(r#"<span aria-live="polite"></span><button type="button" data-prev>Previous</button><button type="button" data-next>Next</button>"#);
    let wrapper = closest(table, ".table-scroll").unwrap_or_else(|| table.clone());
    let after = |anchor: &Element, el: &Element| {
        let _ = anchor.insert_adjacent_element("afterend", el);
    };
    if within(table, ".table-panel") {
        after(&wrapper, &tools);
        after(&tools, &footer);
    } else {
        let _ = wrapper.insert_adjacent_element("beforebegin", &tools);
        after(&wrapper, &footer);
    }
    let mut state = Table {
        table: table.clone(),
        tools,
        footer,
        key,
        labels,
        headers,
        rows,
        layout,
        drawn: None,
        query: String::new(),
        filter_column: None,
        filter_value: String::new(),
        default_sort,
        sort,
        page: 0,
        page_size: 25,
    };
    state.draw();
    Some(state)
}

fn enhance_all() {
    TABLES.with_borrow_mut(|tables| {
        tables.retain(|t| t.table.is_connected());
        let found = page_all("#content table:not([data-interactive])");
        tables.extend(found.iter().enumerate().filter_map(|(i, table)| enhance(table, i)));
    });
}

// --- Events ---------------------------------------------------------------

/// Changes the table that owns `el` and redraws it when `change` says so.
fn update(el: &Element, change: impl FnOnce(&mut Table) -> bool) {
    // Row motion measures the old positions first, while no table is borrowed.
    let ours = TABLES.with_borrow(|tables| tables.iter().any(|t| t.owns(el)));
    if !ours {
        return;
    }
    crate::api::dispatch_custom_event("playbook:flip-capture", &json!({"kind": "table"}));
    TABLES.with_borrow_mut(|tables| {
        if let Some(table) = tables.iter_mut().find(|t| t.owns(el)) {
            if change(table) {
                table.draw();
            }
        }
    });
    crate::dom::emit("playbook:flip-play");
}

fn column(el: &Element, name: &str) -> Option<usize> {
    el.get_attribute(&format!("data-{name}"))?.parse().ok()
}

fn header_index(table: &Table, el: &Element) -> Option<usize> {
    let header = closest(el, "th")?;
    table.headers.iter().position(|h| *h == header)
}

fn on_click(event: &Event) {
    let Some(target) = target_element(event) else { return };
    let Some(button) = closest(&target, "#content button") else { return };
    if within(&button, "thead") {
        let own = button.get_attribute("data-sort").is_none();
        if own {
            update(&button, |t| header_index(t, &button).is_some_and(|c| {
                t.sort_by(c);
                true
            }));
        } else {
            // The page sorts this column itself; its choice replaces a remembered one.
            let key = TABLES.with_borrow(|all| all.iter().find(|t| t.owns(&button)).map(|t| t.key.clone()));
            SORTS.with_borrow_mut(|all| key.and_then(|k| all.remove(&k)));
        }
    } else if let Some(c) = column(&button, "move") {
        update(&button, |t| t.layout.step(c, data(&button, "direction") == "1"));
    } else if button.has_attribute("data-reset") {
        update(&button, |t| {
            t.reset();
            true
        });
    } else if button.has_attribute("data-export") {
        let csv = TABLES.with_borrow(|all| all.iter().find(|t| t.owns(&button)).map(Table::csv));
        if let Some(csv) = csv {
            download(&format!("playbook-{}.csv", hash()), "text/csv;charset=utf-8", &csv);
        }
    } else if button.has_attribute("data-prev") || button.has_attribute("data-next") {
        update(&button, |t| {
            t.page = if button.has_attribute("data-next") { t.page + 1 } else { t.page.saturating_sub(1) };
            true
        });
    }
}

fn on_input(event: &Event) {
    let Some(el) = target_element(event) else { return };
    let (rows, value) = (el.has_attribute("data-filter-rows"), el.has_attribute("data-filter-value"));
    if !rows && !value {
        return;
    }
    let text = value_of(&el).to_lowercase();
    update(&el, |t| {
        *if rows { &mut t.query } else { &mut t.filter_value } = text;
        t.page = 0;
        true
    });
    hooks::content_changed();
}

fn on_change(event: &Event) {
    let Some(el) = target_element(event) else { return };
    if el.has_attribute("data-filter-column") {
        update(&el, |t| {
            t.filter_column = value_of(&el).parse().ok();
            t.page = 0;
            true
        });
    } else if el.has_attribute("data-page-size") {
        update(&el, |t| {
            t.page_size = value_of(&el).parse().unwrap_or(25);
            t.page = 0;
            true
        });
    } else if let Some(c) = column(&el, "visible") {
        let on = el.dyn_ref::<HtmlInputElement>().is_some_and(HtmlInputElement::checked);
        update(&el, |t| {
            let changed = t.layout.show(c, on);
            if !changed {
                check_box(&el, true);
            }
            changed
        });
    }
}

const DRAG_TYPE: &str = "text/plain";

fn on_drag(event: &Event) {
    let Some(header) = target_element(event).and_then(|t| closest(&t, "#content th[draggable]")) else { return };
    let index = TABLES.with_borrow(|all| all.iter().find(|t| t.owns(&header)).and_then(|t| header_index(t, &header)));
    let Some(index) = index else { return };
    let transfer = js_get(event, "dataTransfer");
    match event.type_().as_str() {
        "dragstart" => {
            let args = Array::of2(&JsValue::from_str(DRAG_TYPE), &JsValue::from_str(&index.to_string()));
            js_call(&transfer, "setData", &args);
        }
        "dragover" => event.prevent_default(),
        _ => {
            event.prevent_default();
            let from = js_call(&transfer, "getData", &Array::of1(&DRAG_TYPE.into())).and_then(|v| v.as_string());
            if let Some(from) = from.and_then(|v| v.parse().ok()) {
                update(&header, |t| t.layout.drop_on(from, index));
            }
        }
    }
}

// --- Column filter shown as a chip ----------------------------------------

/// The column filter of the table inside `panel`, as chip text.
pub fn column_filter(panel: &Element) -> Option<String> {
    TABLES.with_borrow(|all| {
        let t = all.iter().find(|t| panel.contains(Some(&t.table)) && !t.filter_value.is_empty())?;
        let input = find(&t.tools, "[data-filter-value]")?;
        let name = t.filter_column.map_or("Any column", |c| t.labels[c].as_str());
        Some(format!("{name} · {}", value_of(&input)))
    })
}

pub fn clear_column_filter(panel: &Element) {
    let Some(input) = find(panel, "[data-filter-value]") else { return };
    set_value(&input, "");
    update(&input, |t| {
        t.filter_value.clear();
        t.page = 0;
        true
    });
}

pub fn start() {
    hooks::after_render(enhance_all);
    // Ahead of the page, which may redraw the table on the same click.
    on_document_capture("click", |e| on_click(&e));
    on_document("input", |e| on_input(&e));
    on_document("change", |e| on_change(&e));
    for name in ["dragstart", "dragover", "drop"] {
        on_document(name, |e| on_drag(&e));
    }
    on_window("hashchange", |_| SORTS.with_borrow_mut(HashMap::clear));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_compare_as_numbers_when_both_are_numbers() {
        let text = |a: &str, b: &str| a.cmp(b);
        assert_eq!(compare("$1,250", "900", text), Ordering::Greater);
        assert_eq!(compare("+3.4", "-1", text), Ordering::Greater);
        assert_eq!(compare("10–3", "9–4", text), Ordering::Greater);
        assert_eq!(compare("", "4", text), Ordering::Less);
        assert_eq!(compare("Allen", "4", text), Ordering::Greater);
    }

    #[test]
    fn csv_cells_are_quoted_and_cannot_run_as_formulas() {
        assert_eq!(quote(r#"The "Mob""#), r#""The ""Mob""""#);
        for start in ["=SUM(A1)", "+1", "@x", "-4"] {
            assert_eq!(quote(start), format!("\"'{start}\""));
        }
    }

    #[test]
    fn labels_drop_sort_arrows_and_never_stay_empty() {
        assert_eq!(label_of(" Player ↕", 0), "Player");
        assert_eq!(label_of("↓", 2), "Column 3");
    }

    #[test]
    fn a_stored_layout_must_name_every_column_once() {
        let good = json!({"order": [2, 0, 1], "hidden": [1]});
        assert_eq!(Layout::restore(Some(&good), 3), Layout { order: vec![2, 0, 1], hidden: vec![1] });
        assert_eq!(Layout::restore(Some(&good), 3).visible(), [2, 0]);
        for bad in [json!({"order": [0, 0, 1]}), json!({"order": [0, 1]}), json!({"order": [0, 1, 5]}), json!(null)] {
            assert_eq!(Layout::restore(Some(&bad), 3), Layout::new(3));
        }
        let all_hidden = json!({"order": [0, 1], "hidden": [0, 1]});
        assert_eq!(Layout::restore(Some(&all_hidden), 2).visible(), [0, 1]);
    }

    #[test]
    fn columns_move_and_the_last_one_stays_visible() {
        let mut l = Layout::new(3);
        assert!(!l.step(0, false));
        assert!(l.step(0, true));
        assert_eq!(l.order, [1, 0, 2]);
        assert!(l.drop_on(2, 1));
        assert_eq!(l.order, [2, 1, 0]);
        assert!(l.show(0, false) && l.show(1, false));
        assert!(!l.show(2, false));
        assert!(l.show(0, true));
        assert_eq!(l.visible(), [2, 0]);
    }
}
