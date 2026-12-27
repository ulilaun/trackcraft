//! Zwei Aktivitäten vergleichen (#107, überarbeitet in #118): Vorschläge für die zweite Aktivität. Angeboten werden nur
//! ähnliche Aktivitäten: gleiche Sportklasse und Linien, die sich in beide Richtungen weitgehend überdecken (Uli
//! 06.12.2026: mindestens 60 % jeder Linie höchstens 50 m neben der anderen, keine Distanzgrenze, damit auch eine
//! Runde mit eingebauter Schleife passt).
//!
//! Kennzahlen, Messpunkte und Segmentversuche beider Seiten liefern die üblichen Aktivitäts-Endpunkte.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use serde_json::{Value, json};
use sqlx::Row;

use crate::activities::{BASE, activity_json};
use crate::db::Db;
use crate::domain::track::{Point, e7_to_deg};
use crate::segments::similarity;

/// Toleranz und Mindestanteil der Überdeckung, in beide Richtungen.
pub const OVERLAP_TOLERANCE_M: f64 = 50.0;
pub const OVERLAP_SHARE: f64 = 0.6;
/// Ausdünnung der Linien vor dem Vergleich: deutlich unter der Toleranz, damit abgeschnittene Kurven nicht zählen.
const THIN_STEP_M: f64 = 20.0;
/// Grobe Linie für den Vorfilter, im Speicher gehalten.
const COARSE_STEP_M: f64 = 100.0;
/// Spielraum des Vorfilters: die grobe Linie misst nur ungefähr.
const COARSE_SLACK: f64 = 0.1;
/// Höchstens so viele Vorschläge.
const LIMIT: usize = 50;

/// Grobe Linien je Aktivität und Revision (eine Track-Bearbeitung erhöht die Revision). Etwa 8 Byte je 100 m, auch bei
/// einigen tausend Aktivitäten nur wenige MB. Beim ersten Öffnen des Dialogs werden alle Kandidaten einmal gelesen,
/// danach nur noch die, die den Vorfilter bestehen.
static COARSE: LazyLock<Mutex<HashMap<String, Coarse>>> = LazyLock::new(Default::default);

/// Revision der Aktivität und ihre grobe Linie.
type Coarse = (i64, Arc<Vec<(i32, i32)>>);

/// Vorfilter ohne Messpunkte: Überdecken sich beide Linien zu `OVERLAP_SHARE`, kann keine mehr als `1 / OVERLAP_SHARE`
/// so lang sein wie die andere (Hin-und-zurück-Fahrten ausgenommen). Ein wenig Spielraum für GPS-Rauschen.
fn length_ratio_max() -> f64 {
    1.0 / OVERLAP_SHARE * 1.1
}

/// Positionen aller Abschnitte, ausgedünnt auf etwa `THIN_STEP_M`; der letzte Punkt bleibt.
fn thinned(sections: &[Vec<Point>]) -> Vec<(i32, i32)> {
    thin(sections.iter().flatten().filter_map(|p| p.pos), THIN_STEP_M)
}

/// Punkte im Abstand von mindestens `step` Metern; der letzte Punkt bleibt.
pub(crate) fn thin(points: impl Iterator<Item = (i32, i32)>, step: f64) -> Vec<(i32, i32)> {
    let mut out: Vec<(i32, i32)> = vec![];
    let mut last_pos = None;
    for pos in points {
        last_pos = Some(pos);
        if out.last().is_none_or(|&q| planar_m(q, pos) >= step) {
            out.push(pos);
        }
    }
    if let Some(l) = last_pos
        && out.last() != Some(&l)
    {
        out.push(l);
    }
    out
}

/// Schnelle ebene Näherung für kurze Abstände (Meter).
fn planar_m(a: (i32, i32), b: (i32, i32)) -> f64 {
    let lat = e7_to_deg(a.0).to_radians();
    let dy = (e7_to_deg(b.0) - e7_to_deg(a.0)) * 110_574.0;
    let dx = (e7_to_deg(b.1) - e7_to_deg(a.1)) * 111_320.0 * lat.cos();
    dx.hypot(dy)
}

/// Gilt als ähnlich: beide Richtungen mindestens `OVERLAP_SHARE`.
fn similar(share: (f64, f64)) -> bool {
    share.0 >= OVERLAP_SHARE && share.1 >= OVERLAP_SHARE
}

