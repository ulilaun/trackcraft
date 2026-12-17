//! Aktivitäten zusammenfügen (#132): Kandidaten, Kennzahlen, Segment über die Stoppstelle, ZIP der Originale,
//! Dublettenprüfung, schrittweise mehrere Teile, Wieder trennen, Sperren und Löschen.

mod common;

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode, header};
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

/// Teil einer Fahrt nach Norden: Punkte `from..to` der Strecke (gut 33 m Abstand), alle 10 s ab `start`, Puls `hr`.
fn gpx(name: &str, start: i64, from: i64, to: i64, hr: i64) -> Vec<u8> {
    let mut s = format!(
        "<?xml version=\"1.0\"?>\n<gpx version=\"1.1\" creator=\"test\" xmlns=\"http://www.topografix.com/GPX/1/1\" \
         xmlns:gpxtpx=\"http://www.garmin.com/xmlschemas/TrackPointExtension/v1\">\n<trk><name>{name}</name><type>cycling</type><trkseg>\n"
    );
    for i in from..to {
        let t = chrono::DateTime::from_timestamp(start + (i - from) * 10, 0).unwrap();
        s.push_str(&format!(
            "<trkpt lat=\"{:.6}\" lon=\"11.000000\"><ele>{}</ele><time>{}</time>\
             <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>{hr}</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>\n",
            47.0 + i as f64 * 0.0003,
            500 + i,
            t.format("%Y-%m-%dT%H:%M:%SZ"),
        ));
    }
    s.push_str("</trkseg></trk></gpx>\n");
    s.into_bytes()
}

const BOUNDARY: &str = "----trackcraft-test";

async fn upload(f: &Fixture, name: &str, bytes: &[u8]) -> Value {
    let mut body = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}.gpx\"\r\nContent-Type: application/octet-stream\r\n\r\n"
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
    v["data"].clone()
}

