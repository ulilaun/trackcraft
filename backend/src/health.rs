//! Gesundheit (Issue #9), erste Fassung: Gewicht und Körperzusammensetzung, selbst eingetragen oder von Garmin.
//! Massen in Gramm, Anteile in Prozent. TrackCraft gewinnt: in TrackCraft geänderte Garmin-Messungen überschreibt
//! der Abruf nicht mehr, gelöschte bringt er nicht wieder (Uli 03.12.2026).

use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::Row;

use crate::activities::nullable;
use crate::db::{Db, bump_revision, new_id};
use crate::import_job::timestamp;

pub const NOTE_MAX: usize = 500;

#[derive(Debug)]
pub enum Error {
    NotFound,
    Validation { field: &'static str, code: &'static str, message: &'static str },
    Internal(anyhow::Error),
}

impl<E: Into<anyhow::Error>> From<E> for Error {
    fn from(e: E) -> Self {
        Error::Internal(e.into())
    }
}

fn invalid(field: &'static str, code: &'static str, message: &'static str) -> Error {
    Error::Validation { field, code, message }
}

const COLUMNS: &str = "SELECT id, measured_at_ms, weight_g, body_fat_pct, body_water_pct, muscle_mass_g, bone_mass_g, bmi, note, \
     source, garmin_source_type, edited FROM body_measurements";

/// BMI aus Gewicht und Körpergröße, eine Nachkommastelle.
pub fn bmi(weight_g: i64, height_cm: i64) -> f64 {
    let m = height_cm as f64 / 100.0;
    ((weight_g as f64 / 1000.0) / (m * m) * 10.0).round() / 10.0
}

async fn height_cm(db: &Db) -> anyhow::Result<Option<i64>> {
    Ok(sqlx::query_scalar("SELECT height_cm FROM users LIMIT 1").fetch_optional(&db.reader).await?.flatten())
}

/// Messung als JSON. Bei eigenen Messungen rechnet TrackCraft den BMI mit der Körpergröße aus dem Profil.
fn to_json(r: &sqlx::sqlite::SqliteRow, height: Option<i64>) -> Value {
    let weight_g: i64 = r.get("weight_g");
    let source: String = r.get("source");
    let stored: Option<f64> = r.get("bmi");
    let (bmi_value, bmi_source) = match (source.as_str(), stored, height) {
        ("garmin", Some(b), _) => (Some(b), Some("garmin")),
        (_, _, Some(h)) => (Some(bmi(weight_g, h)), Some("computed")),
        _ => (None, None),
    };
    json!({
        "id": r.get::<String, _>("id"),
        "measured_at": timestamp(r.get("measured_at_ms")),
        "weight_g": weight_g,
        "body_fat_pct": r.get::<Option<f64>, _>("body_fat_pct"),
        "body_water_pct": r.get::<Option<f64>, _>("body_water_pct"),
        "muscle_mass_g": r.get::<Option<i64>, _>("muscle_mass_g"),
        "bone_mass_g": r.get::<Option<i64>, _>("bone_mass_g"),
        "bmi": bmi_value,
        "bmi_source": bmi_source,
        "note": r.get::<Option<String>, _>("note"),
        "source": source,
        "garmin_source_type": r.get::<Option<String>, _>("garmin_source_type"),
        "edited": r.get::<i64, _>("edited") == 1,
    })
}

/// Messungen im Zeitraum (Millisekunden, je einschließlich), älteste zuerst.
pub async fn list(db: &Db, from_ms: Option<i64>, to_ms: Option<i64>) -> anyhow::Result<Vec<Value>> {
    let height = height_cm(db).await?;
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!(
        "{COLUMNS} WHERE measured_at_ms >= ? AND measured_at_ms <= ? ORDER BY measured_at_ms, id"
    )))
    .bind(from_ms.unwrap_or(i64::MIN))
    .bind(to_ms.unwrap_or(i64::MAX))
    .fetch_all(&db.reader)
    .await?;
    Ok(rows.iter().map(|r| to_json(r, height)).collect())
}

