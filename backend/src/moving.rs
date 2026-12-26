//! Bewegungszeit (#164, Uli 26.12.2026, RFC-0009 „Bewegungszeit“): Gesamtzeit ohne Pausen.
//!
//! - **Messpunkte**: Stillstand ab `min_pause_s` zählt als Pause. Lücken zwischen Abschnitten zählen nie, wie bei der
//!   Distanz.
//! - **Gerät**: Hat es selbst Pausen aufgezeichnet (Timerzeit der FIT-Session deutlich kürzer als die verstrichene
//!   Zeit) und ist seine Timerzeit kürzer als der Wert aus den Punkten, gilt sie. Ein geschnittener Track rechnet immer
//!   aus den verbliebenen Punkten.
//! - **Unbekannt** (keine Positionen und kein Gerätewert): `NULL`, dann gilt beim Lesen die Gesamtzeit.
//!
//! Zuschneiden, Zusammenfügen und Trennen rechnen in ihrer Transaktion neu ([`recompute`]). Den Bestand und geänderte
//! Schwellen holt [`worker`] im Hintergrund nach; er liest dafür die Timerzeit aus den Originaldateien.

use serde_json::json;
use sqlx::{Row, SqliteConnection};
use tokio::sync::Notify;

use crate::config::{MovingTimeSection, Validated};
use crate::db::{Db, bump_revision};
use crate::domain::track::Point;
use crate::geo::distance_m;
use crate::import::process::lookup;
use crate::import::{self, FileValues};

/// Version der Regel; erhöhen, wenn sich die Berechnung ändert.
const RULE_VERSION: i64 = 1;
/// Lücke ohne Position an einem Ende: ab hier Pause (wie bei Belastung und Leistung).
const BLIND_GAP_MS: i64 = crate::sensors::PAUSE_MS;

static WAKE: Notify = Notify::const_new();

pub fn wake() {
    WAKE.notify_one();
}

/// Regelstand aus Version und Schwellen, gespeichert je Aktivität.
pub fn rule(cfg: &Validated) -> String {
    let m = &cfg.raw.processing.moving_time;
    json!([RULE_VERSION, m.min_pause_s, m.default_min_speed_kmh, m.min_speed_kmh]).to_string()
}

/// Timerzeit der Datei, wenn das Gerät Pausen aufgezeichnet hat (mindestens `min_pause_s` kürzer als die Gesamtzeit).
pub fn device_moving(file: &FileValues, cfg: &MovingTimeSection) -> Option<i64> {
    let (timer, elapsed) = (file.timer_ms?, file.elapsed_ms?);
    (timer > 0 && elapsed - timer >= cfg.min_pause_s as i64 * 1000).then_some(timer)
}

/// Bewegungszeit eines Abschnitts. Ein Zeitraum ab `min_pause_ms`, in dem alle Punkte im Umkreis der Strecke bleiben, die
/// man mit `min_kmh` in `min_pause_ms` zurücklegt, ist eine Pause; bei einer langen Lücke zwischen zwei Punkten
/// entscheidet deren Durchschnittsgeschwindigkeit (Tunnel zählt, Einkehr nicht).
fn section_moving_ms(points: &[Point], min_pause_ms: i64, min_kmh: f64) -> i64 {
    let mut pts: Vec<(i64, Option<(i32, i32)>)> = Vec::with_capacity(points.len());
    for p in points {
        // Rückwärts laufende Zeitstempel tragen keine Dauer
        if let Some(t) = p.t_ms
            && pts.last().is_none_or(|l| t > l.0)
        {
            pts.push((t, p.pos));
        }
    }
    let radius = min_kmh / 3.6 * min_pause_ms as f64 / 1000.0;
    // paused[i]: das Intervall von Punkt i zu Punkt i + 1 ist Pause
    let mut paused = vec![false; pts.len().saturating_sub(1)];
    for i in 0..paused.len() {
        let (t0, p0) = pts[i];
        let dt = pts[i + 1].0 - t0;
        if dt >= min_pause_ms {
            paused[i] = match (p0, pts[i + 1].1) {
                (Some(a), Some(b)) => distance_m(a, b) / (dt as f64 / 1000.0) * 3.6 < min_kmh,
                _ => dt >= BLIND_GAP_MS,
            };
            continue;
        }
        let Some(a) = p0 else { continue };
        for j in i + 1..pts.len() {
            // Punkte ohne Position sagen nichts über Stillstand
            let Some(b) = pts[j].1 else { break };
            if distance_m(a, b) >= radius {
                break;
            }
            if pts[j].0 - t0 >= min_pause_ms {
                paused[i..j].fill(true);
                break;
            }
        }
    }
    paused.iter().enumerate().filter(|(_, p)| !**p).map(|(i, _)| pts[i + 1].0 - pts[i].0).sum()
}

