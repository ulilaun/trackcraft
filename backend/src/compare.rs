//! Zwei Aktivitäten vergleichen (#107): Vorschläge für die zweite Aktivität und, wenn beide dieselbe gespeicherte
//! Strecke gefahren sind, Vorsprung/Rückstand über die Distanz und Zwischenzeiten je Kilometer.
//!
//! Die Kennzahlen selbst (Dauer, Distanz, Tempo, Puls, Aufstieg, Belastung, Zonen) liefert `GET /activities/{id}`;
//! die gemeinsamen Segmente ergeben sich aus `GET /activities/{id}/efforts` beider Aktivitäten.

use serde_json::{Value, json};
use sqlx::{Row, SqliteConnection};

use crate::activities::{BASE, activity_json};
use crate::db::Db;
use crate::domain::track::Point;
use crate::geo;
use crate::import_job::timestamp;

/// Höchstens so viele Vorschläge je Art.
const SAME_ROUTE_LIMIT: i64 = 50;
const SIMILAR_LIMIT: i64 = 20;
/// „Ähnlich lang“: Distanz (ohne Distanz: Dauer) zwischen 80 % und 125 % der ersten Aktivität.
const SIMILAR_LOW: f64 = 0.8;
const SIMILAR_HIGH: f64 = 1.25;
/// Stützstellen der Kurve: Abstand mindestens 10 m, höchstens 400 Stellen.
const MIN_STEP_M: f64 = 10.0;
const MAX_SAMPLES: f64 = 400.0;
const SPLIT_M: f64 = 1000.0;

const PUBLISHED: &str = "(SELECT id FROM calculation_versions WHERE status = 'published')";

async fn exists(conn: &mut SqliteConnection, id: &str) -> sqlx::Result<bool> {
    Ok(sqlx::query_scalar::<_, i64>("SELECT count(*) FROM activities WHERE id = ?").bind(id).fetch_one(conn).await? == 1)
}

/// Vorschläge für die zweite Aktivität: zuerst alle mit einem gültigen Versuch auf einer gemeinsamen Strecke (neueste
/// zuerst), dann ähnlich lange derselben Sportklasse (nächste Distanz zuerst). `None`, wenn die Aktivität fehlt.
pub async fn candidates(db: &Db, id: &str) -> anyhow::Result<Option<Vec<Value>>> {
    let mut conn = db.reader.acquire().await?;
    let Some(me) = sqlx::query("SELECT sport_class, distance_m, total_time_ms FROM activities WHERE id = ?")
        .bind(id)
        .fetch_optional(&mut *conn)
        .await?
    else {
        return Ok(None);
    };
    let routes = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT eb.activity_id, s.id AS route_id, s.name AS route_name, max(s.length_m) AS length_m \
         FROM segment_efforts ea JOIN segments s ON s.id = ea.segment_id AND s.kind = 'route' \
         JOIN segment_efforts eb ON eb.segment_id = ea.segment_id AND eb.status = 'valid' \
           AND eb.calculation_version_id = ea.calculation_version_id AND eb.activity_id <> ea.activity_id \
         WHERE ea.activity_id = ? AND ea.status = 'valid' AND ea.calculation_version_id = {PUBLISHED} \
         GROUP BY eb.activity_id"
    )))
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    let mut out = vec![];
    let mut seen = vec![id.to_string()];
    if !routes.is_empty() {
        let ids: Vec<String> = routes.iter().map(|r| r.get("activity_id")).collect();
        let marks = vec!["?"; ids.len()].join(",");
        let sql = format!("SELECT * FROM ({BASE}) x WHERE x.id IN ({marks}) ORDER BY x.start_time_ms DESC LIMIT {SAME_ROUTE_LIMIT}");
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql));
        for i in &ids {
            q = q.bind(i);
        }
        for r in q.fetch_all(&mut *conn).await? {
            let a = activity_json(&r);
            let aid = a["id"].as_str().unwrap_or_default().to_string();
            let route = routes.iter().find(|x| x.get::<String, _>("activity_id") == aid);
            out.push(json!({
                "reason": "same_route",
                "route": route.map(|x| json!({ "id": x.get::<String, _>("route_id"), "name": x.get::<String, _>("route_name") })),
                "activity": a,
            }));
            seen.push(aid);
        }
    }
    let class: String = me.get("sport_class");
    let distance: Option<f64> = me.get("distance_m");
    let total: i64 = me.get("total_time_ms");
    let (col, value) = match distance {
        Some(d) if d > 0.0 => ("x.distance_m", d),
        _ => ("x.total_time_ms", total as f64),
    };
    if value > 0.0 {
        let marks = vec!["?"; seen.len()].join(",");
        let sql = format!(
            "SELECT * FROM ({BASE}) x WHERE x.sport_class = ? AND x.id NOT IN ({marks}) AND {col} BETWEEN ? AND ? \
             ORDER BY abs({col} - ?), x.start_time_ms DESC LIMIT {SIMILAR_LIMIT}"
        );
        let mut q = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(&class);
        for i in &seen {
            q = q.bind(i);
        }
        let rows = q.bind(value * SIMILAR_LOW).bind(value * SIMILAR_HIGH).bind(value).fetch_all(&mut *conn).await?;
        for r in &rows {
            out.push(json!({ "reason": "similar", "route": null, "activity": activity_json(r) }));
        }
    }
    Ok(Some(out))
}

