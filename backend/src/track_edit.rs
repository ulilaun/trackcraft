//! Track bearbeiten (#106, Uli 02./06.12.2026): Start/Ende abschneiden oder einen Abschnitt ausschneiden. Es werden nur
//! Punkte weggenommen, nie verschoben oder hinzugefügt. Ein ausgeschnittener Abschnitt wird eine Lücke (der Abschnitt
//! zerfällt in zwei), die Zeitstempel bleiben.
//!
//! Die Messpunkte (`track_sections`) bleiben unverändert; die Schnitte stehen in `track_edits` und gelten beim Lesen
//! ([`crate::calculation::sections`], Segmentauswertung, Karte, GPX). Start, Gesamtzeit, Distanz und Herzfrequenz der
//! Aktivität werden beim Schneiden aus den gemerkten Ausgangswerten neu gesetzt:
//! - Start: erster verbliebener Punkt, wenn der Anfang abgeschnitten wurde
//! - Gesamtzeit: Ausgangswert minus der Zeit der Schnitte; eine Lücke zählt nicht (Uli 06.12.)
//!   Ist der Ausgangswert kürzer als die Spanne der Punkte (Gerät hat Pausen nicht mitgezählt), gilt die Spanne als
//!   Ausgangswert, sonst würde eine Zeit mit Pausen von einer ohne Pausen abgezogen (#169)
//! - Distanz: GPS der verbliebenen Punkte (Uli 06.12.), ohne GPS bleibt der Ausgangswert
//! - Herzfrequenz: Mittel der verbliebenen Punkte, ohne Werte bleibt der Ausgangswert
//! - Aufstieg: Hysterese über die verbliebenen Punkte (der Dateiwert gilt nicht mehr)

use anyhow::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::{Row, SqliteConnection};

use crate::calculation;
use crate::config::Validated;
use crate::db::{Db, bump_revision};
use crate::domain::track::{Point, round_half_away};
use crate::import::process::{gps_distance, hysteresis};
use crate::import_job::timestamp;

/// Entfernte Punkte `start..=end` im gespeicherten Abschnitt `section`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct Cut {
    pub section: usize,
    pub start: usize,
    pub end: usize,
}

/// Sortiert und fasst überlappende oder aneinanderstoßende Schnitte eines Abschnitts zusammen.
pub fn normalize(mut cuts: Vec<Cut>) -> Vec<Cut> {
    cuts.sort();
    let mut out: Vec<Cut> = Vec::with_capacity(cuts.len());
    for c in cuts {
        match out.last_mut() {
            Some(l) if l.section == c.section && c.start <= l.end + 1 => l.end = l.end.max(c.end),
            _ => out.push(c),
        }
    }
    out
}

fn removed_mask(lens: &[usize], cuts: &[Cut]) -> Vec<Vec<bool>> {
    let mut m: Vec<Vec<bool>> = lens.iter().map(|&n| vec![false; n]).collect();
    for c in cuts {
        if let Some(s) = m.get_mut(c.section) {
            let end = c.end.min(s.len().saturating_sub(1));
            for x in s.iter_mut().take(end + 1).skip(c.start) {
                *x = true;
            }
        }
    }
    m
}

/// Verbliebene Teile je Abschnitt; ein Schnitt in der Mitte teilt den Abschnitt (Lücke). Jeder Teil behält die Marke
/// seines gespeicherten Abschnitts (z. B. dessen ID).
pub fn apply<T: Clone>(sections: Vec<(T, Vec<Point>)>, cuts: &[Cut]) -> Vec<(T, Vec<Point>)> {
    if cuts.is_empty() {
        return sections;
    }
    let mask = removed_mask(&sections.iter().map(|(_, p)| p.len()).collect::<Vec<_>>(), cuts);
    let mut out = vec![];
    for ((tag, pts), removed) in sections.into_iter().zip(mask) {
        let mut part = vec![];
        for (p, gone) in pts.into_iter().zip(removed) {
            if gone {
                if !part.is_empty() {
                    out.push((tag.clone(), std::mem::take(&mut part)));
                }
            } else {
                part.push(p);
            }
        }
        if !part.is_empty() {
            out.push((tag, part));
        }
    }
    out
}

