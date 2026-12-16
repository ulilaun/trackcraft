//! Leistung und Trittfrequenz (Leistungsdaten Stufe 1): Import, Kennwerte im Detail, Kurven im Track, Nachlesen
//! vorhandener Aktivitäten aus der Originaldatei und Stand auf der Systemseite.

mod common;

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use serde_json::{Value, json};
use trackcraft::api::{self, AppState};
use trackcraft::config::{self, Validated};
use trackcraft::db::Db;
use trackcraft::domain::track::{self, Point};
use trackcraft::{power, sensors, startup};

const HOST: &str = "trackcraft.test";
const ORIGIN: &str = "https://trackcraft.test";
const T0: i64 = 1_782_892_800; // 2026-07-01T08:00:00Z
const BOUNDARY: &str = "----trackcraft-test";

struct Fixture {
    _dir: tempfile::TempDir,
    cfg: Arc<Validated>,
    db: Db,
    app: Router,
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
    Fixture { _dir: dir, cfg, db, app }
}

async fn send(f: &Fixture, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method.clone()).uri(path).header("host", HOST);
    if method != Method::GET {
        req = req.header("origin", ORIGIN).header("content-type", "application/json");
    }
    let req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
    common::contract::call_json(&f.app, req).await
}

/// 121 Punkte zu 1 s, Leistung 200 W und Trittfrequenz 90, die letzten 30 s 0 W / 0 (Rollen).
fn gpx() -> Vec<u8> {
    let mut s = String::from(
        "<?xml version=\"1.0\"?>\n<gpx version=\"1.1\" creator=\"test\" xmlns=\"http://www.topografix.com/GPX/1/1\" \
         xmlns:gpxtpx=\"http://www.garmin.com/xmlschemas/TrackPointExtension/v1\">\n<trk><type>cycling</type><trkseg>\n",
    );
    for i in 0..=120 {
        let t = chrono::DateTime::from_timestamp(T0 + i, 0).unwrap();
        let (w, c) = if i < 90 { (200, 90) } else { (0, 0) };
        s.push_str(&format!(
            "<trkpt lat=\"{:.6}\" lon=\"11.000000\"><time>{}</time><extensions><power>{w}</power>\
             <gpxtpx:TrackPointExtension><gpxtpx:hr>140</gpxtpx:hr><gpxtpx:cad>{c}</gpxtpx:cad></gpxtpx:TrackPointExtension></extensions></trkpt>\n",
            47.0 + i as f64 * 0.00005,
            t.format("%Y-%m-%dT%H:%M:%SZ")
        ));
    }
    s.push_str("</trkseg></trk></gpx>\n");
    s.into_bytes()
}