/// Bewegungszeit aus den Messpunkten; `None` ohne Positionen mit Zeit.
pub fn from_points(sections: &[Vec<Point>], cfg: &MovingTimeSection, source_sport: Option<&str>) -> Option<i64> {
    sections.iter().flatten().filter(|p| p.pos.is_some() && p.t_ms.is_some()).nth(1)?;
    let min_kmh = *lookup(&cfg.min_speed_kmh, source_sport).unwrap_or(&cfg.default_min_speed_kmh);
    Some(sections.iter().map(|s| section_moving_ms(s, cfg.min_pause_s as i64 * 1000, min_kmh)).sum())
}

/// Der kürzere Wert gilt: Der Timer läuft beim Stehen ohne Auto-Pause weiter, und die Messpunkte kennen kein Stoppen in
/// Bewegung.
fn combine(device: Option<i64>, points: Option<i64>) -> (Option<i64>, Option<&'static str>) {
    match (device, points) {
        (Some(d), Some(p)) if p < d => (Some(p), Some("gps_points")),
        (Some(d), _) => (Some(d), Some("file")),
        (None, p) => (p, p.map(|_| "gps_points")),
    }
}

/// Rechnet die Bewegungszeit aus den geltenden Punkten und dem gemerkten Gerätewert neu. `true`, wenn sie sich ändert.
pub async fn recompute(cfg: &Validated, conn: &mut SqliteConnection, id: &str) -> anyhow::Result<bool> {
    let r = sqlx::query(
        "SELECT source_sport, device_moving_ms, moving_time_ms, moving_time_origin, \
         EXISTS (SELECT 1 FROM track_edits te WHERE te.activity_id = a.id) AS edited FROM activities a WHERE a.id = ?",
    )
    .bind(id)
    .fetch_one(&mut *conn)
    .await?;
    let sections = crate::calculation::sections(&mut *conn, id).await?;
    let sport: Option<String> = r.get("source_sport");
    let points = from_points(&sections, &cfg.raw.processing.moving_time, sport.as_deref());
    // Die Timerzeit gilt für die ganze Aufzeichnung, nicht für einen geschnittenen Track
    let device: Option<i64> = if r.get("edited") { None } else { r.get("device_moving_ms") };
    let (ms, origin) = combine(device, points);
    if ms == r.get::<Option<i64>, _>("moving_time_ms") && origin == r.get::<Option<String>, _>("moving_time_origin").as_deref() {
        return Ok(false);
    }
    sqlx::query("UPDATE activities SET moving_time_ms = ?, moving_time_origin = ? WHERE id = ?")
        .bind(ms)
        .bind(origin)
        .bind(id)
        .execute(conn)
        .await?;
    Ok(true)
}

