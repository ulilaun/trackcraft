//! Import-Endpunkte (RFC-0003 Abschnitt 8): Upload, Vorgänge lesen, bestätigen und abbrechen.

use std::collections::HashMap;
use std::time::Duration;

use axum::Json;
use axum::body::Bytes;
use axum::extract::multipart::{Multipart, MultipartRejection};
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use super::AppState;
use super::error::ApiError;
use crate::db::new_id;
use crate::import::gpx::normalize_type;
use crate::import::{GunzipError, ImportError};
use crate::import_job::{self, CancelError, ConfirmError, CreateError, ImportDecision, Overrides, STRAVA_PREFIX};

/// Spielraum für Multipart-Rahmen, Kopfzeilen und Textteile über der Dateigröße.
const MULTIPART_OVERHEAD: u64 = 256 * 1024;

/// Höchstlängen der Textfelder neben der Datei (Zeichen).
const TITLE_MAX_CHARS: usize = 255;
const DESCRIPTION_MAX_CHARS: usize = 10_000;
/// Obergrenze je Textfeld beim Lesen (Byte), weit über den Zeichengrenzen.
const TEXT_FIELD_MAX_BYTES: usize = 64 * 1024;

struct Received {
    filename: String,
    size: u64,
    sha256: String,
    overrides: Overrides,
}

fn bad_multipart() -> ApiError {
    ApiError::validation("file", "invalid_multipart", "Expected multipart/form-data with one part 'file'")
}

async fn read_text(field: &mut axum::extract::multipart::Field<'_>, name: &str) -> Result<String, ApiError> {
    let mut buf = Vec::new();
    while let Some(chunk) = field.chunk().await.map_err(|_| bad_multipart())? {
        buf.extend_from_slice(&chunk);
        if buf.len() > TEXT_FIELD_MAX_BYTES {
            return Err(ApiError::validation(name, "too_long", "Field is too long"));
        }
    }
    String::from_utf8(buf).map_err(|_| ApiError::validation(name, "invalid_value", "Field must be UTF-8 text"))
}

/// `strava:<Typ>` mit dem Typ aus `activities.csv`, normalisiert wie GPX-Typen: `strava:Nordic Ski` wird
/// `strava:nordic_ski`. Andere Quellen sind über den Upload nicht erlaubt.
fn check_source_sport(raw: &str) -> Result<String, ApiError> {
    let invalid = || ApiError::validation("source_sport", "invalid_value", "source_sport must be 'strava:' followed by a type");
    let rest = raw.trim().strip_prefix(STRAVA_PREFIX).ok_or_else(invalid)?;
    let key = normalize_type(rest).ok_or_else(invalid)?;
    let out = format!("{STRAVA_PREFIX}{key}");
    if out.chars().count() > 64 {
        return Err(ApiError::validation("source_sport", "too_long", "source_sport must have at most 64 characters"));
    }
    Ok(out)
}

/// Text ohne Steuerzeichen (Zeilenumbrüche nur, wenn `multiline`), außen ohne Leerraum; leer heißt keine Angabe.
fn clean_text(raw: &str, name: &str, max: usize, multiline: bool) -> Result<Option<String>, ApiError> {
    let text = raw.replace("\r\n", "\n");
    let clean: String = text.chars().filter(|c| !c.is_control() || (multiline && *c == '\n')).collect();
    let clean = clean.trim();
    if clean.chars().count() > max {
        return Err(ApiError::validation(name, "too_long", "Field is too long"));
    }
    Ok((!clean.is_empty()).then(|| clean.to_string()))
}

/// Nur der letzte Pfadteil, ohne Steuerzeichen, höchstens 255 Zeichen; dient nur der Anzeige (RFC-0011).
fn display_name(raw: Option<&str>) -> String {
    let base = raw.unwrap_or("").rsplit(['/', '\\']).next().unwrap_or("");
    let clean: String = base.chars().filter(|c| !c.is_control()).take(255).collect();
    let clean = clean.trim();
    if clean.is_empty() { "upload".into() } else { clean.to_string() }
}

