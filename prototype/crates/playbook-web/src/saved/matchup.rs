//! Head-to-head board. Presentation only: missing scores and rosters stay missing.

use super::util::{each, esc, fixed, initials, points, portrait_url, when};

pub struct BoardPlayer {
    pub id: String,
    pub name: String,
    pub team: String,
    pub pos: String,
    pub context: String,
    pub questionable: bool,
    pub points: Option<f64>,
}

pub struct BoardSide {
    pub name: String,
    pub record: String,
    pub caption: String,
    pub score: Option<f64>,
    pub projection: Option<f64>,
    pub starters: Vec<Option<BoardPlayer>>,
    pub bench: Vec<Option<BoardPlayer>>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum BoardMetric {
    Actual,
    Projection,
}

pub fn board(left: &BoardSide, right: &BoardSide, slots: &[String], is_final: bool, metric: BoardMetric) -> String {
    let table = |a: &[Option<BoardPlayer>], b: &[Option<BoardPlayer>], labels: &[String]| -> String {
        labels
            .iter()
            .enumerate()
            .map(|(i, slot)| {
                format!(
                    r#"<div class="duel-row">{}<span class="duel-slot">{}</span>{}</div>"#,
                    cell(a.get(i).and_then(Option::as_ref), false, is_final, metric),
                    esc(slot),
                    cell(b.get(i).and_then(Option::as_ref), true, is_final, metric)
                )
            })
            .collect()
    };
    let outlook = match (left.projection, right.projection) {
        (Some(l), Some(r)) => {
            let leader = if l >= r { left } else { right };
            format!("{} +{} projected", esc(&leader.name), fixed((l - r).abs(), 1))
        }
        _ => "Projection comparison unavailable".into(),
    };
    let total = |s: &BoardSide| points(if metric == BoardMetric::Projection { s.projection } else { s.score });
    let score_note = if is_final { "Final score" } else { "Actual score unavailable" };
    let score = |s: &BoardSide| {
        format!(
            "<div><strong>{}</strong><span>{score_note}</span><small>Projection <b>{}</b></small></div>",
            points(s.score),
            points(s.projection)
        )
    };
    let bench_count = left.bench.len().max(right.bench.len());
    let bench = when(
        bench_count > 0,
        format!(
            r#"<details class="duel-bench" open><summary>Bench <span>{bench_count} rows · excluded from starter totals</span></summary>{}</details>"#,
            table(&left.bench, &right.bench, &vec!["BN".to_string(); bench_count])
        ),
    );
    format!(
        r#"<section class="duel-board" aria-label="Head-to-head matchup"><div class="duel-masthead">{}<div class="duel-status"><span class="demo-tag">{}</span><small>FIXED PPR</small></div>{}</div><div class="duel-scoreline">{}<span class="duel-versus">VS</span>{}</div><div class="duel-outlook"><span>{}</span><strong>{outlook}</strong><small>Point comparison · no win probability supplied</small></div><div class="duel-table-heading"><span>{}</span><span>SLOT</span><span>{}</span></div>{}<div class="duel-total"><span>Starting lineup</span><strong>{}</strong><span>TOTAL</span><strong>{}</strong><span>Starting lineup</span></div>{bench}</section>"#,
        side(left, false),
        if is_final { "FINAL" } else { "UPCOMING" },
        side(right, true),
        score(left),
        score(right),
        if is_final { "Completed matchup" } else { "Pregame outlook" },
        esc(&left.name),
        esc(&right.name),
        table(&left.starters, &right.starters, slots),
        total(left),
        total(right),
    )
}

fn side(team: &BoardSide, reverse: bool) -> String {
    format!(
        r#"<div class="duel-team{}"><span class="duel-crest" aria-hidden="true">{}</span><div><small>{}</small><h2>{}</h2><p>{}</p></div></div>"#,
        if reverse { " reverse" } else { "" },
        esc(&initials(&team.name)),
        esc(&team.record),
        esc(&team.name),
        esc(&team.caption)
    )
}

fn cell(player: Option<&BoardPlayer>, reverse: bool, is_final: bool, metric: BoardMetric) -> String {
    let reverse = if reverse { " reverse" } else { "" };
    let Some(p) = player else {
        return format!(
            r#"<div class="duel-player duel-empty{reverse}"><span class="duel-portrait" aria-hidden="true">—</span><div class="duel-player-copy"><span>Not available</span><small>Empty lineup slot</small></div><div class="duel-points">—</div></div>"#
        );
    };
    let portrait = each(portrait_url(&p.id).as_slice(), |src| {
        format!(r#"<img src="{}" alt="" loading="lazy" onerror="this.remove()">"#, esc(src))
    });
    let unit = match (metric, is_final) {
        (BoardMetric::Projection, _) => "PROJ",
        (BoardMetric::Actual, true) => "FINAL",
        (BoardMetric::Actual, false) => "PTS",
    };
    format!(
        r#"<div class="duel-player{reverse}"><span class="duel-portrait" aria-hidden="true">{}{portrait}</span><div class="duel-player-copy"><button data-native-info="{}">{}</button><small>{} · {}{}</small><small>{}</small></div><div class="duel-points"><strong>{}</strong><small>{unit}</small></div></div>"#,
        esc(&initials(&p.name)),
        esc(&p.id),
        esc(&p.name),
        esc(&p.team),
        esc(&p.pos),
        when(p.questionable, " · Q (sample)"),
        esc(if p.context.is_empty() { "Game context unavailable" } else { &p.context }),
        points(p.points)
    )
}
