//! Aktivitäten zusammenfügen (#132, Uli 09./17.12.2026), Gegenstück zum Zuschneiden (#106): Wer unterwegs versehentlich
//! Stopp drückt und neu startet, hat eine Fahrt in zwei Aktivitäten. Der direkte Nachfolger wird an die frühere
//! Aktivität angehängt, das geht mehrmals; „Wieder trennen“ löst alle Teile auf einmal.
//!
//! - **Kandidat**: die zeitlich nächste Aktivität überhaupt, gleiche Sportklasse, beginnt nach dem letzten Punkt der
//!   früheren (keine Überschneidung, die wäre eine Dublette) und höchstens [`MAX_GAP_MS`] danach. Geschnittene (#106)
//!   oder höhenkorrigierte (#105) Teile werden erst zurückgesetzt; nach dem Zusammenfügen geht beides für die ganze Fahrt.
//! - **Speichern**: Originaldateien und Messpunkte bleiben unverändert. Die Abschnitte des Nachfolgers wechseln die
//!   Aktivität (Abschnittsnummern hinter den vorhandenen), seine Zeile wird als JSON gemerkt und entfällt. Titel,
//!   Beschreibung, Sportuntertyp und Start bleiben die der früheren Aktivität (Uli 17.12.).
//! - **Kennzahlen**: Gesamtzeit, Distanz, Aufstieg aus der Datei und Ausreißer sind die Summe der Teile, die Pause
//!   dazwischen zählt nicht (wie eine Lücke beim Ausschneiden); Herzfrequenz nach Zeit gewichtet; Aufstieg (Hysterese),
//!   Belastung, Leistung, Segment- und Streckenversuche rechnen neu. Für die Segmentauswertung gilt die Stoppstelle wie
//!   ein Timer-Stopp in einer Datei (RFC-0008: kein neuer Abschnitt), ein Segment darüber hinweg wird jetzt gefunden.
//! - **Verweise**: Garmin-Einträge des Nachfolgers zeigen auf die zusammengefügte Aktivität, seine geplante Einheit
//!   ebenfalls, wenn die frühere keine hat. Beim Trennen kehrt beides zurück.
//! - **Trennen**: Alle Teile entstehen mit ihrer alten ID und ihren Werten neu; Schnitte und Höhenkorrektur der
//!   zusammengefügten Fahrt entfallen, weil sie zu Punkten mehrerer Teile gehören.

use serde::Deserialize;
use serde_json::{Map, Value, json};
use sqlx::{Row, SqliteConnection, TypeInfo, ValueRef};

use crate::calculation;
use crate::config::Validated;
use crate::db::{Db, new_id};
use crate::domain::track::{Point, round_half_away};
use crate::import::process::hysteresis;
use crate::import_job::timestamp;
use crate::track_edit::{self, Cut};

/// Längste Pause zwischen zwei Teilen (Uli 17.12.: Einkehr, Panne; über Nacht ist eine neue Fahrt).
pub const MAX_GAP_MS: i64 = 6 * 3_600_000;

/// Spalten, die das Zusammenfügen aus den Teilen neu setzt und das Trennen zurückschreibt.
const COMBINED: &[&str] = &[
    "total_time_ms",
    "total_time_original_ms",
    "total_time_origin",
    "moving_time_ms",
    "moving_time_origin",
    "device_moving_ms",
    "moving_time_rule",
    "distance_m",
    "distance_origin",
    "avg_heart_rate_bpm",
    "heart_rate_origin",
    "elevation_gain_file_m",
    "has_position",
    "filtered_outliers_count",
];

// ---------------------------------------------------------------------------------------------------------
// Kennzahlen

/// Werte eines Teils, wie sie in seiner Zeile stehen.
#[derive(Debug, Clone, PartialEq)]
pub struct PartValues {
    pub total_ms: i64,
    pub total_origin: String,
    /// Timerzeit des Geräts, wenn es Pausen aufgezeichnet hat (#164)
    pub device_moving_ms: Option<i64>,
    pub moving_rule: Option<String>,
    pub distance_m: Option<f64>,
    pub distance_origin: Option<String>,
    pub avg_hr: Option<i64>,
    pub hr_origin: Option<String>,
    pub file_gain_m: Option<f64>,
    pub has_position: Option<i64>,
    pub outliers: i64,
}

impl PartValues {
    fn from_row(v: &Value) -> Self {
        let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
        Self {
            total_ms: v.get("total_time_ms").and_then(Value::as_i64).unwrap_or(0),
            total_origin: s("total_time_origin").unwrap_or_else(|| "file".into()),
            device_moving_ms: v.get("device_moving_ms").and_then(Value::as_i64),
            moving_rule: s("moving_time_rule"),
            distance_m: v.get("distance_m").and_then(Value::as_f64),
            distance_origin: s("distance_origin"),
            avg_hr: v.get("avg_heart_rate_bpm").and_then(Value::as_i64),
            hr_origin: s("heart_rate_origin"),
            file_gain_m: v.get("elevation_gain_file_m").and_then(Value::as_f64),
            has_position: v.get("has_position").and_then(Value::as_i64),
            outliers: v.get("filtered_outliers_count").and_then(Value::as_i64).unwrap_or(0),
        }
    }
}

