//! Charts as HTML and SVG text: bars, line, radar and sparklines.
//!
//! The markup keeps the class names and the pixel geometry of the bklit/visx charts, so the
//! stylesheet applies unchanged. Colours come only from the app's CSS variables.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::f64::consts::PI;
use std::fmt::Write;

use crate::js;

const COLOR_PRIMARY: &str = "var(--chart-line-primary)";
const COLOR_SECONDARY: &str = "var(--chart-line-secondary)";
const COLOR_TERTIARY: &str = "var(--chart-line-tertiary, var(--mut))";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ChartPoint {
    pub label: String,
    #[serde(default)]
    pub model: Option<f64>,
    #[serde(default)]
    pub baseline: Option<f64>,
    #[serde(default)]
    pub date: Option<String>,
}

/// Labels left out of the JSON keep their defaults; an empty baseline means a single series.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct ChartLabels {
    pub model: String,
    pub baseline: Option<String>,
    pub context: String,
}

impl Default for ChartLabels {
    fn default() -> Self {
        Self {
            model: "Your model".to_string(),
            baseline: Some("Sample host".to_string()),
            context: "PPR projected points · illustrative context".to_string(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RadarMetric {
    pub key: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RadarSeries {
    pub label: String,
    pub values: BTreeMap<String, f64>,
    pub raw: BTreeMap<String, String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RadarSpec {
    pub metrics: Vec<RadarMetric>,
    pub series: Vec<RadarSeries>,
    #[serde(default)]
    pub context: Option<String>,
}

/// Escape HTML special characters (`&`, `<`, `>`, `"`, `'`) to prevent XSS.
pub fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn finite(v: Option<f64>) -> Option<f64> {
    v.filter(|n| n.is_finite())
}

fn cell(v: Option<f64>) -> String {
    finite(v).map_or("Not supplied".into(), |n| js::to_fixed(n, 1))
}

/// Shortest text that reads back as the same number, as JavaScript writes attributes.
fn n(v: f64) -> String {
    js::number_to_string(v)
}

fn baseline_label(labels: &ChartLabels) -> Option<&str> {
    labels.baseline.as_deref().filter(|s| !s.is_empty())
}

// ---- d3 scales ------------------------------------------------------------------------------

/// d3's tick spacing. A negative step means "divide by" so that decimals stay exact.
fn tick_spec(start: f64, stop: f64, count: f64) -> (f64, f64, f64) {
    let step = (stop - start) / count;
    let power = step.log10().floor();
    let error = step / 10f64.powf(power);
    let factor = if error >= 50f64.sqrt() {
        10.0
    } else if error >= 10f64.sqrt() {
        5.0
    } else if error >= 2f64.sqrt() {
        2.0
    } else {
        1.0
    };
    if power < 0.0 {
        let inc = 10f64.powf(-power) / factor;
        let (mut first, mut last) = (js::round(start * inc), js::round(stop * inc));
        if first / inc < start {
            first += 1.0;
        }
        if last / inc > stop {
            last -= 1.0;
        }
        (first, last, -inc)
    } else {
        let inc = 10f64.powf(power) * factor;
        let (mut first, mut last) = (js::round(start / inc), js::round(stop / inc));
        if first * inc < start {
            first += 1.0;
        }
        if last * inc > stop {
            last -= 1.0;
        }
        (first, last, inc)
    }
}

fn ticks((start, stop): (f64, f64), count: f64) -> Vec<f64> {
    let (first, last, inc) = tick_spec(start, stop, count);
    (0..=(last - first) as i64)
        .map(|i| {
            if inc < 0.0 {
                (first + i as f64) / -inc
            } else {
                (first + i as f64) * inc
            }
        })
        .collect()
}

/// d3's `nice()`: widens the range to round tick values.
fn nice((mut start, mut stop): (f64, f64)) -> (f64, f64) {
    let mut before = 0.0;
    for _ in 0..10 {
        let step = tick_spec(start, stop, 10.0).2;
        if step == before {
            break;
        }
        if step > 0.0 {
            start = (start / step).floor() * step;
            stop = (stop / step).ceil() * step;
        } else {
            start = (start * step).ceil() / step;
            stop = (stop * step).floor() / step;
        }
        before = step;
    }
    (start, stop)
}

/// d3's linear scale; a range of one value maps to the middle.
fn scale((d0, d1): (f64, f64), (r0, r1): (f64, f64), v: f64) -> f64 {
    let t = if d1 == d0 { 0.5 } else { (v - d0) / (d1 - d0) };
    r0 * (1.0 - t) + r1 * t
}

/// Smallest and largest plotted value.
fn extent(points: &[Plotted]) -> (f64, f64) {
    points
        .iter()
        .flat_map(|p| p.values.iter().flatten())
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), &v| {
            (lo.min(v), hi.max(v))
        })
}

fn padding((lo, hi): (f64, f64)) -> f64 {
    let pad = (hi - lo) * 0.05;
    if pad == 0.0 {
        1.0
    } else {
        pad
    }
}

// ---- shared frame ---------------------------------------------------------------------------

/// Height of `.gl-chart-visual` in the stylesheet.
const HEIGHT: f64 = 240.0;
const LEFT: f64 = 22.0;
const TOP: f64 = 20.0;
const INNER_HEIGHT: f64 = HEIGHT - TOP - 44.0;
const COLORS: [&str; 2] = [COLOR_PRIMARY, COLOR_SECONDARY];

struct Plotted<'a> {
    point: &'a ChartPoint,
    /// Model, then baseline when that series is drawn.
    values: Vec<Option<f64>>,
}

fn legend(items: &[&str]) -> String {
    let mut html = String::from(r#"<div class="chart-series-key">"#);
    for (i, label) in items.iter().enumerate() {
        let _ = write!(
            html,
            r#"<button type="button" class="chart-series-btn" data-series="{i}" style="cursor:pointer"><i style="background:{}"></i>{}</button>"#,
            COLORS[i],
            escape_html(label)
        );
    }
    html + "</div>"
}

fn data_table(first: &str, points: &[ChartPoint], labels: &ChartLabels) -> String {
    let baseline = baseline_label(labels);
    let head = |text: &str| {
        format!(
            r#"<th scope="col" class="number">{}</th>"#,
            escape_html(text)
        )
    };
    let rows: String = points
        .iter()
        .map(|p| {
            format!(
                r#"<tr><th scope="row">{}</th><td class="number">{}</td>{}</tr>"#,
                escape_html(&p.label),
                cell(p.model),
                baseline.map_or(String::new(), |_| format!(
                    r#"<td class="number">{}</td>"#,
                    cell(p.baseline)
                ))
            )
        })
        .collect();
    format!(
        r#"<details class="gl-chart-data"><summary>View chart values <span>↓</span></summary><div class="table-scroll"><table><caption class="sr-only">{}</caption><thead><tr><th scope="col">{first}</th>{}{}</tr></thead><tbody>{rows}</tbody></table></div></details>"#,
        escape_html(&labels.context),
        head(&labels.model),
        baseline.map_or(String::new(), head)
    )
}

fn tooltip(point: &ChartPoint, labels: &ChartLabels) -> String {
    let row = |color: &str, name: &str, v: Option<f64>| {
        format!(
            r#"<div><i style="background: {color};"></i>{} <b>{}</b></div>"#,
            escape_html(name),
            cell(v)
        )
    };
    format!(
        r#"<div class="gl-chart-tooltip"><strong>{}</strong>{}{}<small>{}</small></div>"#,
        escape_html(&point.label),
        row(COLOR_PRIMARY, &labels.model, point.model),
        baseline_label(labels).map_or(String::new(), |name| row(
            COLOR_SECONDARY,
            name,
            point.baseline
        )),
        escape_html(&labels.context)
    )
}

/// The outline drawn around a series' value while its point is hovered.
fn ring(x: f64, y: f64, half: f64, color: &str) -> String {
    format!(
        r#"<rect class="chart-ring" fill="transparent" x="{0}" y="{1}" width="{2}" height="{2}" rx="{3}" ry="{3}" stroke="{color}" stroke-width="1.5"/>"#,
        n(x - half),
        n(y - half),
        n(half * 2.0),
        n(half * 2.0 * 0.25)
    )
}

/// Pointer area of one point (`from`..`to` in plot pixels), its tooltip, and what hovering draws.
struct Hover {
    from: f64,
    to: f64,
    x: f64,
    tooltip: String,
    marks: String,
}

/// Axis label at `x`, in pixels from the left edge of the plot.
struct AxisLabel<'a> {
    x: f64,
    text: &'a str,
}

fn frame(
    class: &str,
    inner: f64,
    y_domain: (f64, f64),
    id: &str,
    marks: &str,
    axis: &[AxisLabel],
    hovers: &[Hover],
) -> String {
    let mut out = format!(
        r#"<div class="relative w-full overflow-visible {class}" style="height:100%"><svg aria-hidden="true" class="overflow-visible" width="{0}" height="{HEIGHT}"><g transform="translate({LEFT},{TOP})"><defs><linearGradient id="{1}-fade" x1="0%" x2="100%" y1="0%" y2="0%"><stop offset="0%" stop-color="white" stop-opacity="0"/><stop offset="10%" stop-color="white"/><stop offset="90%" stop-color="white"/><stop offset="100%" stop-color="white" stop-opacity="0"/></linearGradient><mask id="{1}-mask"><rect fill="url(#{1}-fade)" width="{2}" height="{INNER_HEIGHT}"/></mask></defs><g class="chart-grid" mask="url(#{1}-mask)">"#,
        n(inner + LEFT + 24.0),
        id,
        n(inner)
    );
    for tick in ticks(y_domain, 4.0) {
        let y = n(scale(y_domain, (INNER_HEIGHT, 0.0), tick));
        let _ = write!(
            out,
            r#"<line x1="0" y1="{y}" x2="{}" y2="{y}" shape-rendering="crispEdges" stroke="var(--chart-grid)" stroke-width="1" stroke-dasharray="3 6"/>"#,
            n(inner)
        );
    }
    let _ = write!(out, "</g>{marks}");
    for (i, h) in hovers.iter().enumerate() {
        let _ = write!(
            out,
            r#"<g class="chart-hover" data-index="{i}" style="display:none">{}</g>"#,
            h.marks
        );
    }
    for (i, h) in hovers.iter().enumerate() {
        let _ = write!(
            out,
            r#"<rect class="chart-hit" data-index="{i}" data-x="{}" data-tooltip="{}" fill="transparent" x="{}" y="0" width="{}" height="{INNER_HEIGHT}" style="cursor:crosshair"/>"#,
            n(h.x + LEFT),
            escape_html(&h.tooltip),
            n(h.from),
            n(h.to - h.from)
        );
    }
    out.push_str("</g></svg>");
    for label in axis {
        let _ = write!(
            out,
            r#"<div class="absolute chart-axis-label" data-x="{0}" style="left:{0}px;bottom:12px;width:0;display:flex;justify-content:center"><span class="whitespace-nowrap text-chart-label text-xs">{1}</span></div>"#,
            n(label.x + LEFT),
            escape_html(label.text)
        );
    }
    out + "</div>"
}

/// Legend, plot and value table. `plot` draws the points that have something to show.
fn chart(first: &str, points: &[ChartPoint], labels: &ChartLabels, plot: Option<String>) -> String {
    let names: Vec<&str> = std::iter::once(labels.model.as_str())
        .chain(baseline_label(labels))
        .collect();
    format!(
        r#"{}<div class="gl-chart-visual" aria-hidden="true">{}</div>{}"#,
        legend(&names),
        plot.unwrap_or_else(|| {
            r#"<p class="gl-chart-context">No supplied numeric values to plot.</p>"#.into()
        }),
        data_table(first, points, labels)
    )
}

fn has_baseline(points: &[ChartPoint], labels: &ChartLabels) -> bool {
    baseline_label(labels).is_some() && points.iter().any(|p| finite(p.baseline).is_some())
}

/// Values per plotted point: one or two series.
fn plotted(
    points: &[ChartPoint],
    both: bool,
    keep: impl Fn(&[Option<f64>]) -> bool,
) -> Vec<Plotted<'_>> {
    points
        .iter()
        .map(|point| {
            let mut values = vec![finite(point.model)];
            if both {
                values.push(finite(point.baseline));
            }
            Plotted { point, values }
        })
        .filter(|p| keep(&p.values))
        .collect()
}

// ---- bars -----------------------------------------------------------------------------------

/// Bar chart `width` pixels wide. `id` must be unique on the page.
pub fn render_bars_html(
    points: &[ChartPoint],
    labels: &ChartLabels,
    width: f64,
    id: &str,
) -> String {
    let shown = plotted(points, has_baseline(points, labels), |v| {
        v.iter().any(Option::is_some)
    });
    let plot = (!shown.is_empty()).then(|| bars(&shown, labels, width, id));
    chart("Group", points, labels, plot)
}

fn bars(points: &[Plotted], labels: &ChartLabels, width: f64, id: &str) -> String {
    if width < 10.0 {
        return String::new();
    }
    let inner = width - LEFT - 24.0;
    let (lo, hi) = extent(points);
    let domain = nice(if lo >= 0.0 {
        (0.0, (if hi > 0.0 { hi } else { 100.0 }) * 1.1)
    } else {
        let pad = padding((lo, hi));
        ((lo - pad).min(0.0), (hi + pad).max(0.0))
    });
    let y = |v: f64| scale(domain, (INNER_HEIGHT, 0.0), v);

    // Points with the same label share one band.
    let mut names: Vec<&str> = Vec::new();
    for p in points {
        if !names.contains(&p.point.label.as_str()) {
            names.push(&p.point.label);
        }
    }
    let step = inner / (names.len() as f64 - 0.35 + 0.7).max(1.0);
    let start = (inner - step * (names.len() as f64 - 0.35)) * 0.5;
    let band = step * (1.0 - 0.35);
    let band_x =
        |label: &str| start + step * names.iter().position(|x| *x == label).unwrap() as f64;

    let series = points[0].values.len();
    let bar = (band - 6.0 * (series as f64 - 1.0)) / series as f64;
    let mut marks = String::new();
    for (s, color) in COLORS.iter().enumerate().take(series) {
        let _ = write!(marks, r#"<g class="chart-series" data-series="{s}">"#);
        for (i, p) in points.iter().enumerate() {
            let Some(v) = p.values[s] else { continue };
            let x = band_x(&p.point.label) + s as f64 * (bar + 6.0);
            let (top, height) = (y(v).min(y(0.0)), (y(0.0) - y(v)).abs());
            let _ = write!(
                marks,
                r#"<rect class="chart-bar" data-index="{i}" x="{}" y="{}" width="{}" height="{}" rx="4" ry="4" fill="{color}"/>"#,
                n(x),
                n(top),
                n(bar),
                n(height)
            );
            let text = js::to_fixed(v, 1);
            if s == 0 && bar >= text.len() as f64 * 7.2 + 10.0 && height >= 18.0 {
                let _ = write!(
                    marks,
                    r#"<text class="chart-bar" data-index="{i}" x="{}" y="{}" text-anchor="middle" dominant-baseline="middle" fill="var(--fg)" font-size="12" font-weight="600">{text}</text>"#,
                    n(x + bar / 2.0),
                    n(top + 12.0)
                );
            }
        }
        marks.push_str("</g>");
    }

    let axis: Vec<AxisLabel> = points
        .iter()
        .step_by(points.len().div_ceil(6))
        .map(|p| AxisLabel {
            x: band_x(&p.point.label) + band / 2.0,
            text: &p.point.label,
        })
        .collect();
    let column = inner / points.len() as f64;
    let gap = if series > 1 { 4.0 } else { 0.0 };
    let half = (band - gap * (series as f64 - 1.0)) / series as f64;
    let hovers: Vec<Hover> = points
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let left = band_x(&p.point.label);
            // A series without a value here gets its ring at the top centre, as in the old charts.
            let rings = p.values.iter().enumerate().map(|(s, v)| {
                let at = v.map(|v| (left + s as f64 * (half + gap) + half / 2.0, y(v)));
                let (x, y) = at.unwrap_or((left + band / 2.0, 0.0));
                ring(x, y, half / 2.0, COLORS[s])
            });
            Hover {
                from: i as f64 * column,
                to: (i + 1) as f64 * column,
                x: left + band / 2.0,
                tooltip: tooltip(p.point, labels),
                marks: rings.collect(),
            }
        })
        .collect();
    frame("gl-bar-chart", inner, domain, id, &marks, &axis, &hovers)
}

// ---- line -----------------------------------------------------------------------------------

/// Line chart `width` pixels wide, spaced by date. `id` must be unique on the page.
pub fn render_line_html(
    points: &[ChartPoint],
    labels: &ChartLabels,
    width: f64,
    id: &str,
) -> String {
    let shown = plotted(points, has_baseline(points, labels), |v| {
        v.iter().all(Option::is_some)
    });
    let plot = (!shown.is_empty()).then(|| line(&shown, labels, width, id));
    chart("Sample week", points, labels, plot)
}

fn line(points: &[Plotted], labels: &ChartLabels, width: f64, id: &str) -> String {
    if width < 10.0 {
        return String::new();
    }
    let inner = width - LEFT - 24.0;
    let (lo, hi) = extent(points);
    let domain = nice(if lo >= 0.0 {
        (0.0, if hi <= 0.0 { 100.0 } else { hi * 1.1 })
    } else {
        let pad = padding((lo, hi));
        (lo - pad, hi + pad)
    });
    let y = |v: f64| scale(domain, (INNER_HEIGHT, 0.0), v);
    let times: Vec<f64> = points
        .iter()
        .map(|p| {
            p.point
                .date
                .as_deref()
                .and_then(js::parse_date)
                .map_or(f64::NAN, |t| t as f64)
        })
        .collect();
    let span = times
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), &t| {
            (a.min(t), b.max(t))
        });
    let xs: Vec<f64> = times
        .iter()
        .map(|&t| scale(span, (0.0, inner), t))
        .collect();

    let mut marks = String::new();
    for s in (0..points[0].values.len()).rev() {
        let (color, stroke) = (COLORS[s], ["2.8", "2"][s]);
        let ys: Vec<f64> = points.iter().filter_map(|p| p.values[s]).map(y).collect();
        let _ = write!(
            marks,
            r#"<g class="chart-series" data-series="{s}"><defs><linearGradient id="{id}-line{s}" gradientUnits="userSpaceOnUse" x1="0" x2="{}" y1="0" y2="0"><stop offset="0%" style="stop-color:{color};stop-opacity:0"/><stop offset="15%" style="stop-color:{color}"/><stop offset="85%" style="stop-color:{color}"/><stop offset="100%" style="stop-color:{color};stop-opacity:0"/></linearGradient></defs><path class="visx-linepath" d="{}" fill="transparent" stroke-linecap="round" stroke="url(#{id}-line{s})" stroke-width="{stroke}"/></g>"#,
            n(inner),
            natural_curve(&xs, &ys)
        );
    }

    let mut axis: Vec<AxisLabel> = Vec::new();
    for i in evenly_spaced(points, &xs, 4) {
        let text = points[i].point.label.as_str();
        if axis.iter().all(|l| l.text != text) {
            axis.push(AxisLabel { x: xs[i], text });
        }
    }
    let hovers: Vec<Hover> = (0..points.len())
        .map(|i| {
            let middle = |a: usize, b: usize| (xs[a] + xs[b]) / 2.0;
            let mut marks = format!(
                r#"<defs><linearGradient id="{id}-cross" x1="0%" x2="0%" y1="0%" y2="100%"><stop offset="0%" style="stop-color:var(--chart-crosshair);stop-opacity:0"/><stop offset="10%" style="stop-color:var(--chart-crosshair)"/><stop offset="90%" style="stop-color:var(--chart-crosshair)"/><stop offset="100%" style="stop-color:var(--chart-crosshair);stop-opacity:0"/></linearGradient></defs><rect class="chart-crosshair" x="{}" y="0" width="1" height="{INNER_HEIGHT}" fill="url(#{id}-cross)"/>"#,
                n(xs[i] - 0.5)
            );
            for (s, v) in points[i].values.iter().enumerate().rev() {
                marks += &v.map_or(String::new(), |v| ring(xs[i], y(v), 4.0, COLORS[s]));
            }
            Hover {
                from: if i == 0 { 0.0 } else { middle(i - 1, i) },
                to: if i + 1 == points.len() { inner } else { middle(i, i + 1) },
                x: xs[i],
                tooltip: tooltip(points[i].point, labels)
                    + &format!(
                        r#"<div class="chart-date-pill overflow-hidden rounded-full bg-zinc-900 px-4 py-1 text-white shadow-lg dark:bg-zinc-100 dark:text-zinc-900"><span class="whitespace-nowrap font-medium text-sm">{}</span></div>"#,
                        escape_html(&points[i].point.label)
                    ),
                marks,
            }
        })
        .collect();
    frame("gl-line-chart", inner, domain, id, &marks, &axis, &hovers)
}

