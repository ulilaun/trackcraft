//! Track bearbeiten (#106): Start/Ende abschneiden, Abschnitt ausschneiden (Lücke), neue Kennzahlen, Segmentwertung
//! über die Lücke, Markierung der Versuche, Original wiederherstellen, Prüfung der Eingabe.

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

/// Fahrt nach Norden: 40 Punkte im Abstand von gut 33 m und 10 s, Höhe steigt je Punkt um 1 m, Puls 100 + i.
fn gpx(name: &str, start: i64) -> Vec<u8> {
    let mut s = format!(
        "<?xml version=\"1.0\"?>\n<gpx version=\"1.1\" creator=\"test\" xmlns=\"http://www.topografix.com/GPX/1/1\" \
         xmlns:gpxtpx=\"http://www.garmin.com/xmlschemas/TrackPointExtension/v1\">\n<trk><name>{name}</name><type>cycling</type><trkseg>\n"
    );
    for i in 0..40 {
        let t = chrono::DateTime::from_timestamp(start + i * 10, 0).unwrap();
        s.push_str(&format!(
            "<trkpt lat=\"{:.6}\" lon=\"11.000000\"><ele>{}</ele><time>{}</time>\
             <extensions><gpxtpx:TrackPointExtension><gpxtpx:hr>{}</gpxtpx:hr></gpxtpx:TrackPointExtension></extensions></trkpt>\n",
            47.0 + i as f64 * 0.0003,
            500 + i,
            t.format("%Y-%m-%dT%H:%M:%SZ"),
            100 + i,
        ));
    }
    s.push_str("</trkseg></trk></gpx>\n");
    s.into_bytes()
}

const BOUNDARY: &str = "----trackcraft-test";

async fn import(f: &Fixture, name: &str, start: i64) -> String {
    let mut body = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}.gpx\"\r\nContent-Type: application/octet-stream\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(&gpx(name, start));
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