/// Liest den Teil `file` und die optionalen Textteile `source_sport`, `title` und `description` (Strava-Export,
/// Issue #98), jeden höchstens einmal und in beliebiger Reihenfolge.
async fn receive(mp: &mut Multipart, target: &std::path::Path, max: u64) -> Result<Received, ApiError> {
    let bad = bad_multipart;
    let mut received: Option<(String, u64, String)> = None;
    let mut overrides = Overrides::default();
    let mut seen: Vec<String> = vec![];
    while let Some(mut field) = mp.next_field().await.map_err(|_| bad())? {
        let name = field.name().unwrap_or("").to_string();
        if seen.contains(&name) {
            return Err(bad());
        }
        seen.push(name.clone());
        match name.as_str() {
            "file" => {}
            "source_sport" => {
                overrides.source_sport = Some(check_source_sport(&read_text(&mut field, &name).await?)?);
                continue;
            }
            "title" => {
                overrides.title = clean_text(&read_text(&mut field, &name).await?, &name, TITLE_MAX_CHARS, false)?;
                continue;
            }
            "description" => {
                overrides.description = clean_text(&read_text(&mut field, &name).await?, &name, DESCRIPTION_MAX_CHARS, true)?;
                continue;
            }
            _ => return Err(bad()),
        }
        let filename = display_name(field.file_name());
        let mut file = tokio::fs::File::create(target).await.map_err(anyhow::Error::from)?;
        let mut hasher = Sha256::new();
        let mut size: u64 = 0;
        while let Some(chunk) = field.chunk().await.map_err(|_| bad())? {
            size += chunk.len() as u64;
            if size > max {
                return Err(ApiError::FILE_TOO_LARGE);
            }
            hasher.update(&chunk);
            file.write_all(&chunk).await.map_err(anyhow::Error::from)?;
        }
        file.flush().await.map_err(anyhow::Error::from)?;
        file.sync_all().await.map_err(anyhow::Error::from)?;
        let sha256 = hasher.finalize().iter().map(|b| format!("{b:02x}")).collect();
        received = Some((filename, size, sha256));
    }
    let (filename, size, sha256) = received.ok_or_else(|| ApiError::validation("file", "required", "File part 'file' is missing"))?;
    Ok(Received { filename, size, sha256, overrides })
}

pub async fn upload(State(state): State<AppState>, headers: HeaderMap, multipart: Result<Multipart, MultipartRejection>) -> Response {
    let limits = &state.cfg.raw.import;
    let max = limits.max_file_size_mb * 1024 * 1024;
    let declared = headers.get(header::CONTENT_LENGTH).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|n| n > max + MULTIPART_OVERHEAD) {
        return ApiError::FILE_TOO_LARGE.into_response();
    }
    let Ok(mut mp) = multipart else {
        return ApiError::validation("file", "invalid_multipart", "Expected multipart/form-data with one part 'file'").into_response();
    };

    let id = new_id();
    let dir = import_job::staging_dir(&state.cfg, &id);
    if let Err(e) = tokio::fs::create_dir_all(&dir).await {
        return ApiError::from(anyhow::Error::from(e)).into_response();
    }
    let timeout = Duration::from_secs(limits.upload_timeout_minutes * 60);
    let mut received = match tokio::time::timeout(timeout, receive(&mut mp, &import_job::upload_path(&state.cfg, &id), max)).await {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => {
            import_job::remove_staging(&state.cfg, &id);
            tracing::warn!(code = e.code, "Upload abgewiesen");
            return e.into_response();
        }
        Err(_) => {
            import_job::remove_staging(&state.cfg, &id);
            tracing::warn!("Upload wegen Zeitüberschreitung abgebrochen");
            return ApiError::UPLOAD_TIMEOUT.into_response();
        }
    };

    // Einzeln gepackte Dateien (`.fit.gz`, `.gpx.gz`) entpacken; die Grenze gilt für den Inhalt.
    let (cfg, job_id) = (state.cfg.clone(), id.clone());
    let unpacked = tokio::task::spawn_blocking(move || import_job::unpack_staged(&cfg, &job_id, max)).await;
    match unpacked {
        Ok(Ok(Ok(Some(u)))) => {
            received.size = u.size;
            received.sha256 = u.sha256;
        }
        Ok(Ok(Ok(None))) => {}
        Ok(Ok(Err(e))) => {
            import_job::remove_staging(&state.cfg, &id);
            tracing::warn!(file = received.filename, reason = %e, "Gepackter Upload abgewiesen");
            return match e {
                GunzipError::TooLarge(_) => ApiError::FILE_TOO_LARGE,
                GunzipError::Invalid(_) => ApiError::INVALID_FILE,
            }
            .into_response();
        }
        Ok(Err(e)) => {
            import_job::remove_staging(&state.cfg, &id);
            return ApiError::from(e).into_response();
        }
        Err(e) => {
            import_job::remove_staging(&state.cfg, &id);
            return ApiError::from(anyhow::Error::from(e)).into_response();
        }
    }

    match import_job::create_with(
        &state.cfg,
        &state.db,
        &id,
        &received.filename,
        received.size as i64,
        &received.sha256,
        &received.overrides,
    )
    .await
    {
        Ok(job) => (StatusCode::CREATED, Json(json!({ "data": job }))).into_response(),
        Err(CreateError::Rejected(e)) => match e {
            ImportError::UnsupportedFormat => ApiError::UNSUPPORTED_FORMAT,
            ImportError::InvalidFile(_) => ApiError::INVALID_FILE,
            ImportError::GpxWithoutTime => ApiError::GPX_WITHOUT_TIME,
        }
        .into_response(),
        Err(CreateError::Internal(e)) => ApiError::from(e).into_response(),
    }
}

