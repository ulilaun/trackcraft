//! Leistung Stufe 2 (#141): Leistungszonensätze mit FTP, Intensität (IF), Training Stress Score (TSS) und Zeit
//! in Leistungszonen je Aktivität.
//!
//! TSS ist nur eine Kennzahl der Aktivität; Belastung und Form rechnen weiter mit TRIMP (Uli 16.12.2026).
//! Die Werte stehen abgeleitet in `activity_power` (für Liste und Summen). Wie bei der Belastung trägt jede Zeile
//! einen Hash ihrer Eingaben; [`refresh`] rechnet fehlende oder veraltete Zeilen im Hintergrund ([`worker`]) neu.
//! Die Detailansicht rechnet mit denselben Funktionen direkt aus den Messpunkten.

use std::collections::HashMap;
use std::time::Duration;

use chrono::NaiveDate;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::Row;
use tokio::sync::{Mutex, Notify};

use crate::activities::{SPORT_CLASSES, nullable};
use crate::config::Validated;
use crate::db::{Db, bump_revision, new_id};
use crate::domain::track::Point;
use crate::load::Error;
use crate::sensors::{normalized_power, power_runs};

/// Zahl der Leistungszonen (Coggan)
pub const ZONES: usize = 7;
/// Untere Grenzen der Zonen 2 bis 7 in Prozent der FTP (Coggan)
pub const DEFAULT_BOUNDS: [u32; ZONES - 1] = [55, 75, 90, 105, 120, 150];
/// Zulässige FTP in Watt
pub const FTP_RANGE: std::ops::RangeInclusive<u32> = 50..=1000;
/// Erhöhen, wenn sich die Rechnung ändert: alle Zeilen werden dann neu berechnet.
pub const FORMULA_VERSION: u32 = 1;

static WAKE: Notify = Notify::const_new();
static RUNNING: Mutex<()> = Mutex::const_new(());
const POLL: Duration = Duration::from_secs(30);
const BATCH: usize = 50;

pub fn wake() {
    WAKE.notify_one();
}

fn invalid(field: &'static str, code: &'static str, message: &'static str) -> Error {
    Error::Validation { field, code, message }
}

// ---------------------------------------------------------------------------------------------------------
// Leistungszonensätze

#[derive(Debug, Clone, PartialEq)]
pub struct PowerZoneSet {
    pub id: String,
    /// `None` = allgemeiner Satz
    pub sport_class: Option<String>,
    pub valid_from: NaiveDate,
    pub ftp_w: u32,
    /// Untere Grenzen der Zonen 2 bis 7 in Prozent der FTP
    pub bounds: [u32; ZONES - 1],
}

impl PowerZoneSet {
    /// Untere Grenze jeder Zone in Watt; Zone 1 beginnt bei 0.
    pub fn lower_w(&self) -> [u32; ZONES] {
        let mut out = [0; ZONES];
        for (i, b) in self.bounds.iter().enumerate() {
            out[i + 1] = (self.ftp_w as f64 * *b as f64 / 100.0).round() as u32;
        }
        out
    }

    /// Zone (0-basiert) einer Leistung in Watt.
    pub fn zone_of(&self, w: f64) -> usize {
        let lower = self.lower_w();
        (1..ZONES).rev().find(|&i| w >= lower[i] as f64).unwrap_or(0)
    }

    fn fingerprint(&self) -> Value {
        json!([self.id, self.ftp_w, self.bounds])
    }

    pub fn to_json(&self) -> Value {
        let lower = self.lower_w();
        let ranges: Vec<Value> =
            (0..ZONES).map(|i| json!([lower[i], if i + 1 < ZONES { Some(lower[i + 1].saturating_sub(1)) } else { None }])).collect();
        json!({
            "id": self.id,
            "sport_class": self.sport_class,
            "valid_from": self.valid_from.to_string(),
            "ftp_w": self.ftp_w,
            "bounds": self.bounds,
            "zones_w": ranges,
        })
    }
}

