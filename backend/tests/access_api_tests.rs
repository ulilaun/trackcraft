//! Zugänge (#150): Verwaltung unter `/access-tokens`, Anfragen mit Bearer-Token nur lesend und nur in den
//! freigegebenen Bereichen, Module sperren mit, Koordinaten nie, Herzfrequenz nur mit Unterschalter, Nutzung je
//! Tag zusammengefasst, Abweisungen einzeln im Audit-Protokoll.

mod common;

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use serde_json::{Value, json};
use trackcraft::api::{self, AppState};
use trackcraft::config::{self, Validated};
use trackcraft::db::Db;
use trackcraft::{jobs, startup};

const HOST: &str = "trackcraft.test";
const ORIGIN: &str = "https://trackcraft.test";
const T0: i64 = 1_782_892_800; // 2026-07-01T08:00:00Z
const DAY: i64 = 86_400;

struct Fixture {
    _dir: tempfile::TempDir,
    cfg: Arc<Validated>,
    app: Router,
    db: Db,
}

async fn fixture() -> Fixture {
    let dir = common::temp();
    let cfg = config::parse(&dir.path().join("t.toml"), &common::config_text(dir.path(), "", "")).unwrap();
    let started = startup::prepare(&cfg).await.unwrap();
    let db = started.db.clone();
    drop(started);
    let cfg = Arc::new(cfg);
    let app = api::router(AppState {
        cfg: cfg.clone(),
        db: db.clone(),
        garmin: Default::default(),
        backup: Default::default(),
        secrets: Default::default(),
    });
    Fixture { _dir: dir, cfg, app, db }
}

fn code(v: &Value) -> &str {
    v["error"]["code"].as_str().unwrap_or("")
}

/// Browser: Host + Origin, optional JSON.
async fn browser(f: &Fixture, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(path).header("host", HOST).header("origin", ORIGIN);
    if body.is_some() {
        req = req.header("content-type", "application/json");
    }
    let req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
    common::contract::call_json(&f.app, req).await
}

/// Programm: Host + Bearer, ohne Origin und Fetch-Metadaten.
async fn token(f: &Fixture, method: Method, path: &str, token: &str) -> (StatusCode, Value) {
    let req = Request::builder()
        .method(method)
        .uri(path)
        .header("host", HOST)
        .header("authorization", format!("Bearer {token}"))
        .body(Body::empty())
        .unwrap();
    common::contract::call_json(&f.app, req).await
}

/// Wie [`token`], mit JSON-Body (ohne Content-Type, den prüft der Browserschutz hier nicht).
async fn token_body(f: &Fixture, method: Method, path: &str, token: &str, body: Value) -> (StatusCode, Value) {
    let req = Request::builder()
        .method(method)
        .uri(path)
        .header("host", HOST)
        .header("authorization", format!("Bearer {token}"))
        .body(Body::from(body.to_string()))
        .unwrap();
    common::contract::call_json(&f.app, req).await
}

async fn get(f: &Fixture, path: &str, t: &str) -> (StatusCode, Value) {
    token(f, Method::GET, path, t).await
}

async fn new_access(f: &Fixture, body: Value) -> (String, String) {
    let (s, v) = browser(f, Method::POST, "/api/v1/access-tokens", Some(body)).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    (v["data"]["id"].as_str().unwrap().to_string(), v["data"]["token"].as_str().unwrap().to_string())
}

/// Fahrt nach Norden mit Herzfrequenz 140.
fn gpx(name: &str, start: i64, n: usize, interval: i64) -> Vec<u8> {
    let mut s = format!(
        "<?xml version=\"1.0\"?>\n<gpx version=\"1.1\" creator=\"test\" xmlns=\"http://www.topografix.com/GPX/1/1\" \
         xmlns:gpxtpx=\"http://www.garmin.com/xmlschemas/TrackPointExtension/v1\">\n<trk><name>{name}</name><type>cycling</type><trkseg>\n"
    );
    for i in 0..n {
        let t = chrono::DateTime::from_timestamp(start + i as i64 * interval, 0).unwrap();
        s.push_str(&format!(
            "<trkpt lat=\"{:.6}\" lon=\"11.000000\"><ele>{}</ele><time>{}</time><extensions><gpxtpx:TrackPointExtension>\
             <gpxtpx:hr>140</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>\n",
            47.0 + i as f64 * 0.0003,
            500 + i,
            t.format("%Y-%m-%dT%H:%M:%SZ")
        ));
    }
    s.push_str("</trkseg></trk></gpx>\n");
    s.into_bytes()
}

