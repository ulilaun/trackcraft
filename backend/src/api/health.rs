//! Gesundheit (OpenAPI „Health“, #9): Messungen von Gewicht und Körperzusammensetzung.

use std::collections::HashMap;

use axum::Json;
use axum::body::Bytes;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use super::AppState;
use super::error::ApiError;
use super::import::parse_json;
use crate::health::{self, Error, Input};

const NOT_FOUND: ApiError = ApiError::new(StatusCode::NOT_FOUND, "measurement_not_found", "Measurement not found");

fn respond(e: Error) -> Response {
    match e {
        Error::NotFound => NOT_FOUND.into_response(),
        Error::Validation { field, code, message } => ApiError::validation(field, code, message).into_response(),
        Error::Internal(e) => ApiError::from(e).into_response(),
    }
}

/// `from`/`to` als Zeitpunkt (RFC 3339), je einschließlich; ohne beide alle Messungen.
fn bound(q: &HashMap<String, String>, name: &'static str) -> Result<Option<i64>, ApiError> {
    q.get(name)
        .map(|v| {
            chrono::DateTime::parse_from_rfc3339(v)
                .map(|d| d.timestamp_millis())
                .map_err(|_| ApiError::validation(name, "invalid", "Expected an RFC 3339 timestamp"))
        })
        .transpose()
}

pub async fn list(State(state): State<AppState>, Query(q): Query<HashMap<String, String>>) -> Result<Json<Value>, ApiError> {
    let from = bound(&q, "from")?;
    let to = bound(&q, "to")?;
    let data = health::list(&state.db, from, to).await?;
    let total = data.len();
    Ok(Json(json!({ "data": data, "meta": { "total": total } })))
}

pub async fn create(State(state): State<AppState>, body: Bytes) -> Response {
    let input: Input = match parse_json(&body) {
        Ok(i) => i,
        Err(e) => return e.into_response(),
    };
    match health::create(&state.db, &input).await {
        Ok(m) => (StatusCode::CREATED, Json(json!({ "data": m }))).into_response(),
        Err(e) => respond(e),
    }
}

pub async fn update(State(state): State<AppState>, Path(id): Path<String>, body: Bytes) -> Response {
    let input: Input = match parse_json(&body) {
        Ok(i) => i,
        Err(e) => return e.into_response(),
    };
    match health::update(&state.db, &id, &input).await {
        Ok(m) => Json(json!({ "data": m })).into_response(),
        Err(e) => respond(e),
    }
}

pub async fn delete(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    match health::delete(&state.db, &id).await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => respond(e),
    }
}
