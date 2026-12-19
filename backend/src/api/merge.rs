//! Aktivitäten zusammenfügen (#132): Kandidaten, Zusammenfügen und „Wieder trennen“.

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, State};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use super::AppState;
use super::error::ApiError;
use super::import::parse_json;
use crate::merge::{self, MergeError, MergeInput};

fn error(e: MergeError) -> ApiError {
    match e {
        MergeError::NotFound => ApiError::ACTIVITY_NOT_FOUND,
        MergeError::Validation { field, code, message } => ApiError::validation(&field, code, message),
        MergeError::Internal(e) => ApiError::from(e),
    }
}

async fn activity(state: &AppState, id: &str) -> Result<Json<Value>, ApiError> {
    let a = crate::activities::get(&state.db, id).await?.ok_or(ApiError::ACTIVITY_NOT_FOUND)?;
    Ok(Json(json!({ "data": a })))
}

/// `GET /activities/{id}/merge-candidates`: direkter Vorgänger und Nachfolger.
pub async fn candidates(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    let c = merge::candidates(&state.db, &id).await?.ok_or(ApiError::ACTIVITY_NOT_FOUND)?;
    Ok(Json(json!({ "data": c })))
}

/// `POST /activities/{id}/merge`: mit Vorgänger oder Nachfolger zusammenfügen; liefert die zusammengefügte (frühere)
/// Aktivität.
pub async fn apply(State(state): State<AppState>, Path(id): Path<String>, body: Bytes) -> Response {
    let input: MergeInput = match parse_json(&body) {
        Ok(i) => i,
        Err(e) => return e.into_response(),
    };
    match merge::merge(&state.cfg, &state.db, &id, &input).await {
        Ok(target) => activity(&state, &target).await.into_response(),
        Err(e) => error(e).into_response(),
    }
}

/// `DELETE /activities/{id}/merge`: „Wieder trennen“; ohne Zusammenfügen unverändert.
pub async fn split(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>, ApiError> {
    // Teile bekommen ihre Zeile samt Fahrzeugvermerk aus dem Schnappschuss zurück; die erste prüft erneut (#153)
    if let Some(ids) = merge::split(&state.cfg, &state.db, &id).await.map_err(error)? {
        for part in std::iter::once(&id).chain(ids.iter()) {
            crate::vehicle::recheck(&state.cfg, &state.db, part).await?;
        }
    }
    activity(&state, &id).await
}