/// [`apply`] ohne Marke.
pub fn apply_plain(sections: Vec<Vec<Point>>, cuts: &[Cut]) -> Vec<Vec<Point>> {
    apply(sections.into_iter().map(|s| ((), s)).collect(), cuts).into_iter().map(|(_, s)| s).collect()
}

fn parse(text: &str) -> anyhow::Result<Vec<Cut>> {
    let raw: Vec<[usize; 3]> = serde_json::from_str(text).context("Schnitte unlesbar")?;
    Ok(raw.into_iter().map(|[section, start, end]| Cut { section, start, end }).collect())
}

fn encode(cuts: &[Cut]) -> String {
    serde_json::to_string(&cuts.iter().map(|c| [c.section, c.start, c.end]).collect::<Vec<_>>()).expect("Zahlen")
}

/// Schnitte einer Aktivität; leer, wenn sie nicht bearbeitet ist.
pub async fn cuts(conn: &mut SqliteConnection, activity_id: &str) -> anyhow::Result<Vec<Cut>> {
    let text: Option<String> =
        sqlx::query_scalar("SELECT cuts FROM track_edits WHERE activity_id = ?").bind(activity_id).fetch_optional(conn).await?;
    text.map_or(Ok(vec![]), |t| parse(&t))
}

/// Zeit, die durch die Schnitte wegfällt: führende und folgende entfernte Punkte samt der Lücke bis zum nächsten
/// verbliebenen Punkt. Über alle Abschnitte in Reihenfolge, Punkte ohne Zeit zählen nicht.
pub fn removed_ms(sections: &[Vec<Point>], cuts: &[Cut]) -> i64 {
    let mask = removed_mask(&sections.iter().map(Vec::len).collect::<Vec<_>>(), cuts);
    let mut removed = 0;
    let mut prev_kept: Option<i64> = None;
    // Zeit des ersten entfernten Punkts eines Lochs ohne verbliebenen Vorgänger (abgeschnittener Anfang)
    let mut hole_from: Option<i64> = None;
    let mut last_removed: Option<i64> = None;
    let mut in_hole = false;
    for (pts, gone) in sections.iter().zip(&mask) {
        for (p, &g) in pts.iter().zip(gone) {
            if g {
                if !in_hole {
                    in_hole = true;
                    hole_from = None;
                }
                if prev_kept.is_none() {
                    hole_from = hole_from.or(p.t_ms);
                }
                last_removed = p.t_ms.or(last_removed);
            } else if let Some(t) = p.t_ms {
                if in_hole {
                    if let Some(a) = prev_kept.or(hole_from) {
                        removed += (t - a).max(0);
                    }
                    in_hole = false;
                }
                prev_kept = Some(t);
            }
        }
    }
    if in_hole && let (Some(a), Some(b)) = (prev_kept, last_removed) {
        removed += (b - a).max(0);
    }
    removed
}

/// Zeit vom ersten bis zum letzten gespeicherten Punkt mit Zeitstempel (0 ohne Zeiten).
fn point_span_ms(sections: &[Vec<Point>]) -> i64 {
    let mut times = sections.iter().flatten().filter_map(|p| p.t_ms);
    let Some(first) = times.next() else { return 0 };
    (times.next_back().unwrap_or(first) - first).max(0)
}

/// Neu gesetzte Kennzahlen nach dem Schneiden; `None` = Ausgangswert bleibt.
#[derive(Debug, Clone, PartialEq)]
pub struct Totals {
    pub start_ms: Option<i64>,
    pub total_ms: Option<i64>,
    pub distance_m: Option<f64>,
    pub avg_hr: Option<i64>,
}