/// Kennzahlen der zusammengefügten Aktivität aus ihren Teilen (in zeitlicher Reihenfolge).
/// Herkunft „Datei“ nur, wenn jeder Teil den Wert aus der Datei hat, sonst „aus den Punkten“.
pub fn combine(parts: &[PartValues]) -> PartValues {
    fn all_file<'a>(mut o: impl Iterator<Item = Option<&'a str>>) -> bool {
        o.all(|x| x == Some("file"))
    }
    let total_ms = parts.iter().map(|p| p.total_ms).sum();
    let total_origin = if all_file(parts.iter().map(|p| Some(p.total_origin.as_str()))) { "file" } else { "gps_points" };

    let known: Vec<&PartValues> = parts.iter().filter(|p| p.distance_m.is_some()).collect();
    let distance_m = (!known.is_empty()).then(|| known.iter().filter_map(|p| p.distance_m).sum::<f64>());
    let distance_origin = distance_m.map(|_| {
        let file = known.len() == parts.len() && all_file(parts.iter().map(|p| p.distance_origin.as_deref()));
        if file { "file" } else { "gps_points" }.to_string()
    });

    // Herzfrequenz nach Gesamtzeit gewichtet; ohne Zeit einfach gemittelt
    let with_hr: Vec<&PartValues> = parts.iter().filter(|p| p.avg_hr.is_some()).collect();
    let weight: i64 = with_hr.iter().map(|p| p.total_ms.max(0)).sum();
    let avg_hr = (!with_hr.is_empty()).then(|| {
        let mean = if weight > 0 {
            with_hr.iter().map(|p| p.avg_hr.unwrap_or(0) as f64 * p.total_ms.max(0) as f64).sum::<f64>() / weight as f64
        } else {
            with_hr.iter().map(|p| p.avg_hr.unwrap_or(0) as f64).sum::<f64>() / with_hr.len() as f64
        };
        round_half_away(mean)
    });
    let hr_origin = avg_hr.map(|_| {
        let file = with_hr.len() == parts.len() && all_file(parts.iter().map(|p| p.hr_origin.as_deref()));
        if file { "file" } else { "points" }.to_string()
    });

    // Aufstieg aus der Datei nur, wenn jeder Teil einen hat; sonst gilt die Hysterese über alle Punkte
    let file_gain_m = parts.iter().map(|p| p.file_gain_m).sum::<Option<f64>>();
    PartValues {
        total_ms,
        total_origin: total_origin.into(),
        // Nur wenn jeder Teil einen Gerätewert hat, sonst rechnen die Messpunkte aller Teile
        device_moving_ms: parts.iter().map(|p| p.device_moving_ms).sum(),
        // Fehlt der Regelstand eines Teils, liest der Hintergrundlauf die Originale nach
        moving_rule: parts.first().and_then(|a| a.moving_rule.clone()).filter(|r| parts.iter().all(|p| p.moving_rule.as_ref() == Some(r))),
        distance_m,
        distance_origin,
        avg_hr,
        hr_origin,
        file_gain_m,
        has_position: parts.iter().filter_map(|p| p.has_position).max(),
        outliers: parts.iter().map(|p| p.outliers).sum(),
    }
}

// ---------------------------------------------------------------------------------------------------------
// Stoppstellen für die Segmentauswertung

/// Fügt die gespeicherten Abschnitte an den Stoppstellen (erster Abschnitt eines angehängten Teils) zusammen, wie ein
/// Timer-Stopp in einer Datei; die Schnitte (#106) werden auf die neuen Indizes umgerechnet. Eine ausgeschnittene
/// Stelle bleibt so eine Lücke, auch über die Stoppstelle hinweg. Jeder Teil behält die Marke seines ersten Abschnitts.
pub fn join_at_seams<T>(stored: Vec<(T, Vec<Point>)>, cuts: &[Cut], seams: &[usize]) -> (Vec<(T, Vec<Point>)>, Vec<Cut>) {
    if seams.is_empty() {
        return (stored, cuts.to_vec());
    }
    // Zielabschnitt und Versatz je gespeichertem Abschnitt
    let mut map: Vec<(usize, usize)> = Vec::with_capacity(stored.len());
    let mut out: Vec<(T, Vec<Point>)> = Vec::with_capacity(stored.len());
    for (i, (tag, pts)) in stored.into_iter().enumerate() {
        let last = out.len().wrapping_sub(1);
        match out.last_mut() {
            Some((_, prev)) if i > 0 && seams.contains(&i) => {
                map.push((last, prev.len()));
                prev.extend(pts);
            }
            _ => {
                map.push((out.len(), 0));
                out.push((tag, pts));
            }
        }
    }
    let moved = cuts
        .iter()
        .filter_map(|c| map.get(c.section).map(|&(s, off)| Cut { section: s, start: c.start + off, end: c.end + off }))
        .collect();
    (out, track_edit::normalize(moved))
}

