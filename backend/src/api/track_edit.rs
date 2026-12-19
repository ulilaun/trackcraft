//! Track bearbeiten (#106): Schnitte setzen und „Original wiederherstellen“.

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use super::AppState;
use super::error::ApiError;
use super::import::parse_json;
use crate::track_edit::{self, EditError, EditInput};

fn error(e: EditError) -> ApiError {
    match e {
        EditError::NotFound => ApiError::ACTIVITY_NOT_FOUND,
        EditError::Validation { field, code, message } => ApiError::validation(&field, code, message),
        EditError::Internal(e) => ApiError::from(e),
    }
}

async fn activity(state: &AppState, id: &str) -> Result<Json<Value>, ApiError> {
    let a = crate::activities::get(&state.db, id).await?.ok_or(ApiError::ACTIVITY_NOT_FOUND)?;
    Ok(Json(json!({ "data": a })))
}

/// Ersetzt die Liste der Schnitte.
pub async fn apply(State(state): State<AppState>, Path(id): Path<String>, body: Bytes) -> Response {
    let input: EditInput = match parse_json(&body) {
        Ok(i) => i,
        Err(e) => return e.into_response(),
    };
    if let Err(e) = track_edit::apply_cuts(&state.cfg, &state.db, &id, &input).await {
        return error(e).into_response();
    }
    // Fahrzeugvermerk erneut prüfen (#153)
    if let Err(e) = crate::vehicle::recheck(&state.cfg, &state.db, &id).await {
        return ApiError::from(e).into_response();
    }
    activity(&state, &id).await.into_response()
}

/// „Original wiederherstellen“; ohne Schnitte unverändert.
pub async fn remove(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    track_edit::remove(&state.cfg, &state.db, &id).await.map_err(error)?;
    crate::vehicle::recheck(&state.cfg, &state.db, &id).await?;
    activity(&state, &id).await
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VehicleInput {
    confirmed: bool,
}

/// Fahrzeugvermerk bestätigen („Kein Fahrzeug, trotzdem werten“) oder die Bestätigung zurücknehmen (#153).
pub async fn vehicle(State(state): State<AppState>, Path(id): Path<String>, body: Bytes) -> Response {
    let input: VehicleInput = match parse_json(&body) {
        Ok(i) => i,
        Err(e) => return e.into_response(),
    };
    let result = crate::vehicle::set_confirmed(&state.cfg, &state.db, &id, input.confirmed).await;
    match result {
        Ok(()) => activity(&state, &id).await.into_response(),
        Err(crate::vehicle::Error::NotFound) => ApiError::ACTIVITY_NOT_FOUND.into_response(),
        Err(crate::vehicle::Error::NoFinding) => ApiError::NO_VEHICLE_FINDING.into_response(),
        Err(crate::vehicle::Error::Internal(e)) => ApiError::from(e).into_response(),
    }
}