pub fn totals(stored: &[Vec<Point>], cuts: &[Cut], original_total_ms: i64) -> Totals {
    let kept = apply_plain(stored.to_vec(), cuts);
    let first_cut = cuts.iter().any(|c| c.start == 0 && stored.iter().take(c.section).all(Vec::is_empty));
    let start_ms = if first_cut { kept.iter().flatten().find_map(|p| p.t_ms) } else { None };
    let removed = removed_ms(stored, cuts);
    // Die entfernte Zeit ist Uhrzeit samt Pausen; eine kürzere Ausgangszeit (ohne Pausen) passt nicht dazu (#169).
    let base = original_total_ms.max(point_span_ms(stored));
    let total_ms = (removed > 0).then(|| (base - removed).max(0));
    let hrs: Vec<f64> = kept.iter().flatten().filter_map(|p| p.hr.map(f64::from)).collect();
    let avg_hr = (!hrs.is_empty()).then(|| round_half_away(hrs.iter().sum::<f64>() / hrs.len() as f64));
    Totals { start_ms, total_ms, distance_m: gps_distance(&kept), avg_hr }
}

// ---------------------------------------------------------------------------------------------------------
// Speichern

#[derive(Debug, thiserror::Error)]
pub enum EditError {
    #[error("Aktivität nicht gefunden")]
    NotFound,
    #[error("{field}: {message}")]
    Validation { field: String, code: &'static str, message: &'static str },
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl From<sqlx::Error> for EditError {
    fn from(e: sqlx::Error) -> Self {
        Self::Internal(e.into())
    }
}

fn invalid(field: impl Into<String>, code: &'static str, message: &'static str) -> EditError {
    EditError::Validation { field: field.into(), code, message }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CutInput {
    pub section_index: i64,
    pub start_index: i64,
    pub end_index: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EditInput {
    pub cuts: Vec<CutInput>,
}

/// Prüft die Eingabe gegen die gespeicherten Abschnitte und fasst sie zusammen.
pub fn validate(stored: &[Vec<Point>], input: &EditInput) -> Result<Vec<Cut>, EditError> {
    if input.cuts.is_empty() {
        return Err(invalid("cuts", "must_not_be_empty", "At least one cut is required"));
    }
    let mut cuts = Vec::with_capacity(input.cuts.len());
    for (i, c) in input.cuts.iter().enumerate() {
        let Some(sec) = usize::try_from(c.section_index).ok().and_then(|s| stored.get(s)) else {
            return Err(invalid(format!("cuts[{i}].section_index"), "not_found", "Section does not exist"));
        };
        let in_range = |v: i64| v >= 0 && (v as usize) < sec.len();
        if !in_range(c.start_index) {
            return Err(invalid(format!("cuts[{i}].start_index"), "out_of_range", "Index outside the section"));
        }
        if !in_range(c.end_index) {
            return Err(invalid(format!("cuts[{i}].end_index"), "out_of_range", "Index outside the section"));
        }
        if c.end_index < c.start_index {
            return Err(invalid(format!("cuts[{i}].end_index"), "must_not_precede_start", "End must not lie before start"));
        }
        cuts.push(Cut { section: c.section_index as usize, start: c.start_index as usize, end: c.end_index as usize });
    }
    let cuts = normalize(cuts);
    let total: usize = stored.iter().map(Vec::len).sum();
    if removed_count(&cuts) >= total {
        return Err(invalid("cuts", "removes_everything", "At least one point must remain"));
    }
    Ok(cuts)
}

fn removed_count(cuts: &[Cut]) -> usize {
    cuts.iter().map(|c| c.end - c.start + 1).sum()
}

async fn stored(conn: &mut SqliteConnection, id: &str) -> Result<Vec<Vec<Point>>, EditError> {
    let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM activities WHERE id = ?").bind(id).fetch_optional(&mut *conn).await?;
    if exists.is_none() {
        return Err(EditError::NotFound);
    }
    Ok(calculation::stored_sections(conn, id).await?)
}

/// Wertungen verwerfen und die Aktivität neu auswerten lassen; Revision erhöhen (Belastung rechnet danach neu).
pub(crate) async fn reevaluate(conn: &mut SqliteConnection, id: &str, now: i64) -> anyhow::Result<()> {
    sqlx::query("DELETE FROM segment_efforts WHERE activity_id = ?").bind(id).execute(&mut *conn).await?;
    crate::activities::queue_evaluation(&mut *conn, id, now).await?;
    sqlx::query("UPDATE activities SET processing_status = 'pending', revision = revision + 1, updated_at_ms = ? WHERE id = ?")
        .bind(now)
        .bind(id)
        .execute(&mut *conn)
        .await?;
    bump_revision(conn, now).await?;
    Ok(())
}

/// Schnitte speichern (ersetzt eine frühere Liste) und die Kennzahlen neu setzen.
pub async fn apply_cuts(cfg: &Validated, db: &Db, id: &str, input: &EditInput) -> Result<(), EditError> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let secs = stored(&mut tx, id).await?;
    let cuts = validate(&secs, input)?;
    let parts = apply_plain(secs.clone(), &cuts).len();

    // Ausgangswerte: beim ersten Schnitt die aktuellen Werte der Aktivität merken
    sqlx::query(
        "INSERT INTO track_edits (activity_id, cuts, removed_point_count, section_count, original_start_time_ms, \
         original_start_time_original_ms, original_start_time_origin, original_total_time_ms, original_total_time_original_ms, \
         original_total_time_origin, original_distance_m, original_distance_origin, original_avg_heart_rate_bpm, \
         original_heart_rate_origin, created_at_ms, updated_at_ms) \
         SELECT id, ?2, ?3, ?5, start_time_ms, start_time_original_ms, start_time_origin, total_time_ms, total_time_original_ms, \
         total_time_origin, distance_m, distance_origin, avg_heart_rate_bpm, heart_rate_origin, ?4, ?4 FROM activities WHERE id = ?1 \
         ON CONFLICT (activity_id) DO UPDATE SET cuts = excluded.cuts, removed_point_count = excluded.removed_point_count, \
         section_count = excluded.section_count, updated_at_ms = excluded.updated_at_ms",
    )
    .bind(id)
    .bind(encode(&cuts))
    .bind(removed_count(&cuts) as i64)
    .bind(now)
    .bind(parts as i64)
    .execute(&mut *tx)
    .await?;
    let o = sqlx::query("SELECT * FROM track_edits WHERE activity_id = ?").bind(id).fetch_one(&mut *tx).await?;
    let t = totals(&secs, &cuts, o.get("original_total_time_ms"));

    // Unverändertes bleibt beim Ausgangswert (samt einer Korrektur von Hand), Neues ist aus den Punkten abgeleitet.
    let start: (i64, Option<i64>, String) = match t.start_ms {
        Some(s) => (s, None, "first_point".into()),
        None => (o.get("original_start_time_ms"), o.get("original_start_time_original_ms"), o.get("original_start_time_origin")),
    };
    let total: (i64, Option<i64>, String) = match t.total_ms {
        Some(ms) => (ms, None, "gps_points".into()),
        None => (o.get("original_total_time_ms"), o.get("original_total_time_original_ms"), o.get("original_total_time_origin")),
    };
    let distance: (Option<f64>, Option<String>) = match t.distance_m {
        Some(d) => (Some(d), Some("gps_points".into())),
        None => (o.get("original_distance_m"), o.get("original_distance_origin")),
    };
    let hr: (Option<i64>, Option<String>) = match t.avg_hr {
        Some(h) => (Some(h), Some("points".into())),
        None => (o.get("original_avg_heart_rate_bpm"), o.get("original_heart_rate_origin")),
    };
    write_values(&mut tx, id, start, total, distance, hr).await?;

    let kept = apply_plain(secs, &cuts);
    calculation::record_activity(&mut tx, id, hysteresis(&kept, cfg.raw.processing.elevation.hysteresis_m).map(|e| e.gain_m)).await?;
    crate::moving::recompute(cfg, &mut tx, id).await?;
    reevaluate(&mut tx, id, now).await?;
    tx.commit().await?;
    crate::load::wake();
    tracing::info!(activity = id, cuts = cuts.len(), "Track bearbeitet");
    Ok(())
}

async fn write_values(
    conn: &mut SqliteConnection,
    id: &str,
    start: (i64, Option<i64>, String),
    total: (i64, Option<i64>, String),
    distance: (Option<f64>, Option<String>),
    hr: (Option<i64>, Option<String>),
) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE activities SET start_time_ms = ?, start_time_original_ms = ?, start_time_origin = ?, total_time_ms = ?, \
         total_time_original_ms = ?, total_time_origin = ?, distance_m = ?, distance_origin = ?, avg_heart_rate_bpm = ?, \
         heart_rate_origin = ? WHERE id = ?",
    )
    .bind(start.0)
    .bind(start.1)
    .bind(start.2)
    .bind(total.0)
    .bind(total.1)
    .bind(total.2)
    .bind(distance.0)
    .bind(distance.1)
    .bind(hr.0)
    .bind(hr.1)
    .bind(id)
    .execute(conn)
    .await?;
    Ok(())
}