fn set_from_row(r: &sqlx::sqlite::SqliteRow) -> anyhow::Result<PowerZoneSet> {
    let bounds: String = r.get("bounds");
    let from: String = r.get("valid_from");
    Ok(PowerZoneSet {
        id: r.get("id"),
        sport_class: r.get("sport_class"),
        valid_from: from.parse()?,
        ftp_w: r.get::<i64, _>("ftp_w") as u32,
        bounds: serde_json::from_str(&bounds)?,
    })
}

/// Alle Sätze, sortiert nach Sportklasse (allgemein zuerst) und Datum.
pub async fn zone_sets(db: &Db) -> anyhow::Result<Vec<PowerZoneSet>> {
    let rows = sqlx::query(
        "SELECT id, sport_class, valid_from, ftp_w, bounds FROM power_zone_sets ORDER BY sport_class IS NOT NULL, sport_class, valid_from",
    )
    .fetch_all(&db.reader)
    .await?;
    rows.iter().map(set_from_row).collect()
}

/// Gültiger Satz wie bei den HF-Zonen: eigener Satz der Sportklasse ab seinem Datum, sonst der allgemeine;
/// vor dem ältesten allgemeinen Satz gilt dieser rückwirkend.
pub fn applicable<'a>(sets: &'a [PowerZoneSet], class: &str, day: NaiveDate) -> Option<&'a PowerZoneSet> {
    let own = sets.iter().rfind(|s| s.sport_class.as_deref() == Some(class) && s.valid_from <= day);
    own.or_else(|| {
        let general: Vec<&PowerZoneSet> = sets.iter().filter(|s| s.sport_class.is_none()).collect();
        general.iter().rev().find(|s| s.valid_from <= day).or(general.first()).copied()
    })
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PowerZoneSetInput {
    #[serde(default, deserialize_with = "nullable")]
    pub sport_class: Option<Option<String>>,
    pub valid_from: Option<String>,
    pub ftp_w: Option<u32>,
    pub bounds: Option<Vec<u32>>,
}

fn check_set(set: &PowerZoneSet) -> Result<(), Error> {
    if let Some(c) = &set.sport_class
        && (!SPORT_CLASSES.contains(&c.as_str()) || c == "unknown")
    {
        return Err(invalid("sport_class", "invalid", "Unknown sport class"));
    }
    if !FTP_RANGE.contains(&set.ftp_w) {
        return Err(invalid("ftp_w", "out_of_range", "FTP must be 50 to 1000 W"));
    }
    if set.bounds.windows(2).any(|w| w[0] >= w[1]) || set.bounds.iter().any(|b| !(20..=300).contains(b)) {
        return Err(invalid("bounds", "invalid", "Zone bounds must rise from 20 to 300 percent"));
    }
    Ok(())
}

fn parse_day(s: &str) -> Result<NaiveDate, Error> {
    NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d").map_err(|_| invalid("valid_from", "invalid", "Date must be YYYY-MM-DD"))
}

fn bounds_of(v: &[u32]) -> Result<[u32; ZONES - 1], Error> {
    v.try_into().map_err(|_| invalid("bounds", "invalid", "Exactly six zone bounds are required"))
}

async fn save_set(db: &Db, set: &PowerZoneSet, insert: bool) -> Result<(), Error> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let taken: Option<String> = sqlx::query_scalar(
        "SELECT id FROM power_zone_sets WHERE coalesce(sport_class, '') = coalesce(?, '') AND valid_from = ? AND id <> ?",
    )
    .bind(&set.sport_class)
    .bind(set.valid_from.to_string())
    .bind(&set.id)
    .fetch_optional(&mut *tx)
    .await?;
    if taken.is_some() {
        return Err(Error::Conflict);
    }
    let sql = if insert {
        "INSERT INTO power_zone_sets (sport_class, valid_from, ftp_w, bounds, updated_at_ms, created_at_ms, id) \
         VALUES (?1, ?2, ?3, ?4, ?5, ?5, ?6)"
    } else {
        "UPDATE power_zone_sets SET sport_class = ?1, valid_from = ?2, ftp_w = ?3, bounds = ?4, updated_at_ms = ?5 WHERE id = ?6"
    };
    sqlx::query(sql)
        .bind(&set.sport_class)
        .bind(set.valid_from.to_string())
        .bind(set.ftp_w as i64)
        .bind(serde_json::to_string(&set.bounds)?)
        .bind(now)
        .bind(&set.id)
        .execute(&mut *tx)
        .await?;
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    wake();
    Ok(())
}

