//! Höhe korrigieren (#105): Vorschau, beide Methoden, Original wiederherstellen, Kachel-Download abschaltbar,
//! Meer ohne Kachel. Der Copernicus-Bucket ist hier ein nachgebauter Dienst mit einer kleinen Kachel.

mod common;

use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use trackcraft::api::{self, AppState};
use trackcraft::config;
use trackcraft::dem::cog::fixture::tiny_tiff;
use trackcraft::startup;

const HOST: &str = "trackcraft.test";
const ORIGIN: &str = "https://trackcraft.test";
const T0: i64 = 1_782_892_800; // 2026-07-01T08:00:00Z
const TILE: &str = "Copernicus_DSM_COG_10_N47_00_E011_00_DEM";

type Requests = Arc<Mutex<Vec<String>>>;

/// Kachel N47/E011: 8×8 Pixel zu 0,001°, Zeile 0 bei 47,007° (Norden), nach Norden je Zeile 5 m höher.
fn tile() -> Vec<u8> {
    let vals: Vec<f32> = (0..64).map(|i| 400.0 + (7 - i / 8) as f32 * 5.0).collect();
    tiny_tiff(&vals, 8, 8, 10.997, 47.007, 0.001)
}

async fn bucket(State(r): State<Requests>, Path((dir, file)): Path<(String, String)>) -> Response {
    r.lock().unwrap().push(file.clone());
    if dir == TILE && file == format!("{TILE}.tif") { tile().into_response() } else { StatusCode::NOT_FOUND.into_response() }
}

struct Fixture {
    dir: tempfile::TempDir,
    app: Router,
    requests: Requests,
}

async fn fixture() -> Fixture {
    let requests: Requests = Default::default();
    let mock = Router::new().route("/{dir}/{file}", axum::routing::get(bucket)).with_state(requests.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
    let dir = common::temp();
    let text = common::config_text(dir.path(), "", &format!("[elevation_model]\nurl = \"http://{addr}\"\nsmoothing_m = 0\n"));
    let cfg = Arc::new(config::parse(&dir.path().join("t.toml"), &text).unwrap());
    let started = startup::prepare(&cfg).await.unwrap();
    let db = started.db.clone();
    drop(started);
    let app = api::router(AppState { cfg, db, garmin: Default::default(), backup: Default::default(), secrets: Default::default() });
    Fixture { dir, app, requests }
}

async fn send(f: &Fixture, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method.clone()).uri(path).header("host", HOST);
    if method != Method::GET {
        req = req.header("origin", ORIGIN).header("content-type", "application/json");
    }
    let req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
    common::contract::call_json(&f.app, req).await
}

/// 20 Punkte nach Norden, je 0,0003° (gut 33 m), Höhe immer 500 m (wie eine GPS-Höhe ohne Verlauf).
fn gpx(lat0: f64, lon: f64, start: i64) -> Vec<u8> {
    let mut s = String::from(
        "<?xml version=\"1.0\"?>\n<gpx version=\"1.1\" creator=\"test\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n<trk><type>cycling</type><trkseg>\n",
    );
    for i in 0..20 {
        let t = chrono::DateTime::from_timestamp(start + i * 10, 0).unwrap();
        s.push_str(&format!(
            "<trkpt lat=\"{:.6}\" lon=\"{lon:.6}\"><ele>500</ele><time>{}</time></trkpt>\n",
            lat0 + i as f64 * 0.0003,
            t.format("%Y-%m-%dT%H:%M:%SZ")
        ));
    }
    s.push_str("</trkseg></trk></gpx>\n");
    s.into_bytes()
}

const BOUNDARY: &str = "----trackcraft-test";

async fn import(f: &Fixture, lat0: f64, lon: f64, start: i64) -> String {
    let mut body = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"t.gpx\"\r\nContent-Type: application/octet-stream\r\n\r\n"
    )
    .into_bytes();
    body.extend_from_slice(&gpx(lat0, lon, start));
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
    assert_eq!(status, StatusCode::CREATED);
    let id = v["data"]["id"].as_str().unwrap().to_string();
    let decision = json!({ "state_token": v["data"]["state_token"], "sessions": [{ "session_index": 0, "action": "import" }] });
    let (s, v) = send(f, Method::POST, &format!("/api/v1/import/jobs/{id}/confirm"), Some(decision)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    v["data"]["imported_activity_ids"][0].as_str().unwrap().to_string()
}