/// Erste Abschnitte der angehängten Teile; leer, wenn die Aktivität nicht zusammengefügt ist.
pub async fn seams(conn: &mut SqliteConnection, activity_id: &str) -> anyhow::Result<Vec<usize>> {
    let v: Vec<i64> = sqlx::query_scalar(
        "SELECT first_section_index FROM activity_merge_parts WHERE activity_id = ? AND section_count > 0 ORDER BY position",
    )
    .bind(activity_id)
    .fetch_all(conn)
    .await?;
    Ok(v.into_iter().map(|i| i as usize).collect())
}

// ---------------------------------------------------------------------------------------------------------
// Kandidaten

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Blocked {
    /// anderer Sport
    SportClass,
    /// beginnt vor dem Ende der früheren (Dublette, kein Zusammenfügen)
    Overlap,
    /// Pause länger als [`MAX_GAP_MS`]
    GapTooLong,
    /// ein Teil ist geschnitten (#106)
    TrackEdit,
    /// ein Teil ist höhenkorrigiert (#105)
    ElevationCorrection,
}

impl Blocked {
    pub fn code(self) -> &'static str {
        match self {
            Self::SportClass => "sport_class_differs",
            Self::Overlap => "overlap",
            Self::GapTooLong => "gap_too_long",
            Self::TrackEdit => "track_edited",
            Self::ElevationCorrection => "elevation_corrected",
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::SportClass => "The activities have different sport classes",
            Self::Overlap => "The activities overlap in time (duplicate, not a split recording)",
            Self::GapTooLong => "The pause between the activities is too long",
            Self::TrackEdit => "Restore the original track of both activities first",
            Self::ElevationCorrection => "Restore the original elevation of both activities first",
        }
    }
}

struct Info {
    id: String,
    title: String,
    sport_class: String,
    start_ms: i64,
    /// erster und letzter Punkt mit Zeit, sonst Start und Start + Gesamtzeit
    first_ms: i64,
    last_ms: i64,
    total_ms: i64,
    distance_m: Option<f64>,
    edited: bool,
    corrected: bool,
}

const INFO: &str = "SELECT a.id, a.title, a.sport_class, a.start_time_ms, a.total_time_ms, a.distance_m, \
    (SELECT min(first_time_ms) FROM track_sections t WHERE t.activity_id = a.id) AS first_ms, \
    (SELECT max(last_time_ms) FROM track_sections t WHERE t.activity_id = a.id) AS last_ms, \
    EXISTS (SELECT 1 FROM track_edits te WHERE te.activity_id = a.id) AS edited, \
    EXISTS (SELECT 1 FROM elevation_corrections ec WHERE ec.activity_id = a.id) AS corrected FROM activities a";

fn info(r: &sqlx::sqlite::SqliteRow) -> Info {
    let start: i64 = r.get("start_time_ms");
    let total: i64 = r.get("total_time_ms");
    Info {
        id: r.get("id"),
        title: r.get("title"),
        sport_class: r.get("sport_class"),
        start_ms: start,
        first_ms: r.get::<Option<i64>, _>("first_ms").unwrap_or(start),
        last_ms: r.get::<Option<i64>, _>("last_ms").unwrap_or(start + total),
        total_ms: total,
        distance_m: r.get("distance_m"),
        edited: r.get("edited"),
        corrected: r.get("corrected"),
    }
}

async fn load(conn: &mut SqliteConnection, id: &str) -> sqlx::Result<Option<Info>> {
    let sql = format!("{INFO} WHERE a.id = ?");
    Ok(sqlx::query(sqlx::AssertSqlSafe(sql)).bind(id).fetch_optional(conn).await?.as_ref().map(info))
}

/// Zeitlich nächste (`later`) bzw. vorige Aktivität überhaupt.
async fn neighbour(conn: &mut SqliteConnection, a: &Info, later: bool) -> sqlx::Result<Option<Info>> {
    let sql = if later {
        format!("{INFO} WHERE (a.start_time_ms, a.id) > (?, ?) ORDER BY a.start_time_ms, a.id LIMIT 1")
    } else {
        format!("{INFO} WHERE (a.start_time_ms, a.id) < (?, ?) ORDER BY a.start_time_ms DESC, a.id DESC LIMIT 1")
    };
    Ok(sqlx::query(sqlx::AssertSqlSafe(sql)).bind(a.start_ms).bind(&a.id).fetch_optional(conn).await?.as_ref().map(info))
}

/// Warum `first` und `second` (zeitlich direkt hintereinander) nicht zusammengehen; `None` = sie gehen.
fn blocked(first: &Info, second: &Info) -> Option<Blocked> {
    if first.sport_class != second.sport_class {
        return Some(Blocked::SportClass);
    }
    if second.first_ms < first.last_ms {
        return Some(Blocked::Overlap);
    }
    if second.first_ms - first.last_ms > MAX_GAP_MS {
        return Some(Blocked::GapTooLong);
    }
    if first.edited || second.edited {
        return Some(Blocked::TrackEdit);
    }
    if first.corrected || second.corrected {
        return Some(Blocked::ElevationCorrection);
    }
    None
}

fn candidate_json(other: &Info, first: &Info, second: &Info) -> Value {
    json!({
        "id": other.id,
        "title": other.title,
        "start_time": timestamp(other.start_ms),
        "total_time_ms": other.total_ms,
        "distance_m": other.distance_m,
        "gap_ms": (second.first_ms - first.last_ms).max(0),
        "blocked_reason": blocked(first, second).map(Blocked::code),
    })
}