/// Prüft `limit`/`offset` nach RFC-0003 Abschnitt 4 und weist unbekannte Parameter ab.
pub fn paging(params: &HashMap<String, String>, allowed: &[&str]) -> Result<(i64, i64), ApiError> {
    if let Some(k) = params.keys().find(|k| !allowed.contains(&k.as_str()) && *k != "limit" && *k != "offset") {
        return Err(ApiError::validation(k, "unknown_parameter", "Unknown query parameter"));
    }
    let num = |k: &str, default: i64, min: i64, max: i64| -> Result<i64, ApiError> {
        match params.get(k) {
            None => Ok(default),
            Some(v) => match v.parse::<i64>() {
                Ok(n) if (min..=max).contains(&n) => Ok(n),
                _ => Err(ApiError::validation(k, "out_of_range", "Value out of range")),
            },
        }
    };
    Ok((num("limit", 50, 1, 200)?, num("offset", 0, 0, i64::MAX)?))
}

pub async fn list(State(state): State<AppState>, Query(params): Query<HashMap<String, String>>) -> Result<Json<Value>, ApiError> {
    let (limit, offset) = paging(&params, &["status"])?;
    let status = params.get("status").map(String::as_str);
    if let Some(s) = status
        && !import_job::STATUSES.contains(&s)
    {
        return Err(ApiError::validation("status", "invalid_value", "Unknown import status"));
    }
    let (data, total) = import_job::list(&state.cfg, &state.db, status, limit, offset).await?;
    Ok(Json(json!({ "data": data, "meta": { "total": total, "limit": limit, "offset": offset } })))
}

pub async fn get_one(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    match import_job::view(&state.cfg, &state.db, &id).await? {
        Some(job) => Ok(Json(json!({ "data": job }))),
        None => Err(ApiError::IMPORT_JOB_NOT_FOUND),
    }
}

pub async fn cancel(State(state): State<AppState>, Path(id): Path<String>) -> Result<StatusCode, ApiError> {
    match import_job::cancel(&state.cfg, &state.db, &id).await {
        Ok(()) => Ok(StatusCode::NO_CONTENT),
        Err(CancelError::NotFound) => Err(ApiError::IMPORT_JOB_NOT_FOUND),
        Err(CancelError::NotCancellable) => Err(ApiError::IMPORT_NOT_CANCELLABLE),
        Err(CancelError::Internal(e)) => Err(e.into()),
    }
}

/// JSON-Body mit eigener Fehlerform statt der Standardabweisung von axum.
pub fn parse_json<T: serde::de::DeserializeOwned>(body: &Bytes) -> Result<T, ApiError> {
    serde_json::from_slice(body).map_err(|e| {
        // Feldpfad aus der serde-Meldung ist nicht stabil; nur Zeile/Spalte, keine Werte.
        let message = format!("Invalid JSON body at line {} column {}", e.line(), e.column());
        ApiError::VALIDATION_FAILED.with_details(json!({ "fields": [{ "field": "body", "code": "invalid_json", "message": message }] }))
    })
}

pub async fn confirm(State(state): State<AppState>, Path(id): Path<String>, body: Bytes) -> Response {
    let decision: ImportDecision = match parse_json(&body) {
        Ok(d) => d,
        Err(e) => return e.into_response(),
    };
    match import_job::confirm(&state.cfg, &state.db, &id, &decision).await {
        Ok(c) => {
            crate::load::wake();
            let mut out = json!({ "data": c.job });
            if !c.notices.is_empty() {
                out["meta"] = json!({ "notices": c.notices });
            }
            (StatusCode::ACCEPTED, Json(out)).into_response()
        }
        Err(e) => match e {
            ConfirmError::NotFound => ApiError::IMPORT_JOB_NOT_FOUND,
            ConfirmError::NotConfirmable => ApiError::IMPORT_NOT_CONFIRMABLE,
            ConfirmError::StateChanged => ApiError::IMPORT_STATE_CHANGED,
            ConfirmError::InvalidDecision { field, message } => ApiError::INVALID_IMPORT_DECISION.field(&field, "invalid", &message),
            ConfirmError::TimeInputRequired { field } => {
                ApiError::TIME_INPUT_REQUIRED.field(&field, "required", "Start and total time required")
            }
            ConfirmError::LocalTimeAmbiguous { field } => {
                ApiError::LOCAL_TIME_AMBIGUOUS.field(&field, "occurrence_required", "Local time occurs twice")
            }
            ConfirmError::Validation { field, code, message } => ApiError::validation(&field, code, &message),
            ConfirmError::Internal(e) => ApiError::from(e),
        }
        .into_response(),
    }
}
