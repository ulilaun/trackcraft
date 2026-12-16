//! Leistung und Trittfrequenz (Leistungsdaten Stufe 1, Uli 16.12.2026).
//!
//! - **Nachlesen**: Vorhandene Aktivitäten bekommen Leistung und Trittfrequenz einmalig aus ihrer gespeicherten
//!   Originaldatei (Tabelle `sensor_backfill`, Migration 31). Die Werte werden über die Zeitstempel in die
//!   gespeicherten Punkte eingetragen; Punktzahl, Reihenfolge und alle anderen Werte bleiben, damit Schnitte (#106),
//!   Höhenkorrektur (#105), Titel und Zeitkorrekturen gültig bleiben.
//! - **Kennwerte**: Ø/max. Trittfrequenz, Ø/max. Leistung, Normalized Power und Arbeit, gerechnet beim Lesen aus den
//!   geltenden Punkten (mit Schnitten), damit Schnitte sie ohne weiteres Nachführen ändern.

use std::collections::HashMap;
use std::time::Duration;

use anyhow::Context;
use serde_json::{Value, json};
use sqlx::Row;

use crate::config::Validated;
use crate::db::{Db, bump_revision};
use crate::domain::track::{self, Point};
use crate::import;

/// Längere Lücken zwischen zwei Punkten sind Pausen und zählen nicht (wie bei der Belastung, E7).
pub const PAUSE_MS: i64 = 60_000;
/// Fenster der Normalized Power (Coggan): gleitendes 30-s-Mittel.
pub const NP_WINDOW_S: usize = 30;

// ---------------------------------------------------------------------------------------------------------
// Nachlesen

/// Leistung und Trittfrequenz je Zeitstempel; beim selben Zeitstempel gilt der erste Punkt (wie im Outlier-Filter).
fn by_time(points: &[Point]) -> HashMap<i64, (Option<u16>, Option<u16>)> {
    let mut m = HashMap::new();
    for p in points {
        if let Some(t) = p.t_ms
            && (p.power.is_some() || p.cadence.is_some())
        {
            m.entry(t).or_insert((p.power, p.cadence));
        }
    }
    m
}

/// Trägt fehlende Leistung und Trittfrequenz aus `values` ein, verschoben um `shift_ms`; liefert die Zahl der
/// ergänzten Punkte. Vorhandene Werte werden nie überschrieben.
fn fill(points: &mut [Point], values: &HashMap<i64, (Option<u16>, Option<u16>)>, shift_ms: i64) -> usize {
    let mut n = 0;
    for p in points.iter_mut() {
        let Some(t) = p.t_ms else { continue };
        let Some(&(power, cadence)) = values.get(&(t - shift_ms)) else { continue };
        let before = (p.power, p.cadence);
        p.power = p.power.or(power);
        p.cadence = p.cadence.or(cadence);
        if (p.power, p.cadence) != before {
            n += 1;
        }
    }
    n
}

/// Zeitversatz zwischen gespeicherten Punkten und Datei: 0, wenn Zeitstempel übereinstimmen, sonst der Abstand der
/// ersten Zeitstempel (Demo-Bestand mit verschobener Zeit). `None`, wenn es keinen Bezug gibt.
fn shift(stored: &[Vec<Point>], file: &[Point], values: &HashMap<i64, (Option<u16>, Option<u16>)>) -> Option<i64> {
    let times: Vec<i64> = stored.iter().flatten().filter_map(|p| p.t_ms).collect();
    if times.iter().any(|t| values.contains_key(t)) {
        return Some(0);
    }
    let first_stored = times.first()?;
    let first_file = file.iter().find_map(|p| p.t_ms)?;
    Some(first_stored - first_file)
}

/// Ergebnis für eine Aktivität.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
    /// Neue Werte eingetragen
    Updated,
    /// Datei ohne neue Werte (der Normalfall ohne Leistungsmesser)
    Unchanged,
    /// Originaldatei fehlt oder ist nicht lesbar
    Missing,
}