pub async fn get(db: &Db, id: &str) -> Result<Value, Error> {
    let height = height_cm(db).await?;
    let row = sqlx::query(sqlx::AssertSqlSafe(format!("{COLUMNS} WHERE id = ?"))).bind(id).fetch_optional(&db.reader).await?;
    row.map(|r| to_json(&r, height)).ok_or(Error::NotFound)
}

/// Neue oder geänderte Messung; fehlende Felder bleiben, `null` leert ein freiwilliges Feld.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    #[serde(default)]
    pub measured_at: Option<String>,
    #[serde(default)]
    pub weight_g: Option<i64>,
    #[serde(default, deserialize_with = "nullable")]
    pub body_fat_pct: Option<Option<f64>>,
    #[serde(default, deserialize_with = "nullable")]
    pub body_water_pct: Option<Option<f64>>,
    #[serde(default, deserialize_with = "nullable")]
    pub muscle_mass_g: Option<Option<i64>>,
    #[serde(default, deserialize_with = "nullable")]
    pub bone_mass_g: Option<Option<i64>>,
    #[serde(default, deserialize_with = "nullable")]
    pub note: Option<Option<String>>,
}

fn check_time(v: &str) -> Result<i64, Error> {
    chrono::DateTime::parse_from_rfc3339(v)
        .map(|d| d.timestamp_millis())
        .map_err(|_| invalid("measured_at", "invalid", "Expected an RFC 3339 timestamp"))
}

fn check_weight(v: i64) -> Result<i64, Error> {
    if !(1000..=500_000).contains(&v) {
        return Err(invalid("weight_g", "out_of_range", "Weight between 1 and 500 kg"));
    }
    Ok(v)
}

fn check_pct(field: &'static str, v: Option<f64>) -> Result<Option<f64>, Error> {
    match v {
        Some(p) if !(0.0..=100.0).contains(&p) || !p.is_finite() => Err(invalid(field, "out_of_range", "Percent between 0 and 100")),
        _ => Ok(v.map(|p| (p * 10.0).round() / 10.0)),
    }
}

fn check_mass(field: &'static str, v: Option<i64>) -> Result<Option<i64>, Error> {
    match v {
        Some(g) if !(0..=500_000).contains(&g) => Err(invalid(field, "out_of_range", "Mass between 0 and 500 kg")),
        _ => Ok(v),
    }
}

fn check_note(v: Option<String>) -> Result<Option<String>, Error> {
    let Some(v) = v.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if v.chars().count() > NOTE_MAX {
        return Err(invalid("note", "too_long", "Note is too long"));
    }
    Ok(Some(v))
}

/// Messung eintragen (Herkunft TrackCraft). Zeitpunkt und Gewicht sind Pflicht.
pub async fn create(db: &Db, input: &Input) -> Result<Value, Error> {
    let at = check_time(input.measured_at.as_deref().ok_or_else(|| invalid("measured_at", "required", "Time is required"))?)?;
    let weight = check_weight(input.weight_g.ok_or_else(|| invalid("weight_g", "required", "Weight is required"))?)?;
    let fat = check_pct("body_fat_pct", input.body_fat_pct.flatten())?;
    let water = check_pct("body_water_pct", input.body_water_pct.flatten())?;
    let muscle = check_mass("muscle_mass_g", input.muscle_mass_g.flatten())?;
    let bone = check_mass("bone_mass_g", input.bone_mass_g.flatten())?;
    let note = check_note(input.note.clone().flatten())?;
    let id = new_id();
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    sqlx::query(
        "INSERT INTO body_measurements (id, measured_at_ms, weight_g, body_fat_pct, body_water_pct, muscle_mass_g, bone_mass_g, \
         note, source, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)",
    )
    .bind(&id)
    .bind(at)
    .bind(weight)
    .bind(fat)
    .bind(water)
    .bind(muscle)
    .bind(bone)
    .bind(&note)
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    get(db, &id).await
}