/// Ähnliche Aktivitäten derselben Sportklasse, die größte Überdeckung (kleinerer Anteil beider Richtungen) zuerst, bei
/// Gleichstand die neueste. `None`, wenn die Aktivität fehlt; leer ohne Positionen.
pub async fn candidates(db: &Db, id: &str) -> anyhow::Result<Option<Vec<Value>>> {
    let mut conn = db.reader.acquire().await?;
    let Some(me) = sqlx::query("SELECT sport_class, distance_m FROM activities WHERE id = ?").bind(id).fetch_optional(&mut *conn).await?
    else {
        return Ok(None);
    };
    let line = thinned(&crate::calculation::sections(&mut conn, id).await?);
    let Some(reference) = similarity::Reference::new(&line, OVERLAP_TOLERANCE_M).filter(|_| line.len() >= 2) else {
        return Ok(Some(vec![]));
    };
    let class: String = me.get("sport_class");
    let distance: Option<f64> = me.get("distance_m");
    let ratio = length_ratio_max();
    let (low, high) = match distance {
        Some(d) if d > 0.0 => (d / ratio, d * ratio),
        _ => (0.0, f64::MAX),
    };
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT * FROM ({BASE}) x WHERE x.sport_class = ? AND x.id <> ? \
         AND (x.distance_m IS NULL OR x.distance_m BETWEEN ? AND ?) AND {}",
        crate::activities::evaluated("x")
    )))
    .bind(&class)
    .bind(id)
    .bind(low)
    .bind(high)
    .fetch_all(&mut *conn)
    .await?;

    let mut found: Vec<(f64, i64, Value)> = vec![];
    for r in &rows {
        let other: String = r.get("id");
        let revision: i64 = r.get("revision");
        let cached = COARSE.lock().unwrap().get(&other).filter(|c| c.0 == revision).map(|c| c.1.clone());
        let mut fine = None;
        let coarse = match cached {
            Some(c) => c,
            None => {
                let line = thinned(&crate::calculation::sections(&mut conn, &other).await?);
                let c = Arc::new(thin(line.iter().copied(), COARSE_STEP_M));
                COARSE.lock().unwrap().insert(other.clone(), (revision, c.clone()));
                fine = Some(line);
                c
            }
        };
        // Vorfilter: grobe Punkte von B neben A, ohne Messpunkte zu lesen; die meisten Fahrten scheiden hier aus.
        if coarse.len() < 2 || reference.share_of_points(&coarse) < OVERLAP_SHARE - COARSE_SLACK {
            continue;
        }
        let theirs = match fine {
            Some(f) => f,
            None => thinned(&crate::calculation::sections(&mut conn, &other).await?),
        };
        let b_near_a = reference.share_of(&theirs);
        if b_near_a < OVERLAP_SHARE {
            continue;
        }
        let share = (reference.share_near(&theirs), b_near_a);
        if !similar(share) {
            continue;
        }
        let start: i64 = r.get("start_time_ms");
        found.push((
            share.0.min(share.1),
            start,
            json!({
                "overlap": { "a": round3(share.0), "b": round3(share.1) },
                "activity": activity_json(r),
            }),
        ));
    }
    found.sort_by(|x, y| y.0.total_cmp(&x.0).then(y.1.cmp(&x.1)));
    Ok(Some(found.into_iter().take(LIMIT).map(|x| x.2).collect()))
}

fn round3(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pt(lat: i32, lon: i32) -> Point {
        Point { t_ms: None, pos: Some((lat, lon)), ele_dm: None, hr: None, ..Default::default() }
    }

    #[test]
    fn thinning_keeps_ends_and_spacing() {
        // 0,00001° Breite ≈ 1,1 m; 100 Punkte ≈ 110 m
        let secs = vec![(0..100).map(|i| pt(470_000_000 + i * 100, 110_000_000)).collect::<Vec<_>>()];
        let t = thinned(&secs);
        assert_eq!(t.first(), Some(&(470_000_000, 110_000_000)));
        assert_eq!(t.last(), Some(&(470_009_900, 110_000_000)));
        assert!((6..=7).contains(&t.len()), "{}", t.len());
    }

    #[test]
    fn loop_detour_is_still_similar() {
        // A: 10 km nach Norden. B: dieselbe Linie mit 5 km Schleife nach Osten in der Mitte.
        let step = 2_000; // ≈ 22 m
        let north = |from: i32, n: i32| (0..n).map(move |i| (470_000_000 + (from + i) * step, 110_000_000));
        let a: Vec<(i32, i32)> = north(0, 450).collect();
        let mut b: Vec<(i32, i32)> = north(0, 225).collect();
        let mid = b[b.len() - 1];
        // Schleife: 1,25 km nach Osten, 1,25 km zurück auf Nachbarlinie 200 m weiter nördlich, ... grob 5 km
        let east = 3_000; // ≈ 23 m Länge
        b.extend((1..=55).map(|i| (mid.0, mid.1 + i * east)));
        b.extend((0..9).map(|i| (mid.0 + i * step, mid.1 + 55 * east)));
        b.extend((0..=55).rev().map(|i| (mid.0 + 9 * step, mid.1 + i * east)));
        b.extend(north(234, 216));
        let share = similarity::overlap(&a, &b, OVERLAP_TOLERANCE_M);
        assert!(share.0 > 0.95, "{share:?}");
        assert!(share.1 > 0.6 && share.1 < 0.8, "{share:?}");
        assert!(similar(share));
    }

    #[test]
    fn different_route_is_not_similar() {
        let a: Vec<(i32, i32)> = (0..300).map(|i| (470_000_000 + i * 2_000, 110_000_000)).collect();
        let b: Vec<(i32, i32)> = (0..300).map(|i| (470_000_000 + i * 2_000, 110_100_000)).collect(); // ≈ 760 m östlich
        assert!(!similar(similarity::overlap(&a, &b, OVERLAP_TOLERANCE_M)));
    }
}