/// Liest eine Aktivität nach. Die Datei wird außerhalb der Transaktion gelesen; geschrieben wird nur, wenn sich
/// etwas ändert, und erst nach erneutem Lesen der Punkte in der Transaktion (paralleles Bearbeiten).
pub async fn backfill_activity(cfg: &Validated, db: &Db, id: &str) -> anyhow::Result<Outcome> {
    let Some(row) = sqlx::query(
        "SELECT a.session_index, o.relative_path FROM activities a JOIN original_files o ON o.id = a.original_file_id WHERE a.id = ?",
    )
    .bind(id)
    .fetch_optional(&db.reader)
    .await?
    else {
        return Ok(Outcome::Unchanged);
    };
    let session_index: i64 = row.get("session_index");
    let path = crate::import_job::archive_path(cfg, &row.get::<String, _>("relative_path"))?;
    let bytes = match tokio::fs::read(&path).await {
        Ok(b) => b,
        Err(e) => {
            tracing::debug!(id, path = %path.display(), error = %e, "Original zum Nachlesen nicht lesbar");
            return Ok(Outcome::Missing);
        }
    };
    let parsed = match tokio::task::spawn_blocking(move || import::parse(&bytes)).await? {
        Ok(p) => p,
        Err(e) => {
            tracing::debug!(id, error = %e, "Original zum Nachlesen nicht lesbar");
            return Ok(Outcome::Missing);
        }
    };
    let Some(session) = parsed.sessions.into_iter().find(|s| s.session_index as i64 == session_index) else {
        return Ok(Outcome::Missing);
    };
    let file: Vec<Point> = session.sections.iter().flatten().map(|r| r.point).collect();
    let values = by_time(&file);
    if values.is_empty() {
        return Ok(Outcome::Unchanged);
    }

    let mut tx = db.writer.begin().await?;
    let rows = sqlx::query("SELECT id, point_count, data, corrected_data FROM track_sections WHERE activity_id = ? ORDER BY section_index")
        .bind(id)
        .fetch_all(&mut *tx)
        .await?;
    let mut sections: Vec<Vec<Point>> = Vec::with_capacity(rows.len());
    for r in &rows {
        let n: i64 = r.get("point_count");
        sections.push(track::decode(&r.get::<Vec<u8>, _>("data"), Some(n as usize)).with_context(|| format!("Messpunkte von {id}"))?);
    }
    let Some(shift_ms) = shift(&sections, &file, &values) else {
        return Ok(Outcome::Unchanged);
    };
    let mut changed = false;
    for (r, pts) in rows.iter().zip(sections.iter_mut()) {
        if fill(pts, &values, shift_ms) == 0 {
            continue;
        }
        changed = true;
        let data = track::encode(pts)?;
        // Die Höhenkorrektur hat dieselben Punkte mit anderer Höhe: Werte nach Index übernehmen.
        let corrected: Option<Vec<u8>> = match r.get::<Option<Vec<u8>>, _>("corrected_data") {
            Some(c) => {
                let mut c = track::decode(&c, Some(pts.len())).with_context(|| format!("Korrigierte Messpunkte von {id}"))?;
                for (q, p) in c.iter_mut().zip(pts.iter()) {
                    q.power = p.power;
                    q.cadence = p.cadence;
                }
                Some(track::encode(&c)?)
            }
            None => None,
        };
        sqlx::query("UPDATE track_sections SET data = ?, format_version = ?, corrected_data = ? WHERE id = ?")
            .bind(&data)
            .bind(track::version_of(&data) as i64)
            .bind(corrected)
            .bind(r.get::<String, _>("id"))
            .execute(&mut *tx)
            .await?;
    }
    if !changed {
        return Ok(Outcome::Unchanged);
    }
    // Leistungswerte (#141) hängen an den Messpunkten: neu berechnen
    sqlx::query("DELETE FROM activity_power WHERE activity_id = ?").bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    crate::power::wake();
    Ok(Outcome::Updated)
}

/// Stand des Nachlesens für die Systemseite.
pub async fn backfill_status(db: &Db) -> anyhow::Result<Value> {
    let r = sqlx::query("SELECT total, processed, updated, missing, finished_at_ms FROM sensor_backfill WHERE id = 1")
        .fetch_optional(&db.reader)
        .await?;
    Ok(match r {
        None => Value::Null,
        Some(r) => {
            let finished: Option<i64> = r.get("finished_at_ms");
            json!({
                "status": if finished.is_some() { "done" } else { "running" },
                "total": r.get::<i64, _>("total"),
                "processed": r.get::<i64, _>("processed"),
                "updated": r.get::<i64, _>("updated"),
                "missing": r.get::<i64, _>("missing"),
                "finished_at": finished.map(crate::import_job::timestamp),
            })
        }
    })
}