/// Gerätewert aus den Originaldateien; bei zusammengefügten Aktivitäten die Summe, wenn jeder Teil einen hat.
/// Äußeres `None`: mindestens ein Original ist nicht lesbar.
async fn read_device(cfg: &Validated, db: &Db, id: &str) -> anyhow::Result<Option<Option<i64>>> {
    let originals = sqlx::query(
        "SELECT o.relative_path, a.session_index FROM activities a JOIN original_files o ON o.id = a.original_file_id WHERE a.id = ?1 \
         UNION ALL SELECT o.relative_path, p.session_index FROM activity_merge_parts p \
         JOIN original_files o ON o.id = p.original_file_id WHERE p.activity_id = ?1",
    )
    .bind(id)
    .fetch_all(&db.reader)
    .await?;
    let mut sum = Some(0);
    for r in &originals {
        let index: i64 = r.get("session_index");
        let path = crate::import_job::archive_path(cfg, &r.get::<String, _>("relative_path"))?;
        let Ok(bytes) = tokio::fs::read(&path).await else {
            tracing::debug!(id, path = %path.display(), "Original für die Bewegungszeit nicht lesbar");
            return Ok(None);
        };
        let Ok(parsed) = tokio::task::spawn_blocking(move || import::parse(&bytes)).await? else { return Ok(None) };
        let Some(s) = parsed.sessions.iter().find(|s| s.session_index as i64 == index) else { return Ok(None) };
        sum = sum.zip(device_moving(&s.file, &cfg.raw.processing.moving_time)).map(|(a, b)| a + b);
    }
    Ok(Some(sum.filter(|_| !originals.is_empty())))
}

