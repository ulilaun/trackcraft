//! Wählbare Bereiche `GET/PATCH /modules` (#135): Vorgabe alles an, einzeln schaltbar, sicherungsrelevant.

mod common;

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use serde_json::{Value, json};
use trackcraft::api::{self, AppState};
use trackcraft::config;
use trackcraft::startup;

struct Fixture {
    _dir: tempfile::TempDir,
    app: Router,
    db: trackcraft::db::Db,
}

async fn fixture() -> Fixture {
    let dir = common::temp();
    let cfg = config::parse(&dir.path().join("t.toml"), &common::config_text(dir.path(), "", "")).unwrap();
    let started = startup::prepare(&cfg).await.unwrap();
    let db = started.db.clone();
    drop(started);
    let app = api::router(AppState {
        cfg: Arc::new(cfg),
        db: db.clone(),
        garmin: Default::default(),
        backup: Default::default(),
        secrets: Default::default(),
    });
    Fixture { _dir: dir, app, db }
}

async fn send(f: &Fixture, method: Method, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder()
        .method(method)
        .uri("/api/v1/modules")
        .header("host", "trackcraft.test")
        .header("origin", "https://trackcraft.test");
    if body.is_some() {
        req = req.header("content-type", "application/json");
    }
    let req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
    common::contract::call_json(&f.app, req).await
}

async fn counter(f: &Fixture) -> i64 {
    sqlx::query_scalar("SELECT change_counter FROM data_state").fetch_one(&f.db.reader).await.unwrap()
}

#[tokio::test]
async fn modules_default_on_and_toggle_individually() {
    let f = fixture().await;
    let (s, v) = send(&f, Method::GET, None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["data"], json!({ "health": true, "form": true, "plan": true }));

    let before = counter(&f).await;
    let (s, v) = send(&f, Method::PATCH, Some(json!({ "plan": false }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["data"], json!({ "health": true, "form": true, "plan": false }));
    assert!(counter(&f).await > before, "sicherungsrelevant");

    let (_, v) = send(&f, Method::PATCH, Some(json!({ "form": false, "health": false }))).await;
    assert_eq!(v["data"], json!({ "health": false, "form": false, "plan": false }));

    let (s, v) = send(&f, Method::PATCH, Some(json!({ "segments": false }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");

    let (_, v) = send(&f, Method::GET, None).await;
    assert_eq!(v["data"], json!({ "health": false, "form": false, "plan": false }));
}