/// Ein Schritt: die nächste Aktivität nachlesen. `false`, wenn nichts mehr offen ist.
pub async fn backfill_step(cfg: &Validated, db: &Db) -> anyhow::Result<bool> {
    let Some(state) = sqlx::query("SELECT before_ms, cursor, updated FROM sensor_backfill WHERE id = 1 AND finished_at_ms IS NULL")
        .fetch_optional(&db.reader)
        .await?
    else {
        return Ok(false);
    };
    let before: i64 = state.get("before_ms");
    let cursor: Option<String> = state.get("cursor");
    let next: Option<String> =
        sqlx::query_scalar("SELECT id FROM activities WHERE created_at_ms <= ? AND id > coalesce(?, '') ORDER BY id LIMIT 1")
            .bind(before)
            .bind(&cursor)
            .fetch_optional(&db.reader)
            .await?;
    let now = chrono::Utc::now().timestamp_millis();
    let Some(id) = next else {
        let mut tx = db.writer.begin().await?;
        sqlx::query("UPDATE sensor_backfill SET finished_at_ms = ? WHERE id = 1").bind(now).execute(&mut *tx).await?;
        // Eine Revision für den ganzen Lauf, damit die nächste Sicherung die neuen Werte mitnimmt.
        if state.get::<i64, _>("updated") > 0 {
            bump_revision(&mut tx, now).await?;
        }
        tx.commit().await?;
        let s = backfill_status(db).await?;
        tracing::info!(updated = %s["updated"], missing = %s["missing"], "Leistung und Trittfrequenz nachgelesen");
        return Ok(false);
    };
    let outcome = backfill_activity(cfg, db, &id).await?;
    sqlx::query(
        "UPDATE sensor_backfill SET cursor = ?, processed = min(total, processed + 1), updated = updated + ?, missing = missing + ? \
         WHERE id = 1",
    )
    .bind(&id)
    .bind((outcome == Outcome::Updated) as i64)
    .bind((outcome == Outcome::Missing) as i64)
    .execute(&db.writer)
    .await?;
    Ok(true)
}

/// Läuft im Hintergrund, bis alles nachgelesen ist; danach endet die Aufgabe.
pub async fn backfill_worker(cfg: std::sync::Arc<Validated>, db: Db) {
    loop {
        match backfill_step(&cfg, &db).await {
            Ok(true) => tokio::task::yield_now().await,
            Ok(false) => return,
            Err(e) => {
                tracing::warn!(error = format!("{e:#}"), "Nachlesen von Leistung und Trittfrequenz gestört, neuer Versuch in 1 min");
                tokio::time::sleep(Duration::from_secs(60)).await;
            }
        }
    }
}