/// Vorgänger und Nachfolger zum Zusammenfügen; nur solche mit gleicher Sportklasse und ohne Überschneidung, deren Pause
/// passt. Ein gesperrter Kandidat (Schnitte, Höhenkorrektur) kommt mit Grund. `None`, wenn es die Aktivität nicht gibt.
pub async fn candidates(db: &Db, id: &str) -> anyhow::Result<Option<Value>> {
    let mut conn = db.reader.acquire().await?;
    let Some(a) = load(&mut conn, id).await? else { return Ok(None) };
    let shown =
        |first: &Info, second: &Info| !matches!(blocked(first, second), Some(Blocked::SportClass | Blocked::Overlap | Blocked::GapTooLong));
    let prev = neighbour(&mut conn, &a, false).await?.filter(|p| shown(p, &a));
    let next = neighbour(&mut conn, &a, true).await?.filter(|n| shown(&a, n));
    Ok(Some(json!({
        "previous": prev.as_ref().map(|p| candidate_json(p, p, &a)),
        "next": next.as_ref().map(|n| candidate_json(n, &a, n)),
        "max_gap_ms": MAX_GAP_MS,
    })))
}

// ---------------------------------------------------------------------------------------------------------
// Speichern

#[derive(Debug, thiserror::Error)]
pub enum MergeError {
    #[error("Aktivität nicht gefunden")]
    NotFound,
    #[error("{field}: {message}")]
    Validation { field: String, code: &'static str, message: &'static str },
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl From<sqlx::Error> for MergeError {
    fn from(e: sqlx::Error) -> Self {
        Self::Internal(e.into())
    }
}

fn invalid(code: &'static str, message: &'static str) -> MergeError {
    MergeError::Validation { field: "with".into(), code, message }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct MergeInput {
    /// ID des direkten Vorgängers oder Nachfolgers
    pub with: String,
}

/// Spalten von `activities` in Tabellenreihenfolge.
async fn columns(conn: &mut SqliteConnection) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar("SELECT name FROM pragma_table_info('activities') ORDER BY cid").fetch_all(conn).await
}

fn quoted(c: &str) -> String {
    format!("\"{}\"", c.replace('"', "\"\""))
}

/// Zeile einer Aktivität als JSON (Spaltenname → Wert). In Rust gelesen statt mit `json_object`, damit Kommazahlen
/// genau zurückkommen (SQLite schreibt nur 15 Stellen).
async fn snapshot(conn: &mut SqliteConnection, cols: &[String], id: &str) -> anyhow::Result<Map<String, Value>> {
    let names: Vec<String> = cols.iter().map(|c| quoted(c)).collect();
    let sql = format!("SELECT {} FROM activities WHERE id = ?", names.join(", "));
    let row = sqlx::query(sqlx::AssertSqlSafe(sql)).bind(id).fetch_one(conn).await?;
    let mut m = Map::new();
    for (i, c) in cols.iter().enumerate() {
        let raw = row.try_get_raw(i)?;
        let v = if raw.is_null() {
            Value::Null
        } else {
            match raw.type_info().name() {
                "INTEGER" => json!(row.try_get::<i64, _>(i)?),
                "REAL" => json!(row.try_get::<f64, _>(i)?),
                "TEXT" => json!(row.try_get::<String, _>(i)?),
                other => anyhow::bail!("Spalte {c} von {id} hat den Typ {other}"),
            }
        };
        m.insert(c.clone(), v);
    }
    Ok(m)
}

/// Bindet die Werte eines Schnappschusses in der Reihenfolge von `cols`.
fn bind_values<'q>(
    mut q: sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments>,
    snap: &Map<String, Value>,
    cols: &[&str],
) -> sqlx::query::Query<'q, sqlx::Sqlite, sqlx::sqlite::SqliteArguments> {
    for c in cols {
        q = match snap.get(*c).unwrap_or(&Value::Null) {
            Value::Null => q.bind(None::<String>),
            Value::Bool(b) => q.bind(i64::from(*b)),
            Value::Number(n) if n.is_i64() => q.bind(n.as_i64()),
            Value::Number(n) => q.bind(n.as_f64()),
            Value::String(t) => q.bind(t.clone()),
            other => q.bind(other.to_string()),
        };
    }
    q
}

/// Legt eine Aktivität aus ihrem Schnappschuss wieder an; Spalten, die es nicht mehr gibt, entfallen, neue bekommen
/// ihren Vorgabewert.
async fn insert_snapshot(conn: &mut SqliteConnection, cols: &[String], text: &str) -> anyhow::Result<()> {
    let snap: Map<String, Value> = serde_json::from_str(text)?;
    let used: Vec<&str> = cols.iter().map(String::as_str).filter(|c| snap.contains_key(*c)).collect();
    let names: Vec<String> = used.iter().map(|c| quoted(c)).collect();
    let marks = vec!["?"; used.len()].join(", ");
    let sql = format!("INSERT INTO activities ({}) VALUES ({marks})", names.join(", "));
    bind_values(sqlx::query(sqlx::AssertSqlSafe(sql)), &snap, &used).execute(conn).await?;
    Ok(())
}

