//! Garmin-Abruf gegen einen nachgebildeten Garmin-Server: Schlüsselprüfung, Gesamtimport mit
//! Garmin-Typ, Verknüpfen statt Duplikat, Abweisungen, inkrementeller Abruf und Anfangsdatum.

mod common;

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use rustyfit::profile::mesgdef;
use rustyfit::profile::typedef::{self, DateTime};
use rustyfit::proto::{FIT, Message};
use serde_json::{Value, json};
use trackcraft::api::{self, AppState};
use trackcraft::config::{self, Validated};
use trackcraft::db::Db;
use trackcraft::garmin::{self, Runner};
use trackcraft::secrets::{self, Secrets};
use trackcraft::startup;

const HOST: &str = "trackcraft.test";
const ORIGIN: &str = "https://trackcraft.test";
const KEY: &str = "good-key-123";
const DAY: i64 = 86_400;
const T0: i64 = 1_782_892_800; // 2026-07-01T08:00:00Z

/// Inhalt einer nachgebildeten Garmin-Aktivität.
#[derive(Clone)]
enum Body_ {
    Fit(Vec<u8>),
    /// Als GPX zu Garmin hochgeladen: der Original-Download ist ein ZIP mit der GPX (#144)
    GpxZip(String),
    /// In Garmin Connect gekürzt: Original-FIT mit Autofahrt, GPX-Export ohne sie; `None` = Export nicht abrufbar
    Trimmed(Vec<u8>, Option<String>),
    Garbage,
    Missing,
}

#[derive(Clone)]
struct Act {
    id: i64,
    start_s: i64,
    type_key: &'static str,
    body: Body_,
}

/// Name und Beschreibung eines Listeneintrags
type Names = (&'static str, Option<&'static str>);

#[derive(Clone, Default)]
struct Mock {
    acts: Arc<Mutex<Vec<Act>>>,
    downloads: Arc<AtomicUsize>,
    exports: Arc<AtomicUsize>,
    list_calls: Arc<AtomicUsize>,
    /// Antwort von weight/range (#9) und die abgerufenen Zeiträume
    weights: Arc<Mutex<Value>>,
    weight_calls: Arc<Mutex<Vec<String>>>,
    /// Name und Beschreibung in der Liste je Garmin-ID (#152)
    names: Arc<Mutex<std::collections::HashMap<i64, Names>>>,
}

fn no_meta() -> garmin::store::Todo {
    garmin::store::Todo { garmin_id: 0, begin_ms: 0, type_key: None, name: None, description: None }
}

fn fit(start_s: i64, hr: u8) -> Vec<u8> {
    let mut file_id = mesgdef::FileId::new();
    file_id.r#type = typedef::File::ACTIVITY;
    let mut messages: Vec<Message> = vec![file_id.into()];
    for i in 0..60 {
        let mut r = mesgdef::Record::new();
        r.timestamp = DateTime::from_unix_timestamp(start_s + i * 10);
        r.position_lat = 570_000_000 + i as i32 * 3000;
        r.position_long = 140_000_000;
        r.heart_rate = hr;
        r.distance = (i * 10 * 500) as u32;
        messages.push(r.into());
    }
    let mut s = mesgdef::Session::new();
    s.start_time = DateTime::from_unix_timestamp(start_s);
    s.timestamp = DateTime::from_unix_timestamp(start_s + 590);
    s.total_elapsed_time = 590_000;
    s.total_timer_time = 590_000;
    s.total_distance = 295_000;
    s.sport = typedef::Sport::GENERIC;
    messages.push(s.into());
    let mut enc = rustyfit::EncoderBuilder::new().build();
    let mut fit = FIT { messages, ..Default::default() };
    let mut out = embedded_io_adapters::std::FromStd::new(std::io::Cursor::new(Vec::<u8>::new()));
    enc.encode(&mut out, &mut fit).unwrap();
    out.into_inner().into_inner()
}

/// Rad mit Autofahrt: 5 min mit 18 km/h, dann 10 min mit 90 km/h (über der Fahrzeuggrenze für Radfahren).
fn fit_with_car(start_s: i64) -> Vec<u8> {
    let mut file_id = mesgdef::FileId::new();
    file_id.r#type = typedef::File::ACTIVITY;
    let mut messages: Vec<Message> = vec![file_id.into()];
    let mut dist_m = 0.0;
    for i in 0..=90 {
        let mut r = mesgdef::Record::new();
        r.timestamp = DateTime::from_unix_timestamp(start_s + i * 10);
        r.position_lat = 570_000_000 + (dist_m / 0.00932) as i32;
        r.position_long = 140_000_000;
        r.heart_rate = 130;
        r.distance = (dist_m * 100.0) as u32;
        messages.push(r.into());
        dist_m += if i < 30 { 50.0 } else { 250.0 };
    }
    let mut s = mesgdef::Session::new();
    s.start_time = DateTime::from_unix_timestamp(start_s);
    s.timestamp = DateTime::from_unix_timestamp(start_s + 900);
    s.total_elapsed_time = 900_000;
    s.total_timer_time = 900_000;
    s.sport = typedef::Sport::CYCLING;
    messages.push(s.into());
    let mut enc = rustyfit::EncoderBuilder::new().build();
    let mut fit = FIT { messages, ..Default::default() };
    let mut out = embedded_io_adapters::std::FromStd::new(std::io::Cursor::new(Vec::<u8>::new()));
    enc.encode(&mut out, &mut fit).unwrap();
    out.into_inner().into_inner()
}