/// d3's `curveNatural` path, rounded to three decimals.
fn natural_curve(x: &[f64], y: &[f64]) -> String {
    let r = |v: f64| n(js::round(v * 1000.0) / 1000.0);
    let last = x.len() - 1;
    let start = format!("M{},{}", r(x[0]), r(y[0]));
    match last {
        0 => start + "Z",
        1 => format!("{start}L{},{}", r(x[1]), r(y[1])),
        _ => {
            let ((ax, bx), (ay, by)) = (control_points(x), control_points(y));
            (0..last).fold(start, |path, i| {
                path + &format!(
                    "C{},{},{},{},{},{}",
                    r(ax[i]),
                    r(ay[i]),
                    r(bx[i]),
                    r(by[i]),
                    r(x[i + 1]),
                    r(y[i + 1])
                )
            })
        }
    }
}

fn control_points(x: &[f64]) -> (Vec<f64>, Vec<f64>) {
    let last = x.len() - 1;
    let (mut a, mut b, mut r) = (vec![1.0; last], vec![4.0; last], vec![0.0; last]);
    (a[0], b[0], r[0]) = (0.0, 2.0, x[0] + 2.0 * x[1]);
    for i in 1..last - 1 {
        r[i] = 4.0 * x[i] + 2.0 * x[i + 1];
    }
    (a[last - 1], b[last - 1], r[last - 1]) = (2.0, 7.0, 8.0 * x[last - 1] + x[last]);
    for i in 1..last {
        let m = a[i] / b[i - 1];
        b[i] -= m;
        r[i] -= m * r[i - 1];
    }
    a[last - 1] = r[last - 1] / b[last - 1];
    for i in (0..last - 1).rev() {
        a[i] = (r[i] - a[i + 1]) / b[i];
    }
    b[last - 1] = (x[last] + a[last - 1]) / 2.0;
    for i in 0..last - 1 {
        b[i] = 2.0 * x[i + 1] - a[i + 1];
    }
    (a, b)
}

