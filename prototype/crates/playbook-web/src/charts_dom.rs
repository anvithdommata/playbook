//! Pure-Rust DOM hydration and interactive listeners for Playbook charts.
//!
//! Reference: `prototype/src/charts.tsx`.
//! Scans `[data-bklit-chart]` nodes, renders pure-Rust SVG + `.chart-series-key`
//! legend + accessible `<details class="gl-chart-data"><table>` via
//! `playbook_core::charts`, and wires hover/focus series dimming and pointermove
//! tooltips.

use crate::dom::{on_document,target_element,closest,data,style,find,find_all,create,rect};
use wasm_bindgen::JsCast;
use web_sys::{Element, HtmlElement, PointerEvent};

use crate::api::document;

const CHART_ERROR_HTML: &str = r#"<p class="gl-chart-error">Chart unavailable. Player forecasts remain available in the research table.</p>"#;

/// Hydrates all `[data-bklit-chart]` elements within `document`.
pub fn hydrate_document_charts() {
    if let Some(root) = document().and_then(|d| d.document_element()) {
        hydrate_charts(&root);
    }
}

/// Scans all `[data-bklit-chart]` elements inside `root` (including `root` itself
/// if it carries `data-bklit-chart`), renders SVG + legend + data table into
/// `.bklit-slot` (or the host node), sets `data-status="ready"`, and binds
/// interactive legend & tooltip listeners.
pub fn hydrate_charts(root: &Element) {
    let mut nodes: Vec<Element> = Vec::new();
    if root.has_attribute("data-bklit-chart") {
        nodes.push(root.clone());
    }
    if let Ok(list) = root.query_selector_all("[data-bklit-chart]") {
        for i in 0..list.length() {
            if let Some(el) = list.get(i).and_then(|n| n.dyn_into::<Element>().ok()) {
                nodes.push(el);
            }
        }
    }

    for node in nodes {
        hydrate_single_chart(&node);
    }
}

fn hydrate_single_chart(node: &Element) {
    let chart_type = node
        .get_attribute("data-bklit-chart")
        .unwrap_or_else(|| "bars".to_string());
    let raw_values = node.get_attribute("data-values").unwrap_or_default();
    let raw_labels = node.get_attribute("data-labels");

    let width = node.get_bounding_client_rect().width().max(1.);
    let sig = format!(
        "{width}|{}|{}|{}",
        chart_type,
        raw_values,
        raw_labels.as_deref().unwrap_or("")
    );
    if node.get_attribute("data-hydrated-sig").as_deref() == Some(sig.as_str()) {
        return;
    }

    thread_local! { static NEXT: std::cell::Cell<u64> = const { std::cell::Cell::new(0) }; }
    NEXT.set(NEXT.get()+1);
    let id = format!("pb-chart-{}",NEXT.get());
    let rendered = match chart_type.as_str() {
        "radar" => render_radar(&raw_values),
        "line" => render_line(&raw_values, raw_labels.as_deref(),width,&id),
        _ => render_bars(&raw_values, raw_labels.as_deref(),width,&id),
    };

    let target = node
        .query_selector(".bklit-slot")
        .ok()
        .flatten()
        .unwrap_or_else(|| node.clone());

    match rendered {
        Some(html) => {
            target.set_inner_html(&html);
            let _ = node.set_attribute("data-status", "ready");
            let _ = node.set_attribute("data-hydrated-sig", &sig);

        }
        None => {
            target.set_inner_html(CHART_ERROR_HTML);
            let _ = node.set_attribute("data-status", "error");
        }
    }
}

fn render_bars(values_json: &str, labels_json: Option<&str>, width:f64,id:&str) -> Option<String> {
    let points: Vec<_> = serde_json::from_str(values_json).ok()?;
    let labels = match labels_json {
        Some(raw) if !raw.trim().is_empty() => serde_json::from_str(raw).unwrap_or_default(),
        _ => Default::default(),
    };
    Some(playbook_core::charts::render_bars_html(&points, &labels,width,id))
}