pub async fn create_set(db: &Db, input: &PowerZoneSetInput) -> Result<PowerZoneSet, Error> {
    let valid_from = parse_day(input.valid_from.as_deref().ok_or(invalid("valid_from", "required", "Date is required"))?)?;
    let set = PowerZoneSet {
        id: new_id(),
        sport_class: input.sport_class.clone().flatten(),
        valid_from,
        ftp_w: input.ftp_w.ok_or(invalid("ftp_w", "required", "FTP is required"))?,
        bounds: match &input.bounds {
            Some(b) => bounds_of(b)?,
            None => DEFAULT_BOUNDS,
        },
    };
    check_set(&set)?;
    save_set(db, &set, true).await?;
    Ok(set)
}

pub async fn update_set(db: &Db, id: &str, input: &PowerZoneSetInput) -> Result<PowerZoneSet, Error> {
    let old = zone_sets(db).await?.into_iter().find(|s| s.id == id).ok_or(Error::NotFound)?;
    let mut set = old.clone();
    if let Some(c) = &input.sport_class {
        set.sport_class = c.clone();
    }
    if let Some(d) = &input.valid_from {
        set.valid_from = parse_day(d)?;
    }
    if let Some(v) = input.ftp_w {
        set.ftp_w = v;
    }
    if let Some(b) = &input.bounds {
        set.bounds = bounds_of(b)?;
    }
    check_set(&set)?;
    if set != old {
        save_set(db, &set, false).await?;
    }
    Ok(set)
}

pub async fn delete_set(db: &Db, id: &str) -> Result<(), Error> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let n = sqlx::query("DELETE FROM power_zone_sets WHERE id = ?").bind(id).execute(&mut *tx).await?.rows_affected();
    if n == 0 {
        return Err(Error::NotFound);
    }
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    wake();
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------
// Rechnung

/// Leistungswerte einer Aktivität. Ohne Zonensatz bleiben FTP, IF, TSS und Zonenzeiten leer.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Calc {
    pub avg_power_w: Option<f64>,
    pub normalized_power_w: Option<f64>,
    /// Sekunden mit Leistung (Pausen über eine Minute zählen nicht)
    pub seconds: usize,
    pub zone_set_id: Option<String>,
    pub ftp_w: Option<u32>,
    pub intensity: Option<f64>,
    pub tss: Option<f64>,
    pub zone_seconds: Option<[f64; ZONES]>,
}