// Which dates to label: the choice of about `target` points with the most even spacing.

struct LayoutScore {
    score: f64,
    symmetry: f64,
    count_distance: usize,
    edge: u8,
}

fn evenly_spaced(points: &[Plotted], xs: &[f64], target: usize) -> Vec<usize> {
    let len = points.len();
    if len <= target {
        return (0..len).collect();
    }
    let score = |indices: &[usize]| layout_score(indices, xs, target);
    let mut best = rounded_layout(len, target);
    let mut best_score = score(&best);
    for count in target - 1..=len.min(target + 1) {
        for mut indices in layouts(len, count) {
            let mut seen: Vec<&str> = Vec::new();
            indices.retain(|&i| {
                let label = points[i].point.label.as_str();
                !seen.contains(&label) && {
                    seen.push(label);
                    true
                }
            });
            if indices.len() < 2 {
                continue;
            }
            let next = score(&indices);
            if better(&next, &best_score) {
                (best, best_score) = (indices, next);
            }
        }
    }
    best
}

fn rounded_layout(len: usize, count: usize) -> Vec<usize> {
    let mut indices: Vec<usize> = (0..count)
        .map(|i| js::round(i as f64 / (count - 1) as f64 * (len - 1) as f64) as usize)
        .collect();
    indices.dedup();
    indices
}

