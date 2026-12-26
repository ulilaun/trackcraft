//! Bewegungszeit (#164, RFC-0009): Import mit Pause, Schnitt und Summen, Zuschneiden, Zusammenfügen und Trennen,
//! Nachrechnen des Bestands samt Gerätewert aus der FIT-Datei.

mod common;

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use rustyfit::EncoderBuilder;
use rustyfit::profile::mesgdef;
use rustyfit::profile::typedef::{self, DateTime};
use rustyfit::proto::{FIT, Message};
use serde_json::{Value, json};
use trackcraft::api::{self, AppState};
use trackcraft::config::{self, Validated};
use trackcraft::db::Db;
use trackcraft::{moving, startup};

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
    let mut req = Request::builder().method(method.clone()).uri(format!("/api/v1{path}")).header("host", HOST);
    if method != Method::GET {
        req = req.header("origin", ORIGIN).header("content-type", "application/json");
    }
    let req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
    common::contract::call_json(&f.app, req).await
}

/// Sekunde und Strecke in Metern: 600 s Fahrt mit 5 m/s, 1800 s Stillstand, 600 s Fahrt.
fn ride() -> Vec<(i64, f64)> {
    (0..=600)
        .map(|t| (t, t as f64 * 5.0))
        .chain((601..2400).map(|t| (t, 3000.0)))
        .chain((2400..=3000).map(|t| (t, 3000.0 + (t - 2400) as f64 * 5.0)))
        .collect()
}

fn gpx(start: i64, points: &[(i64, f64)]) -> Vec<u8> {
    let mut s = String::from(
        "<?xml version=\"1.0\"?>\n<gpx version=\"1.1\" creator=\"test\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n<trk><type>cycling</type><trkseg>\n",
    );
    for (t, m) in points {
        let time = chrono::DateTime::from_timestamp(start + t, 0).unwrap();
        s.push_str(&format!(
            "<trkpt lat=\"{:.7}\" lon=\"11.000000\"><time>{}</time></trkpt>\n",
            47.0 + m / 111_170.0,
            time.format("%Y-%m-%dT%H:%M:%SZ")
        ));
    }
    s.push_str("</trkseg></trk></gpx>\n");
    s.into_bytes()
}

/// FIT mit 1000 s verstrichener Zeit und durchgehender Fahrt; der Timer lief `timer_s`.
fn fit(timer_s: u32) -> Vec<u8> {
    fit_with_speed(timer_s, |_| u32::MAX)
}

/// Wie [`fit`], mit Gerätegeschwindigkeit in mm/s je Sekunde (`u32::MAX` = keine Angabe).
fn fit_with_speed(timer_s: u32, speed: impl Fn(i64) -> u32) -> Vec<u8> {
    let mut id = mesgdef::FileId::new();
    id.r#type = typedef::File::ACTIVITY;
    id.manufacturer = typedef::Manufacturer::GARMIN;
    let mut messages: Vec<Message> = vec![id.into()];
    for t in 0..=1000 {
        let mut r = mesgdef::Record::new();
        r.timestamp = DateTime::from_unix_timestamp(T0 + t);
        r.position_lat = 570_000_000 + t as i32 * 500; // gut 4 m je Sekunde
        r.position_long = 140_000_000;
        r.enhanced_speed = speed(t);
        messages.push(r.into());
    }
    let mut s = mesgdef::Session::new();
    s.start_time = DateTime::from_unix_timestamp(T0);
    s.timestamp = DateTime::from_unix_timestamp(T0 + 1000);
    s.total_elapsed_time = 1_000_000;
    s.total_timer_time = timer_s * 1000;
    s.total_distance = 450_000; // 4,5 km
    s.sport = typedef::Sport::CYCLING;
    messages.push(s.into());
    let mut enc = EncoderBuilder::new().build();
    let mut out = embedded_io_adapters::std::FromStd::new(std::io::Cursor::new(Vec::<u8>::new()));
    enc.encode(&mut out, &mut FIT { messages, ..Default::default() }).unwrap();
    out.into_inner().into_inner()
}