/// IF = NP / FTP, TSS = Sekunden × NP × IF / (FTP × 3600) × 100 (Coggan); Zeit in Zonen nach Sekundenwerten.
/// `None`, wenn die Aktivität keine Leistung hat.
pub fn compute(sections: &[Vec<Point>], set: Option<&PowerZoneSet>) -> Option<Calc> {
    let runs: Vec<Vec<f64>> = sections.iter().flat_map(|s| power_runs(s)).collect();
    let seconds: usize = runs.iter().map(Vec::len).sum();
    if seconds == 0 {
        return None;
    }
    let avg = runs.iter().flatten().sum::<f64>() / seconds as f64;
    let np = normalized_power(&runs);
    let mut c = Calc { avg_power_w: Some(avg), normalized_power_w: np, seconds, ..Default::default() };
    if let Some(set) = set {
        let ftp = set.ftp_w as f64;
        let mut zones = [0.0; ZONES];
        for w in runs.iter().flatten() {
            zones[set.zone_of(*w)] += 1.0;
        }
        c.zone_set_id = Some(set.id.clone());
        c.ftp_w = Some(set.ftp_w);
        c.intensity = np.map(|np| np / ftp);
        c.tss = np.map(|np| seconds as f64 * np * (np / ftp) / (ftp * 3600.0) * 100.0);
        c.zone_seconds = Some(zones);
    }
    Some(c)
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

/// Teil `power` der Detailansicht: IF, TSS, Zeit in Zonen und der verwendete Satz.
pub fn calc_json(c: &Calc, set: Option<&PowerZoneSet>) -> Value {
    json!({
        "ftp_w": c.ftp_w,
        "intensity": c.intensity.map(round2),
        "tss": c.tss.map(f64::round),
        "zone_seconds": c.zone_seconds.map(|z| z.map(|v| v.round() as i64)),
        "zone_set": set.map(PowerZoneSet::to_json),
    })
}

/// Leistungswerte einer Aktivität für die Detailansicht, direkt aus den Messpunkten; `null` ohne Leistung.
pub async fn activity_power(cfg: &Validated, db: &Db, id: &str, sections: &[Vec<Point>]) -> anyhow::Result<Value> {
    let Some(r) = sqlx::query("SELECT sport_class, start_time_ms FROM activities WHERE id = ?").bind(id).fetch_optional(&db.reader).await?
    else {
        return Ok(Value::Null);
    };
    let sets = zone_sets(db).await?;
    let set = applicable(&sets, &r.get::<String, _>("sport_class"), local_day(cfg, r.get("start_time_ms")));
    Ok(compute(sections, set).map_or(Value::Null, |c| calc_json(&c, set)))
}

fn local_day(cfg: &Validated, start_ms: i64) -> NaiveDate {
    chrono::DateTime::from_timestamp_millis(start_ms).unwrap_or_default().with_timezone(&cfg.timezone).date_naive()
}

fn hash(v: &Value) -> String {
    Sha256::digest(v.to_string().as_bytes()).iter().take(16).map(|b| format!("{b:02x}")).collect()
}

struct Todo<'a> {
    id: String,
    set: Option<&'a PowerZoneSet>,
    hash: String,
}

async fn todo<'a>(cfg: &Validated, db: &Db, sets: &'a [PowerZoneSet]) -> anyhow::Result<Vec<Todo<'a>>> {
    let stored: HashMap<String, String> = sqlx::query("SELECT activity_id, inputs_hash FROM activity_power")
        .fetch_all(&db.reader)
        .await?
        .iter()
        .map(|r| (r.get("activity_id"), r.get("inputs_hash")))
        .collect();
    let rows = sqlx::query("SELECT id, sport_class, start_time_ms, revision FROM activities ORDER BY id").fetch_all(&db.reader).await?;
    let mut out = Vec::new();
    for r in &rows {
        let id: String = r.get("id");
        let set = applicable(sets, &r.get::<String, _>("sport_class"), local_day(cfg, r.get("start_time_ms")));
        let h = hash(&json!([FORMULA_VERSION, r.get::<i64, _>("revision"), set.map(PowerZoneSet::fingerprint)]));
        if stored.get(&id) != Some(&h) {
            out.push(Todo { id, set, hash: h });
        }
    }
    Ok(out)
}