/// Every way to place `count` labels from the first point to the last, or just the rounded one
/// when there are more than 400.
fn layouts(len: usize, count: usize) -> Vec<Vec<usize>> {
    let (span, gaps) = (len - 1, count - 1);
    let combinations = (0..gaps - 1).fold(1.0, |r, i| r * (span - 1 - i) as f64 / (i + 1) as f64);
    if combinations > 400.0 {
        return vec![rounded_layout(len, count)];
    }
    fn place(at: usize, gaps: usize, end: usize, path: &mut Vec<usize>, out: &mut Vec<Vec<usize>>) {
        path.push(at);
        if gaps == 1 {
            path.push(end);
            out.push(path.clone());
            path.pop();
        } else {
            for next in at + 1..=end - (gaps - 1) {
                place(next, gaps - 1, end, path, out);
            }
        }
        path.pop();
    }
    let mut out = Vec::new();
    place(0, gaps, span, &mut Vec::new(), &mut out);
    out
}

fn layout_score(indices: &[usize], xs: &[f64], target: usize) -> LayoutScore {
    let pixels: Vec<f64> = indices.windows(2).map(|w| xs[w[1]] - xs[w[0]]).collect();
    let (min, max) = pixels
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), &g| {
            (a.min(g), b.max(g))
        });
    let mean = pixels.iter().sum::<f64>() / pixels.len() as f64;
    let spread = if mean > 0.0 {
        (max - min) / mean
    } else {
        max - min
    };
    let gaps: Vec<usize> = indices.windows(2).map(|w| w[1] - w[0]).collect();
    let smallest = gaps.iter().enumerate().min_by_key(|(_, g)| **g).unwrap().0;
    let interior = smallest > 0 && smallest < gaps.len() - 1;
    let symmetry = gaps
        .iter()
        .zip(gaps.iter().rev())
        .map(|(a, b)| a.abs_diff(*b) as f64)
        .sum::<f64>()
        / gaps.len() as f64;
    let count_distance = indices.len().abs_diff(target);
    LayoutScore {
        score: spread
            + 0.1 * count_distance as f64
            + if interior { 0.08 } else { 0.0 }
            + symmetry * 0.02,
        symmetry,
        count_distance,
        edge: if smallest == gaps.len() - 1 {
            0
        } else if smallest == 0 {
            1
        } else {
            2
        },
    }
}