const BOUNDARY: &str = "----trackcraft-test";

async fn import(f: &Fixture, name: &str, bytes: &[u8]) -> String {
    let mut body = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(bytes);
    body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
    let req = Request::builder()
        .method(Method::POST)
        .uri("/api/v1/activities/import")
        .header("host", HOST)
        .header("origin", ORIGIN)
        .header("content-type", format!("multipart/form-data; boundary={BOUNDARY}"))
        .body(Body::from(body))
        .unwrap();
    let (s, v) = common::contract::call_json(&f.app, req).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let id = v["data"]["id"].as_str().unwrap().to_string();
    let decision = json!({ "state_token": v["data"]["state_token"], "sessions": [{ "session_index": 0, "action": "import" }] });
    let (s, v) = browser(f, Method::POST, &format!("/api/v1/import/jobs/{id}/confirm"), Some(decision)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    v["data"]["imported_activity_ids"][0].as_str().unwrap().to_string()
}

/// Zwei Fahrten, ein Segment und eine Strecke, Belastung berechnet.
async fn seed(f: &Fixture) -> (String, String, String) {
    let a = import(f, "a.gpx", &gpx("A", T0, 40, 10)).await;
    import(f, "b.gpx", &gpx("B", T0 + DAY, 40, 9)).await;
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    let body =
        json!({ "activity_id": a, "section_index": 0, "start_index": 5, "end_index": 25, "name": "Anstieg", "sport_class": "cycling" });
    let (s, v) = browser(f, Method::POST, "/api/v1/segments/from-activity", Some(body)).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let segment = v["data"]["id"].as_str().unwrap().to_string();
    let body = json!({ "activity_id": a, "section_index": 0, "start_index": 0, "end_index": 39, "name": "Runde", "sport_class": "cycling",
        "kind": "route" });
    let (s, v) = browser(f, Method::POST, "/api/v1/segments/from-activity", Some(body)).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let route = v["data"]["id"].as_str().unwrap().to_string();
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    trackcraft::load::refresh(&f.cfg, &f.db).await.unwrap();
    (a, segment, route)
}

#[tokio::test]
async fn manage_accesses_token_shown_once() {
    let f = fixture().await;
    let (s, v) = browser(&f, Method::GET, "/api/v1/access-tokens", None).await;
    assert_eq!((s, v["data"].clone()), (StatusCode::OK, json!([])));

    let (s, v) = browser(&f, Method::POST, "/api/v1/access-tokens", Some(json!({ "areas": ["activities"] }))).await;
    assert_eq!((s, code(&v)), (StatusCode::BAD_REQUEST, "validation_failed"), "Name ist Pflicht");
    let (s, v) = browser(&f, Method::POST, "/api/v1/access-tokens", Some(json!({ "name": "X", "areas": ["data"] }))).await;
    assert_eq!((s, code(&v)), (StatusCode::BAD_REQUEST, "validation_failed"), "Daten sind kein Bereich");

    let (s, v) =
        browser(&f, Method::POST, "/api/v1/access-tokens", Some(json!({ "name": " Home Assistant ", "areas": ["plan", "activities"] })))
            .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let d = &v["data"];
    let id = d["id"].as_str().unwrap().to_string();
    let tok = d["token"].as_str().unwrap();
    assert_eq!(d["name"], "Home Assistant");
    assert_eq!(d["areas"], json!(["activities", "plan"]));
    assert_eq!(d["heart_rate"], false, "Vorgabe aus");
    assert_eq!(d["plan_write"], false, "Vorgabe aus");
    assert_eq!(d["token_hint"], tok[tok.len() - 4..]);
    assert_eq!(d["last_used_at"], Value::Null);
    let stored: String = sqlx::query_scalar("SELECT token_hash FROM access_tokens").fetch_one(&f.db.reader).await.unwrap();
    assert_ne!(stored, tok, "nur der Hash");

    let (_, v) = browser(&f, Method::GET, "/api/v1/access-tokens", None).await;
    assert_eq!(v["data"].as_array().unwrap().len(), 1);
    assert!(v["data"][0].get("token").is_none(), "Token nie wieder");

    let (s, v) = browser(&f, Method::PATCH, &format!("/api/v1/access-tokens/{id}"), Some(json!({ "heart_rate": true, "areas": [] }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["data"]["heart_rate"].clone(), v["data"]["areas"].clone()), (json!(true), json!([])));
    assert_eq!(v["data"]["name"], "Home Assistant");

    let (s, _) = browser(&f, Method::DELETE, &format!("/api/v1/access-tokens/{id}"), None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, v) = browser(&f, Method::DELETE, &format!("/api/v1/access-tokens/{id}"), None).await;
    assert_eq!((s, code(&v)), (StatusCode::NOT_FOUND, "access_not_found"));
}

#[tokio::test]
async fn token_reads_only_granted_areas() {
    let f = fixture().await;
    let (a, segment, route) = seed(&f).await;
    let (id, t) = new_access(&f, json!({ "name": "Claude", "areas": ["activities", "segments", "statistics", "form", "health"] })).await;

    // Ohne Origin und Fetch-Metadaten lesbar
    let (s, v) = get(&f, "/api/v1/activities", &t).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["data"].as_array().unwrap().len(), 2);
    let (s, _) = get(&f, &format!("/api/v1/activities/{a}"), &t).await;
    assert_eq!(s, StatusCode::OK);
    for path in [
        "/api/v1/stats",
        "/api/v1/stats/periods",
        "/api/v1/stats/dashboard",
        "/api/v1/form",
        "/api/v1/seasons",
        "/api/v1/body-measurements",
        "/api/v1/version",
    ] {
        let (s, v) = get(&f, path, &t).await;
        assert_eq!(s, StatusCode::OK, "{path}: {v}");
    }

    // Host bleibt Pflicht
    let req = Request::builder()
        .uri("/api/v1/activities")
        .header("host", "192.168.178.50")
        .header("authorization", format!("Bearer {t}"))
        .body(Body::empty())
        .unwrap();
    let (s, v) = common::contract::call_json(&f.app, req).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "host_not_allowed"));

    // Nie: Tracks, Originale, GPX, Export, Sicherung, Einstellungen, Zugänge
    for path in [
        format!("/api/v1/activities/{a}/track"),
        format!("/api/v1/activities/{a}/original"),
        format!("/api/v1/activities/{a}/gpx"),
        format!("/api/v1/segments/{segment}/track"),
        "/api/v1/export".to_string(),
        "/api/v1/backups".to_string(),
        "/api/v1/garmin".to_string(),
        "/api/v1/modules".to_string(),
        "/api/v1/hr-zones".to_string(),
        "/api/v1/access-tokens".to_string(),
    ] {
        let (s, v) = get(&f, &path, &t).await;
        assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_not_allowed"), "{path}");
    }

    // Nur lesend
    let (s, v) = token(&f, Method::DELETE, &format!("/api/v1/activities/{a}"), &t).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_read_only"));
    let (s, _) = browser(&f, Method::GET, &format!("/api/v1/activities/{a}"), None).await;
    assert_eq!(s, StatusCode::OK, "nichts gelöscht");

    // Plan nicht freigegeben
    let (s, v) = get(&f, "/api/v1/plan", &t).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_area_not_granted"));

    // Segmente ja, Strecken nein
    let (s, v) = get(&f, &format!("/api/v1/segments/{segment}"), &t).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["data"]["start"], Value::Null, "keine Koordinaten");
    assert_eq!(v["data"]["end"], Value::Null);
    let (s, _) = get(&f, &format!("/api/v1/segments/{segment}/leaderboard"), &t).await;
    assert_eq!(s, StatusCode::OK);
    let (s, v) = get(&f, &format!("/api/v1/segments/{route}/leaderboard"), &t).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_area_not_granted"));
    let (s, v) = get(&f, "/api/v1/segments", &t).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_kind_required"));
    let (s, v) = get(&f, "/api/v1/segments?kind=segment", &t).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["data"].as_array().unwrap().len(), 1);
    assert_eq!(v["data"][0]["start"], Value::Null);
    let (s, _) = get(&f, "/api/v1/segments?kind=route", &t).await;
    assert_eq!(s, StatusCode::FORBIDDEN);

    // Module sperren mit
    let (s, _) = browser(&f, Method::PATCH, "/api/v1/modules", Some(json!({ "form": false }))).await;
    assert_eq!(s, StatusCode::OK);
    let (s, v) = get(&f, "/api/v1/form", &t).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_area_disabled"));

    // Falsches und widerrufenes Token
    let (s, v) = get(&f, "/api/v1/activities", "tc_falsch").await;
    assert_eq!((s, code(&v)), (StatusCode::UNAUTHORIZED, "token_invalid"));
    let req = Request::builder()
        .uri("/api/v1/activities")
        .header("host", HOST)
        .header("authorization", "Basic eDp5")
        .body(Body::empty())
        .unwrap();
    let (s, _) = common::contract::call_json(&f.app, req).await;
    assert_eq!(s, StatusCode::UNAUTHORIZED);

    // Nutzung je Tag zusammengefasst, zuletzt benutzt gesetzt
    let (s, v) = browser(&f, Method::GET, &format!("/api/v1/access-tokens/{id}/usage"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let rows = v["data"].as_array().unwrap();
    let list = rows.iter().find(|r| r["operation"] == "GET /activities").unwrap();
    assert_eq!(list["count"], 1);
    let seg = rows.iter().find(|r| r["operation"] == "GET /segments/{id}").unwrap();
    assert_eq!(seg["count"], 1);
    assert!(rows.iter().all(|r| r["operation"] != "DELETE /activities/{id}"), "Abweisungen zählen nicht als Nutzung");
    let (_, v) = browser(&f, Method::GET, "/api/v1/access-tokens", None).await;
    assert_ne!(v["data"][0]["last_used_at"], Value::Null);

    // Abweisungen einzeln im Audit-Protokoll, ohne Token
    let audit: Vec<(Option<String>, String)> =
        sqlx::query_as("SELECT object_id, details FROM audit_log WHERE action = 'access' ORDER BY at_ms")
            .fetch_all(&f.db.reader)
            .await
            .unwrap();
    assert!(audit.iter().any(|(o, d)| o.as_deref() == Some(id.as_str()) && d.contains("access_read_only")));
    assert!(audit.iter().any(|(o, d)| o.is_none() && d.contains("token_invalid")));
    assert!(audit.iter().all(|(_, d)| !d.contains(&t)));

    let (s, _) = browser(&f, Method::DELETE, &format!("/api/v1/access-tokens/{id}"), None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let (s, v) = get(&f, "/api/v1/activities", &t).await;
    assert_eq!((s, code(&v)), (StatusCode::UNAUTHORIZED, "token_invalid"), "widerrufen");
}

#[tokio::test]
async fn heart_rate_only_with_switch() {
    let f = fixture().await;
    let (a, segment, _) = seed(&f).await;
    let (id, t) =
        new_access(&f, json!({ "name": "HA", "areas": ["activities", "segments", "routes", "statistics", "form", "plan"] })).await;

    let (_, browser_view) = browser(&f, Method::GET, &format!("/api/v1/activities/{a}"), None).await;
    assert_eq!(browser_view["data"]["avg_heart_rate_bpm"], 140);
    assert_ne!(browser_view["data"]["load"], Value::Null);

    let (s, v) = get(&f, &format!("/api/v1/activities/{a}"), &t).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    for key in ["avg_heart_rate_bpm", "heart_rate_origin", "load", "load_method", "training_load"] {
        assert_eq!(v["data"][key], Value::Null, "{key}");
    }
    assert_eq!(v["data"]["distance_m"], browser_view["data"]["distance_m"]);
    let (_, v) = get(&f, &format!("/api/v1/segments/{segment}/leaderboard"), &t).await;
    assert_eq!(v["data"][0]["avg_heart_rate_bpm"], Value::Null);
    let (_, v) = get(&f, "/api/v1/segments", &t).await;
    assert_eq!(v["data"].as_array().unwrap().len(), 2, "beide Arten ohne kind");
    for path in ["/api/v1/activities", "/api/v1/stats", "/api/v1/stats/dashboard", "/api/v1/form", "/api/v1/plan"] {
        let (s, v) = get(&f, path, &t).await;
        assert_eq!(s, StatusCode::OK, "{path}: {v}");
    }

    let (s, _) = browser(&f, Method::PATCH, &format!("/api/v1/access-tokens/{id}"), Some(json!({ "heart_rate": true }))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, v) = get(&f, &format!("/api/v1/activities/{a}"), &t).await;
    assert_eq!(v["data"]["avg_heart_rate_bpm"], 140);
    assert_eq!(v["data"]["load"], browser_view["data"]["load"]);
}

/// #180: „Darf planen“ öffnet genau das Anlegen, Ändern und Löschen einzelner offener Einheiten.
#[tokio::test]
async fn plan_write_covers_single_open_units_only() {
    let f = fixture().await;
    let (a, _, _) = seed(&f).await;
    let unit =
        json!({ "date": "2026-07-10", "sport_class": "cycling", "title": "Locker", "mode": "zones", "zone_minutes": [10, 50, 0, 0, 0] });
    let units = "/api/v1/plan/units";

    // Ohne Schalter, ohne Bereich und mit ausgeschaltetem Modul gesperrt
    let (_, reader) = new_access(&f, json!({ "name": "Liest", "areas": ["plan"] })).await;
    let (s, v) = token_body(&f, Method::POST, units, &reader, unit.clone()).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_read_only"));
    let (_, no_area) = new_access(&f, json!({ "name": "Ohne Plan", "areas": ["activities"], "plan_write": true })).await;
    let (s, v) = token_body(&f, Method::POST, units, &no_area, unit.clone()).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_area_not_granted"));
    let (_, v) = get(&f, "/api/v1/access", &no_area).await;
    assert_eq!(v["data"]["plan_write"], false, "ohne Bereich wirkungslos");
    let (_, t) = new_access(&f, json!({ "name": "Claude", "areas": ["plan", "activities"], "plan_write": true })).await;
    browser(&f, Method::PATCH, "/api/v1/modules", Some(json!({ "plan": false }))).await;
    let (s, v) = token_body(&f, Method::POST, units, &t, unit.clone()).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_area_disabled"));
    browser(&f, Method::PATCH, "/api/v1/modules", Some(json!({ "plan": true }))).await;
    let (_, v) = get(&f, "/api/v1/access", &t).await;
    assert_eq!(v["data"]["plan_write"], true);

    // Anlegen, verschieben, löschen
    let (s, v) = token_body(&f, Method::POST, units, &t, unit.clone()).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let id = v["data"]["id"].as_str().unwrap().to_string();
    let (s, v) = token_body(&f, Method::PATCH, &format!("{units}/{id}"), &t, json!({ "date": "2026-07-12" })).await;
    assert_eq!((s, v["data"]["date"].clone()), (StatusCode::OK, json!("2026-07-12")));
    let (s, _) = token(&f, Method::DELETE, &format!("{units}/{id}"), &t).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    let logged: Vec<String> = sqlx::query_scalar(
        "SELECT json_extract(details, '$.operation') || ' ' || json_extract(details, '$.date') FROM audit_log
         WHERE action = 'access' AND outcome = 'ok' AND json_extract(details, '$.unit_id') = ? ORDER BY at_ms, id",
    )
    .bind(&id)
    .fetch_all(&f.db.reader)
    .await
    .unwrap();
    assert_eq!(
        logged,
        ["POST /plan/units 2026-07-10", "PATCH /plan/units/{id} 2026-07-12", "DELETE /plan/units/{id} 2026-07-12"],
        "jede Änderung im Protokoll"
    );

    // Keine Serien
    let mut series = unit.clone();
    series["repeat"] = json!({ "every_weeks": 1, "until": "2026-07-31" });
    let (s, v) = token_body(&f, Method::POST, units, &t, series.clone()).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_single_unit_only"));
    let (s, v) = browser(&f, Method::POST, units, Some(series)).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    let first = v["data"]["id"].as_str().unwrap().to_string();
    let path = format!("{units}/{first}");
    let repeat = json!({ "repeat": { "every_weeks": 1, "until": "2026-08-31" } });
    let (s, v) = token_body(&f, Method::PATCH, &path, &t, repeat).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_single_unit_only"));
    let (s, v) = token_body(&f, Method::PATCH, &format!("{path}?scope=following"), &t, json!({ "title": "X" })).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_single_unit_only"));
    let (s, v) = token(&f, Method::DELETE, &format!("{path}?scope=following"), &t).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_single_unit_only"));

    // Verknüpfte Einheiten bleiben
    let (s, v) = browser(&f, Method::PUT, &format!("{path}/activity"), Some(json!({ "activity_id": a }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s, v) = token_body(&f, Method::PATCH, &path, &t, json!({ "title": "X" })).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_unit_done"));
    let (s, v) = token(&f, Method::DELETE, &path, &t).await;
    assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_unit_done"));
    let (s, _) = browser(&f, Method::PATCH, &path, Some(json!({ "title": "Im Browser" }))).await;
    assert_eq!(s, StatusCode::OK, "im Browser weiter änderbar");

    // Alles andere bleibt gesperrt
    for (method, path) in [
        (Method::DELETE, format!("{path}/activity")),
        (Method::POST, format!("{path}/decline")),
        (Method::POST, "/api/v1/plan/goals".to_string()),
        (Method::POST, "/api/v1/plan/templates".to_string()),
        (Method::POST, "/api/v1/plan/suggestion/apply".to_string()),
        (Method::PATCH, format!("/api/v1/activities/{a}")),
        (Method::DELETE, format!("/api/v1/activities/{a}")),
        (Method::PATCH, "/api/v1/modules".to_string()),
    ] {
        let (s, v) = token_body(&f, method.clone(), &path, &t, json!({})).await;
        assert_eq!((s, code(&v)), (StatusCode::FORBIDDEN, "access_read_only"), "{method} {path}");
    }
}

/// Inhalt eines Einrichtungscodes, wie ihn die Home-Assistant-Integration liest (#151).
fn decode_setup(code: &str) -> Value {
    use base64::Engine;
    let text = code.strip_prefix("tcsetup1.").unwrap();
    serde_json::from_slice(&base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(text).unwrap()).unwrap()
}

#[tokio::test]
async fn setup_code_holds_address_token_and_ca() {
    // Ohne [tls] (Reverse Proxy) kennt TrackCraft keine CA.
    let f = fixture().await;
    let (_, v) = browser(&f, Method::POST, "/api/v1/access-tokens", Some(json!({ "name": "HA" }))).await;
    let setup = &v["data"]["setup"];
    assert_eq!(setup["ca_included"], false);
    assert_eq!(decode_setup(setup["code"].as_str().unwrap()), json!({ "url": ORIGIN, "token": v["data"]["token"], "ca": null }));

    // Mit dem Zertifikat aus dem Setup steckt die CA darin.
    let dir = common::temp();
    let files = trackcraft::cert::Managed::in_config_dir(dir.path());
    trackcraft::cert::ensure(&files, &[HOST.to_string()], false, "TEST").unwrap();
    let mut cfg = (*f.cfg).clone();
    cfg.raw.tls = Some(config::TlsSection { cert_file: files.server_cert.clone(), key_file: files.server_key.clone() });
    let app = api::router(AppState {
        cfg: Arc::new(cfg),
        db: f.db.clone(),
        garmin: Default::default(),
        backup: Default::default(),
        secrets: Default::default(),
    });
    let with_tls = Fixture { app, ..f };
    let (_, v) = browser(&with_tls, Method::POST, "/api/v1/access-tokens", Some(json!({ "name": "HA 2" }))).await;
    let setup = &v["data"]["setup"];
    assert_eq!(setup["ca_included"], true);
    let ca = decode_setup(setup["code"].as_str().unwrap())["ca"].as_str().unwrap().to_string();
    assert_eq!(ca, std::fs::read_to_string(&files.ca_cert).unwrap().replace("\r\n", "\n"));

    // Danach nie wieder: weder Liste noch Änderung nennen den Code.
    let (_, v) = browser(&with_tls, Method::GET, "/api/v1/access-tokens", None).await;
    assert!(!v.to_string().contains("tcsetup1."));
}
