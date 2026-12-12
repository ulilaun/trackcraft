//! Wählbare Bereiche (OpenAPI „Profile“): `GET/PATCH /modules`.

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use super::AppState;
use super::error::ApiError;
use super::import::parse_json;
use crate::modules::{self, Input};

pub async fn get(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    Ok(Json(json!({ "data": modules::get(&state.db).await?.to_json() })))
}

pub async fn update(State(state): State<AppState>, body: Bytes) -> Response {
    let input: Input = match parse_json(&body) {
        Ok(i) => i,
        Err(e) => return e.into_response(),
    };
    match modules::update(&state.db, &input).await {
        Ok(m) => Json(json!({ "data": m.to_json() })).into_response(),
        Err(e) => ApiError::from(e).into_response(),
    }
}
