//! Vereinfachte Linien für die Seite Karte (#113, RFC-0020 „Seite Karte“): Aktivitäten, Segmente und Strecken ohne Zeit
//! und Messwerte, höchstens 10 m neben dem aufgezeichneten Verlauf.
//!
//! Die Linien der Aktivitäten entstehen beim ersten Aufruf und bleiben im Speicher. Ob eine noch gilt, entscheiden die
//! gespeicherten Abschnitte und Schnitte, nicht die Revision: Nach „Zusammenfügen“ und „Wieder trennen“ kann dieselbe
//! Revision für einen anderen Verlauf stehen.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock};

use serde_json::{Value, json};
use sqlx::Row;
use tokio::sync::Mutex;

use crate::compare::thin;
use crate::config::Validated;
use crate::db::Db;
use crate::domain::track::{Point, e7_to_deg};
use crate::segments::evaluation::reference_points;
use crate::stats::{self, Filter};

/// Zusammen höchstens 10 m Abweichung: erst eng beieinanderliegende Punkte weglassen, dann Douglas-Peucker.
const THIN_M: f64 = 2.0;
const TOLERANCE_M: f64 = 8.0;
/// Gleichzeitig gelesene Aktivitäten; ein Leser der Datenbank bleibt für andere Anfragen frei.
const WORKERS: usize = 3;

/// Kodierte Linien je Aktivität, dazu der Stand der Abschnitte und Schnitte, aus dem sie stammen.
struct Entry {
    source: String,
    lines: Arc<Vec<String>>,
}

/// Je Linie rund 200 Punkte, bei einigen tausend Aktivitäten wenige MB. Die Sperre hält gleichzeitige Anfragen davon ab,
/// dieselben Linien doppelt zu rechnen.
static LINES: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(Default::default);

/// Aktivitäten der Auswahl wie in der Statistik, neueste zuerst, und die Zahl derer ohne Position.
pub async fn activities(cfg: &Validated, db: &Db, f: &Filter) -> anyhow::Result<Value> {
    let rows = stats::rows(cfg, db, f).await?;
    let lines = lines_of(db, rows.iter().map(|r| r.id.clone()).collect()).await?;
    let mut out = Vec::with_capacity(rows.len());
    let mut without_position = 0;
    for r in rows.iter().rev() {
        match lines.get(&r.id).filter(|l| !l.is_empty()) {
            None => without_position += 1,
            Some(l) => out.push(json!({
                "id": r.id,
                "title": r.title,
                "sport_class": r.class,
                "sub_sport": r.sub,
                "start_time": crate::import_job::timestamp(r.start_ms),
                "distance_m": r.distance,
                "moving_time_ms": r.moving,
                "lines": **l,
            })),
        }
    }
    Ok(json!({ "activities": out, "without_position": without_position }))
}

/// Segmente oder Strecken, nach Namen.
pub async fn segments(db: &Db, kind: &str, sport_class: Option<&str>) -> anyhow::Result<Value> {
    let rows = sqlx::query(
        "SELECT id, name, kind, sport_class, length_m, reference, reference_point_count FROM segments \
         WHERE kind = ?1 AND (?2 IS NULL OR sport_class = ?2) ORDER BY name COLLATE NOCASE, id",
    )
    .bind(kind)
    .bind(sport_class)
    .fetch_all(&db.reader)
    .await?;
    let mut out = Vec::with_capacity(rows.len());
    for r in &rows {
        let pts = reference_points(&r.get::<Vec<u8>, _>("reference"), r.get("reference_point_count"))?;
        out.push(json!({
            "id": r.get::<String, _>("id"),
            "name": r.get::<String, _>("name"),
            "kind": r.get::<String, _>("kind"),
            "sport_class": r.get::<String, _>("sport_class"),
            "length_m": r.get::<f64, _>("length_m"),
            "lines": [encode(&simplify(&pts, TOLERANCE_M))],
        }));
    }
    Ok(json!({ "segments": out }))
}

async fn lines_of(db: &Db, wanted: Vec<String>) -> anyhow::Result<HashMap<String, Arc<Vec<String>>>> {
    // Abschnitte ändern sich nicht, ein Ersetzen legt neue an; geschnitten wird über `track_edits`.
    let sources: HashMap<String, String> = sqlx::query_as(
        "SELECT t.activity_id, group_concat(t.id, ',' ORDER BY t.section_index) || coalesce(max(e.cuts), '') \
         FROM track_sections t LEFT JOIN track_edits e ON e.activity_id = t.activity_id GROUP BY t.activity_id",
    )
    .fetch_all(&db.reader)
    .await?
    .into_iter()
    .collect();

    let mut cache = LINES.lock().await;
    cache.retain(|id, e| sources.get(id) == Some(&e.source));
    let missing: Vec<String> = wanted.iter().filter(|id| sources.contains_key(*id) && !cache.contains_key(*id)).cloned().collect();
    let mut tasks = tokio::task::JoinSet::new();
    for part in missing.chunks(missing.len().div_ceil(WORKERS).max(1)) {
        let (db, part) = (db.clone(), part.to_vec());
        tasks.spawn(async move {
            let mut done = Vec::with_capacity(part.len());
            for id in part {
                // Je Aktivität eine eigene Verbindung, damit andere Anfragen dazwischenkommen.
                let mut conn = db.reader.acquire().await?;
                let sections = crate::calculation::sections(&mut conn, &id).await?;
                drop(conn);
                done.push((id, Arc::new(activity_lines(&sections))));
            }
            anyhow::Ok(done)
        });
    }
    while let Some(part) = tasks.join_next().await {
        for (id, lines) in part?? {
            if let Some(source) = sources.get(&id) {
                cache.insert(id, Entry { source: source.clone(), lines });
            }
        }
    }
    Ok(wanted.into_iter().filter_map(|id| cache.get(&id).map(|e| e.lines.clone()).map(|l| (id, l))).collect())
}