/// Rechnet fehlende oder veraltete Leistungswerte; liefert die Zahl der berechneten Aktivitäten.
/// Aktivitäten ohne Leistung bekommen eine leere Zeile, damit sie nicht wieder gelesen werden.
pub async fn refresh(cfg: &Validated, db: &Db) -> anyhow::Result<usize> {
    let _guard = RUNNING.lock().await;
    let sets = zone_sets(db).await?;
    let list = todo(cfg, db, &sets).await?;
    let now = chrono::Utc::now().timestamp_millis();
    for chunk in list.chunks(BATCH) {
        let mut computed = Vec::with_capacity(chunk.len());
        {
            let mut conn = db.reader.acquire().await?;
            for t in chunk {
                let sections = crate::calculation::sections(&mut conn, &t.id).await?;
                computed.push((t, compute(&sections, t.set).unwrap_or_default()));
            }
        }
        let mut tx = db.writer.begin().await?;
        for (t, c) in computed {
            sqlx::query(
                "INSERT OR REPLACE INTO activity_power (activity_id, inputs_hash, avg_power_w, normalized_power_w, power_seconds, \
                 zone_set_id, ftp_w, intensity, tss, zone_seconds, computed_at_ms) \
                 SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM activities WHERE id = ?)",
            )
            .bind(&t.id)
            .bind(&t.hash)
            .bind(c.avg_power_w)
            .bind(c.normalized_power_w)
            .bind(c.seconds as i64)
            .bind(&c.zone_set_id)
            .bind(c.ftp_w.map(|v| v as i64))
            .bind(c.intensity)
            .bind(c.tss)
            .bind(c.zone_seconds.map(|z| serde_json::to_string(&z.map(|v| v.round() as i64)).expect("JSON")))
            .bind(now)
            .bind(&t.id)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
    }
    if !list.is_empty() {
        tracing::info!(total = list.len(), "Leistungswerte berechnet");
    }
    Ok(list.len())
}

/// Läuft bis zum Abbruch: beim Start, nach Änderungen und alle [`POLL`] Sekunden.
pub async fn worker(cfg: std::sync::Arc<Validated>, db: Db) {
    loop {
        if let Err(e) = refresh(&cfg, &db).await {
            tracing::error!(error = format!("{e:#}"), "Leistungswerte nicht berechenbar");
        }
        let _ = tokio::time::timeout(POLL, WAKE.notified()).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn set(ftp: u32) -> PowerZoneSet {
        PowerZoneSet {
            id: "z".into(),
            sport_class: Some("cycling".into()),
            valid_from: NaiveDate::from_ymd_opt(2026, 1, 1).unwrap(),
            ftp_w: ftp,
            bounds: DEFAULT_BOUNDS,
        }
    }

    fn ride(watts: &[(u16, i64)]) -> Vec<Point> {
        let mut t = 0;
        let mut out = Vec::new();
        for &(w, secs) in watts {
            for _ in 0..secs {
                out.push(Point { t_ms: Some(t * 1000), power: Some(w), ..Default::default() });
                t += 1;
            }
        }
        out.push(Point { t_ms: Some(t * 1000), power: Some(0), ..Default::default() });
        out
    }

    #[test]
    fn one_hour_at_ftp_is_100_tss() {
        let c = compute(&[ride(&[(250, 3600)])], Some(&set(250))).unwrap();
        assert_eq!(c.normalized_power_w, Some(250.0));
        assert!((c.intensity.unwrap() - 1.0).abs() < 1e-9);
        assert!((c.tss.unwrap() - 100.0).abs() < 1e-6);
        let z = c.zone_seconds.unwrap();
        assert_eq!(z[3], 3600.0, "100 % FTP liegt in Zone 4 (90–105 %)");
    }

    #[test]
    fn zones_follow_coggan_bounds() {
        let s = set(200);
        assert_eq!(s.lower_w(), [0, 110, 150, 180, 210, 240, 300]);
        assert_eq!(s.zone_of(0.0), 0);
        assert_eq!(s.zone_of(109.9), 0);
        assert_eq!(s.zone_of(110.0), 1);
        assert_eq!(s.zone_of(299.0), 5);
        assert_eq!(s.zone_of(1200.0), 6);
    }

    #[test]
    fn without_set_only_averages() {
        let c = compute(&[ride(&[(100, 600), (300, 600)])], None).unwrap();
        assert_eq!(c.avg_power_w, Some(200.0));
        assert!(c.tss.is_none() && c.zone_seconds.is_none() && c.ftp_w.is_none());
        assert!(compute(&[vec![Point { t_ms: Some(0), ..Default::default() }]], None).is_none());
    }

    #[test]
    fn applicable_prefers_own_class_from_its_date() {
        let general = PowerZoneSet { id: "g".into(), sport_class: None, ..set(200) };
        let own = PowerZoneSet { id: "c".into(), valid_from: NaiveDate::from_ymd_opt(2026, 6, 1).unwrap(), ..set(260) };
        let sets = vec![general, own];
        let d = |m| NaiveDate::from_ymd_opt(2026, m, 1).unwrap();
        assert_eq!(applicable(&sets, "cycling", d(3)).unwrap().id, "g");
        assert_eq!(applicable(&sets, "cycling", d(7)).unwrap().id, "c");
        assert_eq!(applicable(&sets, "running", d(7)).unwrap().id, "g");
    }
}