async fn write_combined(conn: &mut SqliteConnection, id: &str, v: &PartValues) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE activities SET total_time_ms = ?, total_time_original_ms = NULL, total_time_origin = ?, distance_m = ?, \
         distance_origin = ?, avg_heart_rate_bpm = ?, heart_rate_origin = ?, elevation_gain_file_m = ?, has_position = ?, \
         filtered_outliers_count = ?, device_moving_ms = ?, moving_time_rule = ? WHERE id = ?",
    )
    .bind(v.total_ms)
    .bind(&v.total_origin)
    .bind(v.distance_m)
    .bind(&v.distance_origin)
    .bind(v.avg_hr)
    .bind(&v.hr_origin)
    .bind(v.file_gain_m)
    .bind(v.has_position)
    .bind(v.outliers)
    .bind(v.device_moving_ms)
    .bind(&v.moving_rule)
    .bind(id)
    .execute(conn)
    .await?;
    Ok(())
}

/// Schreibt die [`COMBINED`]-Spalten aus einem Schnappschuss zurück.
async fn restore_combined(conn: &mut SqliteConnection, id: &str, text: &str) -> anyhow::Result<()> {
    let snap: Map<String, Value> = serde_json::from_str(text)?;
    let sets: Vec<String> = COMBINED.iter().map(|c| format!("{c} = ?")).collect();
    let sql = format!("UPDATE activities SET {} WHERE id = ?", sets.join(", "));
    bind_values(sqlx::query(sqlx::AssertSqlSafe(sql)), &snap, COMBINED).bind(id).execute(conn).await?;
    Ok(())
}

async fn section_count(conn: &mut SqliteConnection, id: &str) -> sqlx::Result<i64> {
    sqlx::query_scalar("SELECT count(*) FROM track_sections WHERE activity_id = ?").bind(id).fetch_one(conn).await
}

/// Aufstieg (Hysterese) und Bewegungszeit neu eintragen und die Aktivität neu auswerten lassen.
async fn recalculate(cfg: &Validated, conn: &mut SqliteConnection, id: &str, now: i64) -> anyhow::Result<()> {
    let secs = calculation::sections(&mut *conn, id).await?;
    calculation::record_activity(&mut *conn, id, hysteresis(&secs, cfg.raw.processing.elevation.hysteresis_m).map(|e| e.gain_m)).await?;
    crate::moving::recompute(cfg, &mut *conn, id).await?;
    track_edit::reevaluate(conn, id, now).await
}

/// Ranglisten der Segmente einer wegfallenden Aktivität neu berechnen (wie beim Löschen).
async fn queue_histories(conn: &mut SqliteConnection, id: &str, now: i64) -> sqlx::Result<()> {
    let segments: Vec<String> =
        sqlx::query_scalar("SELECT DISTINCT segment_id FROM segment_efforts WHERE activity_id = ?").bind(id).fetch_all(&mut *conn).await?;
    for s in &segments {
        sqlx::query(
            "INSERT INTO jobs (id, kind, segment_id, status, total_items, created_at_ms) VALUES (?, 'segment_history', ?, 'queued', 1, ?)",
        )
        .bind(new_id())
        .bind(s)
        .bind(now)
        .execute(&mut *conn)
        .await?;
    }
    Ok(())
}