async fn import(f: &Fixture, name: &str, file: &[u8]) -> String {
    let mut body = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(file);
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
    let (s, v) = send(f, Method::POST, &format!("/import/jobs/{id}/confirm"), Some(decision)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    v["data"]["imported_activity_ids"][0].as_str().unwrap().to_string()
}

async fn detail(f: &Fixture, id: &str) -> Value {
    let (s, v) = send(f, Method::GET, &format!("/activities/{id}"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["data"].clone()
}

fn moving_s(a: &Value) -> i64 {
    a["moving_time_ms"].as_i64().unwrap() / 1000
}

/// Ränder der Pause dürfen um einzelne Sekunden abweichen.
#[track_caller]
fn assert_near(got: i64, want: i64) {
    assert!((got - want).abs() <= 3, "{got} statt {want}");
}

#[tokio::test]
async fn pause_counts_in_total_but_not_in_moving_time() {
    let f = fixture().await;
    let id = import(&f, "a.gpx", &gpx(T0, &ride())).await;
    let a = detail(&f, &id).await;
    assert_eq!(a["total_time_ms"], 3_000_000);
    assert_near(moving_s(&a), 1200);
    assert_eq!(a["moving_time_origin"], "gps_points");
    let avg = a["avg_speed_kmh"].as_f64().unwrap();
    assert!((avg - 18.0).abs() < 0.2, "6 km in 20 min: {avg}");

    let (_, v) = send(&f, Method::GET, "/activities?sort=-moving_time_ms", None).await;
    let s = &v["meta"]["summary"];
    assert_eq!((&s["total_time_ms"], &s["moving_time_ms"]), (&a["total_time_ms"], &a["moving_time_ms"]));
    assert_eq!(s["avg_speed_kmh"], a["avg_speed_kmh"]);

    let (_, v) = send(&f, Method::GET, "/stats", None).await;
    let d = &v["data"];
    let all = d["summaries"].as_array().unwrap().iter().find(|x| x["sport_class"] == "all").unwrap();
    for x in [all, &d["by_month"][0], &d["by_week"][0]] {
        assert_eq!((&x["total_time_ms"], &x["moving_time_ms"]), (&a["total_time_ms"], &a["moving_time_ms"]), "{x}");
    }
    let record = |kind: &str| d["records"].as_array().unwrap().iter().find(|r| r["kind"] == kind).unwrap()["value"].clone();
    assert_eq!(record("time"), 3_000_000.0, "längste Gesamtzeit bleibt mit Pausen");
    assert_eq!(record("speed"), a["avg_speed_kmh"]);
}

#[tokio::test]
async fn corrected_total_time_limits_moving_time() {
    let f = fixture().await;
    let id = import(&f, "a.gpx", &gpx(T0, &ride())).await;
    let (s, v) = send(&f, Method::PATCH, &format!("/activities/{id}"), Some(json!({ "total_time_ms": 900_000 }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let a = detail(&f, &id).await;
    assert_eq!((a["moving_time_ms"].as_i64(), a["moving_time_origin"].as_str()), (Some(900_000), Some("total_time")));
}

#[tokio::test]
async fn cutting_recomputes_and_restore_returns_the_device_value() {
    let f = fixture().await;
    let id = import(&f, "a.fit", &fit(800)).await;
    let a = detail(&f, &id).await;
    assert_eq!((moving_s(&a), a["moving_time_origin"].as_str()), (800, Some("file")), "Timer kürzer als die Punkte");

    let cut = json!({ "cuts": [{ "section_index": 0, "start_index": 0, "end_index": 499 }] });
    let (s, v) = send(&f, Method::PUT, &format!("/activities/{id}/track-edit"), Some(cut)).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let a = detail(&f, &id).await;
    assert_eq!((moving_s(&a), a["moving_time_origin"].as_str()), (500, Some("gps_points")));

    let (s, v) = send(&f, Method::DELETE, &format!("/activities/{id}/track-edit"), None).await;
    assert!(s.is_success(), "{v}");
    let a = detail(&f, &id).await;
    assert_eq!((moving_s(&a), a["moving_time_origin"].as_str()), (800, Some("file")));
}

#[tokio::test]
async fn merging_adds_up_and_splitting_restores() {
    let f = fixture().await;
    let id = import(&f, "a.gpx", &gpx(T0, &ride())).await;
    let second = import(&f, "b.gpx", &gpx(T0 + 3600, &ride()[..=600])).await;
    let before = (detail(&f, &id).await["moving_time_ms"].clone(), detail(&f, &second).await["moving_time_ms"].clone());

    let (s, v) = send(&f, Method::POST, &format!("/activities/{id}/merge"), Some(json!({ "with": second }))).await;
    assert!(s.is_success(), "{v}");
    let a = detail(&f, &id).await;
    assert_near(moving_s(&a), 1800);
    assert_eq!(moving::refresh(&f.cfg, &f.db).await.unwrap(), 0, "Regelstand gilt weiter");

    let (s, v) = send(&f, Method::DELETE, &format!("/activities/{id}/merge"), None).await;
    assert!(s.is_success(), "{v}");
    let after = (detail(&f, &id).await["moving_time_ms"].clone(), detail(&f, &second).await["moving_time_ms"].clone());
    assert_eq!(after, before);
}

#[tokio::test]
async fn existing_activities_are_computed_in_the_background() {
    let f = fixture().await;
    let id = import(&f, "a.fit", &fit(800)).await;
    // Stand wie nach der Migration
    sqlx::query("UPDATE activities SET moving_time_ms = NULL, moving_time_origin = NULL, device_moving_ms = NULL, moving_time_rule = NULL")
        .execute(&f.db.writer)
        .await
        .unwrap();
    let a = detail(&f, &id).await;
    assert_eq!((moving_s(&a), a["moving_time_origin"].as_str()), (1000, Some("total_time")), "bis dahin gilt die Gesamtzeit");

    assert_eq!(moving::refresh(&f.cfg, &f.db).await.unwrap(), 1);
    let a = detail(&f, &id).await;
    assert_eq!((moving_s(&a), a["moving_time_origin"].as_str()), (800, Some("file")));
    assert_eq!(moving::refresh(&f.cfg, &f.db).await.unwrap(), 0);
}

#[tokio::test]
async fn recorded_speed_decides_before_points() {
    let f = fixture().await;
    // 4 s Halt: zu kurz für die Messpunkte, das Gerät hat ihn aufgezeichnet
    let file = fit_with_speed(1000, |t| if (500..504).contains(&t) { 0 } else { 4_500 });
    let id = import(&f, "a.fit", &file).await;
    let a = detail(&f, &id).await;
    assert_eq!((moving_s(&a), a["moving_time_origin"].as_str()), (996, Some("file")));
}