fn better(next: &LayoutScore, best: &LayoutScore) -> bool {
    const CLOSE: f64 = 1e-6;
    if (next.score - best.score).abs() > CLOSE {
        next.score < best.score
    } else if next.count_distance != best.count_distance {
        next.count_distance < best.count_distance
    } else if (next.symmetry - best.symmetry).abs() > CLOSE {
        next.symmetry < best.symmetry
    } else {
        next.edge < best.edge
    }
}

// ---- radar ----------------------------------------------------------------------------------

const RADAR_SIZE: f64 = 300.0;
const RADAR_RADIUS: f64 = 104.0;

/// Radar chart: each metric is scaled 0-100 against the best value shown, so different units fit
/// one shape. The table under it keeps the real numbers.
pub fn render_radar_html(spec: &RadarSpec) -> String {
    let palette = [COLOR_PRIMARY, COLOR_SECONDARY, COLOR_TERTIARY];
    let color = |i: usize| palette[i % palette.len()];
    let mut out = String::from(r#"<div class="chart-series-key">"#);
    for (i, s) in spec.series.iter().enumerate() {
        let _ = write!(
            out,
            r#"<span><i style="background:{}"></i>{}</span>"#,
            color(i),
            escape_html(&s.label)
        );
    }
    let _ = write!(
        out,
        r#"</div><div class="gl-chart-visual gl-radar-visual" aria-hidden="true"><div class="relative flex items-center justify-center" style="width:300px;height:300px"><svg aria-hidden="true" width="{RADAR_SIZE}" height="{RADAR_SIZE}" style="overflow:visible"><g transform="translate({0}, {0})">"#,
        RADAR_SIZE / 2.0
    );

    let count = spec.metrics.len() as f64;
    let angle = |i: usize| i as f64 * (PI * 2.0 / count) - PI / 2.0;
    let at = |i: usize, radius: f64| (radius * angle(i).cos(), radius * angle(i).sin());

    for level in 1..=4 {
        let radius = level as f64 * RADAR_RADIUS / 4.0;
        // The rings are offset by half a step from the spokes, as in the old charts.
        let corners: Vec<String> = (0..=spec.metrics.len())
            .map(|i| {
                let degrees = i as f64 * (360.0 / count) + 360.0 / count / 2.0;
                let a = scale((0.0, 360.0), (PI * 2.0, 0.0), degrees);
                let r = |v: f64| n(js::round(v * 1000.0) / 1000.0);
                format!("{},{}", r(radius * a.sin()), r(radius * -a.cos()))
            })
            .collect();
        let _ = write!(
            out,
            r#"<path class="chart-radar-ring" d="M{}" fill="none" stroke="var(--border)" stroke-linecap="round" stroke-opacity="0.6" stroke-width="1"/>"#,
            corners.join("L")
        );
    }
    for level in 1..=4 {
        let _ = write!(
            out,
            r#"<text class="chart-radar-level" dominant-baseline="middle" fill="var(--chart-foreground-muted)" font-size="9" text-anchor="start" x="4" y="{}">{}</text>"#,
            n(-(level as f64) * RADAR_RADIUS / 4.0),
            level * 25
        );
    }
    for i in 0..spec.metrics.len() {
        let (x, y) = at(i, RADAR_RADIUS);
        let _ = write!(
            out,
            r#"<line stroke="var(--border)" stroke-opacity="0.6" stroke-width="1" x1="0" y1="0" x2="{}" y2="{}"/>"#,
            n(x),
            n(y)
        );
    }
    for (i, metric) in spec.metrics.iter().enumerate() {
        let (x, y) = at(i, RADAR_RADIUS + 24.0);
        let _ = write!(
            out,
            r#"<text class="chart-radar-label" dominant-baseline="middle" font-size="11" font-weight="500" text-anchor="middle" x="{}" y="{}" style="fill:var(--chart-label)">{}</text>"#,
            n(x),
            n(y),
            escape_html(&metric.label)
        );
    }
    for (s, series) in spec.series.iter().enumerate() {
        let corners: Vec<(f64, f64)> = spec
            .metrics
            .iter()
            .enumerate()
            .map(|(i, m)| {
                let value = series.values.get(&m.key).copied().unwrap_or(0.0);
                at(i, scale((0.0, 100.0), (0.0, RADAR_RADIUS), value))
            })
            .collect();
        let path: Vec<String> = corners
            .iter()
            .map(|(x, y)| format!("{},{}", n(*x), n(*y)))
            .collect();
        let _ = write!(
            out,
            r#"<g class="chart-radar-area" data-series="{s}" style="transform-origin:0px 0px;cursor:pointer"><path d="M {} Z" fill="{1}" fill-opacity="0.15" stroke="{1}" stroke-linejoin="round" stroke-width="2"/>"#,
            path.join(" L "),
            color(s)
        );
        for (x, y) in corners {
            let _ = write!(
                out,
                r#"<circle cx="{}" cy="{}" r="4" fill="{}" stroke="var(--chart-background)" stroke-width="2"/>"#,
                n(x),
                n(y),
                color(s)
            );
        }
        out.push_str("</g>");
    }
    out.push_str("</g></svg></div></div>");

    let context = spec.context.as_deref().filter(|c| !c.is_empty());
    let heads: String = spec
        .series
        .iter()
        .map(|s| {
            format!(
                r#"<th scope="col" class="number">{}</th>"#,
                escape_html(&s.label)
            )
        })
        .collect();
    let _ = write!(
        out,
        r#"<details class="gl-chart-data"><summary>View chart values <span>↓</span></summary><div class="table-scroll"><table><caption class="sr-only">{}</caption><thead><tr><th scope="col">Metric</th>{heads}</tr></thead><tbody>"#,
        escape_html(context.unwrap_or("Player comparison"))
    );
    for m in &spec.metrics {
        let _ = write!(out, r#"<tr><th scope="row">{}</th>"#, escape_html(&m.label));
        for s in &spec.series {
            let raw = s.raw.get(&m.key).map_or("—", String::as_str);
            let _ = write!(out, r#"<td class="number">{}</td>"#, escape_html(raw));
        }
        out.push_str("</tr>");
    }
    out.push_str("</tbody></table></div>");
    if let Some(context) = context {
        let _ = write!(
            out,
            r#"<p class="gl-chart-context">{}</p>"#,
            escape_html(context)
        );
    }
    out + "</details>"
}

// ---- sparklines -----------------------------------------------------------------------------

/// Points as `(x, y)` within `w` by `h`; missing values leave a gap in the spacing.
fn spark_points(values: &[Option<f64>], w: f64, h: f64) -> Option<Vec<(f64, f64)>> {
    let known: Vec<(usize, f64)> = values
        .iter()
        .enumerate()
        .filter_map(|(i, v)| finite(*v).map(|v| (i, v)))
        .collect();
    if known.len() < 2 {
        return None;
    }
    let (lo, hi) = known
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(a, b), (_, v)| {
            (a.min(*v), b.max(*v))
        });
    let span = if hi == lo { 1.0 } else { hi - lo };
    let last = (values.len() - 1) as f64;
    Some(
        known
            .iter()
            .map(|&(i, v)| (i as f64 / last * w, h - 2.0 - (v - lo) / span * (h - 4.0)))
            .collect(),
    )
}

fn spark_path(points: &[(f64, f64)], text: impl Fn(f64) -> String) -> String {
    let part = |(i, (x, y)): (usize, &(f64, f64))| {
        format!(
            "{}{} {}",
            if i == 0 { "M" } else { "L" },
            text(*x),
            text(*y)
        )
    };
    points
        .iter()
        .enumerate()
        .map(part)
        .collect::<Vec<_>>()
        .join(" ")
}

/// Small trend line beside the player card's average.
pub fn render_sparkline_svg(values: &[f64]) -> String {
    let values: Vec<Option<f64>> = values
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .map(Some)
        .collect();
    let Some(points) = spark_points(&values, 72.0, 20.0) else {
        return String::new();
    };
    let text = |v: f64| n(js::fixed(v, 1));
    let (x, y) = points[points.len() - 1];
    format!(
        r#"<svg class="pb-spark" viewBox="0 0 72 20" aria-hidden="true"><path d="{}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/><circle class="pb-spark-dot" cx="{}" cy="{}" r="2"/></svg>"#,
        spark_path(&points, text),
        text(x),
        text(y)
    )
}

/// Weekly trend line on a stat card. Weeks without a score are skipped, not drawn as zero.
pub fn render_stat_sparkline_svg(values: &[Option<f64>], label: &str) -> String {
    let Some(points) = spark_points(values, 96.0, 28.0) else {
        return String::new();
    };
    format!(
        r#"<svg class="op-spark" viewBox="0 0 96 28" role="img" aria-label="{}"><path d="{}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>"#,
        escape_html(label),
        spark_path(&points, |v| js::to_fixed(v, 1))
    )
}