/// Hängt den direkten Nachfolger an die frühere der beiden Aktivitäten an. Liefert die ID der zusammengefügten
/// Aktivität (die frühere).
pub async fn merge(cfg: &Validated, db: &Db, id: &str, input: &MergeInput) -> Result<String, MergeError> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let Some(me) = load(&mut tx, id).await? else { return Err(MergeError::NotFound) };
    if input.with == id {
        return Err(invalid("not_a_neighbour", "The activity cannot be merged with itself"));
    }
    let Some(other) = load(&mut tx, &input.with).await? else {
        return Err(invalid("not_found", "Activity to merge with does not exist"));
    };
    let (first, second) = if (other.start_ms, &other.id) < (me.start_ms, &me.id) { (other, me) } else { (me, other) };
    // Nur direkt hintereinander: keine andere Aktivität dazwischen
    if neighbour(&mut tx, &first, true).await?.map(|n| n.id) != Some(second.id.clone()) {
        return Err(invalid("not_a_neighbour", "Only directly consecutive activities can be merged"));
    }
    if let Some(b) = blocked(&first, &second) {
        return Err(invalid(b.code(), b.message()));
    }

    let cols = columns(&mut tx).await?;
    let (a, b) = (first.id.as_str(), second.id.as_str());

    // Ausgangszeile der früheren Aktivität beim ersten Zusammenfügen merken
    let own: Option<String> =
        sqlx::query_scalar("SELECT original_row FROM activity_merges WHERE activity_id = ?").bind(a).fetch_optional(&mut *tx).await?;
    let own = match own {
        Some(t) => t,
        None => {
            let t = Value::Object(snapshot(&mut tx, &cols, a).await?).to_string();
            sqlx::query("INSERT INTO activity_merges (activity_id, original_row, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?)")
                .bind(a)
                .bind(&t)
                .bind(now)
                .bind(now)
                .execute(&mut *tx)
                .await?;
            t
        }
    };

    // Zeile des Nachfolgers; ist er selbst zusammengefügt, gelten seine eigenen Ausgangswerte und seine Teile wandern mit
    let mut snap = snapshot(&mut tx, &cols, b).await?;
    let b_own: Option<String> =
        sqlx::query_scalar("SELECT original_row FROM activity_merges WHERE activity_id = ?").bind(b).fetch_optional(&mut *tx).await?;
    if let Some(t) = &b_own {
        let orig: Map<String, Value> = serde_json::from_str(t).map_err(anyhow::Error::from)?;
        for c in COMBINED {
            snap.insert((*c).into(), orig.get(*c).cloned().unwrap_or(Value::Null));
        }
    }
    let b_parts = sqlx::query(
        "SELECT part_id, original_file_id, session_index, first_section_index, section_count, snapshot, garmin_ids, \
         planned_unit_id FROM activity_merge_parts WHERE activity_id = ? ORDER BY position",
    )
    .bind(b)
    .fetch_all(&mut *tx)
    .await?;
    let b_sections = section_count(&mut tx, b).await?;
    let b_own_sections = b_parts.first().map_or(b_sections, |p| p.get::<i64, _>("first_section_index"));

    let offset = section_count(&mut tx, a).await?;
    let mut position: i64 = sqlx::query_scalar("SELECT coalesce(max(position), 0) + 1 FROM activity_merge_parts WHERE activity_id = ?")
        .bind(a)
        .fetch_one(&mut *tx)
        .await?;

    let garmin: Vec<i64> = sqlx::query_scalar("SELECT garmin_id FROM garmin_activities WHERE activity_id = ? ORDER BY garmin_id")
        .bind(b)
        .fetch_all(&mut *tx)
        .await?;
    let unit: Option<String> =
        sqlx::query_scalar("SELECT id FROM planned_units WHERE activity_id = ?").bind(b).fetch_optional(&mut *tx).await?;
    let file: String = sqlx::query_scalar("SELECT original_file_id FROM activities WHERE id = ?").bind(b).fetch_one(&mut *tx).await?;
    let session: i64 = sqlx::query_scalar("SELECT session_index FROM activities WHERE id = ?").bind(b).fetch_one(&mut *tx).await?;

    // Teile des Nachfolgers erst lösen (sie hängen an seiner Zeile), dann bei der früheren neu eintragen
    sqlx::query("DELETE FROM activity_merges WHERE activity_id = ?").bind(b).execute(&mut *tx).await?;
    let insert_part = "INSERT INTO activity_merge_parts (activity_id, position, part_id, original_file_id, session_index, \
         first_section_index, section_count, snapshot, garmin_ids, planned_unit_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
    sqlx::query(insert_part)
        .bind(a)
        .bind(position)
        .bind(b)
        .bind(&file)
        .bind(session)
        .bind(offset)
        .bind(b_own_sections)
        .bind(Value::Object(snap).to_string())
        .bind(json!(garmin).to_string())
        .bind(&unit)
        .execute(&mut *tx)
        .await?;
    for p in &b_parts {
        position += 1;
        sqlx::query(insert_part)
            .bind(a)
            .bind(position)
            .bind(p.get::<String, _>("part_id"))
            .bind(p.get::<String, _>("original_file_id"))
            .bind(p.get::<i64, _>("session_index"))
            .bind(p.get::<i64, _>("first_section_index") + offset)
            .bind(p.get::<i64, _>("section_count"))
            .bind(p.get::<String, _>("snapshot"))
            .bind(p.get::<String, _>("garmin_ids"))
            .bind(p.get::<Option<String>, _>("planned_unit_id"))
            .execute(&mut *tx)
            .await?;
    }

    // Abschnitte wechseln die Aktivität, Punkte bleiben unverändert
    sqlx::query("UPDATE track_sections SET activity_id = ?, section_index = section_index + ? WHERE activity_id = ?")
        .bind(a)
        .bind(offset)
        .bind(b)
        .execute(&mut *tx)
        .await?;
    sqlx::query("UPDATE garmin_activities SET activity_id = ? WHERE activity_id = ?").bind(a).bind(b).execute(&mut *tx).await?;
    if let Some(u) = &unit {
        let taken: Option<String> =
            sqlx::query_scalar("SELECT id FROM planned_units WHERE activity_id = ?").bind(a).fetch_optional(&mut *tx).await?;
        if taken.is_none() {
            sqlx::query("UPDATE planned_units SET activity_id = ?, updated_at_ms = ? WHERE id = ?")
                .bind(a)
                .bind(now)
                .bind(u)
                .execute(&mut *tx)
                .await?;
        }
    }
    queue_histories(&mut tx, b, now).await?;
    // Fahrzeugvermerk (#153): ist der angehängte Teil markiert und die Aktivität nicht, übernimmt sie seinen Fund
    sqlx::query(
        "UPDATE activities SET vehicle_status = 'flagged', \
         vehicle_finding = (SELECT vehicle_finding FROM activities WHERE id = ?2) \
         WHERE id = ?1 AND vehicle_status IS NOT 'flagged' AND (SELECT vehicle_status FROM activities WHERE id = ?2) = 'flagged'",
    )
    .bind(a)
    .bind(b)
    .execute(&mut *tx)
    .await?;
    sqlx::query("DELETE FROM activities WHERE id = ?").bind(b).execute(&mut *tx).await?;

    // Kennzahlen aus allen Teilen
    let snaps: Vec<String> = sqlx::query_scalar("SELECT snapshot FROM activity_merge_parts WHERE activity_id = ? ORDER BY position")
        .bind(a)
        .fetch_all(&mut *tx)
        .await?;
    let mut values = vec![PartValues::from_row(&serde_json::from_str(&own).map_err(anyhow::Error::from)?)];
    for s in &snaps {
        values.push(PartValues::from_row(&serde_json::from_str(s).map_err(anyhow::Error::from)?));
    }
    write_combined(&mut tx, a, &combine(&values)).await?;
    sqlx::query("UPDATE activity_merges SET updated_at_ms = ? WHERE activity_id = ?").bind(now).bind(a).execute(&mut *tx).await?;
    recalculate(cfg, &mut tx, a, now).await?;
    tx.commit().await?;
    crate::load::wake();
    crate::power::wake();
    crate::moving::wake();
    tracing::info!(activity = a, part = b, "Aktivitäten zusammengefügt");
    Ok(a.to_string())
}