async fn import(f: &Fixture) -> String {
    let mut body = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"t.gpx\"\r\nContent-Type: application/octet-stream\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(&gpx());
    body.extend_from_slice(format!("\r\n--{BOUNDARY}--\r\n").as_bytes());
    let req = Request::builder()
        .method(Method::POST)
        .uri("/api/v1/activities/import")
        .header("host", HOST)
        .header("origin", ORIGIN)
        .header("content-type", format!("multipart/form-data; boundary={BOUNDARY}"))
        .body(Body::from(body))
        .unwrap();
    let (status, v) = common::contract::call_json(&f.app, req).await;
    assert_eq!(status, StatusCode::CREATED, "{v}");
    let id = v["data"]["id"].as_str().unwrap().to_string();
    let decision = json!({ "state_token": v["data"]["state_token"], "sessions": [{ "session_index": 0, "action": "import" }] });
    let (s, v) = send(f, Method::POST, &format!("/api/v1/import/jobs/{id}/confirm"), Some(decision)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    v["data"]["imported_activity_ids"][0].as_str().unwrap().to_string()
}

async fn stored(db: &Db, id: &str) -> (i64, Vec<Point>) {
    let (version, n, data): (i64, i64, Vec<u8>) =
        sqlx::query_as("SELECT format_version, point_count, data FROM track_sections WHERE activity_id = ?")
            .bind(id)
            .fetch_one(&db.reader)
            .await
            .unwrap();
    (version, track::decode(&data, Some(n as usize)).unwrap())
}

#[tokio::test]
async fn import_shows_values_in_detail_and_track() {
    let f = fixture().await;
    let id = import(&f).await;
    let (version, points) = stored(&f.db, &id).await;
    assert_eq!(version, 2);
    assert_eq!((points[0].power, points[0].cadence), (Some(200), Some(90)));

    let (s, v) = send(&f, Method::GET, &format!("/api/v1/activities/{id}"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let sens = &v["data"]["sensors"];
    assert_eq!(sens["has_power"], true);
    assert_eq!(sens["avg_cadence"], 90.0, "0 (Rollen) zählt nicht");
    assert_eq!(sens["max_power_w"], 200);
    assert_eq!(sens["avg_power_w"], 150.0, "90 s × 200 W + 30 s × 0 W über 120 s");
    assert_eq!(sens["work_kj"], 18.0);
    assert!(sens["normalized_power_w"].as_f64().unwrap() > 150.0);

    let (s, v) = send(&f, Method::GET, &format!("/api/v1/activities/{id}/track"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let sec = &v["data"]["sections"][0];
    assert_eq!(sec["power_w"][0], 200);
    assert_eq!(sec["cadence"][120], 0);
}

#[tokio::test]
async fn backfill_restores_values_from_the_original() {
    let f = fixture().await;
    let id = import(&f).await;
    // Zustand vor Version 2: dieselben Punkte ohne Leistung und Trittfrequenz, Titel geändert
    let (_, points) = stored(&f.db, &id).await;
    let plain: Vec<Point> = points.iter().map(|p| Point { power: None, cadence: None, ..*p }).collect();
    let data = track::encode(&plain).unwrap();
    assert_eq!(track::version_of(&data), 1);
    sqlx::query("UPDATE track_sections SET data = ?, format_version = 1 WHERE activity_id = ?")
        .bind(&data)
        .bind(&id)
        .execute(&f.db.writer)
        .await
        .unwrap();
    let (s, _) = send(&f, Method::PATCH, &format!("/api/v1/activities/{id}"), Some(json!({ "title": "Eigener Titel" }))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, v) = send(&f, Method::GET, &format!("/api/v1/activities/{id}"), None).await;
    assert_eq!(v["data"]["sensors"], Value::Null);

    // Lauf wie nach der Migration starten
    sqlx::query(
        "UPDATE sensor_backfill SET before_ms = ?, total = 1, processed = 0, updated = 0, missing = 0, cursor = NULL, finished_at_ms = NULL",
    )
    .bind(chrono::Utc::now().timestamp_millis())
    .execute(&f.db.writer)
    .await
    .unwrap();
    let (_, sys) = send(&f, Method::GET, "/api/v1/system", None).await;
    assert_eq!(sys["data"]["sensor_backfill"]["status"], "running");

    sensors::backfill_all(&f.cfg, &f.db).await.unwrap();

    let (version, after) = stored(&f.db, &id).await;
    assert_eq!(version, 2);
    assert_eq!(after, points, "alle Werte wieder da, sonst nichts geändert");
    let (_, v) = send(&f, Method::GET, &format!("/api/v1/activities/{id}"), None).await;
    assert_eq!(v["data"]["title"], "Eigener Titel");
    assert_eq!(v["data"]["sensors"]["max_power_w"], 200);
    let (_, sys) = send(&f, Method::GET, "/api/v1/system", None).await;
    let b = &sys["data"]["sensor_backfill"];
    assert_eq!(
        (b["status"].as_str(), b["processed"].as_i64(), b["updated"].as_i64(), b["missing"].as_i64()),
        (Some("done"), Some(1), Some(1), Some(0))
    );

    // Ein zweiter Lauf ändert nichts mehr
    sqlx::query("UPDATE sensor_backfill SET cursor = NULL, processed = 0, updated = 0, finished_at_ms = NULL")
        .execute(&f.db.writer)
        .await
        .unwrap();
    sensors::backfill_all(&f.cfg, &f.db).await.unwrap();
    let (_, sys) = send(&f, Method::GET, "/api/v1/system", None).await;
    assert_eq!(sys["data"]["sensor_backfill"]["updated"], 0);
}

#[tokio::test]
async fn backfill_counts_missing_originals() {
    let f = fixture().await;
    let id = import(&f).await;
    let rel: String =
        sqlx::query_scalar("SELECT o.relative_path FROM activities a JOIN original_files o ON o.id = a.original_file_id WHERE a.id = ?")
            .bind(&id)
            .fetch_one(&f.db.reader)
            .await
            .unwrap();
    std::fs::remove_file(trackcraft::import_job::archive_path(&f.cfg, &rel).unwrap()).unwrap();
    sqlx::query("UPDATE sensor_backfill SET before_ms = ?, total = 1, finished_at_ms = NULL")
        .bind(chrono::Utc::now().timestamp_millis())
        .execute(&f.db.writer)
        .await
        .unwrap();
    sensors::backfill_all(&f.cfg, &f.db).await.unwrap();
    let (_, sys) = send(&f, Method::GET, "/api/v1/system", None).await;
    assert_eq!(sys["data"]["sensor_backfill"]["missing"], 1);
}

/// Stufe 2 (#141): Leistungszonensatz → IF, TSS und Zeit in Zonen im Detail, Leistung und TSS in Liste und Summe.
#[tokio::test]
async fn power_zones_give_intensity_tss_and_list_fields() {
    let f = fixture().await;
    let id = import(&f).await;
    power::refresh(&f.cfg, &f.db).await.unwrap();

    // Ohne Satz: Ø Leistung (90 s × 200 W, 30 s × 0 W), aber kein TSS
    let (st, list) = send(&f, Method::GET, "/api/v1/activities?sort=-avg_power_w", None).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(list["data"][0]["avg_power_w"], 150.0);
    assert_eq!(list["data"][0]["tss"], Value::Null);
    assert_eq!(list["meta"]["summary"]["avg_power_w"], 150.0);
    let (_, d) = send(&f, Method::GET, &format!("/api/v1/activities/{id}"), None).await;
    assert_eq!(d["data"]["sensors"]["power"]["tss"], Value::Null);
    assert_eq!(d["data"]["sensors"]["power"]["zone_set"], Value::Null);

    let (st, set) =
        send(&f, Method::POST, "/api/v1/power-zones", Some(json!({ "sport_class": "cycling", "valid_from": "2026-01-01", "ftp_w": 200 })))
            .await;
    assert_eq!(st, StatusCode::CREATED, "{set}");
    assert_eq!(set["data"]["bounds"], json!([55, 75, 90, 105, 120, 150]));
    assert_eq!(set["data"]["zones_w"][1], json!([110, 149]));
    let (st, err) =
        send(&f, Method::POST, "/api/v1/power-zones", Some(json!({ "sport_class": "cycling", "valid_from": "2026-01-01", "ftp_w": 210 })))
            .await;
    assert_eq!(st, StatusCode::CONFLICT);
    assert_eq!(err["error"]["code"], "power_zone_set_date_taken");
    let (st, _) = send(&f, Method::POST, "/api/v1/power-zones", Some(json!({ "valid_from": "2026-01-01", "ftp_w": 20 }))).await;
    assert!(st.is_client_error());

    power::refresh(&f.cfg, &f.db).await.unwrap();
    let (_, d) = send(&f, Method::GET, &format!("/api/v1/activities/{id}"), None).await;
    let p = &d["data"]["sensors"]["power"];
    assert_eq!(p["ftp_w"], 200);
    assert_eq!(p["zone_seconds"], json!([30, 0, 0, 90, 0, 0, 0]), "200 W = 100 % FTP liegt in Zone 4");
    let intensity = p["intensity"].as_f64().unwrap();
    assert!(intensity > 0.8 && intensity < 1.0, "{intensity}");
    assert_eq!(p["zone_set"]["id"], set["data"]["id"]);
    let (_, list) = send(&f, Method::GET, "/api/v1/activities?sort=-tss", None).await;
    let tss = list["data"][0]["tss"].as_f64().unwrap();
    assert_eq!(Some(tss), p["tss"].as_f64());
    assert_eq!(list["meta"]["summary"]["tss"].as_f64(), Some(tss));

    // FTP ändern rechnet neu, Löschen nimmt den TSS wieder weg
    let sid = set["data"]["id"].as_str().unwrap();
    let (st, _) = send(&f, Method::PATCH, &format!("/api/v1/power-zones/{sid}"), Some(json!({ "ftp_w": 400 }))).await;
    assert_eq!(st, StatusCode::OK);
    power::refresh(&f.cfg, &f.db).await.unwrap();
    let (_, list) = send(&f, Method::GET, "/api/v1/activities", None).await;
    assert!(list["data"][0]["tss"].as_f64().unwrap() < tss);
    let (st, _) = send(&f, Method::DELETE, &format!("/api/v1/power-zones/{sid}"), None).await;
    assert_eq!(st, StatusCode::NO_CONTENT);
    let (st, _) = send(&f, Method::DELETE, &format!("/api/v1/power-zones/{sid}"), None).await;
    assert_eq!(st, StatusCode::NOT_FOUND);
    power::refresh(&f.cfg, &f.db).await.unwrap();
    let (_, list) = send(&f, Method::GET, "/api/v1/power-zones", None).await;
    assert_eq!(list["data"], json!([]));
    let (_, list) = send(&f, Method::GET, "/api/v1/activities", None).await;
    assert_eq!(list["data"][0]["tss"], Value::Null);
}