async fn heights(f: &Fixture, id: &str) -> Vec<f64> {
    let (s, v) = send(f, Method::GET, &format!("/api/v1/activities/{id}/track"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    v["data"]["sections"][0]["ele_m"].as_array().unwrap().iter().map(|e| e.as_f64().unwrap_or(f64::NAN)).collect()
}

#[tokio::test]
async fn corrects_elevation_and_restores_the_original() {
    let f = fixture().await;
    let id = import(&f, 47.0, 11.0, T0).await;
    let (_, a) = send(&f, Method::GET, &format!("/api/v1/activities/{id}"), None).await;
    assert_eq!((a["data"]["elevation_gain_m"].as_f64(), a["data"]["elevation_origin"].as_str()), (Some(0.0), Some("hysteresis")));
    assert_eq!(a["data"]["elevation_correction"], Value::Null);

    // Laden abgeschaltet: fehlende Kachel wird genannt, nichts geladen
    let (s, v) = send(&f, Method::GET, "/api/v1/elevation/settings", None).await;
    assert_eq!((s, v["data"]["download_enabled"].as_bool()), (StatusCode::OK, Some(true)));
    let (s, _) = send(&f, Method::PATCH, "/api/v1/elevation/settings", Some(json!({ "download_enabled": false }))).await;
    assert_eq!(s, StatusCode::OK);
    let preview = format!("/api/v1/activities/{id}/elevation-correction/preview");
    let (s, v) = send(&f, Method::POST, &preview, None).await;
    assert_eq!((s, v["error"]["code"].as_str()), (StatusCode::CONFLICT, Some("elevation_tiles_missing")), "{v}");
    assert_eq!(v["error"]["details"]["tiles"], json!([format!("{TILE}.tif")]));
    assert!(f.requests.lock().unwrap().is_empty());

    // Erlaubt: Kachel wird einmal geladen, danach aus dem Ordner
    send(&f, Method::PATCH, "/api/v1/elevation/settings", Some(json!({ "download_enabled": true }))).await;
    let (s, v) = send(&f, Method::POST, &preview, None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let d = &v["data"];
    assert_eq!(
        (d["recorded_elevation"].as_bool(), d["coverage"].as_f64(), d["model"].as_str()),
        (Some(true), Some(1.0), Some("copernicus_glo30"))
    );
    let opts = d["options"].as_array().unwrap();
    assert_eq!(opts.iter().map(|o| o["method"].as_str().unwrap()).collect::<Vec<_>>(), ["dem", "offset"]);
    // Modell steigt von 400 auf gut 428 m (5 m je 0,001°): Aufstieg knapp 28 m
    let dem_gain = opts[0]["elevation_gain_m"].as_f64().unwrap();
    assert!((24.0..=30.0).contains(&dem_gain), "{dem_gain}");
    // Versatz am Start: Modell 400 gegen 500 aufgezeichnet, Median über den ersten Kilometer
    assert!(opts[1]["offset_m"].as_f64().unwrap() < -80.0, "{v}");
    assert_eq!(opts[1]["elevation_gain_m"].as_f64(), Some(0.0));
    send(&f, Method::POST, &preview, None).await;
    assert_eq!(f.requests.lock().unwrap().len(), 1);
    assert!(f.dir.path().join(format!("data/database/dem/{TILE}.tif")).is_file());

    // Ersetzen
    let path = format!("/api/v1/activities/{id}/elevation-correction");
    let (s, v) = send(&f, Method::PUT, &path, Some(json!({ "method": "dem" }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let a = &v["data"];
    assert_eq!((a["elevation_origin"].as_str(), a["elevation_correction"]["method"].as_str()), (Some("dem"), Some("dem")));
    assert_eq!(a["elevation_gain_m"].as_f64(), Some(dem_gain));
    let h = heights(&f, &id).await;
    assert_eq!(h[0], 400.0);
    assert!(h[19] > 425.0, "{h:?}");

    // Versatz statt Ersetzen: Verlauf bleibt flach, nur verschoben
    let (s, v) = send(&f, Method::PUT, &path, Some(json!({ "method": "offset" }))).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!((v["data"]["elevation_origin"].as_str(), v["data"]["elevation_gain_m"].as_f64()), (Some("hysteresis"), Some(0.0)));
    let off = v["data"]["elevation_correction"]["offset_m"].as_f64().unwrap();
    let h = heights(&f, &id).await;
    assert!(h.iter().all(|e| (e - (500.0 + off)).abs() < 0.01), "{h:?}");

    // Original wiederherstellen; zweimal ist kein Fehler
    for _ in 0..2 {
        let (s, v) = send(&f, Method::DELETE, &path, None).await;
        assert_eq!(s, StatusCode::OK, "{v}");
        assert_eq!(v["data"]["elevation_correction"], Value::Null);
        assert_eq!(v["data"]["elevation_origin"].as_str(), Some("hysteresis"));
    }
    assert!(heights(&f, &id).await.iter().all(|e| *e == 500.0));

    // Unbekannte Methode
    let (s, v) = send(&f, Method::PUT, &path, Some(json!({ "method": "lidar" }))).await;
    assert_eq!((s, v["error"]["code"].as_str()), (StatusCode::BAD_REQUEST, Some("validation_failed")));
}

#[tokio::test]
async fn sea_without_tile_is_not_covered() {
    let f = fixture().await;
    let id = import(&f, 45.5, 13.0, T0).await;
    let (s, v) = send(&f, Method::POST, &format!("/api/v1/activities/{id}/elevation-correction/preview"), None).await;
    assert_eq!((s, v["error"]["code"].as_str()), (StatusCode::CONFLICT, Some("elevation_model_not_covering")), "{v}");
    assert_eq!(v["error"]["details"]["coverage"].as_f64(), Some(0.0));
    // Meer ist vermerkt: kein zweiter Abruf
    send(&f, Method::POST, &format!("/api/v1/activities/{id}/elevation-correction/preview"), None).await;
    assert_eq!(f.requests.lock().unwrap().len(), 1);
    let (s, _) = send(&f, Method::POST, "/api/v1/activities/00000000-0000-7000-8000-000000000000/elevation-correction/preview", None).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
}

/// Raster für das Relief der Karte (#128, RFC-0020 „Karte und Relief“).
#[tokio::test]
async fn relief_samples_the_model_and_follows_the_setting() {
    let f = fixture().await;
    let relief = async |area: &str| send(&f, Method::GET, &format!("/api/v1/map/relief?{area}"), None).await;
    let near = "west=10.9995&south=47&east=11.0005&north=47.002&columns=2&rows=3";
    let status = |v: &Value| v["data"]["status"].as_str().unwrap().to_string();

    // Nicht erlaubt oder nicht gewünscht: kein Abruf
    let (s, v) = relief(&format!("{near}&download=false")).await;
    assert_eq!((s, &v["data"]), (StatusCode::OK, &json!({ "status": "disabled", "heights": null })));
    send(&f, Method::PATCH, "/api/v1/elevation/settings", Some(json!({ "download_enabled": false }))).await;
    assert_eq!(status(&relief(near).await.1), "disabled");
    send(&f, Method::PATCH, "/api/v1/elevation/settings", Some(json!({ "download_enabled": true }))).await;
    assert_eq!(status(&relief("west=5&south=45&east=8&north=47&columns=2&rows=2").await.1), "too_large");
    assert!(f.requests.lock().unwrap().is_empty());

    // Westlich von 11° gibt es keine Kachel (Meer), östlich steigt es nach Norden um 5 m je Zeile
    let (_, v) = relief(near).await;
    assert_eq!(v["data"], json!({ "status": "ok", "heights": [0, 410, 0, 405, 0, 400] }));
    assert_eq!(f.requests.lock().unwrap().len(), 2);
    send(&f, Method::PATCH, "/api/v1/elevation/settings", Some(json!({ "download_enabled": false }))).await;
    assert_eq!(status(&relief(&format!("{near}&download=false")).await.1), "ok");

    for bad in [
        "south=47&east=11&north=48&columns=2&rows=2",
        "west=12&south=47&east=11&north=48&columns=2&rows=2",
        "west=10&south=48&east=11&north=47&columns=2&rows=2",
        "west=10&south=47&east=11&north=NaN&columns=2&rows=2",
        "west=10&south=47&east=11&north=48&columns=1&rows=2",
        "west=10&south=47&east=11&north=48&columns=1000&rows=1000",
        "west=10&south=47&east=11&north=48&columns=2&rows=2&download=ja",
        "west=10&south=47&east=11&north=48&columns=2&rows=2&zoom=3",
    ] {
        assert_eq!(relief(bad).await.0, StatusCode::BAD_REQUEST, "{bad}");
    }
}