/// „Wieder trennen“: alle Teile mit ihrer alten ID und ihren Abschnitten neu anlegen. Liefert deren IDs; `None`, wenn
/// die Aktivität nicht zusammengefügt ist.
pub async fn split(cfg: &Validated, db: &Db, id: &str) -> Result<Option<Vec<String>>, MergeError> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM activities WHERE id = ?").bind(id).fetch_optional(&mut *tx).await?;
    if exists.is_none() {
        return Err(MergeError::NotFound);
    }
    let Some(own) = sqlx::query_scalar::<_, String>("SELECT original_row FROM activity_merges WHERE activity_id = ?")
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?
    else {
        return Ok(None);
    };
    let parts = sqlx::query(
        "SELECT part_id, first_section_index, section_count, snapshot, garmin_ids, planned_unit_id \
         FROM activity_merge_parts WHERE activity_id = ? ORDER BY position",
    )
    .bind(id)
    .fetch_all(&mut *tx)
    .await?;

    // Schnitte und Höhenkorrektur gehören zu Punkten mehrerer Teile
    sqlx::query("DELETE FROM track_edits WHERE activity_id = ?").bind(id).execute(&mut *tx).await?;
    sqlx::query("DELETE FROM elevation_corrections WHERE activity_id = ?").bind(id).execute(&mut *tx).await?;
    sqlx::query("UPDATE track_sections SET corrected_data = NULL WHERE activity_id = ?").bind(id).execute(&mut *tx).await?;
    // Versuche über die Stoppstelle entfallen; die Auswertung aller Teile ersetzt sie
    queue_histories(&mut tx, id, now).await?;

    let cols = columns(&mut tx).await?;
    let mut ids = Vec::with_capacity(parts.len());
    for p in &parts {
        let part: String = p.get("part_id");
        insert_snapshot(&mut tx, &cols, &p.get::<String, _>("snapshot")).await?;
        let first: i64 = p.get("first_section_index");
        let count: i64 = p.get("section_count");
        sqlx::query(
            "UPDATE track_sections SET activity_id = ?1, section_index = section_index - ?2 \
             WHERE activity_id = ?3 AND section_index >= ?2 AND section_index < ?2 + ?4",
        )
        .bind(&part)
        .bind(first)
        .bind(id)
        .bind(count)
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE garmin_activities SET activity_id = ?1 WHERE garmin_id IN (SELECT value FROM json_each(?2)) \
             AND (activity_id = ?3 OR activity_id IS NULL)",
        )
        .bind(&part)
        .bind(p.get::<String, _>("garmin_ids"))
        .bind(id)
        .execute(&mut *tx)
        .await?;
        if let Some(u) = p.get::<Option<String>, _>("planned_unit_id") {
            sqlx::query(
                "UPDATE planned_units SET activity_id = ?1, updated_at_ms = ?3 WHERE id = ?2 AND (activity_id IS NULL OR activity_id = ?4)",
            )
            .bind(&part)
            .bind(&u)
            .bind(now)
            .bind(id)
            .execute(&mut *tx)
            .await?;
        }
        ids.push(part);
    }
    restore_combined(&mut tx, id, &own).await?;
    sqlx::query("DELETE FROM activity_merges WHERE activity_id = ?").bind(id).execute(&mut *tx).await?;
    recalculate(cfg, &mut tx, id, now).await?;
    for part in &ids {
        recalculate(cfg, &mut tx, part, now).await?;
    }
    tx.commit().await?;
    crate::load::wake();
    crate::power::wake();
    crate::moving::wake();
    tracing::info!(activity = id, parts = ids.len(), "Zusammengefügte Aktivität getrennt");
    Ok(Some(ids))
}

/// `Activity.merge` aus den Spalten von [`crate::activities::BASE`].
pub fn merge_json(part_count: i64, created_ms: Option<i64>, updated_ms: Option<i64>) -> Value {
    match created_ms {
        // Teile einschließlich der Aktivität selbst
        Some(c) if part_count > 0 => json!({
            "part_count": part_count + 1,
            "created_at": timestamp(c),
            "updated_at": updated_ms.map(timestamp),
        }),
        _ => Value::Null,
    }
}

