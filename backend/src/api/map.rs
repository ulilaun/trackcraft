//! Seite Karte (#113, OpenAPI „Map“, RFC-0020 „Seite Karte“).

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Query, State};
use serde_json::{Value, json};

use super::AppState;
use super::error::ApiError;
use super::stats::filter;
use crate::map_lines;
use crate::segments::evaluation::RANKED;
use crate::segments::store::KINDS;

/// Linien der Aktivitäten; Auswahl wie `GET /stats`.
pub async fn activities(State(state): State<AppState>, Query(params): Query<HashMap<String, String>>) -> Result<Json<Value>, ApiError> {
    let f = filter(&params, &["from", "to", "sport_class", "sub_sport"])?;
    Ok(Json(json!({ "data": map_lines::activities(&state.cfg, &state.db, &f).await? })))
}

/// Linien der Segmente oder Strecken.
pub async fn segments(State(state): State<AppState>, Query(params): Query<HashMap<String, String>>) -> Result<Json<Value>, ApiError> {
    if let Some(k) = params.keys().find(|k| !["kind", "sport_class"].contains(&k.as_str())) {
        return Err(ApiError::validation(k, "unknown_parameter", "Unknown query parameter"));
    }
    let kind = params.get("kind").map_or("segment", String::as_str);
    if !KINDS.contains(&kind) {
        return Err(ApiError::validation("kind", "invalid_value", "Kind must be segment or route"));
    }
    let sport_class = params.get("sport_class").map(String::as_str);
    if sport_class.is_some_and(|c| !RANKED.contains(&c)) {
        return Err(ApiError::validation("sport_class", "invalid_value", "Unknown sport class"));
    }
    Ok(Json(json!({ "data": map_lines::segments(&state.db, kind, sport_class).await? })))
}