async fn activity(f: &Fixture, id: &str) -> Value {
    let (s, v) = send(f, Method::GET, &format!("/api/v1/activities/{id}"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["data"].clone()
}

async fn efforts(f: &Fixture, id: &str) -> Vec<Value> {
    let (s, v) = send(f, Method::GET, &format!("/api/v1/activities/{id}/efforts"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["data"].as_array().unwrap().clone()
}

fn cuts(list: &[(i64, i64)]) -> Value {
    json!({ "cuts": list.iter().map(|(a, b)| json!({ "section_index": 0, "start_index": a, "end_index": b })).collect::<Vec<_>>() })
}

#[tokio::test]
async fn trim_cut_and_restore() {
    let f = fixture().await;
    let a = import(&f, "A", T0).await;
    let b = import(&f, "B", T0 + DAY).await;
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    // Segment über die Mitte (Punkte 15–25) aus B
    let (s, v) = send(
        &f,
        Method::POST,
        "/api/v1/segments/from-activity",
        Some(
            json!({ "activity_id": b, "section_index": 0, "start_index": 15, "end_index": 25, "name": "Mitte", "sport_class": "cycling" }),
        ),
    )
    .await;
    assert_eq!(s, StatusCode::CREATED, "{v}");
    jobs::run_all(&f.cfg, &f.db).await.unwrap();

    let before = activity(&f, &a).await;
    assert_eq!(before["track_edit"], Value::Null);
    assert_eq!(before["total_time_ms"].as_i64(), Some(390_000));
    let dist0 = before["distance_m"].as_f64().unwrap();
    assert_eq!(efforts(&f, &a).await.len(), 1);
    assert_eq!(efforts(&f, &a).await[0]["activity_edited"], false);

    // Start abschneiden (0–4) und Ende (35–39): Start 50 s später, 100 s weniger, 10 Abstände weniger
    let path = format!("/api/v1/activities/{a}/track-edit");
    let (s, v) = send(&f, Method::PUT, &path, Some(cuts(&[(35, 39), (0, 4)]))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let d = &v["data"];
    assert_eq!(
        d["track_edit"]["cuts"],
        json!([{ "section_index": 0, "start_index": 0, "end_index": 4 }, { "section_index": 0, "start_index": 35, "end_index": 39 }])
    );
    assert_eq!(d["track_edit"]["removed_point_count"], 10);
    assert_eq!(d["start_time"].as_str(), Some("2026-07-01T08:00:50.000Z"));
    assert_eq!((d["start_time_origin"].as_str(), d["total_time_ms"].as_i64()), (Some("first_point"), Some(290_000)));
    assert_eq!(d["point_count"], 30);
    let dist1 = d["distance_m"].as_f64().unwrap();
    assert!((dist1 - dist0 * 29.0 / 39.0).abs() < 1.0, "{dist0} → {dist1}");
    // Puls 105 … 134 → 119,5 → 120; Aufstieg: Hysterese 3 m über die verbliebenen 29 m
    assert_eq!(d["avg_heart_rate_bpm"], 120);
    assert_eq!((d["elevation_gain_m"].as_f64(), d["elevation_origin"].as_str()), (Some(27.0), Some("hysteresis")));
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    let e = efforts(&f, &a).await;
    assert_eq!((e.len(), e[0]["activity_edited"].as_bool()), (1, Some(true)));

    // Karte: 30 Punkte; mit `original` alle 40 mit den gespeicherten Indizes
    let (_, t) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/track"), None).await;
    assert_eq!(t["data"]["sections"][0]["point_count"], 30);
    let (_, t) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/track?original=true"), None).await;
    assert_eq!(t["data"]["sections"][0]["point_count"], 40);

    // Mitte ausschneiden (Punkte 18–21) statt der Enden: Lücke, Zeit 50 s weniger, Segmentversuch entfällt
    let (s, v) = send(&f, Method::PUT, &path, Some(cuts(&[(18, 21)]))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let d = &v["data"];
    assert_eq!((&d["start_time"], &d["start_time_origin"]), (&before["start_time"], &before["start_time_origin"]));
    assert_eq!(d["total_time_ms"].as_i64(), Some(340_000));
    let (_, t) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/track"), None).await;
    let secs = t["data"]["sections"].as_array().unwrap();
    assert_eq!(secs.iter().map(|s| s["point_count"].as_i64().unwrap()).collect::<Vec<_>>(), [18, 18]);
    assert_eq!((d["section_count"].as_i64(), d["point_count"].as_i64()), (Some(2), Some(36)));
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    assert!(efforts(&f, &a).await.is_empty());

    // Original wiederherstellen; zweimal ist kein Fehler
    for _ in 0..2 {
        let (s, v) = send(&f, Method::DELETE, &path, None).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        let d = &v["data"];
        assert_eq!(d["track_edit"], Value::Null);
        for k in [
            "start_time",
            "start_time_origin",
            "total_time_ms",
            "total_time_origin",
            "distance_m",
            "distance_origin",
            "avg_heart_rate_bpm",
            "elevation_gain_m",
        ] {
            assert_eq!(d[k], before[k], "{k}");
        }
    }
    jobs::run_all(&f.cfg, &f.db).await.unwrap();
    assert_eq!(efforts(&f, &a).await.len(), 1);
}

#[tokio::test]
async fn invalid_cuts_are_rejected() {
    let f = fixture().await;
    let a = import(&f, "A", T0).await;
    let path = format!("/api/v1/activities/{a}/track-edit");
    for (body, field) in [
        (json!({ "cuts": [] }), "cuts"),
        (cuts(&[(0, 39)]), "cuts"),
        (cuts(&[(0, 40)]), "cuts[0].end_index"),
        (cuts(&[(5, 4)]), "cuts[0].end_index"),
        (json!({ "cuts": [{ "section_index": 1, "start_index": 0, "end_index": 1 }] }), "cuts[0].section_index"),
        (json!({ "cuts": [], "extra": 1 }), "body"),
    ] {
        let (s, v) = send(&f, Method::PUT, &path, Some(body.clone())).await;
        assert_eq!(s, StatusCode::BAD_REQUEST, "{body}: {v}");
        if field != "body" {
            assert_eq!(v["error"]["details"]["fields"][0]["field"].as_str(), Some(field), "{body}: {v}");
        }
    }
    assert_eq!(activity(&f, &a).await["track_edit"], Value::Null);
    let (s, _) = send(&f, Method::PUT, "/api/v1/activities/00000000-0000-7000-8000-000000000000/track-edit", Some(cuts(&[(0, 1)]))).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = send(&f, Method::GET, &format!("/api/v1/activities/{a}/track?original=ja"), None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
}