/// „Original wiederherstellen“: Schnitte verwerfen, Ausgangswerte zurückschreiben. `false`, wenn keine bestanden.
pub async fn remove(cfg: &Validated, db: &Db, id: &str) -> Result<bool, EditError> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let secs = stored(&mut tx, id).await?;
    let Some(o) = sqlx::query("SELECT * FROM track_edits WHERE activity_id = ?").bind(id).fetch_optional(&mut *tx).await? else {
        return Ok(false);
    };
    write_values(
        &mut tx,
        id,
        (o.get("original_start_time_ms"), o.get("original_start_time_original_ms"), o.get("original_start_time_origin")),
        (o.get("original_total_time_ms"), o.get("original_total_time_original_ms"), o.get("original_total_time_origin")),
        (o.get("original_distance_m"), o.get("original_distance_origin")),
        (o.get("original_avg_heart_rate_bpm"), o.get("original_heart_rate_origin")),
    )
    .await?;
    sqlx::query("DELETE FROM track_edits WHERE activity_id = ?").bind(id).execute(&mut *tx).await?;
    calculation::record_activity(&mut tx, id, hysteresis(&secs, cfg.raw.processing.elevation.hysteresis_m).map(|e| e.gain_m)).await?;
    crate::moving::recompute(cfg, &mut tx, id).await?;
    reevaluate(&mut tx, id, now).await?;
    tx.commit().await?;
    crate::load::wake();
    tracing::info!(activity = id, "Track-Bearbeitung zurückgenommen");
    Ok(true)
}