async fn import(f: &Fixture, name: &str, bytes: &[u8]) -> String {
    let job = upload(f, name, bytes).await;
    let id = job["id"].as_str().unwrap();
    let decision = json!({ "state_token": job["state_token"], "sessions": [{ "session_index": 0, "action": "import" }] });
    let (s, v) = send(f, Method::POST, &format!("/api/v1/import/jobs/{id}/confirm"), Some(decision)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    v["data"]["imported_activity_ids"][0].as_str().unwrap().to_string()
}

async fn activity(f: &Fixture, id: &str) -> (StatusCode, Value) {
    let (s, v) = send(f, Method::GET, &format!("/api/v1/activities/{id}"), None).await;
    (s, v["data"].clone())
}

async fn efforts(f: &Fixture, id: &str) -> Vec<Value> {
    let (s, v) = send(f, Method::GET, &format!("/api/v1/activities/{id}/efforts"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["data"].as_array().unwrap().clone()
}

async fn candidates(f: &Fixture, id: &str) -> Value {
    let (s, v) = send(f, Method::GET, &format!("/api/v1/activities/{id}/merge-candidates"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["data"].clone()
}

async fn merge(f: &Fixture, id: &str, with: &str) -> (StatusCode, Value) {
    send(f, Method::POST, &format!("/api/v1/activities/{id}/merge"), Some(json!({ "with": with }))).await
}

fn error_code(v: &Value) -> &str {
    v["error"]["details"]["fields"][0]["code"].as_str().unwrap_or_default()
}

async fn count(f: &Fixture) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM activities").fetch_one(&f.db.reader).await.unwrap()
}

#[tokio::test]
async fn merge_segment_over_stop_download_and_split() {
    let f = fixture().await;
    // Erster Teil Punkte 0–39 (390 s, Puls 120), Stopp, 210 s Pause, zweiter Teil 40–79 (390 s, Puls 150)
    let a = import(&f, "A", &gpx("A", T0, 0, 40, 120)).await;
    let b_file = gpx("B", T0 + 600, 40, 80, 150);
    let b = import(&f, "B", &b_file).await;
    // Ganze Strecke an einem anderen Tag, daraus ein Segment über die Stoppstelle (Punkte 30–50)
    let c = import(&f, "C", &gpx("C", T0 + DAY, 0, 80, 130)).await;
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    let (s, v) = send(
        &f,
        Method::POST,
        "/api/v1/segments/from-activity",
        Some(
            json!({ "activity_id": c, "section_index": 0, "start_index": 30, "end_index": 50, "name": "Stopp", "sport_class": "cycling" }),
        ),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    assert!(efforts(&f, &a).await.is_empty() && efforts(&f, &b).await.is_empty());

    let (_, before_a) = activity(&f, &a).await;
    let (_, before_b) = activity(&f, &b).await;
    assert_eq!(before_a["merge"], Value::Null);

    // Kandidaten: A hat B als Nachfolger, B hat A als Vorgänger; C liegt zu weit weg
    let ca = candidates(&f, &a).await;
    assert_eq!((ca["previous"].clone(), ca["next"]["id"].as_str()), (Value::Null, Some(b.as_str())));
    assert_eq!((ca["next"]["gap_ms"].as_i64(), ca["next"]["blocked_reason"].clone()), (Some(210_000), Value::Null));
    let cb = candidates(&f, &b).await;
    assert_eq!((cb["previous"]["id"].as_str(), cb["next"].clone()), (Some(a.as_str()), Value::Null));

    // Vom zweiten Teil aus: die frühere Aktivität bleibt
    let (s, v) = merge(&f, &b, &a).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let d = &v["data"];
    assert_eq!(d["id"].as_str(), Some(a.as_str()));
    assert_eq!(d["merge"]["part_count"], 2);
    assert_eq!((&d["title"], &d["start_time"]), (&before_a["title"], &before_a["start_time"]));
    // Pause zählt nicht
    assert_eq!(d["total_time_ms"].as_i64(), Some(780_000));
    let dist = before_a["distance_m"].as_f64().unwrap() + before_b["distance_m"].as_f64().unwrap();
    assert!((d["distance_m"].as_f64().unwrap() - dist).abs() < 0.01);
    assert_eq!(d["avg_heart_rate_bpm"], 135);
    assert_eq!((d["section_count"].as_i64(), d["point_count"].as_i64()), (Some(2), Some(80)));
    assert_eq!(activity(&f, &b).await.0, StatusCode::NOT_FOUND);
    assert_eq!(count(&f).await, 2);

    // Segment über die Stoppstelle wird jetzt gefunden, die Pause zählt mit (wie ein Timer-Stopp)
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    let e = efforts(&f, &a).await;
    assert_eq!(e.len(), 1, "{e:?}");
    // Punkt 30 bei 300 s bis Punkt 50 bei 700 s, darin 210 s Pause
    assert_eq!(e[0]["duration_ms"].as_i64(), Some(400_000));

    // Original: ZIP mit beiden Dateien
    let req = Request::builder().uri(format!("/api/v1/activities/{a}/original")).header("host", HOST).body(Body::empty()).unwrap();
    let (s, h, bytes) = common::contract::call(&f.app, req).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(h.get(header::CONTENT_TYPE).unwrap(), "application/zip");
    let zip = zip::ZipArchive::new(std::io::Cursor::new(bytes.to_vec())).unwrap();
    assert_eq!(zip.len(), 2);

    // Dieselbe Datei des zweiten Teils noch einmal: schon vorhanden, in der zusammengefügten Aktivität
    let job = upload(&f, "B-kopie", &b_file).await;
    assert_eq!(job["sessions"][0]["state"], "locked_existing");
    assert_eq!(job["sessions"][0]["existing_activity_id"].as_str(), Some(a.as_str()));

    // Wieder trennen: beide wie vorher, B mit alter ID
    let (s, v) = send(&f, Method::DELETE, &format!("/api/v1/activities/{a}/merge"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let (s2, after_b) = activity(&f, &b).await;
    assert_eq!(s2, StatusCode::OK);
    for k in
        ["title", "start_time", "total_time_ms", "total_time_origin", "distance_m", "avg_heart_rate_bpm", "section_count", "point_count"]
    {
        assert_eq!(v["data"][k], before_a[k], "A {k}");
        assert_eq!(after_b[k], before_b[k], "B {k}");
    }
    assert_eq!(v["data"]["merge"], Value::Null);
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    assert!(efforts(&f, &a).await.is_empty() && efforts(&f, &b).await.is_empty());
    // zweimal ist kein Fehler
    let (s, _) = send(&f, Method::DELETE, &format!("/api/v1/activities/{a}/merge"), None).await;
    assert_eq!(s, StatusCode::OK);
}

#[tokio::test]
async fn three_parts_step_by_step_and_delete() {
    let f = fixture().await;
    let a = import(&f, "A", &gpx("A", T0, 0, 40, 120)).await;
    let b = import(&f, "B", &gpx("B", T0 + 600, 40, 80, 120)).await;
    let c_file = gpx("C", T0 + 1200, 80, 120, 120);
    let c = import(&f, "C", &c_file).await;

    // Erst B mit C, dann A mit dem zusammengefügten B: drei Teile
    let (s, v) = merge(&f, &b, &c).await;
    assert_eq!((s, v["data"]["id"].as_str()), (StatusCode::OK, Some(b.as_str())), "{v}");
    let (s, v) = merge(&f, &a, &b).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let d = &v["data"];
    assert_eq!((d["merge"]["part_count"].as_i64(), d["section_count"].as_i64()), (Some(3), Some(3)));
    assert_eq!(d["total_time_ms"].as_i64(), Some(1_170_000));
    assert_eq!(count(&f).await, 1);

    let (s, _) = send(&f, Method::DELETE, &format!("/api/v1/activities/{a}/merge"), None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(count(&f).await, 3);
    for id in [&a, &b, &c] {
        let (s, d) = activity(&f, id).await;
        assert_eq!((s, d["total_time_ms"].as_i64(), d["merge"].clone()), (StatusCode::OK, Some(390_000), Value::Null));
    }

    // Zusammengefügt löschen: die Originale der Teile entfallen mit, die Datei ist wieder importierbar
    merge(&f, &a, &b).await;
    merge(&f, &a, &c).await;
    let (s, _) = send(&f, Method::DELETE, &format!("/api/v1/activities/{a}"), None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);
    assert_eq!(count(&f).await, 0);
    let files: i64 = sqlx::query_scalar("SELECT count(*) FROM original_files").fetch_one(&f.db.reader).await.unwrap();
    assert_eq!(files, 0);
    let job = upload(&f, "C-neu", &c_file).await;
    assert_eq!(job["sessions"][0]["state"], "selectable");
}

#[tokio::test]
async fn merge_is_refused_where_it_does_not_fit() {
    let f = fixture().await;
    let a = import(&f, "A", &gpx("A", T0, 0, 40, 120)).await;
    // überschneidet sich mit A: Dublette, kein Kandidat
    let dup = import(&f, "Dublette", &gpx("D", T0 + 100, 0, 40, 120)).await;
    let (s, v) = merge(&f, &a, &dup).await;
    assert_eq!((s, error_code(&v)), (StatusCode::BAD_REQUEST, "overlap"), "{v}");
    assert_eq!(candidates(&f, &a).await["next"], Value::Null);
    send(&f, Method::DELETE, &format!("/api/v1/activities/{dup}"), None).await;

    let b = import(&f, "B", &gpx("B", T0 + 600, 40, 80, 120)).await;
    let late = import(&f, "Abends", &gpx("E", T0 + 8 * 3600, 0, 40, 120)).await;
    // nicht direkt hintereinander
    let (s, v) = merge(&f, &a, &late).await;
    assert_eq!((s, error_code(&v)), (StatusCode::BAD_REQUEST, "not_a_neighbour"), "{v}");
    // Pause über 6 h
    let (s, v) = merge(&f, &b, &late).await;
    assert_eq!((s, error_code(&v)), (StatusCode::BAD_REQUEST, "gap_too_long"), "{v}");
    let (s, v) = merge(&f, &a, &a).await;
    assert_eq!((s, error_code(&v)), (StatusCode::BAD_REQUEST, "not_a_neighbour"), "{v}");

    // geschnittener Teil: erst Original wiederherstellen
    let cut = json!({ "cuts": [{ "section_index": 0, "start_index": 0, "end_index": 1 }] });
    let (s, _) = send(&f, Method::PUT, &format!("/api/v1/activities/{b}/track-edit"), Some(cut)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(candidates(&f, &a).await["next"]["blocked_reason"], "track_edited");
    let (s, v) = merge(&f, &a, &b).await;
    assert_eq!((s, error_code(&v)), (StatusCode::BAD_REQUEST, "track_edited"), "{v}");

    let (s, _) = merge(&f, "00000000-0000-7000-8000-000000000000", &a).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, v) = merge(&f, &a, "00000000-0000-7000-8000-000000000000").await;
    assert_eq!((s, error_code(&v)), (StatusCode::BAD_REQUEST, "not_found"), "{v}");
    let (s, _) = send(&f, Method::POST, &format!("/api/v1/activities/{a}/merge"), Some(json!({ "with": b, "x": 1 }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    assert_eq!(count(&f).await, 3);
}
