//! Seite Karte (#113): vereinfachte Linien der Aktivitäten, Segmente und Strecken; Auswahl wie in der Statistik, nach
//! Zuschneiden und Zusammenfügen der neue Verlauf, für Zugänge gesperrt.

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

/// Fahrt nach Norden ab (`lat0`, `lon0`): `n` Punkte im Abstand von gut 33 m, `step` Sekunden je Punkt.
fn gpx(name: &str, start: i64, lat0: f64, lon0: f64, n: i64, step: i64) -> Vec<u8> {
    let mut s = format!(
        "<?xml version=\"1.0\"?>\n<gpx version=\"1.1\" creator=\"test\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n\
         <trk><name>{name}</name><type>cycling</type><trkseg>\n"
    );
    for i in 0..n {
        let t = chrono::DateTime::from_timestamp(start + i * step, 0).unwrap();
        s.push_str(&format!(
            "<trkpt lat=\"{:.6}\" lon=\"{:.6}\"><ele>500</ele><time>{}</time></trkpt>\n",
            lat0 + i as f64 * 0.0003,
            lon0,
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

async fn get(f: &Fixture, path: &str) -> Value {
    let (s, v) = send(f, Method::GET, path, None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["data"].clone()
}

fn titles(v: &Value) -> Vec<&str> {
    v["activities"].as_array().unwrap().iter().map(|a| a["title"].as_str().unwrap()).collect()
}

/// Erster und letzter Punkt einer Linie (Breite, Länge), dazu die Punktzahl.
fn ends(line: &Value) -> ((f64, f64), (f64, f64), usize) {
    let mut values = vec![];
    let (mut v, mut shift) = (0i64, 0);
    for c in line.as_str().unwrap().bytes() {
        let b = i64::from(c) - 63;
        v |= (b & 0x1f) << shift;
        shift += 5;
        if b < 0x20 {
            values.push(if v & 1 == 1 { !(v >> 1) } else { v >> 1 });
            (v, shift) = (0, 0);
        }
    }
    let (mut at, mut pts) = ((0, 0), vec![]);
    for d in values.chunks(2) {
        at = (at.0 + d[0], at.1 + d[1]);
        pts.push((at.0 as f64 / 1e5, at.1 as f64 / 1e5));
    }
    (pts[0], *pts.last().unwrap(), pts.len())
}

#[tokio::test]
async fn activities_follow_the_filters_of_the_statistics() {
    let f = fixture().await;
    import(&f, "Alt", gpx("Alt", T0, 47.0, 11.0, 40, 10)).await;
    import(&f, "Neu", gpx("Neu", T0 + 40 * DAY, 47.0, 11.0, 40, 12)).await;

    let all = get(&f, "/api/v1/map/activities").await;
    assert_eq!(titles(&all), ["Neu", "Alt"]);
    assert_eq!(all["without_position"], 0);
    let line = &all["activities"][0]["lines"][0];
    // Gerade Fahrt nach Norden: nur Anfang und Ende bleiben.
    assert_eq!(ends(line), ((47.0, 11.0), (47.0117, 11.0), 2));

    assert_eq!(titles(&get(&f, "/api/v1/map/activities?from=2026-07-01&to=2026-07-31").await), ["Alt"]);
    assert_eq!(titles(&get(&f, "/api/v1/map/activities?sport_class=cycling&from=2026-08-01").await), ["Neu"]);
    assert!(titles(&get(&f, "/api/v1/map/activities?sport_class=running").await).is_empty());
    for bad in ["from=gestern", "sport_class=golf", "bbox=1", "from=2026-08-01&to=2026-07-01"] {
        let (s, _) = send(&f, Method::GET, &format!("/api/v1/map/activities?{bad}"), None).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}");
    }
}

#[tokio::test]
async fn activity_without_position_is_only_counted() {
    let f = fixture().await;
    let xml = String::from_utf8(gpx("Halle", T0, 47.0, 11.0, 40, 10)).unwrap();
    let a = import(&f, "Halle", xml.into_bytes()).await;
    // Ohne gespeicherte Messpunkte, wie bei einer Einheit im Studio
    sqlx::query("DELETE FROM track_sections WHERE activity_id = ?").bind(&a).execute(&f.db.writer).await.unwrap();
    let v = get(&f, "/api/v1/map/activities").await;
    assert!(titles(&v).is_empty());
    assert_eq!(v["without_position"], 1);
}

#[tokio::test]
async fn cut_merge_and_split_show_the_current_course() {
    let f = fixture().await;
    let a = import(&f, "A", gpx("A", T0, 47.0, 11.0, 40, 10)).await;
    let b = import(&f, "B", gpx("B", T0 + 600, 47.02, 11.0, 40, 10)).await;
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    let lines = |v: &Value, id: &str| -> Vec<Value> {
        v["activities"].as_array().unwrap().iter().find(|x| x["id"] == id).map(|x| x["lines"].as_array().unwrap().clone()).unwrap()
    };
    let before = get(&f, "/api/v1/map/activities").await;

    let cut = json!({ "cuts": [{ "section_index": 0, "start_index": 0, "end_index": 9 }] });
    let (s, v) = send(&f, Method::PUT, &format!("/api/v1/activities/{a}/track-edit"), Some(cut)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let after = get(&f, "/api/v1/map/activities").await;
    assert_eq!(ends(&lines(&after, &a)[0]).0, (47.003, 11.0));
    assert_eq!(lines(&after, &b), lines(&before, &b));
    let (s, _) = send(&f, Method::DELETE, &format!("/api/v1/activities/{a}/track-edit"), None).await;
    assert!(s.is_success());
    assert_eq!(get(&f, "/api/v1/map/activities").await, before);

    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    let (s, v) = send(&f, Method::POST, &format!("/api/v1/activities/{a}/merge"), Some(json!({ "with": b }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let merged = get(&f, "/api/v1/map/activities").await;
    assert_eq!(merged["activities"].as_array().unwrap().len(), 1);
    assert_eq!(merged["activities"][0]["lines"].as_array().unwrap().len(), 2);
    let id = merged["activities"][0]["id"].as_str().unwrap().to_string();
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    let (s, v) = send(&f, Method::DELETE, &format!("/api/v1/activities/{id}/merge"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let split = get(&f, "/api/v1/map/activities").await;
    assert_eq!((lines(&split, &a), lines(&split, &b)), (lines(&before, &a), lines(&before, &b)));
}

#[tokio::test]
async fn segments_and_routes_are_separate() {
    let f = fixture().await;
    let a = import(&f, "A", gpx("A", T0, 47.0, 11.0, 40, 10)).await;
    for (name, kind) in [("Anstieg", "segment"), ("Runde", "route")] {
        let body = json!({ "activity_id": a, "name": name, "kind": kind, "sport_class": "cycling", "section_index": 0, "start_index": 5, "end_index": 30 });
        let (s, v) = send(&f, Method::POST, "/api/v1/segments/from-activity", Some(body)).await;
        assert_eq!(s, StatusCode::CREATED, "{v}");
    }
    let v = get(&f, "/api/v1/map/segments").await;
    assert_eq!(v["segments"].as_array().unwrap().len(), 1);
    assert_eq!(v["segments"][0]["name"], "Anstieg");
    assert_eq!(ends(&v["segments"][0]["lines"][0]).0, (47.0015, 11.0));
    let v = get(&f, "/api/v1/map/segments?kind=route&sport_class=cycling").await;
    assert_eq!(v["segments"][0]["name"], "Runde");
    assert_eq!(get(&f, "/api/v1/map/segments?sport_class=running").await["segments"], json!([]));
    for bad in ["kind=weg", "sport_class=studio", "q=x"] {
        let (s, _) = send(&f, Method::GET, &format!("/api/v1/map/segments?{bad}"), None).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{bad}");
    }
}

#[tokio::test]
async fn accesses_never_get_lines() {
    let f = fixture().await;
    let areas = json!({ "name": "HA", "areas": ["activities", "segments", "statistics"] });
    let (s, v) = send(&f, Method::POST, "/api/v1/access-tokens", Some(areas)).await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    for path in ["/api/v1/map/activities", "/api/v1/map/segments"] {
        let req = Request::builder()
            .uri(path)
            .header("host", HOST)
            .header("authorization", format!("Bearer {}", v["data"]["token"].as_str().unwrap()))
            .body(Body::empty())
            .unwrap();
        let (s, e) = common::contract::call_json(&f.app, req).await;
        assert_eq!((s, e["error"]["code"].as_str().unwrap()), (StatusCode::FORBIDDEN, "access_not_allowed"));
    }
}