/// `Activity.track_edit` aus den Spalten von [`crate::activities::BASE`].
pub fn edit_json(cuts: Option<String>, removed: Option<i64>, created_ms: Option<i64>, updated_ms: Option<i64>) -> Value {
    let Some(list) = cuts.and_then(|c| parse(&c).ok()) else { return Value::Null };
    json!({
        "cuts": list.iter().map(|c| json!({ "section_index": c.section, "start_index": c.start, "end_index": c.end })).collect::<Vec<_>>(),
        "removed_point_count": removed,
        "created_at": created_ms.map(timestamp),
        "updated_at": updated_ms.map(timestamp),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(t: i64, hr: u16) -> Point {
        Point {
            t_ms: Some(t * 1000),
            pos: Some((480_000_000 + t as i32 * 1000, 90_000_000)),
            ele_dm: Some(4000),
            hr: Some(hr),
            ..Default::default()
        }
    }

    fn sec(from: i64, n: i64) -> Vec<Point> {
        (from..from + n).map(|t| p(t, 100 + (t % 10) as u16)).collect()
    }

    fn cut(section: usize, start: usize, end: usize) -> Cut {
        Cut { section, start, end }
    }

    #[test]
    fn normalize_merges_overlapping_and_adjacent() {
        let n = normalize(vec![cut(0, 10, 20), cut(1, 0, 3), cut(0, 0, 4), cut(0, 5, 6), cut(0, 15, 30)]);
        assert_eq!(n, vec![cut(0, 0, 6), cut(0, 10, 30), cut(1, 0, 3)]);
    }

    #[test]
    fn middle_cut_splits_section_into_two_parts() {
        let parts = apply(vec![("a", sec(0, 10)), ("b", sec(100, 5))], &[cut(0, 3, 5)]);
        let lens: Vec<_> = parts.iter().map(|(t, p)| (*t, p.len())).collect();
        assert_eq!(lens, vec![("a", 3), ("a", 4), ("b", 5)]);
        // Zeitstempel bleiben unverändert
        assert_eq!(parts[1].1[0].t_ms, Some(6000));
    }

    #[test]
    fn whole_section_can_go() {
        let parts = apply_plain(vec![sec(0, 4), sec(10, 4)], &[cut(0, 0, 3)]);
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0][0].t_ms, Some(10_000));
    }

    #[test]
    fn trimming_start_and_end_moves_start_and_shortens_time() {
        let s = vec![sec(0, 100)];
        let t = totals(&s, &[cut(0, 0, 9), cut(0, 90, 99)], 99_000);
        assert_eq!(t.start_ms, Some(10_000));
        // 0 → 10 s und 89 → 99 s fallen weg
        assert_eq!(t.total_ms, Some(79_000));
        assert!(t.distance_m.unwrap() > 0.0);
    }

    #[test]
    fn middle_gap_does_not_count_and_start_stays() {
        let s = vec![sec(0, 100)];
        let t = totals(&s, &[cut(0, 40, 59)], 99_000);
        assert_eq!(t.start_ms, None);
        // Lücke von 39 s bis 60 s
        assert_eq!(t.total_ms, Some(78_000));
    }

    #[test]
    fn shorter_file_time_counts_from_the_point_span() {
        // Datei sagt 40 s (Pausen nicht gezählt), die Punkte reichen über 99 s; Ende ab 60 s geschnitten (#169)
        let s = vec![sec(0, 100)];
        let t = totals(&s, &[cut(0, 60, 99)], 40_000);
        assert_eq!(t.total_ms, Some(59_000));
    }

    #[test]
    fn longer_file_time_keeps_the_difference() {
        // Datei zählt 5 s mehr als die Punkte; die bleiben nach dem Schnitt erhalten
        let s = vec![sec(0, 100)];
        let t = totals(&s, &[cut(0, 90, 99)], 104_000);
        assert_eq!(t.total_ms, Some(94_000));
    }

    #[test]
    fn gap_over_section_boundary_removes_the_pause_between() {
        // Abschnitt 1: 0–9 s, Pause, Abschnitt 2: 100–109 s; geschnitten 8–9 und 100–101
        let s = vec![sec(0, 10), sec(100, 10)];
        assert_eq!(removed_ms(&s, &[cut(0, 8, 9), cut(1, 0, 1)]), 102_000 - 7_000);
    }

    #[test]
    fn removed_ms_ignores_points_without_time() {
        let mut s = sec(0, 10);
        s[0].t_ms = None;
        // Anfang bis Index 2: erster entfernter Punkt mit Zeit ist 1 s, nächster verbliebener 3 s
        assert_eq!(removed_ms(&[s], &[cut(0, 0, 2)]), 2_000);
    }

    #[test]
    fn average_heart_rate_from_remaining_points() {
        let s = vec![(0..10).map(|t| p(t, if t < 5 { 100 } else { 150 })).collect::<Vec<_>>()];
        assert_eq!(totals(&s, &[cut(0, 0, 4)], 9_000).avg_hr, Some(150));
    }

    #[test]
    fn validate_rejects_bad_input() {
        let s = vec![sec(0, 10)];
        let v = |cuts: Vec<(i64, i64, i64)>| {
            validate(
                &s,
                &EditInput {
                    cuts: cuts.into_iter().map(|(a, b, c)| CutInput { section_index: a, start_index: b, end_index: c }).collect(),
                },
            )
        };
        let code = |r: Result<Vec<Cut>, EditError>| match r {
            Err(EditError::Validation { field, code, .. }) => format!("{field}:{code}"),
            other => format!("{other:?}"),
        };
        assert_eq!(code(v(vec![])), "cuts:must_not_be_empty");
        assert_eq!(code(v(vec![(1, 0, 1)])), "cuts[0].section_index:not_found");
        assert_eq!(code(v(vec![(0, 0, 10)])), "cuts[0].end_index:out_of_range");
        assert_eq!(code(v(vec![(0, 5, 4)])), "cuts[0].end_index:must_not_precede_start");
        assert_eq!(code(v(vec![(0, 0, 5), (0, 6, 9)])), "cuts:removes_everything");
        assert_eq!(v(vec![(0, 0, 2), (0, 2, 3)]).unwrap(), vec![cut(0, 0, 3)]);
    }
}