#[derive(Debug, thiserror::Error)]
pub enum CompareError {
    #[error("Aktivität nicht gefunden")]
    NotFound,
    #[error("Keine gemeinsame Strecke")]
    RouteNotCommon,
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl From<sqlx::Error> for CompareError {
    fn from(e: sqlx::Error) -> Self {
        Self::Internal(e.into())
    }
}

/// Schnellster gültiger Versuch einer Aktivität auf einem Segment.
struct Effort {
    id: String,
    start_ms: i64,
    end_ms: i64,
}

async fn best_effort(conn: &mut SqliteConnection, segment: &str, activity: &str) -> sqlx::Result<Option<Effort>> {
    let r = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT id, start_time_ms, end_time_ms FROM segment_efforts WHERE segment_id = ? AND activity_id = ? \
         AND status = 'valid' AND calculation_version_id = {PUBLISHED} ORDER BY duration_ms, start_time_ms LIMIT 1"
    )))
    .bind(segment)
    .bind(activity)
    .fetch_optional(conn)
    .await?;
    Ok(r.map(|r| Effort { id: r.get("id"), start_ms: r.get("start_time_ms"), end_ms: r.get("end_time_ms") }))
}

/// Streckenvergleich zweier Aktivitäten: gemeinsame Strecken (längste zuerst) und für die gewählte (`route_id`, sonst
/// die längste) Vorsprung/Rückstand über die Distanz sowie Zwischenzeiten.
pub async fn compare(db: &Db, a: &str, b: &str, route_id: Option<&str>) -> Result<Value, CompareError> {
    let mut conn = db.reader.acquire().await?;
    if !exists(&mut conn, a).await? || !exists(&mut conn, b).await? {
        return Err(CompareError::NotFound);
    }
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "SELECT s.id, s.name, s.length_m FROM segments s WHERE s.kind = 'route' \
         AND EXISTS (SELECT 1 FROM segment_efforts e WHERE e.segment_id = s.id AND e.activity_id = ? AND e.status = 'valid' \
           AND e.calculation_version_id = {PUBLISHED}) \
         AND EXISTS (SELECT 1 FROM segment_efforts e WHERE e.segment_id = s.id AND e.activity_id = ? AND e.status = 'valid' \
           AND e.calculation_version_id = {PUBLISHED}) \
         ORDER BY s.length_m DESC, s.name"
    )))
    .bind(a)
    .bind(b)
    .fetch_all(&mut *conn)
    .await?;
    let routes: Vec<Value> = rows
        .iter()
        .map(|r| json!({ "id": r.get::<String, _>("id"), "name": r.get::<String, _>("name"), "length_m": r.get::<f64, _>("length_m") }))
        .collect();
    let chosen = match route_id {
        Some(id) => Some(routes.iter().find(|r| r["id"] == id).ok_or(CompareError::RouteNotCommon)?),
        None => routes.first(),
    };
    let route = match chosen {
        None => Value::Null,
        Some(r) => {
            let id = r["id"].as_str().unwrap_or_default();
            let length = r["length_m"].as_f64().unwrap_or(0.0);
            let (Some(ea), Some(eb)) = (best_effort(&mut conn, id, a).await?, best_effort(&mut conn, id, b).await?) else {
                return Err(CompareError::RouteNotCommon);
            };
            let pa = crate::calculation::sections(&mut conn, a).await?;
            let pb = crate::calculation::sections(&mut conn, b).await?;
            let ca = profile(&pa, &ea, length);
            let cb = profile(&pb, &eb, length);
            let (delta, splits) = match (&ca, &cb) {
                (Some(x), Some(y)) => (delta(x, y, length), splits(x, y, length)),
                _ => (json!({ "distance_m": [], "delta_ms": [] }), json!([])),
            };
            json!({
                "id": id,
                "name": r["name"],
                "length_m": length,
                "a": effort_json(&ea),
                "b": effort_json(&eb),
                "delta": delta,
                "splits": splits,
            })
        }
    };
    Ok(json!({ "routes": routes, "route": route }))
}

