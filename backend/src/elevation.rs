//! Höhe korrigieren (#105, Uli 02.12.2026): Vorschau, Übernehmen und „Original wiederherstellen“ für eine Aktivität,
//! dazu die Einstellung, ob Kacheln des Höhenmodells geladen werden dürfen. HTTP-unabhängig; Endpunkte in
//! `api::elevation`, Modell und Rechnung in [`crate::dem`].
//!
//! Die Korrektur läuft nur auf Anforderung. Grundlage sind immer die gespeicherten Messpunkte (`track_sections.data`),
//! nie eine frühere Korrektur; das Ergebnis steht in `corrected_data` und wird überall statt der Aufzeichnung gelesen.

use std::collections::BTreeSet;

use anyhow::Context;
use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::Row;

use crate::calculation;
use crate::config::Validated;
use crate::db::{Db, bump_revision};
use crate::dem::{self, Method};
use crate::domain::track::{self, Point};
use crate::import::process::hysteresis;
use crate::import_job::timestamp;
use crate::track_edit::{Cut, apply_plain};

/// Unter diesem Anteil an Punkten mit Modellhöhe wird nicht korrigiert (z. B. Strecke über Meer oder Kachel fehlt).
pub const MIN_COVERAGE: f64 = 0.9;

#[derive(Debug, thiserror::Error)]
pub enum CorrectionError {
    #[error("Aktivität nicht gefunden")]
    NotFound,
    #[error("Aktivität hat keine GPS-Position")]
    NoPosition,
    #[error("Kacheln fehlen und dürfen nicht geladen werden")]
    TilesMissing(Vec<String>),
    #[error("Kacheln nicht ladbar: {0}")]
    Download(String),
    #[error("Höhenmodell deckt die Strecke nicht ab")]
    NotCovered(f64),
    #[error("Methode passt nicht zur Aktivität")]
    MethodNotApplicable,
    #[error(transparent)]
    Internal(#[from] anyhow::Error),
}

impl From<sqlx::Error> for CorrectionError {
    fn from(e: sqlx::Error) -> Self {
        Self::Internal(e.into())
    }
}

pub async fn settings(db: &Db) -> anyhow::Result<Value> {
    let on: i64 = sqlx::query_scalar("SELECT download_enabled FROM elevation_settings WHERE id = 1").fetch_one(&db.reader).await?;
    Ok(json!({ "download_enabled": on == 1 }))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SettingsInput {
    pub download_enabled: bool,
}

pub async fn update_settings(db: &Db, input: &SettingsInput) -> anyhow::Result<Value> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    sqlx::query("UPDATE elevation_settings SET download_enabled = ?, updated_at_ms = ? WHERE id = 1")
        .bind(input.download_enabled as i64)
        .bind(now)
        .execute(&mut *tx)
        .await?;
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    settings(db).await
}

/// Gespeicherte Messpunkte (ohne Korrektur) samt Abschnitts-ID.
async fn recorded(db: &Db, id: &str) -> Result<(Vec<String>, Vec<Vec<Point>>), CorrectionError> {
    let exists: Option<i64> = sqlx::query_scalar("SELECT 1 FROM activities WHERE id = ?").bind(id).fetch_optional(&db.reader).await?;
    if exists.is_none() {
        return Err(CorrectionError::NotFound);
    }
    let rows = sqlx::query("SELECT id, point_count, data FROM track_sections WHERE activity_id = ? ORDER BY section_index")
        .bind(id)
        .fetch_all(&db.reader)
        .await?;
    let mut ids = Vec::with_capacity(rows.len());
    let mut secs = Vec::with_capacity(rows.len());
    for r in rows {
        ids.push(r.get("id"));
        let n: i64 = r.get("point_count");
        secs.push(track::decode(&r.get::<Vec<u8>, _>("data"), Some(n as usize)).with_context(|| format!("Messpunkte von {id} unlesbar"))?);
    }
    Ok((ids, secs))
}

/// Geglättete Modellhöhe je Punkt; lädt fehlende Kacheln, wenn erlaubt.
async fn model(cfg: &Validated, db: &Db, secs: &[Vec<Point>]) -> Result<(Vec<Vec<Option<f64>>>, f64), CorrectionError> {
    let keys: BTreeSet<_> = dem::tiles_for(secs);
    if keys.is_empty() {
        return Err(CorrectionError::NoPosition);
    }
    let dir = cfg.dem_dir();
    let missing = dem::absent(&dir, &keys);
    if !missing.is_empty() {
        let on: i64 = sqlx::query_scalar("SELECT download_enabled FROM elevation_settings WHERE id = 1").fetch_one(&db.reader).await?;
        if on == 0 {
            return Err(CorrectionError::TilesMissing(missing.iter().map(|k| format!("{}.tif", k.name())).collect()));
        }
        dem::download(&cfg.raw.elevation_model.url, &dir, &missing).await.map_err(|e| {
            tracing::warn!(error = format!("{e:#}"), "Höhenmodell nicht ladbar");
            CorrectionError::Download(format!("{e:#}"))
        })?;
    }
    let owned = secs.to_vec();
    let raw = tokio::task::spawn_blocking(move || dem::sample(&dir, &owned)).await.context("Höhenmodell-Abfrage abgebrochen")??;
    let cover = dem::coverage(secs, &raw);
    if cover < MIN_COVERAGE {
        return Err(CorrectionError::NotCovered(cover));
    }
    Ok((dem::smooth(secs, &raw, cfg.raw.elevation_model.smoothing_m), cover))
}

fn gain(secs: &[Vec<Point>], cfg: &Validated) -> Option<f64> {
    hysteresis(secs, cfg.raw.processing.elevation.hysteresis_m).map(|e| (e.gain_m * 10.0).round() / 10.0)
}

/// Aufstieg aus der Datei (Gerätewert), falls vorhanden.
async fn file_gain(db: &Db, id: &str) -> anyhow::Result<Option<f64>> {
    Ok(sqlx::query_scalar("SELECT elevation_gain_file_m FROM activities WHERE id = ?").bind(id).fetch_one(&db.reader).await?)
}

/// Schnitte der Aktivität (#106): der Aufstieg zählt nur über die verbliebenen Punkte.
async fn cuts(db: &Db, id: &str) -> anyhow::Result<Vec<Cut>> {
    let mut conn = db.reader.acquire().await?;
    crate::track_edit::cuts(&mut conn, id).await
}

/// Vorschau: was jede passende Methode ergäbe, ohne etwas zu speichern.
pub async fn preview(cfg: &Validated, db: &Db, id: &str) -> Result<Value, CorrectionError> {
    let (_, secs) = recorded(db, id).await?;
    let (m, cover) = model(cfg, db, &secs).await?;
    let cuts = cuts(db, id).await?;
    // Nach einem Schnitt gilt der Gerätewert nicht mehr für die Aktivität
    let device = if cuts.is_empty() { file_gain(db, id).await? } else { None };
    let gain = |s: &[Vec<Point>], cfg: &Validated| gain(&apply_plain(s.to_vec(), &cuts), cfg);
    let has_ele = secs.iter().flatten().any(|p| p.ele_dm.is_some());
    let mut options = vec![];
    if let Some((d, _)) = dem::apply(&secs, &m, Method::Dem) {
        options.push(json!({ "method": "dem", "elevation_gain_m": gain(&d, cfg), "offset_m": null }));
    }
    if has_ele && let Some((o, off)) = dem::apply(&secs, &m, Method::Offset) {
        // Der Versatz ändert den Verlauf nicht: der Aufstieg bleibt der bisherige (Datei, sonst Hysterese).
        options.push(json!({ "method": "offset", "elevation_gain_m": device.or(gain(&o, cfg)), "offset_m": off }));
    }
    Ok(json!({
        "recorded_elevation": has_ele,
        "recorded_gain_m": device.or(gain(&secs, cfg)),
        "device_gain_m": device,
        "coverage": (cover * 1000.0).round() / 1000.0,
        "model": dem::MODEL,
        "smoothing_m": cfg.raw.elevation_model.smoothing_m,
        "options": options,
    }))
}

/// Korrektur berechnen und speichern; ersetzt eine frühere Korrektur.
pub async fn apply(cfg: &Validated, db: &Db, id: &str, method: Method) -> Result<(), CorrectionError> {
    let (ids, secs) = recorded(db, id).await?;
    let (m, _) = model(cfg, db, &secs).await?;
    if method == Method::Offset && !secs.iter().flatten().any(|p| p.ele_dm.is_some()) {
        return Err(CorrectionError::MethodNotApplicable);
    }
    let (corrected, offset) = dem::apply(&secs, &m, method).ok_or(CorrectionError::MethodNotApplicable)?;
    let blobs: Vec<Vec<u8>> =
        corrected.iter().map(|s| track::encode(s)).collect::<Result<_, _>>().context("Korrigierte Punkte nicht kodierbar")?;
    let hyst = hysteresis(&apply_plain(corrected, &cuts(db, id).await?), cfg.raw.processing.elevation.hysteresis_m).map(|e| e.gain_m);

    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    for (sid, blob) in ids.iter().zip(&blobs) {
        sqlx::query("UPDATE track_sections SET corrected_data = ? WHERE id = ?").bind(blob).bind(sid).execute(&mut *tx).await?;
    }
    sqlx::query(
        "INSERT INTO elevation_corrections (activity_id, method, model, smoothing_m, offset_m, created_at_ms) VALUES (?, ?, ?, ?, ?, ?) \
         ON CONFLICT (activity_id) DO UPDATE SET method = excluded.method, model = excluded.model, smoothing_m = excluded.smoothing_m, \
         offset_m = excluded.offset_m, created_at_ms = excluded.created_at_ms",
    )
    .bind(id)
    .bind(method.as_str())
    .bind(dem::MODEL)
    .bind(cfg.raw.elevation_model.smoothing_m)
    .bind(offset)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    calculation::record_activity(&mut tx, id, hyst).await?;
    sqlx::query("UPDATE activities SET revision = revision + 1, updated_at_ms = ? WHERE id = ?")
        .bind(now)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    tracing::info!(activity = id, method = method.as_str(), "Höhe korrigiert");
    Ok(())
}

/// „Original wiederherstellen“: Korrektur verwerfen. `false`, wenn keine bestand.
pub async fn remove(cfg: &Validated, db: &Db, id: &str) -> Result<bool, CorrectionError> {
    let (_, secs) = recorded(db, id).await?;
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let gone = sqlx::query("DELETE FROM elevation_corrections WHERE activity_id = ?").bind(id).execute(&mut *tx).await?.rows_affected();
    if gone == 0 {
        return Ok(false);
    }
    sqlx::query("UPDATE track_sections SET corrected_data = NULL WHERE activity_id = ?").bind(id).execute(&mut *tx).await?;
    let kept = apply_plain(secs, &cuts(db, id).await?);
    calculation::record_activity(&mut tx, id, hysteresis(&kept, cfg.raw.processing.elevation.hysteresis_m).map(|e| e.gain_m)).await?;
    sqlx::query("UPDATE activities SET revision = revision + 1, updated_at_ms = ? WHERE id = ?")
        .bind(now)
        .bind(id)
        .execute(&mut *tx)
        .await?;
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    tracing::info!(activity = id, "Höhenkorrektur zurückgenommen");
    Ok(true)
}

/// `Activity.elevation_correction` aus den Spalten von [`crate::activities::BASE`].
pub fn correction_json(method: Option<String>, model: Option<String>, offset_m: Option<f64>, at_ms: Option<i64>) -> Value {
    match method {
        None => Value::Null,
        Some(m) => json!({ "method": m, "model": model, "offset_m": offset_m, "created_at": at_ms.map(timestamp) }),
    }
}
