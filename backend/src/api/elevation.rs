//! Höhe korrigieren (#105) und die Einstellung zum Laden der Höhenmodell-Kacheln.

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use serde_json::{Value, json};

use super::AppState;
use super::error::ApiError;
use super::export::ACTIVITY_WITHOUT_POSITION;
use super::import::parse_json;
use crate::dem::Method;
use crate::elevation::{self, CorrectionError};

pub const ELEVATION_TILES_MISSING: ApiError =
    ApiError::new(StatusCode::CONFLICT, "elevation_tiles_missing", "Elevation model tiles are missing and downloading is switched off");
pub const ELEVATION_MODEL_UNAVAILABLE: ApiError =
    ApiError::new(StatusCode::BAD_GATEWAY, "elevation_model_unavailable", "Elevation model tiles could not be downloaded");
pub const ELEVATION_MODEL_NOT_COVERING: ApiError =
    ApiError::new(StatusCode::CONFLICT, "elevation_model_not_covering", "The elevation model does not cover the track");

fn error(e: CorrectionError) -> ApiError {
    match e {
        CorrectionError::NotFound => ApiError::ACTIVITY_NOT_FOUND,
        CorrectionError::NoPosition => ACTIVITY_WITHOUT_POSITION,
        CorrectionError::TilesMissing(tiles) => ELEVATION_TILES_MISSING.with_details(json!({ "tiles": tiles })),
        CorrectionError::Download(_) => ELEVATION_MODEL_UNAVAILABLE,
        CorrectionError::NotCovered(c) => ELEVATION_MODEL_NOT_COVERING.with_details(json!({ "coverage": (c * 1000.0).round() / 1000.0 })),
        CorrectionError::MethodNotApplicable => {
            ApiError::validation("method", "not_applicable", "The activity has no recorded elevation to shift")
        }
        CorrectionError::Internal(e) => ApiError::from(e),
    }
}

async fn activity(state: &AppState, id: &str) -> Result<Json<Value>, ApiError> {
    let a = crate::activities::get(&state.db, id).await?.ok_or(ApiError::ACTIVITY_NOT_FOUND)?;
    Ok(Json(json!({ "data": a })))
}

/// Was jede Methode ergäbe; lädt fehlende Kacheln, wenn erlaubt, speichert aber nichts an der Aktivität.
pub async fn preview(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let p = elevation::preview(&state.cfg, &state.db, &id).await.map_err(error)?;
    Ok(Json(json!({ "data": p })))
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ApplyInput {
    pub method: String,
}

pub async fn apply(State(state): State<AppState>, Path(id): Path<String>, body: Bytes) -> Response {
    let input: ApplyInput = match parse_json(&body) {
        Ok(i) => i,
        Err(e) => return e.into_response(),
    };
    let Some(method) = Method::parse(&input.method) else {
        return ApiError::validation("method", "invalid_value", "Expected dem or offset").into_response();
    };
    if let Err(e) = elevation::apply(&state.cfg, &state.db, &id, method).await {
        return error(e).into_response();
    }
    activity(&state, &id).await.into_response()
}

/// „Original wiederherstellen“; ohne Korrektur unverändert.
pub async fn remove(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    elevation::remove(&state.cfg, &state.db, &id).await.map_err(error)?;
    activity(&state, &id).await
}

pub async fn get_settings(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    Ok(Json(json!({ "data": elevation::settings(&state.db).await? })))
}

pub async fn update_settings(State(state): State<AppState>, body: Bytes) -> Response {
    let input: elevation::SettingsInput = match parse_json(&body) {
        Ok(i) => i,
        Err(e) => return e.into_response(),
    };
    match elevation::update_settings(&state.db, &input).await {
        Ok(s) => Json(json!({ "data": s })).into_response(),
        Err(e) => ApiError::from(e).into_response(),
    }
}