/// Messung ändern; eine Garmin-Messung gilt danach als geändert und bleibt beim Abruf, wie sie ist.
pub async fn update(db: &Db, id: &str, input: &Input) -> Result<Value, Error> {
    let at = input.measured_at.as_deref().map(check_time).transpose()?;
    let weight = input.weight_g.map(check_weight).transpose()?;
    let fat = input.body_fat_pct.map(|v| check_pct("body_fat_pct", v)).transpose()?;
    let water = input.body_water_pct.map(|v| check_pct("body_water_pct", v)).transpose()?;
    let muscle = input.muscle_mass_g.map(|v| check_mass("muscle_mass_g", v)).transpose()?;
    let bone = input.bone_mass_g.map(|v| check_mass("bone_mass_g", v)).transpose()?;
    let note = input.note.clone().map(check_note).transpose()?;
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let exists: Option<String> =
        sqlx::query_scalar("SELECT source FROM body_measurements WHERE id = ?").bind(id).fetch_optional(&mut *tx).await?;
    if exists.is_none() {
        return Err(Error::NotFound);
    }
    // Spalte = ?n setzt nur, wenn das Feld mitkam (Merker ?m = 1)
    sqlx::query(
        "UPDATE body_measurements SET \
         measured_at_ms = COALESCE(?1, measured_at_ms), weight_g = COALESCE(?2, weight_g), \
         body_fat_pct = CASE WHEN ?3 THEN ?4 ELSE body_fat_pct END, \
         body_water_pct = CASE WHEN ?5 THEN ?6 ELSE body_water_pct END, \
         muscle_mass_g = CASE WHEN ?7 THEN ?8 ELSE muscle_mass_g END, \
         bone_mass_g = CASE WHEN ?9 THEN ?10 ELSE bone_mass_g END, \
         note = CASE WHEN ?11 THEN ?12 ELSE note END, \
         edited = CASE WHEN source = 'garmin' THEN 1 ELSE edited END, updated_at_ms = ?13 WHERE id = ?14",
    )
    .bind(at)
    .bind(weight)
    .bind(fat.is_some())
    .bind(fat.flatten())
    .bind(water.is_some())
    .bind(water.flatten())
    .bind(muscle.is_some())
    .bind(muscle.flatten())
    .bind(bone.is_some())
    .bind(bone.flatten())
    .bind(note.is_some())
    .bind(note.flatten())
    .bind(now)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    get(db, id).await
}

/// Messung löschen; eine Garmin-Messung bleibt als gelöscht gemerkt.
pub async fn delete(db: &Db, id: &str) -> Result<(), Error> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let key: Option<Option<String>> =
        sqlx::query_scalar("SELECT garmin_key FROM body_measurements WHERE id = ?").bind(id).fetch_optional(&mut *tx).await?;
    let Some(key) = key else {
        return Err(Error::NotFound);
    };
    if let Some(k) = key {
        sqlx::query("INSERT OR REPLACE INTO garmin_deleted_measurements (garmin_key, deleted_at_ms) VALUES (?, ?)")
            .bind(k)
            .bind(now)
            .execute(&mut *tx)
            .await?;
    }
    sqlx::query("DELETE FROM body_measurements WHERE id = ?").bind(id).execute(&mut *tx).await?;
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    Ok(())
}

/// Eine Messung aus dem Garmin-Abruf.
#[derive(Debug, Clone, PartialEq)]
pub struct GarminSample {
    pub key: String,
    pub measured_at_ms: i64,
    pub weight_g: i64,
    pub body_fat_pct: Option<f64>,
    pub body_water_pct: Option<f64>,
    pub muscle_mass_g: Option<i64>,
    pub bone_mass_g: Option<i64>,
    pub bmi: Option<f64>,
    pub source_type: Option<String>,
}

/// Ergebnis eines Abrufs: neu angelegt, aktualisiert (Garmin hat Werte geändert), unverändert/übersprungen.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Applied {
    pub new: u64,
    pub updated: u64,
}

