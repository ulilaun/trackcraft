//! Seite Karte (#113, OpenAPI „Map“, RFC-0020 „Seite Karte“).

use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{StatusCode, header};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};

use super::AppState;
use super::error::ApiError;
use super::stats::filter;
use crate::segments::evaluation::RANKED;
use crate::segments::store::KINDS;
use crate::terrain::{self, MapTile};
use crate::{dem, map_lines};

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

pub const MAP_TILES_MISSING: ApiError =
    ApiError::new(StatusCode::CONFLICT, "map_tiles_missing", "The map tile is missing and downloading is switched off");
pub const MAP_TILES_UNAVAILABLE: ApiError =
    ApiError::new(StatusCode::BAD_GATEWAY, "map_tiles_unavailable", "The map tile could not be downloaded");

/// So viele Punkte hat das Raster höchstens; mehr sieht man nicht und macht die Karte zäh.
const MAX_CELLS: usize = 250_000;
/// Weiter reicht die Web-Mercator-Karte nicht.
const MAX_LAT: f64 = 85.0;

/// Höhenraster für das Relief im Höhenprofil-Fenster; lädt fehlende Kacheln, wenn erlaubt.
pub async fn relief(State(state): State<AppState>, Query(params): Query<HashMap<String, String>>) -> Result<Json<Value>, ApiError> {
    const KEYS: [&str; 7] = ["west", "south", "east", "north", "columns", "rows", "download"];
    if let Some(k) = params.keys().find(|k| !KEYS.contains(&k.as_str())) {
        return Err(ApiError::validation(k, "unknown_parameter", "Unknown query parameter"));
    }
    let degree = |key: &'static str, max: f64| {
        params
            .get(key)
            .and_then(|v| v.parse::<f64>().ok())
            .filter(|v| v.abs() <= max)
            .ok_or_else(|| ApiError::validation(key, "out_of_range", "Expected degrees"))
    };
    let count = |key: &'static str| {
        params
            .get(key)
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|v| (2..=MAX_CELLS / 2).contains(v))
            .ok_or_else(|| ApiError::validation(key, "out_of_range", "Value out of range"))
    };
    let area = dem::Area {
        west: degree("west", 180.0)?,
        south: degree("south", MAX_LAT)?,
        east: degree("east", 180.0)?,
        north: degree("north", MAX_LAT)?,
        columns: count("columns")?,
        rows: count("rows")?,
    };
    if area.west >= area.east {
        return Err(ApiError::validation("east", "out_of_range", "Must be east of west"));
    }
    if area.south >= area.north {
        return Err(ApiError::validation("north", "out_of_range", "Must be north of south"));
    }
    if area.columns * area.rows > MAX_CELLS {
        return Err(ApiError::validation("rows", "out_of_range", "Too many cells"));
    }
    let download = match params.get("download").map_or("true", String::as_str) {
        "true" => true,
        "false" => false,
        _ => return Err(ApiError::validation("download", "invalid_value", "Expected true or false")),
    };
    Ok(Json(terrain::relief(&state.cfg, &state.db, area, download).await?))
}

/// Vektorkachel für das Kartenbild, aus dem Datenordner oder von `[places] tiles_url`.
pub async fn tile(State(state): State<AppState>, Path((z, x, y)): Path<(String, String, String)>) -> Result<Response, ApiError> {
    let number = |key: &str, v: &str, max: u32| {
        v.parse::<u32>().ok().filter(|n| *n <= max).ok_or_else(|| ApiError::validation(key, "out_of_range", "Value out of range"))
    };
    let z = number("z", &z, terrain::MAX_ZOOM)?;
    let last = (1 << z) - 1;
    match terrain::map_tile(&state.cfg, &state.db, z, number("x", &x, last)?, number("y", &y, last)?).await? {
        MapTile::Found(b) if b.is_empty() => Ok(StatusCode::NO_CONTENT.into_response()),
        MapTile::Found(b) => Ok(([(header::CONTENT_TYPE, "application/vnd.mapbox-vector-tile")], b).into_response()),
        MapTile::Disabled => Err(MAP_TILES_MISSING),
        MapTile::Unavailable => Err(MAP_TILES_UNAVAILABLE),
    }
}