/// Liest alles nach (Tests, Kommandozeile).
pub async fn backfill_all(cfg: &Validated, db: &Db) -> anyhow::Result<()> {
    while backfill_step(cfg, db).await? {}
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------
// Kennwerte

/// Leistung je Sekunde eines Abschnitts: der Wert eines Punkts gilt bis zum nächsten Punkt, höchstens bis zur Pause.
/// Pausen trennen die Folgen, damit das 30-s-Mittel nicht über sie hinweg läuft.
pub fn power_runs(points: &[Point]) -> Vec<Vec<f64>> {
    let timed: Vec<(i64, u16)> = points.iter().filter_map(|p| Some((p.t_ms?, p.power?))).collect();
    let mut runs = vec![];
    let mut run: Vec<f64> = vec![];
    for w in timed.windows(2) {
        let ((t0, p0), (t1, _)) = (w[0], w[1]);
        let dt = t1 - t0;
        if dt <= 0 {
            continue;
        }
        if dt > PAUSE_MS {
            if !run.is_empty() {
                runs.push(std::mem::take(&mut run));
            }
            continue;
        }
        // Ganze Sekunden; Bruchteile gehen in die nächste Lücke über, damit die Summe stimmt.
        let secs = ((t1 / 1000) - (t0 / 1000)).max(0) as usize;
        run.extend(std::iter::repeat_n(p0 as f64, secs));
    }
    if !run.is_empty() {
        runs.push(run);
    }
    runs
}

/// Normalized Power: gleitendes 30-s-Mittel je Folge, vierte Potenz gemittelt, vierte Wurzel. Erst ab 30 s Daten.
pub fn normalized_power(runs: &[Vec<f64>]) -> Option<f64> {
    let mut sum4 = 0.0;
    let mut n = 0usize;
    for r in runs.iter().filter(|r| r.len() >= NP_WINDOW_S) {
        let mut window: f64 = r[..NP_WINDOW_S].iter().sum();
        for i in NP_WINDOW_S..=r.len() {
            if i > NP_WINDOW_S {
                window += r[i - 1] - r[i - 1 - NP_WINDOW_S];
            }
            sum4 += (window / NP_WINDOW_S as f64).powi(4);
            n += 1;
        }
    }
    (n > 0).then(|| (sum4 / n as f64).powf(0.25))
}

/// Kennwerte der geltenden Punkte; `null`, wenn die Aktivität weder Leistung noch Trittfrequenz hat.
pub fn summary(sections: &[Vec<Point>]) -> Value {
    let all = || sections.iter().flatten();
    let has_power = all().any(|p| p.power.is_some());
    let has_cadence = all().any(|p| p.cadence.is_some());
    if !has_power && !has_cadence {
        return Value::Null;
    }
    // Trittfrequenz: Mittel über Punkte mit Tritt (0 = Rollen zählt nicht, wie bei Garmin)
    let cad: Vec<u16> = all().filter_map(|p| p.cadence).filter(|c| *c > 0).collect();
    let avg_cadence = (!cad.is_empty()).then(|| (cad.iter().map(|&c| c as f64).sum::<f64>() / cad.len() as f64).round());
    let max_cadence = all().filter_map(|p| p.cadence).max();

    let runs: Vec<Vec<f64>> = sections.iter().flat_map(|s| power_runs(s)).collect();
    let seconds: usize = runs.iter().map(Vec::len).sum();
    let joules: f64 = runs.iter().flatten().sum();
    let avg_power = (seconds > 0).then(|| (joules / seconds as f64).round());
    let np = normalized_power(&runs).map(f64::round);
    json!({
        "has_power": has_power,
        "has_cadence": has_cadence,
        "avg_cadence": avg_cadence,
        "max_cadence": max_cadence,
        "avg_power_w": avg_power,
        "max_power_w": all().filter_map(|p| p.power).max(),
        "normalized_power_w": np,
        "work_kj": (seconds > 0).then(|| (joules / 100.0).round() / 10.0),
    })
}

/// Kennwerte einer Aktivität (Aktivitätsdetail).
/// Mit `power`: IF, TSS und Zeit in Leistungszonen (#141), sobald ein Leistungszonensatz gilt.
pub async fn activity_sensors(cfg: &Validated, db: &Db, id: &str) -> anyhow::Result<Value> {
    let sections = {
        let mut conn = db.reader.acquire().await?;
        crate::calculation::sections(&mut conn, id).await?
    };
    let mut v = summary(&sections);
    if v.get("has_power") == Some(&Value::Bool(true)) {
        v["power"] = crate::power::activity_power(cfg, db, id, &sections).await?;
    }
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(t_s: i64, power: Option<u16>, cadence: Option<u16>) -> Point {
        Point { t_ms: Some(t_s * 1000), power, cadence, ..Default::default() }
    }

    #[test]
    fn constant_power_gives_equal_average_and_np() {
        let s: Vec<Point> = (0..=120).map(|t| p(t, Some(200), Some(90))).collect();
        let v = summary(&[s]);
        assert_eq!(v["avg_power_w"], 200.0);
        assert_eq!(v["normalized_power_w"], 200.0);
        assert_eq!(v["max_power_w"], 200);
        assert_eq!(v["work_kj"], 24.0, "120 s × 200 W");
        assert_eq!(v["avg_cadence"], 90.0);
    }

    #[test]
    fn np_weights_surges_and_skips_pauses() {
        // 60 s 100 W, 60 s 300 W, dann 10 min Pause, danach 60 s 200 W
        let mut s: Vec<Point> = (0..60).map(|t| p(t, Some(100), None)).collect();
        s.extend((60..=120).map(|t| p(t, Some(300), None)));
        s.extend((720..=780).map(|t| p(t, Some(200), Some(0))));
        let v = summary(&[s]);
        assert_eq!(v["avg_power_w"], 200.0, "Pause zählt nicht");
        let np = v["normalized_power_w"].as_f64().unwrap();
        assert!(np > 200.0 && np < 300.0, "{np}");
        assert_eq!(v["avg_cadence"], Value::Null, "Trittfrequenz 0 zählt nicht");
        assert_eq!(v["max_cadence"], 0);
    }

    #[test]
    fn no_values_gives_null_and_short_ride_has_no_np() {
        assert_eq!(summary(&[vec![p(0, None, None), p(1, None, None)]]), Value::Null);
        let v = summary(&[(0..10).map(|t| p(t, Some(150), None)).collect()]);
        assert_eq!(v["normalized_power_w"], Value::Null);
        assert_eq!(v["has_cadence"], false);
    }

    #[test]
    fn fill_matches_times_and_keeps_existing_values() {
        let file = vec![p(10, Some(200), Some(80)), p(10, Some(999), None), p(11, None, Some(81))];
        let values = by_time(&file);
        let mut stored = vec![p(10, None, None), p(11, Some(5), None), p(12, None, None), Point::default()];
        assert_eq!(fill(&mut stored, &values, 0), 2);
        assert_eq!((stored[0].power, stored[0].cadence), (Some(200), Some(80)), "erster Punkt je Zeit gilt");
        assert_eq!((stored[1].power, stored[1].cadence), (Some(5), Some(81)), "vorhandener Wert bleibt");
        assert_eq!((stored[2].power, stored[2].cadence), (None, None));
    }

    #[test]
    fn shift_uses_first_times_when_nothing_matches() {
        let file = vec![p(10, Some(200), None), p(11, Some(210), None)];
        let values = by_time(&file);
        let stored = vec![vec![p(1010, None, None), p(1011, None, None)]];
        assert_eq!(shift(&stored, &file, &values), Some(1_000_000));
        let same = vec![vec![p(11, None, None)]];
        assert_eq!(shift(&same, &file, &values), Some(0));
    }
}