/// GPX mit `n` Punkten zu 10 s und 50 m (18 km/h), wie ein GPX-Export aus Garmin Connect.
fn gpx(start_s: i64, n: i64) -> String {
    let mut s = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx version=\"1.1\" creator=\"Garmin Connect\" \
         xmlns=\"http://www.topografix.com/GPX/1/1\"><trk><type>cycling</type><trkseg>",
    );
    for i in 0..n {
        let t = chrono::DateTime::from_timestamp(start_s + i * 10, 0).unwrap().format("%Y-%m-%dT%H:%M:%SZ");
        s.push_str(&format!("<trkpt lat=\"{:.6}\" lon=\"11.734\"><time>{t}</time></trkpt>", 47.0 + i as f64 * 50.0 / 111_195.0));
    }
    s.push_str("</trkseg></trk></gpx>");
    s
}

fn zip_of(name: &str, data: &[u8]) -> Vec<u8> {
    use std::io::Write;
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        let mut w = zip::ZipWriter::new(&mut buf);
        w.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
        w.write_all(data).unwrap();
        w.finish().unwrap();
    }
    buf.into_inner()
}

fn authorized(h: &HeaderMap) -> bool {
    h.get("authorization").and_then(|v| v.to_str().ok()) == Some("Bearer tok-1")
}

async fn token(h: HeaderMap) -> Response {
    if h.get("authorization").and_then(|v| v.to_str().ok()) == Some(&format!("ApiKey {KEY}")) {
        "tok-1".into_response()
    } else {
        StatusCode::UNAUTHORIZED.into_response()
    }
}

async fn list(State(m): State<Mock>, h: HeaderMap, Query(q): Query<std::collections::HashMap<String, usize>>) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    m.list_calls.fetch_add(1, Ordering::SeqCst);
    let mut acts = m.acts.lock().unwrap().clone();
    acts.sort_by_key(|a| -a.start_s);
    let names = m.names.lock().unwrap().clone();
    let page: Vec<Value> = acts
        .iter()
        .skip(q["start"])
        .take(q["limit"])
        .map(|a| {
            let (name, description) = names.get(&a.id).map(|(n, d)| (json!(n), json!(d))).unwrap_or((Value::Null, Value::Null));
            json!({ "activityId": a.id, "beginTimestamp": a.start_s * 1000, "activityType": { "typeKey": a.type_key },
                    "activityName": name, "description": description, "other": 1 })
        })
        .collect();
    axum::Json(page).into_response()
}

async fn download(State(m): State<Mock>, h: HeaderMap, Path(id): Path<i64>) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    m.downloads.fetch_add(1, Ordering::SeqCst);
    let act = m.acts.lock().unwrap().iter().find(|a| a.id == id).cloned();
    match act.map(|a| a.body) {
        Some(Body_::Fit(f) | Body_::Trimmed(f, _)) => zip_of(&format!("{id}_ACTIVITY.fit"), &f).into_response(),
        Some(Body_::GpxZip(g)) => zip_of(&format!("{id}.gpx"), g.as_bytes()).into_response(),
        Some(Body_::Garbage) => b"PK this is no zip".to_vec().into_response(),
        Some(Body_::Missing) | None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn export_gpx(State(m): State<Mock>, h: HeaderMap, Path(id): Path<i64>) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    m.exports.fetch_add(1, Ordering::SeqCst);
    match m.acts.lock().unwrap().iter().find(|a| a.id == id).map(|a| a.body.clone()) {
        Some(Body_::Trimmed(_, Some(g))) => g.into_response(),
        // Export nicht erlaubt: darf den Lauf nicht abbrechen
        Some(Body_::Trimmed(_, None)) => StatusCode::FORBIDDEN.into_response(),
        _ => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn weights(State(m): State<Mock>, h: HeaderMap, Path((from, to)): Path<(String, String)>) -> Response {
    if !authorized(&h) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    m.weight_calls.lock().unwrap().push(format!("{from}/{to}"));
    axum::Json(m.weights.lock().unwrap().clone()).into_response()
}

async fn mock_server(m: Mock) -> String {
    let app = Router::new()
        .route("/personalapitoken-service/personal-api/personal-api-key/token", axum::routing::post(token))
        .route("/activitylist-service/activities/search/activities", axum::routing::get(list))
        .route("/download-service/files/activity/{id}", axum::routing::get(download))
        .route("/download-service/export/gpx/activity/{id}", axum::routing::get(export_gpx))
        .route("/weight-service/weight/range/{from}/{to}", axum::routing::get(weights))
        .with_state(m);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    format!("http://{addr}")
}

struct Fixture {
    _dir: tempfile::TempDir,
    cfg: Arc<Validated>,
    db: Db,
    app: Router,
    runner: Arc<Runner>,
    secrets: Arc<Secrets>,
    mock: Mock,
}

async fn fixture(acts: Vec<Act>) -> Fixture {
    fixture_with(acts, Secrets::ephemeral()).await
}

async fn fixture_with(acts: Vec<Act>, secrets: Secrets) -> Fixture {
    let mock = Mock { acts: Arc::new(Mutex::new(acts)), ..Default::default() };
    let base = mock_server(mock.clone()).await;
    let dir = common::temp();
    let extra = format!(
        "[garmin]\napi_base_url = \"{base}\"\nrequest_delay_ms = 0\n\n[processing.vehicle_detection.avg_speed_kmh]\ncycling = 70.0\n"
    );
    let text = common::config_text(dir.path(), "", &extra);
    let cfg = Arc::new(config::parse(&dir.path().join("t.toml"), &text).unwrap());
    let started = startup::prepare(&cfg).await.unwrap();
    let db = started.db.clone();
    drop(started);
    let runner = Arc::new(Runner::default());
    let secrets = Arc::new(secrets);
    let app = api::router(AppState {
        cfg: cfg.clone(),
        db: db.clone(),
        garmin: runner.clone(),
        backup: Default::default(),
        secrets: secrets.clone(),
    });
    Fixture { _dir: dir, cfg, db, app, runner, secrets, mock }
}

async fn call(f: &Fixture, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method.clone()).uri(format!("/api/v1{path}")).header("host", HOST);
    if method != Method::GET {
        req = req.header("origin", ORIGIN);
    }
    let req = match body {
        Some(b) => req.header("content-type", "application/json").body(Body::from(b.to_string())).unwrap(),
        None => req.body(Body::empty()).unwrap(),
    };
    common::contract::call_json(&f.app, req).await
}

async fn run(f: &Fixture) -> garmin::Progress {
    f.runner.run_once(&f.cfg, &f.db, &f.secrets).await.expect("kein Lauf aktiv").expect("Lauf erfolgreich")
}

async fn scalar(db: &Db, sql: &str) -> Value {
    let v: Option<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_string())).fetch_one(&db.reader).await.unwrap();
    json!(v)
}