/// Originale einer zusammengefügten Aktivität (eigenes zuerst), je Pfad, Format, Start und Titel des Teils.
pub async fn originals(db: &Db, id: &str) -> anyhow::Result<Vec<(String, String, i64, String)>> {
    let rows = sqlx::query(
        "SELECT o.relative_path, o.format, a.start_time_ms, a.title, 0 AS position FROM activities a \
         JOIN original_files o ON o.id = a.original_file_id WHERE a.id = ?1 \
         UNION ALL SELECT o.relative_path, o.format, json_extract(p.snapshot, '$.start_time_ms'), json_extract(p.snapshot, '$.title'), \
         p.position FROM activity_merge_parts p JOIN original_files o ON o.id = p.original_file_id WHERE p.activity_id = ?1 \
         ORDER BY position",
    )
    .bind(id)
    .fetch_all(&db.reader)
    .await?;
    Ok(rows.iter().map(|r| (r.get("relative_path"), r.get("format"), r.get("start_time_ms"), r.get("title"))).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn part(total_s: i64, km: Option<f64>, hr: Option<i64>, gain: Option<f64>) -> PartValues {
        PartValues {
            total_ms: total_s * 1000,
            total_origin: "file".into(),
            device_moving_ms: Some(total_s * 900),
            moving_rule: Some("r".into()),
            distance_m: km.map(|k| k * 1000.0),
            distance_origin: km.map(|_| "file".into()),
            avg_hr: hr,
            hr_origin: hr.map(|_| "file".into()),
            file_gain_m: gain,
            has_position: Some(1),
            outliers: 2,
        }
    }

    #[test]
    fn combine_sums_and_weights_heart_rate_by_time() {
        let c = combine(&[part(3600, Some(30.0), Some(120), Some(300.0)), part(1800, Some(15.0), Some(150), Some(100.0))]);
        assert_eq!(c.total_ms, 5_400_000);
        assert_eq!(c.total_origin, "file");
        assert_eq!((c.device_moving_ms, c.moving_rule.as_deref()), (Some(4_860_000), Some("r")));
        assert_eq!(c.distance_m, Some(45_000.0));
        assert_eq!(c.distance_origin.as_deref(), Some("file"));
        // (120 · 60 + 150 · 30) / 90 = 130
        assert_eq!(c.avg_hr, Some(130));
        assert_eq!(c.hr_origin.as_deref(), Some("file"));
        assert_eq!(c.file_gain_m, Some(400.0));
        assert_eq!(c.outliers, 4);
    }

    #[test]
    fn combine_marks_partial_values_as_derived() {
        let mut b = part(1800, None, None, None);
        b.total_origin = "manual".into();
        b.device_moving_ms = None;
        b.moving_rule = None;
        let c = combine(&[part(3600, Some(30.0), Some(120), Some(300.0)), b]);
        assert_eq!(c.total_origin, "gps_points");
        assert_eq!((c.device_moving_ms, c.moving_rule), (None, None));
        assert_eq!(c.distance_m, Some(30_000.0));
        assert_eq!(c.distance_origin.as_deref(), Some("gps_points"));
        assert_eq!(c.avg_hr, Some(120));
        assert_eq!(c.hr_origin.as_deref(), Some("points"));
        // ein Teil ohne Dateiwert: die Hysterese gilt
        assert_eq!(c.file_gain_m, None);
    }

    fn pts(from: i64, n: i64) -> Vec<Point> {
        (from..from + n).map(|t| Point { t_ms: Some(t * 1000), ..Default::default() }).collect()
    }

    #[test]
    fn seams_join_sections_and_move_cuts() {
        let stored = vec![("a0", pts(0, 5)), ("a1", pts(10, 5)), ("b0", pts(100, 4)), ("b1", pts(200, 3))];
        // Stoppstelle vor Abschnitt 2; Schnitte in a1 und b0
        let cuts = [Cut { section: 1, start: 3, end: 4 }, Cut { section: 2, start: 0, end: 1 }, Cut { section: 3, start: 1, end: 1 }];
        let (joined, moved) = join_at_seams(stored, &cuts, &[2]);
        let lens: Vec<_> = joined.iter().map(|(t, p)| (*t, p.len())).collect();
        assert_eq!(lens, vec![("a0", 5), ("a1", 9), ("b1", 3)]);
        // Schnitt am Ende von a1 und am Anfang von b0 werden ein Schnitt über die Stoppstelle
        assert_eq!(moved, vec![Cut { section: 1, start: 3, end: 6 }, Cut { section: 2, start: 1, end: 1 }]);
        let parts = track_edit::apply(joined, &moved);
        assert_eq!(parts.iter().map(|(_, p)| p.len()).collect::<Vec<_>>(), vec![5, 3, 2, 1, 1]);
    }

    #[test]
    fn without_seams_nothing_changes() {
        let (joined, moved) = join_at_seams(vec![("a", pts(0, 3))], &[Cut { section: 0, start: 0, end: 0 }], &[]);
        assert_eq!(joined.len(), 1);
        assert_eq!(moved.len(), 1);
    }
}
