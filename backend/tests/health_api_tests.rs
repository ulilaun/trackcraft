//! Gesundheit (#9): Messungen eintragen, ändern, löschen; BMI aus der Körpergröße im Profil.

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
}

async fn fixture() -> Fixture {
    let dir = common::temp();
    let cfg = config::parse(&dir.path().join("t.toml"), &common::config_text(dir.path(), "", "")).unwrap();
    let started = startup::prepare(&cfg).await.unwrap();
    let db = started.db.clone();
    drop(started);
    let app = api::router(AppState {
        cfg: Arc::new(cfg),
        db,
        garmin: Default::default(),
        backup: Default::default(),
        secrets: Default::default(),
    });
    Fixture { _dir: dir, app }
}

async fn send(f: &Fixture, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder()
        .method(method)
        .uri(format!("/api/v1{path}"))
        .header("host", "trackcraft.test")
        .header("origin", "https://trackcraft.test");
    if body.is_some() {
        req = req.header("content-type", "application/json");
    }
    let req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
    common::contract::call_json(&f.app, req).await
}

#[tokio::test]
async fn manual_measurements_with_bmi_from_height() {
    let f = fixture().await;
    let (s, v) = send(&f, Method::GET, "/body-measurements", None).await;
    assert_eq!((s, v["meta"]["total"].as_i64()), (StatusCode::OK, Some(0)));

    // Pflichtfelder
    let (s, v) = send(&f, Method::POST, "/body-measurements", Some(json!({ "measured_at": "2026-12-12T07:05:00+01:00" }))).await;
    assert_eq!((s, v["error"]["details"]["fields"][0]["field"].as_str()), (StatusCode::BAD_REQUEST, Some("weight_g")), "{v}");
    let (s, _) =
        send(&f, Method::POST, "/body-measurements", Some(json!({ "measured_at": "2026-12-12T07:05:00+01:00", "weight_g": 500 }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Ohne Körpergröße kein BMI
    let (s, v) = send(
        &f,
        Method::POST,
        "/body-measurements",
        Some(json!({ "measured_at": "2026-12-12T07:05:00+01:00", "weight_g": 80_000, "body_fat_pct": 17.84, "note": " Hotelwaage " })),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let m = &v["data"];
    assert_eq!(
        (m["measured_at"].as_str(), m["body_fat_pct"].as_f64(), m["note"].as_str()),
        (Some("2026-12-12T06:05:00.000Z"), Some(17.8), Some("Hotelwaage"))
    );
    assert_eq!(
        (&m["bmi"], &m["bmi_source"], m["source"].as_str(), m["edited"].as_bool()),
        (&Value::Null, &Value::Null, Some("manual"), Some(false))
    );
    let id = m["id"].as_str().unwrap().to_string();

    // Körpergröße im Profil → BMI berechnet
    let (s, v) = send(&f, Method::PATCH, "/profile", Some(json!({ "height_cm": 182 }))).await;
    assert_eq!((s, v["data"]["height_cm"].as_i64()), (StatusCode::OK, Some(182)));
    let (s, _) = send(&f, Method::PATCH, "/profile", Some(json!({ "height_cm": 300 }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (_, v) = send(&f, Method::GET, "/body-measurements", None).await;
    assert_eq!((v["data"][0]["bmi"].as_f64(), v["data"][0]["bmi_source"].as_str()), (Some(24.2), Some("computed")));

    // Ändern: null leert, eigene Messung bleibt „nicht geändert“
    let (s, v) =
        send(&f, Method::PATCH, &format!("/body-measurements/{id}"), Some(json!({ "body_fat_pct": null, "weight_g": 79_500 }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(
        (&v["data"]["body_fat_pct"], v["data"]["weight_g"].as_i64(), v["data"]["edited"].as_bool()),
        (&Value::Null, Some(79_500), Some(false))
    );

    // Zeitraum
    send(&f, Method::POST, "/body-measurements", Some(json!({ "measured_at": "2026-11-01T07:00:00Z", "weight_g": 81_000 }))).await;
    let (_, v) = send(&f, Method::GET, "/body-measurements?from=2026-12-01T00:00:00Z", None).await;
    assert_eq!(v["meta"]["total"].as_i64(), Some(1));
    let (_, v) = send(&f, Method::GET, "/body-measurements", None).await;
    assert_eq!(v["data"][0]["weight_g"].as_i64(), Some(81_000), "älteste zuerst");

    // Löschen
    let (s, _) = send(&f, Method::DELETE, &format!("/body-measurements/{id}"), None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, _) = send(&f, Method::DELETE, &format!("/body-measurements/{id}"), None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}