fn effort_json(e: &Effort) -> Value {
    json!({ "effort_id": e.id, "start_time": timestamp(e.start_ms), "duration_ms": e.end_ms - e.start_ms })
}

/// Zeit seit Versuchsbeginn (ms) über der Distanz auf der Strecke (m): Punkte im Zeitfenster des Versuchs, GPS-Distanz
/// auf die Streckenlänge gestreckt, damit beide Aktivitäten dieselbe Achse haben. Beginnt bei (0, 0), endet bei
/// (Länge, Dauer). `None` ohne zwei Punkte mit Position.
fn profile(sections: &[Vec<Point>], e: &Effort, length: f64) -> Option<Vec<(f64, f64)>> {
    let mut raw: Vec<(f64, f64)> = vec![];
    let mut last: Option<(i32, i32)> = None;
    let mut dist = 0.0;
    for p in sections.iter().flatten() {
        let (Some(t), Some(pos)) = (p.t_ms, p.pos) else { continue };
        if t < e.start_ms || t > e.end_ms {
            continue;
        }
        if let Some(l) = last {
            dist += geo::distance_m(l, pos);
        }
        last = Some(pos);
        raw.push((dist, (t - e.start_ms) as f64));
    }
    if raw.len() < 2 || dist <= 0.0 || length <= 0.0 {
        return None;
    }
    let scale = length / dist;
    let mut out = Vec::with_capacity(raw.len() + 2);
    out.push((0.0, 0.0));
    out.extend(raw.into_iter().map(|(d, t)| (d * scale, t)));
    out.push((length, (e.end_ms - e.start_ms) as f64));
    Some(out)
}

/// Zeit bei Distanz `d`, linear zwischen den Stützstellen; Profil nach Distanz aufsteigend.
fn time_at(p: &[(f64, f64)], d: f64) -> f64 {
    let i = p.partition_point(|&(x, _)| x < d);
    if i == 0 {
        return p[0].1;
    }
    if i >= p.len() {
        return p[p.len() - 1].1;
    }
    let (x0, t0) = p[i - 1];
    let (x1, t1) = p[i];
    if x1 <= x0 { t1 } else { t0 + (t1 - t0) * (d - x0) / (x1 - x0) }
}

fn stations(length: f64) -> Vec<f64> {
    let step = (length / MAX_SAMPLES).max(MIN_STEP_M);
    let n = (length / step).floor() as usize;
    let mut out: Vec<f64> = (0..=n).map(|k| k as f64 * step).collect();
    if out.last().is_some_and(|&x| length - x > 1e-6) {
        out.push(length);
    }
    out
}