fn history() -> Vec<Act> {
    vec![
        Act { id: 103, start_s: T0 + 2 * DAY, type_key: "road_biking", body: Body_::Fit(fit(T0 + 2 * DAY, 130)) },
        Act { id: 102, start_s: T0 + DAY, type_key: "mountain_biking", body: Body_::Fit(fit(T0 + DAY, 140)) },
        Act { id: 101, start_s: T0, type_key: "running", body: Body_::Garbage },
        Act { id: 100, start_s: T0 - DAY, type_key: "running", body: Body_::Missing },
    ]
}

#[tokio::test]
async fn settings_check_key_and_never_return_it() {
    let f = fixture(vec![]).await;
    let (s, v) = call(&f, Method::GET, "/garmin", None).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["data"]["configured"], false);
    assert_eq!(v["data"]["interval_minutes"], 30);

    let (s, v) = call(&f, Method::POST, "/garmin/sync", None).await;
    assert_eq!((s, v["error"]["code"].as_str()), (StatusCode::CONFLICT, Some("garmin_not_configured")));

    let (s, v) = call(&f, Method::PATCH, "/garmin", Some(json!({ "api_key": "wrong-key-1" }))).await;
    assert_eq!((s, v["error"]["code"].as_str()), (StatusCode::BAD_REQUEST, Some("garmin_key_invalid")));

    let (s, v) = call(&f, Method::PATCH, "/garmin", Some(json!({ "interval_minutes": 2 }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST, "{v}");
    let (s, _) = call(&f, Method::PATCH, "/garmin", Some(json!({ "start_date": "2026-13-01" }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = call(&f, Method::PATCH, "/garmin", Some(json!({ "password": "x" }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    let (s, v) = call(
        &f,
        Method::PATCH,
        "/garmin",
        Some(json!({ "api_key": KEY, "enabled": true, "start_date": "2020-01-01", "interval_minutes": 60 })),
    )
    .await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let d = &v["data"];
    assert_eq!((d["configured"].clone(), d["enabled"].clone(), d["interval_minutes"].clone()), (json!(true), json!(true), json!(60)));
    assert_eq!(d["start_date"], "2020-01-01");
    assert!(!v.to_string().contains(KEY), "Schlüssel darf nie zurückkommen: {v}");

    let (s, v) = call(&f, Method::PATCH, "/garmin", Some(json!({ "api_key": null }))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["data"]["configured"], false);
}

async fn stored_key(db: &Db) -> Option<String> {
    sqlx::query_scalar("SELECT api_key FROM garmin_settings WHERE id = 1").fetch_one(&db.reader).await.unwrap()
}

#[tokio::test]
async fn key_is_stored_encrypted_and_plaintext_is_sealed() {
    let f = fixture(vec![]).await;
    let (s, _) = call(&f, Method::PATCH, "/garmin", Some(json!({ "api_key": KEY }))).await;
    assert_eq!(s, StatusCode::OK);
    let stored = stored_key(&f.db).await.unwrap();
    assert!(Secrets::is_sealed(&stored) && !stored.contains(KEY), "{stored}");
    assert_eq!(garmin::store::load(&f.db, &f.secrets).await.unwrap().api_key.as_deref(), Some(KEY));

    // Klartext aus der Zeit vor #10 wird beim Start verschlüsselt und bleibt nutzbar.
    sqlx::query("UPDATE garmin_settings SET api_key = ?").bind(KEY).execute(&f.db.writer).await.unwrap();
    assert_eq!(garmin::store::load(&f.db, &f.secrets).await.unwrap().api_key.as_deref(), Some(KEY));
    assert!(garmin::store::seal_plaintext(&f.db, &f.secrets).await.unwrap());
    assert!(!garmin::store::seal_plaintext(&f.db, &f.secrets).await.unwrap());
    assert!(Secrets::is_sealed(&stored_key(&f.db).await.unwrap()));
    assert_eq!(garmin::store::load(&f.db, &f.secrets).await.unwrap().api_key.as_deref(), Some(KEY));
}

#[tokio::test]
async fn key_from_other_key_file_pauses_sync_until_replaced() {
    let f = fixture(vec![]).await;
    // Wie nach einer Wiederherstellung auf einem anderen Rechner: Wert gehört zu einer anderen Schlüsseldatei.
    let foreign = Secrets::ephemeral().seal(secrets::GARMIN_API_KEY, KEY).unwrap();
    sqlx::query("UPDATE garmin_settings SET api_key = ?, enabled = 1").bind(&foreign).execute(&f.db.writer).await.unwrap();

    let (_, v) = call(&f, Method::GET, "/garmin", None).await;
    assert_eq!((v["data"]["configured"].clone(), v["data"]["key_unreadable"].clone()), (json!(false), json!(true)));
    let (s, v) = call(&f, Method::POST, "/garmin/sync", None).await;
    assert_eq!((s, v["error"]["code"].clone()), (StatusCode::CONFLICT, json!("garmin_not_configured")));
    assert!(matches!(f.runner.run_once(&f.cfg, &f.db, &f.secrets).await, Some(Err(_))));
    assert_eq!(f.mock.downloads.load(Ordering::SeqCst), 0);
    let (_, v) = call(&f, Method::GET, "/system", None).await;
    assert!(v["data"]["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "garmin_key_unreadable"), "{v}");

    let (s, v) = call(&f, Method::PATCH, "/garmin", Some(json!({ "api_key": KEY }))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!((v["data"]["configured"].clone(), v["data"]["key_unreadable"].clone()), (json!(true), json!(false)));
    let (_, v) = call(&f, Method::GET, "/system", None).await;
    assert!(!v.to_string().contains("garmin_key_unreadable"), "{v}");
}

#[tokio::test]
async fn without_key_file_a_key_cannot_be_stored() {
    let f = fixture_with(vec![], Secrets::unavailable("test")).await;
    let (s, v) = call(&f, Method::PATCH, "/garmin", Some(json!({ "api_key": KEY }))).await;
    assert_eq!((s, v["error"]["code"].clone()), (StatusCode::SERVICE_UNAVAILABLE, json!("secrets_unavailable")));
    assert_eq!(stored_key(&f.db).await, None);
    // Andere Einstellungen gehen weiter.
    let (s, _) = call(&f, Method::PATCH, "/garmin", Some(json!({ "interval_minutes": 90 }))).await;
    assert_eq!(s, StatusCode::OK);
    let (_, v) = call(&f, Method::GET, "/system", None).await;
    assert!(v["data"]["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "secrets_unavailable"), "{v}");
}

#[tokio::test]
async fn backfill_imports_links_rejects_and_then_only_fetches_new() {
    let f = fixture(history()).await;
    // Vorhandene Aktivität zur selben Zeit wie 102, aber andere Datei (andere HF): Duplikatkandidat.
    let pre = garmin::sync::import(&f.cfg, &f.db, &no_meta(), fit(T0 + DAY, 150), garmin::client::FileKind::Fit, false).await.unwrap();
    assert_eq!(pre.status, "imported");
    let pre_id = pre.activity_id.unwrap();

    let (s, _) = call(&f, Method::PATCH, "/garmin", Some(json!({ "api_key": KEY }))).await;
    assert_eq!(s, StatusCode::OK);
    let p = run(&f).await;
    assert_eq!((p.total, p.processed, p.imported, p.linked, p.rejected, p.failed), (4, 4, 1, 1, 2, 0), "{p:?}");
    assert_eq!(f.mock.downloads.load(Ordering::SeqCst), 4);

    // Garmin-Typ ersetzt den generischen Sport der Datei; Titel nach TrackCraft-Regel.
    let (title, source, class, sub): (String, String, String, Option<String>) = sqlx::query_as(
        "SELECT a.title, a.source_sport, a.sport_class, a.sub_sport FROM activities a \
         JOIN garmin_activities g ON g.activity_id = a.id WHERE g.garmin_id = 103",
    )
    .fetch_one(&f.db.reader)
    .await
    .unwrap();
    assert_eq!((source.as_str(), class.as_str(), sub.as_deref()), ("road_biking", "cycling", Some("road")));
    assert_eq!(title, "Rennrad 03.07.2026 10:00");
    // 102 nur verknüpft, nicht doppelt angelegt
    assert_eq!(scalar(&f.db, "SELECT activity_id FROM garmin_activities WHERE garmin_id = 102").await, json!(pre_id));
    assert_eq!(scalar(&f.db, "SELECT CAST(count(*) AS TEXT) FROM activities").await, json!("2"));
    assert_eq!(scalar(&f.db, "SELECT reason_code FROM garmin_activities WHERE garmin_id = 100").await, json!("garmin_not_found"));
    assert_eq!(scalar(&f.db, "SELECT reason_code FROM garmin_activities WHERE garmin_id = 101").await, json!("invalid_archive"));

    let (_, v) = call(&f, Method::GET, "/garmin", None).await;
    let d = &v["data"];
    assert_eq!(d["backfill_done"], true);
    assert_eq!(d["last_error"], Value::Null);
    assert_eq!(d["counts"], json!({ "imported": 1, "linked": 1, "locked": 0, "rejected": 2, "failed": 0 }));
    let (_, v) = call(&f, Method::GET, "/garmin/activities?status=rejected", None).await;
    assert_eq!(v["meta"]["total"], 2);
    assert_eq!(v["data"][0]["garmin_id"], "101");
    let (_, v) = call(&f, Method::GET, "/garmin/activities?status=linked,rejected", None).await;
    assert_eq!(v["meta"]["total"], 3);
    let (s, _) = call(&f, Method::GET, "/garmin/activities?status=rejected,nope", None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Zweiter Lauf: nichts Neues, keine Downloads, nur eine Listenseite.
    let calls = f.mock.list_calls.load(Ordering::SeqCst);
    let p = run(&f).await;
    assert_eq!((p.total, p.processed), (0, 0));
    assert_eq!(f.mock.downloads.load(Ordering::SeqCst), 4);
    assert_eq!(f.mock.list_calls.load(Ordering::SeqCst), calls + 1);

    // Neue Aktivität bei Garmin: nur sie wird geholt.
    f.mock.acts.lock().unwrap().push(Act { id: 104, start_s: T0 + 3 * DAY, type_key: "running", body: Body_::Fit(fit(T0 + 3 * DAY, 120)) });
    let p = run(&f).await;
    assert_eq!((p.total, p.processed, p.imported), (1, 1, 1));
    assert_eq!(f.mock.downloads.load(Ordering::SeqCst), 5);

    // Erneut versuchen: Abweisungen vergessen, nächster Lauf holt nur sie.
    let (s, v) = call(&f, Method::POST, "/garmin/activities/retry", None).await;
    assert_eq!((s, v["data"]["reset"].clone()), (StatusCode::OK, json!(2)));
    let p = run(&f).await;
    assert_eq!((p.total, p.processed, p.rejected), (2, 2, 2));
}

/// #144: GPX im Original-ZIP wird importiert; eine in Garmin gekürzte Autofahrt kommt über den GPX-Export. Ein
/// verweigerter Export hält den Lauf nicht an; die FIT wird dann markiert übernommen (#153).
#[tokio::test]
async fn gpx_originals_and_trimmed_vehicle_rides() {
    let acts = vec![
        Act { id: 200, start_s: T0, type_key: "cycling", body: Body_::GpxZip(gpx(T0, 40)) },
        Act { id: 201, start_s: T0 + DAY, type_key: "cycling", body: Body_::Trimmed(fit_with_car(T0 + DAY), Some(gpx(T0 + DAY, 31))) },
        Act { id: 202, start_s: T0 + 2 * DAY, type_key: "cycling", body: Body_::Trimmed(fit_with_car(T0 + 2 * DAY), None) },
    ];
    let f = fixture(acts).await;
    let (s, _) = call(&f, Method::PATCH, "/garmin", Some(json!({ "api_key": KEY }))).await;
    assert_eq!(s, StatusCode::OK);
    let p = run(&f).await;
    assert_eq!((p.total, p.processed, p.imported, p.locked, p.failed), (3, 3, 3, 0, 0), "{p:?}");
    assert_eq!(f.mock.exports.load(Ordering::SeqCst), 2, "Export nur für die FIT mit Fahrzeugabschnitt");

    assert_eq!(scalar(&f.db, "SELECT status FROM garmin_activities WHERE garmin_id = 200").await, json!("imported"));
    assert_eq!(scalar(&f.db, "SELECT reason_code FROM garmin_activities WHERE garmin_id = 200").await, Value::Null);
    let file: String = sqlx::query_scalar(
        "SELECT o.format FROM activities a JOIN original_files o ON o.id = a.original_file_id \
         JOIN garmin_activities g ON g.activity_id = a.id WHERE g.garmin_id = 200",
    )
    .fetch_one(&f.db.reader)
    .await
    .unwrap();
    assert_eq!(file, "gpx");

    assert_eq!(scalar(&f.db, "SELECT status FROM garmin_activities WHERE garmin_id = 201").await, json!("imported"));
    assert_eq!(scalar(&f.db, "SELECT reason_code FROM garmin_activities WHERE garmin_id = 201").await, json!("gpx_export"));
    let clean =
        scalar(&f.db, "SELECT a.vehicle_status FROM activities a JOIN garmin_activities g ON g.activity_id = a.id WHERE g.garmin_id = 201")
            .await;
    assert_eq!(clean, Value::Null, "sauberer GPX-Export ohne Vermerk");
    assert_eq!(scalar(&f.db, "SELECT status FROM garmin_activities WHERE garmin_id = 202").await, json!("imported"));
    assert_eq!(scalar(&f.db, "SELECT reason_code FROM garmin_activities WHERE garmin_id = 202").await, json!("vehicle_flagged"));
    let (format, status): (String, String) = sqlx::query_as(
        "SELECT o.format, a.vehicle_status FROM activities a JOIN original_files o ON o.id = a.original_file_id \
         JOIN garmin_activities g ON g.activity_id = a.id WHERE g.garmin_id = 202",
    )
    .fetch_one(&f.db.reader)
    .await
    .unwrap();
    assert_eq!((format.as_str(), status.as_str()), ("fit", "flagged"), "FIT markiert übernommen");
}

/// Zahl der Aktivitäten in der Liste und in ihrer Summenzeile
async fn counted(f: &Fixture) -> (Value, Value) {
    let (_, v) = call(f, Method::GET, "/activities?limit=50", None).await;
    (v["meta"]["total"].clone(), v["meta"]["summary"]["count"].clone())
}

/// #153: Die markierte Aktivität zählt nicht in Summen; Bestätigen von Hand und Zuschneiden geben sie frei,
/// Zurücknehmen markiert wieder.
#[tokio::test]
async fn vehicle_flag_is_not_evaluated_until_trimmed_or_confirmed() {
    let acts = vec![
        Act { id: 300, start_s: T0, type_key: "cycling", body: Body_::Trimmed(fit_with_car(T0), None) },
        Act { id: 301, start_s: T0 + DAY, type_key: "cycling", body: Body_::Fit(fit(T0 + DAY, 150)) },
    ];
    let f = fixture(acts).await;
    let (s, _) = call(&f, Method::PATCH, "/garmin", Some(json!({ "api_key": KEY }))).await;
    assert_eq!(s, StatusCode::OK);
    let p = run(&f).await;
    assert_eq!((p.imported, p.locked), (2, 0), "{p:?}");
    let id = scalar(&f.db, "SELECT activity_id FROM garmin_activities WHERE garmin_id = 300").await;
    let id = id.as_str().unwrap().to_string();
    let clean = scalar(&f.db, "SELECT activity_id FROM garmin_activities WHERE garmin_id = 301").await;

    let vehicle = |v: &Value| v["data"]["vehicle"]["status"].clone();
    let (_, v) = call(&f, Method::GET, &format!("/activities/{id}"), None).await;
    assert_eq!(vehicle(&v), json!("flagged"));
    assert!(v["data"]["vehicle"]["message"].as_str().unwrap().contains("Vermutlich Fahrzeug"), "{v}");
    assert_eq!(counted(&f).await, (json!(2), json!(1)), "in der Liste, nicht in der Summe");
    // Filter „Nur mit Fahrzeug“ (#165)
    let (s, v) = call(&f, Method::GET, "/activities?vehicle=flagged", None).await;
    assert_eq!((s, v["meta"]["total"].clone(), v["data"][0]["id"].clone()), (StatusCode::OK, json!(1), json!(id)));
    let (s, _) = call(&f, Method::GET, "/activities?vehicle=boot", None).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // Von Hand bestätigen: zählt; zurücknehmen ohne Schnitt: wieder markiert
    let (s, v) = call(&f, Method::PUT, &format!("/activities/{id}/vehicle"), Some(json!({ "confirmed": true }))).await;
    assert_eq!((s, vehicle(&v)), (StatusCode::OK, json!("confirmed")));
    assert_eq!(counted(&f).await, (json!(2), json!(2)));
    let (s, v) = call(&f, Method::PUT, &format!("/activities/{id}/vehicle"), Some(json!({ "confirmed": false }))).await;
    assert_eq!((s, vehicle(&v)), (StatusCode::OK, json!("flagged")));
    assert_eq!(counted(&f).await, (json!(2), json!(1)));

    // Autofahrt abschneiden (ab Punkt 30): erneute Prüfung ohne Fund
    let cut = json!({ "cuts": [{ "section_index": 0, "start_index": 30, "end_index": 90 }] });
    let (s, v) = call(&f, Method::PUT, &format!("/activities/{id}/track-edit"), Some(cut)).await;
    assert_eq!((s, vehicle(&v)), (StatusCode::OK, json!("cleared")), "{v}");
    let (_, v) = call(&f, Method::GET, "/activities?vehicle=flagged", None).await;
    assert_eq!(v["meta"]["total"], json!(0), "nach dem Zuschneiden nicht mehr im Filter");
    assert_eq!(counted(&f).await, (json!(2), json!(2)));
    // Zuschnitt zurücknehmen: wieder markiert
    let (s, v) = call(&f, Method::DELETE, &format!("/activities/{id}/track-edit"), None).await;
    assert_eq!((s, vehicle(&v)), (StatusCode::OK, json!("flagged")));

    // Ohne Fund nichts zu bestätigen
    let (s, v) =
        call(&f, Method::PUT, &format!("/activities/{}/vehicle", clean.as_str().unwrap()), Some(json!({ "confirmed": true }))).await;
    assert_eq!((s, v["error"]["code"].clone()), (StatusCode::CONFLICT, json!("no_vehicle_finding")));
}

#[tokio::test]
async fn start_date_limits_backfill_and_expired_key_is_reported() {
    let f = fixture(history()).await;
    let (s, _) = call(&f, Method::PATCH, "/garmin", Some(json!({ "api_key": KEY, "start_date": "2026-07-02" }))).await;
    assert_eq!(s, StatusCode::OK);
    let p = run(&f).await;
    assert_eq!((p.processed, p.imported), (2, 2), "{p:?}");
    assert_eq!(scalar(&f.db, "SELECT CAST(backfill_done AS TEXT) FROM garmin_settings").await, json!("1"));

    // Früheres Anfangsdatum: Gesamtimport läuft weiter zurück.
    let (s, v) = call(&f, Method::PATCH, "/garmin", Some(json!({ "start_date": null }))).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(v["data"]["backfill_done"], false);
    let p = run(&f).await;
    assert_eq!(p.processed, 2);

    // Schlüssel abgelaufen: Lauf bricht ab, Status nennt den Grund.
    sqlx::query("UPDATE garmin_settings SET api_key = 'expired-key-9'").execute(&f.db.writer).await.unwrap();
    let r = f.runner.run_once(&f.cfg, &f.db, &f.secrets).await.unwrap();
    assert!(r.is_err());
    let (_, v) = call(&f, Method::GET, "/garmin", None).await;
    assert_eq!(v["data"]["last_error"]["code"], "garmin_key_invalid");
    assert_eq!(v["data"]["running"], false);
}

/// Garmin-Antwort mit drei Messungen: alt ohne timestampGMT und ohne Körperwerte, Index-Waage, in Connect eingetragen.
fn weight_doc(index_weight: f64, manual_weight: f64) -> Value {
    json!({ "dailyWeightSummaries": [
        { "allWeightMetrics": [{ "samplePk": 7, "date": 1_340_000_000_000_i64, "weight": 84_000.0, "timestampGMT": null, "bmi": 25.4, "sourceType": "UNKNOWN" }] },
        { "allWeightMetrics": [
            { "samplePk": 1_764_570_000_123_i64, "date": 1_764_573_000_000_i64, "timestampGMT": 1_764_569_400_000_i64, "weight": index_weight,
              "bodyFat": 18.24, "bodyWater": 59.1, "muscleMass": 61_200.0, "boneMass": 3_400.0, "bmi": 24.5, "sourceType": "INDEX_SCALE",
              "visceralFat": null },
            { "samplePk": 1_764_600_000_000_i64, "date": 1_764_603_600_000_i64, "timestampGMT": 1_764_600_000_000_i64, "weight": manual_weight,
              "bmi": 24.0, "sourceType": "USER_SETTING" }
        ]}
    ]})
}

#[tokio::test]
async fn health_backfill_then_recent_days_and_trackcraft_wins() {
    let f = fixture(vec![]).await;
    *f.mock.weights.lock().unwrap() = weight_doc(81_300.0, 80_000.0);
    call(&f, Method::PATCH, "/garmin", Some(json!({ "api_key": KEY }))).await;

    let p = run(&f).await;
    assert_eq!((p.health_new, p.health_updated), (3, 0), "{p:?}");
    assert!(f.mock.weight_calls.lock().unwrap()[0].starts_with("2000-01-01/"));
    let (s, v) = call(&f, Method::GET, "/body-measurements", None).await;
    assert_eq!(s, StatusCode::OK);
    let list = v["data"].as_array().unwrap();
    assert_eq!(list.len(), 3);
    let index = list.iter().find(|m| m["garmin_source_type"] == "INDEX_SCALE").unwrap();
    assert_eq!(
        (&index["weight_g"], &index["body_fat_pct"], &index["muscle_mass_g"], &index["bmi"], &index["bmi_source"], &index["source"]),
        (&json!(81_300), &json!(18.2), &json!(61_200), &json!(24.5), &json!("garmin"), &json!("garmin"))
    );
    assert_eq!(index["measured_at"], "2025-12-01T06:10:00.000Z");
    let (_, g) = call(&f, Method::GET, "/garmin", None).await;
    assert_eq!((g["data"]["health"]["backfill_done"].as_bool(), g["data"]["health"]["measurements"].as_i64()), (Some(true), Some(3)));

    // In TrackCraft: Index-Messung ändern, eingetragene löschen
    let id = index["id"].as_str().unwrap().to_string();
    let (s, v) =
        call(&f, Method::PATCH, &format!("/body-measurements/{id}"), Some(json!({ "weight_g": 81_000, "note": "korrigiert" }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["data"]["edited"].as_bool(), v["data"]["body_fat_pct"].as_f64()), (Some(true), Some(18.2)));
    let manual = list.iter().find(|m| m["garmin_source_type"] == "USER_SETTING").unwrap()["id"].as_str().unwrap().to_string();
    let (s, _) = call(&f, Method::DELETE, &format!("/body-measurements/{manual}"), None).await;
    assert_eq!(s, StatusCode::NO_CONTENT);

    // Garmin ändert beide und die alte; nur die alte wird nachgezogen, die gelöschte kommt nicht wieder
    *f.mock.weights.lock().unwrap() = weight_doc(82_000.0, 79_000.0);
    let doc = f.mock.weights.lock().unwrap().clone();
    let mut doc = doc;
    doc["dailyWeightSummaries"][0]["allWeightMetrics"][0]["weight"] = json!(84_500.0);
    *f.mock.weights.lock().unwrap() = doc;
    let p = run(&f).await;
    assert_eq!((p.health_new, p.health_updated), (0, 1), "{p:?}");
    assert!(!f.mock.weight_calls.lock().unwrap()[1].starts_with("2000-01-01/"), "danach nur die letzten Tage");
    let (_, v) = call(&f, Method::GET, "/body-measurements", None).await;
    let weights: Vec<i64> = v["data"].as_array().unwrap().iter().map(|m| m["weight_g"].as_i64().unwrap()).collect();
    assert_eq!(weights, [84_500, 81_000]);

    // Bereich Gesundheit aus: kein Abruf der Werte
    call(&f, Method::PATCH, "/modules", Some(json!({ "health": false }))).await;
    run(&f).await;
    assert_eq!(f.mock.weight_calls.lock().unwrap().len(), 2);
    // Schalter im Garmin-Abruf aus: ebenso
    call(&f, Method::PATCH, "/modules", Some(json!({ "health": true }))).await;
    let (s, v) = call(&f, Method::PATCH, "/garmin", Some(json!({ "health_enabled": false }))).await;
    assert_eq!((s, v["data"]["health"]["enabled"].as_bool()), (StatusCode::OK, Some(false)));
    run(&f).await;
    assert_eq!(f.mock.weight_calls.lock().unwrap().len(), 2);
}

/// Migration 34 (#153): wegen Fahrzeug gesperrte Abrufe werden vergessen und der Gesamtimport liest neu; andere
/// gesperrte Einträge bleiben.
#[tokio::test]
async fn migration_34_forgets_vehicle_locks() {
    let dir = common::temp();
    let cfg = common::validated(dir.path());
    std::fs::create_dir_all(&cfg.raw.paths.database_dir).unwrap();
    let db = Db::open(&cfg.database_file()).await.unwrap();
    let pending = db.pending_migrations().await.unwrap();
    let upto33: Vec<_> = pending.iter().copied().filter(|(v, _)| *v <= 33).collect();
    db.migrate(&upto33).await.unwrap();
    sqlx::raw_sql(
        "UPDATE garmin_settings SET backfill_done = 1 WHERE id = 1;
         INSERT INTO garmin_activities (garmin_id, start_time_ms, status, reason_code, created_at_ms, updated_at_ms) VALUES
           (1, 0, 'locked', 'locked_vehicle', 0, 0), (2, 0, 'locked', 'locked_limit', 0, 0), (3, 0, 'rejected', 'invalid_archive', 0, 0);",
    )
    .execute(&db.writer)
    .await
    .unwrap();
    let rest = db.pending_migrations().await.unwrap();
    db.migrate(&rest).await.unwrap();
    let ids: Vec<i64> =
        sqlx::query_scalar("SELECT garmin_id FROM garmin_activities ORDER BY garmin_id").fetch_all(&db.reader).await.unwrap();
    assert_eq!(ids, [2, 3]);
    let done: i64 = sqlx::query_scalar("SELECT backfill_done FROM garmin_settings WHERE id = 1").fetch_one(&db.reader).await.unwrap();
    assert_eq!(done, 0);
    db.close().await;
}

async fn title_of(f: &Fixture, garmin_id: i64) -> (Value, Value) {
    let id = scalar(&f.db, &format!("SELECT activity_id FROM garmin_activities WHERE garmin_id = {garmin_id}")).await;
    let (_, v) = call(f, Method::GET, &format!("/activities/{}", id.as_str().unwrap()), None).await;
    (v["data"]["title"].clone(), v["data"]["description"].clone())
}

/// #152: Name und Beschreibung aus Garmin Connect beim Anlegen; bei vorhandenen Aktivitäten nur statt Ersatztitel bzw.
/// leerer Beschreibung, auch einmalig für den Altbestand. Ein TrackCraft-Titel wird nie überschrieben.
#[tokio::test]
async fn garmin_names_replace_only_fallback_titles() {
    let acts = vec![Act { id: 400, start_s: T0, type_key: "cycling", body: Body_::Fit(fit(T0, 120)) }];
    let f = fixture(acts).await;
    // Schon vor dem Abruf da (anderer Import, Ersatztitel): wird beim Verknüpfen benannt
    let pre = garmin::sync::import(&f.cfg, &f.db, &no_meta(), fit(T0 + 2 * DAY, 150), garmin::client::FileKind::Fit, false).await.unwrap();
    let pre_id = pre.activity_id.unwrap();
    let (s, _) = call(&f, Method::PATCH, "/garmin", Some(json!({ "api_key": KEY }))).await;
    assert_eq!(s, StatusCode::OK);

    // A: Garmin liefert noch keine Namen → Ersatztitel
    run(&f).await;
    let (title, _) = title_of(&f, 400).await;
    assert!(title.as_str().unwrap().ends_with(":00"), "Ersatztitel erwartet: {title}");
    assert_eq!(scalar(&f.db, "SELECT CAST(names_done AS TEXT) FROM garmin_settings").await, json!("1"));

    // B: Altbestand noch nicht nachbenannt (wie nach dem Update), neue und verknüpfte Aktivität mit Namen
    sqlx::query("UPDATE garmin_settings SET names_done = 0").execute(&f.db.writer).await.unwrap();
    {
        let mut n = f.mock.names.lock().unwrap();
        n.insert(400, ("Feierabendrunde", Some("Mit Rückenwind")));
        n.insert(401, ("Garmin-Name neu", None));
        n.insert(402, ("Garmin-Name verknüpft", Some("Aus Garmin")));
    }
    f.mock.acts.lock().unwrap().extend([
        Act { id: 401, start_s: T0 + DAY, type_key: "cycling", body: Body_::Fit(fit(T0 + DAY, 120)) },
        Act { id: 402, start_s: T0 + 2 * DAY, type_key: "cycling", body: Body_::Fit(fit(T0 + 2 * DAY, 120)) },
    ]);
    let p = run(&f).await;
    assert_eq!((p.imported, p.linked), (1, 1), "{p:?}");
    assert_eq!(title_of(&f, 400).await, (json!("Feierabendrunde"), json!("Mit Rückenwind")), "Altbestand nachbenannt");
    assert_eq!(title_of(&f, 401).await, (json!("Garmin-Name neu"), Value::Null), "neu angelegt");
    assert_eq!(scalar(&f.db, "SELECT activity_id FROM garmin_activities WHERE garmin_id = 402").await, json!(pre_id));
    assert_eq!(title_of(&f, 402).await, (json!("Garmin-Name verknüpft"), json!("Aus Garmin")), "verknüpft, Ersatztitel ersetzt");

    // C: in TrackCraft umbenannt und Beschreibung geleert → bleibt; nur die leere Beschreibung wird gefüllt
    let id = scalar(&f.db, "SELECT activity_id FROM garmin_activities WHERE garmin_id = 400").await;
    let (s, _) = call(
        &f,
        Method::PATCH,
        &format!("/activities/{}", id.as_str().unwrap()),
        Some(json!({ "title": "Mein Titel", "description": null })),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    sqlx::query("UPDATE garmin_settings SET names_done = 0").execute(&f.db.writer).await.unwrap();
    f.mock.names.lock().unwrap().insert(400, ("Anderer Garmin-Name", Some("Neu aus Garmin")));
    run(&f).await;
    assert_eq!(title_of(&f, 400).await, (json!("Mein Titel"), json!("Neu aus Garmin")));
}