async fn refresh_activity(cfg: &Validated, db: &Db, id: &str, rule: &str) -> anyhow::Result<bool> {
    let device = read_device(cfg, db, id).await?;
    let mut tx = db.writer.begin().await?;
    // Während des Lesens gelöscht oder in einer anderen Aktivität aufgegangen
    let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM activities WHERE id = ?").bind(id).fetch_optional(&mut *tx).await?;
    if exists.is_none() {
        return Ok(false);
    }
    if let Some(d) = device {
        sqlx::query("UPDATE activities SET device_moving_ms = ? WHERE id = ?").bind(d).bind(id).execute(&mut *tx).await?;
    }
    let changed = recompute(cfg, &mut tx, id).await?;
    sqlx::query("UPDATE activities SET moving_time_rule = ? WHERE id = ?").bind(rule).bind(id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(changed)
}

/// Rechnet alle Aktivitäten mit fehlendem oder anderem Regelstand nach. Liefert die Zahl der geänderten.
pub async fn refresh(cfg: &Validated, db: &Db) -> anyhow::Result<usize> {
    let rule = rule(cfg);
    let ids: Vec<String> = sqlx::query_scalar("SELECT id FROM activities WHERE moving_time_rule IS NOT ? ORDER BY start_time_ms DESC, id")
        .bind(&rule)
        .fetch_all(&db.reader)
        .await?;
    let mut changed = 0;
    for id in &ids {
        match refresh_activity(cfg, db, id, &rule).await {
            Ok(c) => changed += usize::from(c),
            // Eine unlesbare Aktivität hält die übrigen nicht auf; sie bleibt bei der Gesamtzeit
            Err(e) => tracing::warn!(activity = id, error = format!("{e:#}"), "Bewegungszeit nicht berechenbar"),
        }
    }
    if changed > 0 {
        // Eine Revision für den ganzen Lauf, damit die nächste Sicherung die neuen Werte mitnimmt.
        let mut tx = db.writer.begin().await?;
        bump_revision(&mut tx, chrono::Utc::now().timestamp_millis()).await?;
        tx.commit().await?;
        tracing::info!(checked = ids.len(), changed, "Bewegungszeit nachgerechnet");
    }
    Ok(changed)
}

/// Läuft beim Start und nach jedem [`wake`].
pub async fn worker(cfg: std::sync::Arc<Validated>, db: Db) {
    loop {
        if let Err(e) = refresh(&cfg, &db).await {
            tracing::error!(error = format!("{e:#}"), "Bewegungszeit nicht berechenbar");
        }
        WAKE.notified().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Punkt `north_m` Meter nördlich des Ursprungs zur Sekunde `t`.
    fn p(t: i64, north_m: f64) -> Point {
        Point { t_ms: Some(t * 1000), pos: Some((470_000_000 + (north_m / 0.011_117) as i32, 110_000_000)), ..Default::default() }
    }

    fn cfg() -> MovingTimeSection {
        MovingTimeSection::default()
    }

    fn moving_s(sections: &[Vec<Point>]) -> i64 {
        from_points(sections, &cfg(), Some("cycling")).unwrap() / 1000
    }

    #[test]
    fn steady_ride_has_no_pause() {
        let ride: Vec<Point> = (0..=600).map(|t| p(t, t as f64 * 5.0)).collect();
        assert_eq!(moving_s(&[ride]), 600);
    }

    #[test]
    fn standstill_with_gps_drift_is_a_pause() {
        let mut pts: Vec<Point> = (0..=100).map(|t| p(t, t as f64 * 5.0)).collect();
        // 300 s Stillstand, GPS wandert um bis zu 2 m
        pts.extend((101..=400).map(|t| p(t, 500.0 + (t % 3) as f64)));
        pts.extend((401..=500).map(|t| p(t, 500.0 + (t - 400) as f64 * 5.0)));
        let m = moving_s(&[pts]);
        assert!((198..=202).contains(&m), "{m}");
    }

    #[test]
    fn short_stop_counts_as_moving() {
        let mut pts: Vec<Point> = (0..=60).map(|t| p(t, t as f64 * 5.0)).collect();
        pts.extend((61..=66).map(|t| p(t, 300.0)));
        pts.extend((67..=120).map(|t| p(t, 300.0 + (t - 66) as f64 * 5.0)));
        assert_eq!(moving_s(&[pts]), 120);
    }

    #[test]
    fn long_gap_is_judged_by_its_speed() {
        // Tunnel: 60 s ohne Punkt, 400 m weiter
        assert_eq!(moving_s(&[vec![p(0, 0.0), p(5, 30.0), p(65, 430.0), p(70, 460.0)]]), 70);
        // Auto-Pause: 600 s ohne Punkt, 3 m weiter; die Punkte davor bleiben Bewegung
        assert_eq!(moving_s(&[vec![p(0, 0.0), p(5, 30.0), p(605, 33.0), p(610, 63.0)]]), 10);
    }

    #[test]
    fn gaps_between_sections_never_count() {
        let a: Vec<Point> = (0..=100).map(|t| p(t, t as f64 * 5.0)).collect();
        let b: Vec<Point> = (1000..=1100).map(|t| p(t, t as f64 * 5.0)).collect();
        assert_eq!(moving_s(&[a, b]), 200);
    }

    #[test]
    fn threshold_follows_the_sport() {
        // 1,5 km/h: beim Radfahren Stillstand, beim Schwimmen Bewegung
        let slow: Vec<Point> = (0..=300).map(|t| p(t, t as f64 * 1.5 / 3.6)).collect();
        assert_eq!(from_points(std::slice::from_ref(&slow), &cfg(), Some("cycling")), Some(0));
        assert_eq!(from_points(&[slow], &cfg(), Some("swimming-open_water")), Some(300_000));
    }

    #[test]
    fn without_positions_unknown() {
        let pts = vec![
            Point { t_ms: Some(0), hr: Some(100), ..Default::default() },
            Point { t_ms: Some(1000), hr: Some(101), ..Default::default() },
        ];
        assert_eq!(from_points(&[pts], &cfg(), None), None);
        assert_eq!(from_points(&[], &cfg(), None), None);
    }

    #[test]
    fn shorter_value_wins() {
        assert_eq!(combine(Some(100), Some(90)), (Some(90), Some("gps_points")));
        assert_eq!(combine(Some(100), Some(110)), (Some(100), Some("file")));
        assert_eq!(combine(Some(100), None), (Some(100), Some("file")));
        assert_eq!(combine(None, Some(90)), (Some(90), Some("gps_points")));
        assert_eq!(combine(None, None), (None, None));
    }

    #[test]
    fn device_value_only_with_recorded_pauses() {
        let f = |timer, elapsed| FileValues { timer_ms: timer, elapsed_ms: elapsed, ..Default::default() };
        assert_eq!(device_moving(&f(Some(3_000_000), Some(3_600_000)), &cfg()), Some(3_000_000));
        assert_eq!(device_moving(&f(Some(3_599_000), Some(3_600_000)), &cfg()), None);
        assert_eq!(device_moving(&f(None, Some(3_600_000)), &cfg()), None);
        assert_eq!(device_moving(&f(Some(3_000_000), None), &cfg()), None);
    }
}