/// Vorsprung/Rückstand: Zeit von B minus Zeit von A an derselben Stelle; positiv heißt A liegt vorn.
fn delta(a: &[(f64, f64)], b: &[(f64, f64)], length: f64) -> Value {
    let xs = stations(length);
    let ds: Vec<i64> = xs.iter().map(|&x| (time_at(b, x) - time_at(a, x)).round() as i64).collect();
    let xs: Vec<f64> = xs.iter().map(|x| (x * 10.0).round() / 10.0).collect();
    json!({ "distance_m": xs, "delta_ms": ds })
}

/// Zwischenzeiten je Kilometer, der letzte Abschnitt bis zum Ziel auch kürzer.
fn splits(a: &[(f64, f64)], b: &[(f64, f64)], length: f64) -> Value {
    let mut out = vec![];
    let mut from = 0.0;
    while length - from > 1e-6 {
        let to = (from + SPLIT_M).min(length);
        let ta = time_at(a, to) - time_at(a, from);
        let tb = time_at(b, to) - time_at(b, from);
        out.push(json!({
            "from_m": (from * 10.0_f64).round() / 10.0,
            "to_m": (to * 10.0_f64).round() / 10.0,
            "a_ms": ta.round() as i64,
            "b_ms": tb.round() as i64,
        }));
        from = to;
    }
    Value::Array(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn time_is_interpolated_by_distance() {
        let p = [(0.0, 0.0), (100.0, 10_000.0), (100.0, 12_000.0), (300.0, 32_000.0)];
        assert_eq!(time_at(&p, 0.0), 0.0);
        assert_eq!(time_at(&p, 50.0), 5_000.0);
        assert_eq!(time_at(&p, 200.0), 22_000.0);
        assert_eq!(time_at(&p, 400.0), 32_000.0);
    }

    #[test]
    fn stations_end_at_the_finish() {
        assert_eq!(stations(25.0), vec![0.0, 10.0, 20.0, 25.0]);
        let s = stations(10_000.0);
        assert_eq!((s.len(), s[1], *s.last().unwrap()), (401, 25.0, 10_000.0));
    }

    #[test]
    fn delta_and_splits() {
        // A gleichmäßig 4 min/km, B erster Kilometer 5 min, dann 4 min; 1,5 km
        let a = [(0.0, 0.0), (1500.0, 360_000.0)];
        let b = [(0.0, 0.0), (1000.0, 300_000.0), (1500.0, 420_000.0)];
        let d = delta(&a, &b, 1500.0);
        let last = d["delta_ms"].as_array().unwrap().last().unwrap().as_i64();
        assert_eq!(last, Some(60_000));
        assert_eq!(
            splits(&a, &b, 1500.0),
            json!([
                { "from_m": 0.0, "to_m": 1000.0, "a_ms": 240_000, "b_ms": 300_000 },
                { "from_m": 1000.0, "to_m": 1500.0, "a_ms": 120_000, "b_ms": 120_000 },
            ])
        );
    }

    #[test]
    fn profile_stretches_gps_distance_to_route_length() {
        let pt = |i: i32, t: i64| Point { t_ms: Some(t), pos: Some((470_000_000 + i * 3000, 110_000_000)), ele_dm: None, hr: None };
        let secs = vec![vec![pt(0, 0), pt(1, 10_000), pt(2, 20_000), pt(3, 30_000), pt(4, 40_000)]];
        let e = Effort { id: "e".into(), start_ms: 5_000, end_ms: 35_000 };
        let p = profile(&secs, &e, 200.0).unwrap();
        // (0,0), drei Punkte im Fenster, (200, 30000)
        assert_eq!(p.len(), 5);
        assert_eq!(p[1], (0.0, 5_000.0));
        assert!((p[3].0 - 200.0).abs() < 1e-9);
        assert_eq!(p[4], (200.0, 30_000.0));
    }
}