/// Eine kodierte Linie je Abschnitt; Abschnitte mit weniger als zwei Positionen haben keine.
fn activity_lines(sections: &[Vec<Point>]) -> Vec<String> {
    let mut out = vec![];
    for s in sections {
        let pts: Vec<(f64, f64)> =
            thin(s.iter().filter_map(|p| p.pos), THIN_M).into_iter().map(|(la, lo)| (e7_to_deg(la), e7_to_deg(lo))).collect();
        if pts.len() >= 2 {
            out.push(encode(&simplify(&pts, TOLERANCE_M)));
        }
    }
    out
}

/// Douglas-Peucker mit Abstand zur Strecke (nicht zur Geraden), damit Wendepunkte bleiben. Ebene Näherung je Teilstück.
fn simplify(pts: &[(f64, f64)], tolerance_m: f64) -> Vec<(f64, f64)> {
    if pts.len() < 3 {
        return pts.to_vec();
    }
    let mut keep = vec![false; pts.len()];
    keep[0] = true;
    keep[pts.len() - 1] = true;
    let mut open = vec![(0, pts.len() - 1)];
    while let Some((a, b)) = open.pop() {
        let scale = pts[a].0.to_radians().cos() * 111_320.0;
        let rel = |i: usize| ((pts[i].1 - pts[a].1) * scale, (pts[i].0 - pts[a].0) * 110_574.0);
        let (dx, dy) = rel(b);
        let len2 = dx * dx + dy * dy;
        let mut far = (tolerance_m * tolerance_m, 0);
        for i in a + 1..b {
            let (x, y) = rel(i);
            let t = if len2 > 0.0 { ((x * dx + y * dy) / len2).clamp(0.0, 1.0) } else { 0.0 };
            let d2 = (x - t * dx).powi(2) + (y - t * dy).powi(2);
            if d2 > far.0 {
                far = (d2, i);
            }
        }
        if far.1 > 0 {
            keep[far.1] = true;
            open.push((a, far.1));
            open.push((far.1, b));
        }
    }
    pts.iter().zip(keep).filter_map(|(p, k)| k.then_some(*p)).collect()
}

/// „Encoded Polyline“ mit fünf Nachkommastellen: Differenzen als ASCII-Text, rund sechsmal kleiner als JSON-Zahlen.
fn encode(pts: &[(f64, f64)]) -> String {
    let mut out = String::with_capacity(pts.len() * 6);
    let mut last = (0i64, 0i64);
    for p in pts {
        let at = ((p.0 * 1e5).round() as i64, (p.1 * 1e5).round() as i64);
        for d in [at.0 - last.0, at.1 - last.1] {
            let mut v = if d < 0 { !(d << 1) } else { d << 1 } as u64;
            while v >= 0x20 {
                out.push(char::from((0x20 | (v & 0x1f) as u8) + 63));
                v >>= 5;
            }
            out.push(char::from(v as u8 + 63));
        }
        last = at;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_the_documented_example() {
        assert_eq!(encode(&[(38.5, -120.2), (40.7, -120.95), (43.252, -126.453)]), "_p~iF~ps|U_ulLnnqC_mqNvxq`@");
    }

    #[test]
    fn simplify_drops_noise_and_keeps_corners_and_turnarounds() {
        // 1 km nach Norden mit 3 m Rauschen, dann 300 m nach Osten
        let north = |i: usize| (47.0 + i as f64 * 0.0001, 11.0 + if i.is_multiple_of(2) { 0.0 } else { 0.00004 });
        let mut pts: Vec<_> = (0..=90).map(north).collect();
        pts.extend((1..=40).map(|i| (47.009, 11.0 + i as f64 * 0.0001)));
        let s = simplify(&pts, TOLERANCE_M);
        assert_eq!(s.len(), 3, "{s:?}");
        // Hin und zurück auf derselben Linie: der Wendepunkt bleibt
        let back: Vec<_> = (0..=50).chain((0..50).rev()).map(|i| (47.0 + i as f64 * 0.0001, 11.0)).collect();
        assert_eq!(simplify(&back, TOLERANCE_M), vec![(47.0, 11.0), back[50], (47.0, 11.0)]);
    }

    #[test]
    fn one_line_per_section_and_none_without_positions() {
        let p = |i: i32| Point { pos: Some((470_000_000 + i * 5_000, 110_000_000)), ..Default::default() };
        assert_eq!(activity_lines(&[(0..5).map(p).collect(), vec![p(0)], (9..12).map(p).collect()]).len(), 2);
        assert!(activity_lines(&[vec![Point::default(); 3]]).is_empty());
    }
}
