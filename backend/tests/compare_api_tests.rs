//! Zwei Aktivitäten vergleichen (#107): Vorschläge (gleiche Strecke zuerst, dann ähnlich lang) und Streckenvergleich
//! mit Vorsprung/Rückstand und Zwischenzeiten.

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
    let text = common::config_text(dir.path(), "", "");
    let cfg = Arc::new(config::parse(&dir.path().join("t.toml"), &text).unwrap());
    let started = startup::prepare(&cfg).await.unwrap();
    let db = started.db.clone();
    drop(started);
    let app = api::router(AppState {
        cfg: cfg.clone(),
        db: db.clone(),
        garmin: Default::default(),
        backup: Default::default(),
        secrets: Default::default(),
    });
    Fixture { _dir: dir, cfg, app, db }
}

async fn send(f: &Fixture, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method.clone()).uri(path).header("host", HOST);
    if method != Method::GET {
        req = req.header("origin", ORIGIN).header("content-type", "application/json");
    }
    let req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
    common::contract::call_json(&f.app, req).await
}

/// Fahrt nach Norden ab `lat0`: `n` Punkte im Abstand von gut 33 m, `step` Sekunden je Punkt.
fn gpx(name: &str, start: i64, lat0: f64, n: i64, step: i64) -> Vec<u8> {
    let mut s = format!(
        "<?xml version=\"1.0\"?>\n<gpx version=\"1.1\" creator=\"test\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n\
         <trk><name>{name}</name><type>cycling</type><trkseg>\n"
    );
    for i in 0..n {
        let t = chrono::DateTime::from_timestamp(start + i * step, 0).unwrap();
        s.push_str(&format!(
            "<trkpt lat=\"{:.6}\" lon=\"11.000000\"><ele>500</ele><time>{}</time></trkpt>\n",
            lat0 + i as f64 * 0.0003,
            t.format("%Y-%m-%dT%H:%M:%SZ"),
        ));
    }
    s.push_str("</trkseg></trk></gpx>\n");
    s.into_bytes()
}

const BOUNDARY: &str = "----trackcraft-test";

async fn import(f: &Fixture, name: &str, data: Vec<u8>) -> String {
    let mut body = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}.gpx\"\r\nContent-Type: application/octet-stream\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(&data);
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
    let (s, v) = send(f, Method::POST, &format!("/api/v1/import/jobs/{id}/confirm"), Some(decision)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    v["data"]["imported_activity_ids"][0].as_str().unwrap().to_string()
}

async fn route(f: &Fixture, activity: &str, name: &str, start: i64, end: i64) -> String {
    let body = json!({ "activity_id": activity, "section_index": 0, "start_index": start, "end_index": end, "name": name,
                       "sport_class": "cycling", "kind": "route" });
    let (s, v) = send(f, Method::POST, "/api/v1/segments/from-activity", Some(body)).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    v["data"]["id"].as_str().unwrap().to_string()
}

#[tokio::test]
async fn candidates_and_route_comparison() {
    let f = fixture().await;
    // A und B gleiche Strecke, B fährt langsamer (12 s statt 10 s je Punkt); C weit weg, 90 % so lang; D viel kürzer
    let a = import(&f, "A", gpx("A", T0, 47.0, 40, 10)).await;
    let b = import(&f, "B", gpx("B", T0 + DAY, 47.0, 40, 12)).await;
    let c = import(&f, "C", gpx("C", T0 + 2 * DAY, 48.0, 36, 10)).await;
    let d = import(&f, "D", gpx("D", T0 + 3 * DAY, 49.0, 10, 10)).await;
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    let long = route(&f, &a, "Lang", 2, 37).await;
    let short = route(&f, &a, "Kurz", 5, 20).await;
    jobs::run_all(&f.cfg, &f.db).await.unwrap();

    // Vorschläge: B auf gleicher Strecke, dann C ähnlich lang; D nicht, A selbst nicht
    let (s, v) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/compare-candidates"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let list = v["data"].as_array().unwrap();
    let ids: Vec<(&str, &str)> = list.iter().map(|x| (x["activity"]["id"].as_str().unwrap(), x["reason"].as_str().unwrap())).collect();
    assert_eq!(ids, [(b.as_str(), "same_route"), (c.as_str(), "similar")]);
    assert!(list[0]["route"]["name"].is_string());
    assert_eq!(list[1]["route"], Value::Null);
    let _ = d;

    // Streckenvergleich: beide Strecken gemeinsam, längste zuerst gewählt
    let (s, v) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/compare/{b}"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let data = &v["data"];
    let names: Vec<&str> = data["routes"].as_array().unwrap().iter().map(|r| r["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["Lang", "Kurz"]);
    let r = &data["route"];
    assert_eq!(r["id"].as_str(), Some(long.as_str()));
    let (da, db) = (r["a"]["duration_ms"].as_i64().unwrap(), r["b"]["duration_ms"].as_i64().unwrap());
    assert!((340_000..=360_000).contains(&da), "{da}");
    assert!((db - da * 12 / 10).abs() <= 2_000, "{da} {db}");
    // Kurve: beginnt bei 0, B fällt gleichmäßig zurück, am Ende genau der Unterschied der Dauer
    let xs = r["delta"]["distance_m"].as_array().unwrap();
    let ds: Vec<i64> = r["delta"]["delta_ms"].as_array().unwrap().iter().map(|x| x.as_i64().unwrap()).collect();
    assert_eq!(xs.len(), ds.len());
    assert_eq!((xs[0].as_f64(), ds[0]), (Some(0.0), 0));
    assert_eq!(ds.last().copied(), Some(db - da));
    assert!(ds.windows(2).all(|w| w[1] >= w[0] - 500), "{ds:?}");
    // Zwischenzeiten: ein voller Kilometer und der Rest; Summe = Dauer
    let splits = r["splits"].as_array().unwrap();
    assert_eq!(splits.len(), 2);
    assert_eq!(splits[0]["to_m"].as_f64(), Some(1000.0));
    let sum = |k: &str| splits.iter().map(|s| s[k].as_i64().unwrap()).sum::<i64>();
    assert_eq!((sum("a_ms"), sum("b_ms")), (da, db));

    // Andere gemeinsame Strecke wählen
    let (s, v) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/compare/{b}?route_id={short}"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["data"]["route"]["name"], "Kurz");

    // Ohne gemeinsame Strecke: nur leere Liste
    let (s, v) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/compare/{c}"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["data"], json!({ "routes": [], "route": null }));

    // Fehler: Strecke nicht gemeinsam, gleiche Aktivität, unbekannter Parameter, unbekannte Aktivität
    let (s, v) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/compare/{c}?route_id={long}"), None).await;
    assert_eq!((s, v["error"]["details"]["fields"][0]["code"].as_str()), (StatusCode::BAD_REQUEST, Some("not_common")), "{v}");
    let (s, _) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/compare/{a}"), None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/compare/{b}?x=1"), None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let missing = "00000000-0000-4000-8000-000000000000";
    let (s, _) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/compare/{missing}"), None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = send(&f, Method::GET, &format!("/api/v1/activities/{missing}/compare-candidates"), None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}