/// Übernimmt Garmin-Messungen: neue anlegen, unveränderte in TrackCraft nachziehen; in TrackCraft geänderte und
/// gelöschte bleiben, wie sie sind. Werte außerhalb der Grenzen werden übergangen.
pub async fn apply_garmin(db: &Db, samples: &[GarminSample], now: i64) -> anyhow::Result<Applied> {
    let mut out = Applied::default();
    let mut tx = db.writer.begin().await?;
    for s in samples {
        if !(1000..=500_000).contains(&s.weight_g) {
            continue;
        }
        let pct = |v: Option<f64>| v.filter(|p| (0.0..=100.0).contains(p));
        let mass = |v: Option<i64>| v.filter(|g| (0..=500_000).contains(g));
        let deleted: Option<i64> = sqlx::query_scalar("SELECT 1 FROM garmin_deleted_measurements WHERE garmin_key = ?")
            .bind(&s.key)
            .fetch_optional(&mut *tx)
            .await?;
        if deleted.is_some() {
            continue;
        }
        let existing = sqlx::query(
            "SELECT id, edited, measured_at_ms, weight_g, body_fat_pct, body_water_pct, muscle_mass_g, bone_mass_g, bmi, \
             garmin_source_type FROM body_measurements WHERE garmin_key = ?",
        )
        .bind(&s.key)
        .fetch_optional(&mut *tx)
        .await?;
        let values =
            (s.measured_at_ms, s.weight_g, pct(s.body_fat_pct), pct(s.body_water_pct), mass(s.muscle_mass_g), mass(s.bone_mass_g), s.bmi);
        match existing {
            None => {
                sqlx::query(
                    "INSERT INTO body_measurements (id, measured_at_ms, weight_g, body_fat_pct, body_water_pct, muscle_mass_g, \
                     bone_mass_g, bmi, source, garmin_key, garmin_source_type, created_at_ms, updated_at_ms) \
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'garmin', ?, ?, ?, ?)",
                )
                .bind(new_id())
                .bind(values.0)
                .bind(values.1)
                .bind(values.2)
                .bind(values.3)
                .bind(values.4)
                .bind(values.5)
                .bind(values.6)
                .bind(&s.key)
                .bind(&s.source_type)
                .bind(now)
                .bind(now)
                .execute(&mut *tx)
                .await?;
                out.new += 1;
            }
            Some(r) if r.get::<i64, _>("edited") == 0 => {
                let old = (
                    r.get::<i64, _>("measured_at_ms"),
                    r.get::<i64, _>("weight_g"),
                    r.get::<Option<f64>, _>("body_fat_pct"),
                    r.get::<Option<f64>, _>("body_water_pct"),
                    r.get::<Option<i64>, _>("muscle_mass_g"),
                    r.get::<Option<i64>, _>("bone_mass_g"),
                    r.get::<Option<f64>, _>("bmi"),
                );
                if old == values && r.get::<Option<String>, _>("garmin_source_type") == s.source_type {
                    continue;
                }
                sqlx::query(
                    "UPDATE body_measurements SET measured_at_ms = ?, weight_g = ?, body_fat_pct = ?, body_water_pct = ?, \
                     muscle_mass_g = ?, bone_mass_g = ?, bmi = ?, garmin_source_type = ?, updated_at_ms = ? WHERE id = ?",
                )
                .bind(values.0)
                .bind(values.1)
                .bind(values.2)
                .bind(values.3)
                .bind(values.4)
                .bind(values.5)
                .bind(values.6)
                .bind(&s.source_type)
                .bind(now)
                .bind(r.get::<String, _>("id"))
                .execute(&mut *tx)
                .await?;
                out.updated += 1;
            }
            Some(_) => {}
        }
    }
    if out.new + out.updated > 0 {
        bump_revision(&mut tx, now).await?;
    }
    tx.commit().await?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bmi_one_decimal() {
        assert_eq!(bmi(80_000, 182), 24.2);
        assert_eq!(bmi(70_000, 175), 22.9);
    }

    #[test]
    fn checks() {
        assert!(check_weight(999).is_err());
        assert!(check_weight(80_000).is_ok());
        assert_eq!(check_pct("x", Some(17.84)).unwrap(), Some(17.8));
        assert!(check_pct("x", Some(101.0)).is_err());
        assert!(check_mass("x", Some(-1)).is_err());
        assert_eq!(check_note(Some("  ".into())).unwrap(), None);
        assert!(check_time("2026-12-12T07:05:00+01:00").is_ok());
        assert!(check_time("12.12.2026").is_err());
    }
}