fn render_line(values_json: &str, labels_json: Option<&str>, width:f64,id:&str) -> Option<String> {
    let points: Vec<_> = serde_json::from_str(values_json).ok()?;
    let labels = match labels_json {
        Some(raw) if !raw.trim().is_empty() => serde_json::from_str(raw).unwrap_or_default(),
        _ => Default::default(),
    };
    Some(playbook_core::charts::render_line_html(&points, &labels,width,id))
}

fn render_radar(values_json: &str) -> Option<String> {
    let spec = serde_json::from_str(values_json).ok()?;
    Some(playbook_core::charts::render_radar_html(&spec))
}

// ---------------------------------------------------------------------------
// Interactive series legend: hover / focus dims sibling series (opacity: 0.38)
// ---------------------------------------------------------------------------

fn apply_series_opacity(container: &Element, active_series: Option<&str>) {
    let Ok(targets) = container.query_selector_all("[data-series]") else {
        return;
    };
    for i in 0..targets.length() {
        let Some(el) = targets.get(i).and_then(|n| n.dyn_into::<Element>().ok()) else {
            continue;
        };
        let opacity = match active_series {
            None => "1",
            Some(active) => {
                if el.get_attribute("data-series").as_deref() == Some(active) {
                    "1"
                } else {
                    "0.38"
                }
            }
        };
        if let Some(html) = el.dyn_ref::<HtmlElement>() {
            let _ = html.style().set_property("opacity", opacity);
        } else {
            let _ = el.set_attribute("opacity", opacity);
        }
    }
}

// ---------------------------------------------------------------------------
// Interactive data-point tooltip (.gl-chart-tooltip)
// ---------------------------------------------------------------------------

/// Listeners live on the document so replacing a chart releases all old nodes.
pub fn start(){
 for name in ["pointerover","pointerout","focusin","focusout"] {
 on_document(name,move |e|{
  let Some(t)=target_element(&e) else{return};
  let Some(host)=closest(&t,"[data-bklit-chart]") else{return};
  let entering=matches!(name,"pointerover"|"focusin");
  if let Some(series)=closest(&t,".chart-series-btn,.chart-radar-area"){
    let key=data(&series,"series");
    apply_series_opacity(&host,entering.then_some(key.as_str()));
  }
  if !entering && t.has_attribute("data-tooltip") {
    if let Some(tip)=find(&host,".gl-chart-tooltip"){tip.remove();}
    for mark in find_all(&host,".chart-hover"){let _=mark.set_attribute("style","display:none");}
  }
 });
 }
 on_document("pointermove",|event|{
  let Some(e)=event.dyn_ref::<PointerEvent>() else{return};
  let Some(hit)=target_element(&event).filter(|el|el.has_attribute("data-tooltip")) else{return};
  let Some(host)=closest(&hit,".gl-chart-visual") else{return};
  let tip=find(&host,".gl-chart-tooltip").unwrap_or_else(||{
    let tip=create("div","gl-chart-tooltip");
    style(&host,"position","relative");
    style(&tip,"position","absolute");style(&tip,"pointer-events","none");style(&tip,"z-index","10");
    let _=host.append_child(&tip);
    tip
  });
  let index=data(&hit,"index");
  if data(&tip,"index")!=index{
   // Only chart-hit elements generated by playbook_core contain escaped tooltip markup.
   if !hit.class_list().contains("chart-hit"){return}
   tip.set_inner_html(&data(&hit,"tooltip"));
   let _=tip.set_attribute("data-index",&index);
   for mark in find_all(&host,".chart-hover"){let _=mark.set_attribute("style",if data(&mark,"index")==index{"display:block"}else{"display:none"});}
  }
  let bounds=rect(&host);
  let x=(e.client_x() as f64-bounds.left()+12.).clamp(0.,(bounds.width()-rect(&tip).width()).max(0.));
  let y=(e.client_y() as f64-bounds.top()-12.).clamp(0.,(bounds.height()-rect(&tip).height()).max(0.));
  style(&tip,"left",&format!("{x}px"));style(&tip,"top",&format!("{y}px"));
 });
}
