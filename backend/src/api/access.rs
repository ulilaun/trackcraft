//! Zugänge (#150): Verwaltung unter `/access-tokens` (nur Browser) und die Prüfung von Anfragen mit
//! `Authorization: Bearer` nach dem Routing.
//!
//! Der Browserschutz lässt Anfragen mit Bearer-Token ohne `Origin`/`Sec-Fetch-Site` durch, prüft aber weiter
//! den Host ([`super::guard`]). Hier wird das Token geprüft, nur `GET` erlaubt (mit „Darf planen“ auch einzelne Plan-Einheiten), der Bereich der Operation mit dem
//! Zugang und den Modulen abgeglichen und die Antwort gefiltert (Koordinaten immer, Herzfrequenz ohne Schalter).

use std::collections::HashMap;

use axum::Json;
use axum::body::{Body, Bytes};
use axum::extract::{MatchedPath, Path, Query, Request, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use sqlx::Row;

use super::AppState;
use super::error::ApiError;
use super::guard::API_PREFIX;
use super::import::parse_json;
use crate::access::{self, Access, Area, Input, Invalid, Scope};
use crate::audit::{self, Action};

/// Höchstgröße einer Antwort, die für einen Zugang gefiltert wird.
const FILTER_LIMIT: usize = 64 * 1024 * 1024;

fn invalid(e: Invalid) -> Response {
    ApiError::validation(e.0, e.1, e.2).into_response()
}

pub async fn list(State(state): State<AppState>) -> Result<Json<Value>, ApiError> {
    let all = access::list(&state.db).await?;
    Ok(Json(json!({ "data": all.iter().map(Access::to_json).collect::<Vec<_>>() })))
}

pub async fn create(State(state): State<AppState>, headers: HeaderMap, body: Bytes) -> Response {
    let input: Input = match parse_json(&body) {
        Ok(i) => i,
        Err(e) => return e.into_response(),
    };
    match access::create(&state.db, &input).await {
        Ok(Ok((a, token))) => {
            let mut data = a.to_json();
            data["token"] = json!(token);
            let origin = headers.get(header::ORIGIN).and_then(|v| v.to_str().ok());
            data["setup"] = crate::setup_code::for_access(&state.cfg, origin, &token);
            (StatusCode::CREATED, Json(json!({ "data": data }))).into_response()
        }
        Ok(Err(e)) => invalid(e),
        Err(e) => ApiError::from(e).into_response(),
    }
}

pub async fn update(State(state): State<AppState>, Path(id): Path<String>, body: Bytes) -> Response {
    let input: Input = match parse_json(&body) {
        Ok(i) => i,
        Err(e) => return e.into_response(),
    };
    match access::update(&state.db, &id, &input).await {
        Ok(Some(Ok(a))) => Json(json!({ "data": a.to_json() })).into_response(),
        Ok(Some(Err(e))) => invalid(e),
        Ok(None) => ApiError::ACCESS_NOT_FOUND.into_response(),
        Err(e) => ApiError::from(e).into_response(),
    }
}

pub async fn delete(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    match access::delete(&state.db, &id).await {
        Ok(true) => StatusCode::NO_CONTENT.into_response(),
        Ok(false) => ApiError::ACCESS_NOT_FOUND.into_response(),
        Err(e) => ApiError::from(e).into_response(),
    }
}

/// Nutzung der letzten `days` Tage (Vorgabe 30, höchstens 366), neueste zuerst.
pub async fn usage(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(params): Query<HashMap<String, String>>,
) -> Result<Json<Value>, ApiError> {
    if let Some(k) = params.keys().find(|k| *k != "days") {
        return Err(ApiError::validation(k, "unknown_parameter", "Unknown query parameter"));
    }
    let days = match params.get("days") {
        None => 30,
        Some(v) => match v.parse::<i64>() {
            Ok(n) if (1..=366).contains(&n) => n,
            _ => return Err(ApiError::validation("days", "out_of_range", "Value out of range")),
        },
    };
    if access::get(&state.db, &id).await?.is_none() {
        return Err(ApiError::ACCESS_NOT_FOUND);
    }
    let from = (today(&state) - chrono::Days::new(days as u64 - 1)).to_string();
    Ok(Json(json!({ "data": access::usage(&state.db, &id, &from).await? })))
}

/// `GET /access` (#8): der eigene Zugang eines Tokens mit Bereichen, Modulen und Zeitzone, damit ein Programm
/// (MCP-Server) nur anbietet, was es lesen darf. Ohne Token 401.
pub async fn me(State(state): State<AppState>, acc: Option<axum::Extension<Access>>) -> Result<Json<Value>, ApiError> {
    let Some(axum::Extension(acc)) = acc else {
        return Err(ApiError::TOKEN_INVALID);
    };
    let modules = crate::modules::get(&state.db).await?;
    let usable: Vec<&str> = acc
        .areas
        .iter()
        .filter(|a| match a {
            Area::Form => modules.form,
            Area::Plan => modules.plan,
            Area::Health => modules.health,
            _ => true,
        })
        .map(|a| a.key())
        .collect();
    Ok(Json(json!({ "data": {
        "id": acc.id,
        "name": acc.name,
        "areas": acc.areas.iter().map(|a| a.key()).collect::<Vec<_>>(),
        "usable_areas": usable,
        "heart_rate": acc.heart_rate,
        "plan_write": acc.plan_write && usable.contains(&Area::Plan.key()),
        "modules": modules.to_json(),
        "timezone": state.cfg.timezone.name(),
    } })))
}

fn today(state: &AppState) -> chrono::NaiveDate {
    chrono::Utc::now().with_timezone(&state.cfg.timezone).date_naive()
}

/// Prüft Anfragen mit Bearer-Token; ohne `Authorization` unverändert weiter (Browser).
pub async fn token_layer(State(state): State<AppState>, mut req: Request, next: Next) -> Response {
    let Some(auth) = req.headers().get(header::AUTHORIZATION) else {
        return next.run(req).await;
    };
    let method = req.method().clone();
    let template = req.extensions().get::<MatchedPath>().map(|m| m.as_str().to_string()).unwrap_or_default();
    let template = template.strip_prefix(API_PREFIX).unwrap_or(&template).to_string();
    let operation = format!("{} {}", method.as_str(), template);

    let token = auth.to_str().ok().and_then(|v| v.strip_prefix("Bearer ")).map(str::trim).filter(|t| !t.is_empty());
    let found = match token {
        Some(t) => match access::by_token(&state.db, t).await {
            Ok(a) => a,
            Err(e) => return ApiError::from(e).into_response(),
        },
        None => None,
    };
    let Some(acc) = found else {
        reject(&state, None, &operation, &ApiError::TOKEN_INVALID).await;
        return ApiError::TOKEN_INVALID.into_response();
    };

    let path = req.uri().path().to_string();
    let query = req.uri().query().map(str::to_string);
    let area = match authorize(&state, &acc, &method, &template, &path, query.as_deref()).await {
        Ok(a) => a,
        Err(e) => {
            reject(&state, Some(&acc), &operation, &e).await;
            return e.into_response();
        }
    };

    // Für `GET /access`: der Handler liest den eigenen Zugang.
    req.extensions_mut().insert(acc.clone());
    let res = next.run(req).await;
    let now = chrono::Utc::now().timestamp_millis();
    if let Err(e) = access::record_use(&state.db, &acc.id, &operation, &today(&state).to_string(), now).await {
        tracing::warn!(error = format!("{e:#}"), "Nutzung des Zugangs nicht gespeichert");
    }
    // Die Formkurven sind die Belastung selbst; der Unterschalter gilt dort nicht.
    filtered(res, acc.heart_rate || area == Some(Area::Form)).await
}

async fn authorize(
    state: &AppState,
    acc: &Access,
    method: &Method,
    template: &str,
    path: &str,
    query: Option<&str>,
) -> Result<Option<Area>, ApiError> {
    let reads = *method == Method::GET || *method == Method::HEAD;
    if !reads && !(acc.plan_write && access::is_plan_write(method.as_str(), template)) {
        return Err(ApiError::ACCESS_READ_ONLY);
    }
    let scope = if reads { access::area_for(template) } else { Some(Scope::Area(Area::Plan)) };
    let Some(scope) = scope else {
        return Err(ApiError::ACCESS_NOT_ALLOWED);
    };
    let area = match scope {
        Scope::Open => return Ok(None),
        Scope::Area(a) => a,
        Scope::SegmentList => {
            let kind = query.and_then(|q| url_pairs(q).into_iter().find(|(k, _)| k == "kind").map(|(_, v)| v));
            match kind.as_deref() {
                Some(k) => access::area_of_kind(k),
                // Ohne Angabe liefert die Liste beides: dann braucht es beide Bereiche.
                None if acc.has(Area::Segments) && acc.has(Area::Routes) => Area::Segments,
                None => return Err(ApiError::ACCESS_KIND_REQUIRED),
            }
        }
        Scope::Segment => {
            let id = path.split('/').skip_while(|s| *s != "segments").nth(1).unwrap_or("");
            let kind: Option<String> = sqlx::query("SELECT kind FROM segments WHERE id = ?")
                .bind(id)
                .fetch_optional(&state.db.reader)
                .await
                .map_err(|e| ApiError::from(anyhow::Error::from(e)))?
                .map(|r| r.get("kind"));
            match kind {
                Some(k) => access::area_of_kind(&k),
                // Unbekanntes Segment: der Handler antwortet 404, wenn der Zugang überhaupt Segmente sieht.
                None if acc.has(Area::Segments) || acc.has(Area::Routes) => return Ok(None),
                None => return Err(ApiError::ACCESS_AREA_NOT_GRANTED),
            }
        }
    };
    if !acc.has(area) {
        return Err(ApiError::ACCESS_AREA_NOT_GRANTED);
    }
    let modules = crate::modules::get(&state.db).await?;
    let module_on = match area {
        Area::Form => modules.form,
        Area::Plan => modules.plan,
        Area::Health => modules.health,
        _ => true,
    };
    if !module_on {
        return Err(ApiError::ACCESS_AREA_DISABLED);
    }
    Ok(Some(area))
}

/// Einfache Zerlegung der Abfrage (`kind` hat keine Sonderzeichen).
fn url_pairs(q: &str) -> Vec<(String, String)> {
    q.split('&').filter_map(|p| p.split_once('=')).map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

/// Abgewiesene Anfrage einzeln ins Audit-Protokoll, ohne Token und ohne Antwortinhalt.
async fn reject(state: &AppState, acc: Option<&Access>, operation: &str, e: &ApiError) {
    let details = json!({ "operation": operation, "status": e.status.as_u16(), "code": e.code, "name": acc.map(|a| a.name.clone()) });
    let result = async {
        let mut conn = state.db.writer.acquire().await?;
        audit::record(&mut conn, Action::Access, "access_token", acc.map(|a| a.id.as_str()), false, details).await
    }
    .await;
    if let Err(err) = result {
        tracing::warn!(error = %err, "Abweisung nicht im Audit-Protokoll");
    }
}

/// Geschriebene Plan-Einheit eines Zugangs einzeln ins Audit-Protokoll (#180), damit nachvollziehbar bleibt, was ein
/// Programm angelegt, geändert oder gelöscht hat. `unit` ist der Stand danach, beim Löschen der davor.
pub async fn audit_unit(state: &AppState, acc: &Access, operation: &str, unit: &Value) {
    let details = json!({ "operation": operation, "name": acc.name, "unit_id": unit["id"], "date": unit["date"], "title": unit["title"] });
    let result = async {
        let mut conn = state.db.writer.acquire().await?;
        audit::record(&mut conn, Action::Access, "access_token", Some(&acc.id), true, details).await
    }
    .await;
    if let Err(err) = result {
        tracing::warn!(error = %err, "Änderung über einen Zugang nicht im Audit-Protokoll");
    }
}

/// JSON-Antworten für den Zugang filtern; andere Antworten unverändert.
async fn filtered(res: Response, heart_rate: bool) -> Response {
    let is_json = res.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()).is_some_and(|v| v.starts_with("application/json"));
    if !is_json || !res.status().is_success() {
        return res;
    }
    let (mut parts, body) = res.into_parts();
    let bytes = match axum::body::to_bytes(body, FILTER_LIMIT).await {
        Ok(b) => b,
        Err(_) => return ApiError::INTERNAL.into_response(),
    };
    let Ok(mut value) = serde_json::from_slice::<Value>(&bytes) else {
        return ApiError::INTERNAL.into_response();
    };
    access::filter(&mut value, heart_rate);
    let out = value.to_string();
    parts.headers.remove(header::CONTENT_LENGTH);
    Response::from_parts(parts, Body::from(out))
}
