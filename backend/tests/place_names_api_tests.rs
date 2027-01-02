//! Namen entlang der Strecke und Kartenkacheln (#128, RFC-0020 „Höhenprofil-Fenster“) gegen einen nachgebildeten Kachelserver.

mod common;

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Mutex};

use axum::Router;
use axum::body::Body;
use axum::extract::{Path, State};
use axum::http::{Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use serde_json::{Value, json};
use trackcraft::api::{self, AppState};
use trackcraft::{config, startup};

const HOST: &str = "trackcraft.test";
const ORIGIN: &str = "https://trackcraft.test";
const BOUNDARY: &str = "----trackcraft-test";

// Kleiner Schreiber für Vector Tiles
fn varint(mut v: u64) -> Vec<u8> {
    let mut out = Vec::new();
    while v >= 0x80 {
        out.push(v as u8 | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
    out
}
fn bytes(no: u64, b: &[u8]) -> Vec<u8> {
    [varint(no << 3 | 2), varint(b.len() as u64), b.to_vec()].concat()
}
/// Ebene mit benannten Punkten `(Name, Art, x, y)` in Kacheleinheiten.
fn layer(name: &str, features: &[(&str, &str, i64, i64)]) -> Vec<u8> {
    let zigzag = |v: i64| ((v << 1) ^ (v >> 63)) as u64;
    let mut l = [bytes(1, name.as_bytes()), bytes(3, b"class"), bytes(3, b"name")].concat();
    for (i, (n, c, x, y)) in features.iter().enumerate() {
        let i = i as u64;
        let tags = [0, 2 * i, 1, 2 * i + 1].map(varint).concat();
        let geometry = [9, zigzag(*x), zigzag(*y)].map(varint).concat();
        l.extend(bytes(2, &[bytes(2, &tags), varint(3 << 3), varint(1), bytes(4, &geometry)].concat()));
        l.extend(bytes(4, &bytes(1, c.as_bytes())));
        l.extend(bytes(4, &bytes(1, n.as_bytes())));
    }
    bytes(3, &l)
}

#[derive(Default)]
struct Server {
    base: Mutex<String>,
    broken: AtomicBool,
    tiles: Mutex<Vec<String>>,
    now: AtomicUsize,
    most: AtomicUsize,
}

async fn index(State(s): State<Arc<Server>>) -> axum::Json<Value> {
    axum::Json(json!({ "tiles": [format!("{}/stand/{{z}}/{{x}}/{{y}}.pbf", s.base.lock().unwrap())] }))
}

/// Zählt einen laufenden Abruf; auch ein abgebrochener endet so, denn axum verwirft dann den Handler mitten im Warten.
struct Running(Arc<Server>);
impl Running {
    fn start(s: Arc<Server>) -> Self {
        s.most.fetch_max(s.now.fetch_add(1, SeqCst) + 1, SeqCst);
        Self(s)
    }
}
impl Drop for Running {
    fn drop(&mut self) {
        self.0.now.fetch_sub(1, SeqCst);
    }
}

async fn tile(State(s): State<Arc<Server>>, Path((z, x, y)): Path<(u32, u32, String)>) -> Response {
    let running = Running::start(s.clone());
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    drop(running);
    s.tiles.lock().unwrap().push(format!("{z}/{x}/{y}"));
    if s.broken.load(SeqCst) {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    // Strecke läuft auf 11° Ost, das ist in Kachel 8692 bei x = 2549 von 4096
    if (x, y.as_str()) != (8692, "5763.pbf") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut body = layer(
        "place",
        &[
            ("Musterdorf", "village", 2549 + 600, 2000),
            ("Weitweg", "hamlet", 0, 2000),
            ("Ortsteil", "suburb", 2549, 2000),
            ("Insel", "island", 2549, 2000),
        ],
    );
    body.extend(layer("mountain_peak", &[("Beispielpass", "saddle", 2549 + 100, 1000), ("Nebenpass", "saddle", 2549 + 900, 1000)]));
    body.extend(layer("poi", &[("Gasthof", "restaurant", 2549, 2000)]));
    body.extend(layer("water_name", &[("See", "village", 2549, 2000)]));
    body.into_response()
}

struct Fixture {
    dir: tempfile::TempDir,
    app: Router,
    server: Arc<Server>,
}

async fn fixture() -> Fixture {
    let server: Arc<Server> = Default::default();
    let mock = Router::new()
        .route("/planet", axum::routing::get(index))
        .route("/stand/{z}/{x}/{y}", axum::routing::get(tile))
        .with_state(server.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    *server.base.lock().unwrap() = format!("http://{addr}");
    tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
    let dir = common::temp();
    let text = common::config_text(dir.path(), "", &format!("[places]\ntiles_url = \"http://{addr}/planet\"\n"));
    let cfg = Arc::new(config::parse(&dir.path().join("t.toml"), &text).unwrap());
    let started = startup::prepare(&cfg).await.unwrap();
    let db = started.db.clone();
    drop(started);
    let app = api::router(AppState { cfg, db, garmin: Default::default(), backup: Default::default(), secrets: Default::default() });
    Fixture { dir, app, server }
}

async fn send(f: &Fixture, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method.clone()).uri(path).header("host", HOST);
    if method != Method::GET {
        req = req.header("origin", ORIGIN).header("content-type", "application/json");
    }
    let req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
    common::contract::call_json(&f.app, req).await
}

/// Gut 13 km auf 11° Ost nach Norden, berührt mehrere Kacheln.
async fn import(f: &Fixture) -> String {
    let mut gpx = String::from(
        "<?xml version=\"1.0\"?>\n<gpx version=\"1.1\" creator=\"test\" xmlns=\"http://www.topografix.com/GPX/1/1\">\n<trk><type>cycling</type><trkseg>\n",
    );
    for i in 0..400 {
        let t = chrono::DateTime::from_timestamp(1_780_000_000 + i * 5, 0).unwrap();
        gpx.push_str(&format!(
            "<trkpt lat=\"{:.6}\" lon=\"11.000000\"><ele>500</ele><time>{}</time></trkpt>\n",
            46.95 + i as f64 * 0.0003,
            t.format("%Y-%m-%dT%H:%M:%SZ")
        ));
    }
    gpx.push_str("</trkseg></trk></gpx>\n");
    let body = format!(
        "--{BOUNDARY}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"t.gpx\"\r\nContent-Type: application/octet-stream\r\n\r\n{gpx}\r\n--{BOUNDARY}--\r\n"
    );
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
    let decision = json!({ "state_token": v["data"]["state_token"], "sessions": [{ "session_index": 0, "action": "import" }] });
    let (s, v) = send(f, Method::POST, &format!("/api/v1/import/jobs/{}/confirm", v["data"]["id"].as_str().unwrap()), Some(decision)).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{v}");
    v["data"]["imported_activity_ids"][0].as_str().unwrap().to_string()
}

async fn places(f: &Fixture, id: &str) -> (String, Vec<String>) {
    let (s, v) = send(f, Method::GET, &format!("/api/v1/activities/{id}/places"), None).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    let names = v["data"]["places"].as_array().unwrap().iter().map(|p| p["name"].as_str().unwrap().to_string()).collect();
    (v["data"]["status"].as_str().unwrap().to_string(), names)
}

#[tokio::test]
async fn names_near_the_track_are_loaded_once_and_can_be_switched_off() {
    let f = fixture().await;
    let id = import(&f).await;
    let requests = || f.server.tiles.lock().unwrap().len();
    // Der Import fragt nie nach Namen
    assert_eq!(requests(), 0);

    // Abgeschaltet: kein Abruf
    let (s, v) = send(&f, Method::PATCH, "/api/v1/places/settings", Some(json!({ "names_enabled": false }))).await;
    assert_eq!((s, &v["data"]), (StatusCode::OK, &json!({ "osm_enabled": true, "names_enabled": false })));
    assert_eq!(places(&f, &id).await, ("disabled".into(), vec![]));
    assert_eq!(requests(), 0);
    let (_, v) = send(&f, Method::PATCH, "/api/v1/places/settings", Some(json!({ "names_enabled": true }))).await;
    assert_eq!(v["data"], json!({ "osm_enabled": true, "names_enabled": true }));

    // Dienst gestört: Antwort ohne Namen, beim nächsten Mal ein neuer Versuch
    f.server.broken.store(true, SeqCst);
    assert_eq!(places(&f, &id).await, ("unavailable".into(), vec![]));
    // Der erste Fehler bricht die übrigen Abrufe ab; erst wenn sie auch hier beendet sind, zählt die nächste Messung
    while f.server.now.load(SeqCst) > 0 {
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    f.server.broken.store(false, SeqCst);
    f.server.tiles.lock().unwrap().clear();

    // Nur Pass, Ort und Ortsteil im jeweiligen Umkreis, fremde Ebenen und Arten nicht; höchstens vier Abrufe zugleich.
    // Ein Bestand im alten Format zählt nicht als geladen und verschwindet danach.
    let store = find(f.dir.path(), "place-names");
    std::fs::write(store.join("14-8692-5763.json"), br#"[{"name":"Alt","class":"village","lat":47.0,"lon":11.0}]"#).unwrap();
    let near = ("ok".to_string(), vec!["Musterdorf".to_string(), "Ortsteil".to_string(), "Beispielpass".to_string()]);
    assert_eq!(places(&f, &id).await, near);
    let loaded = requests();
    assert!(!store.join("14-8692-5763.json").exists());
    // Unterwegs nur die berührten Kacheln, an Start und Ziel auch die ringsum
    let beside = f.server.tiles.lock().unwrap().iter().filter(|t| !t.starts_with("14/8692/")).count();
    assert_eq!(beside, 12);
    assert!(loaded >= beside + 5, "{loaded}");
    assert!(f.server.most.load(SeqCst) <= 4);
    let (_, v) = send(&f, Method::GET, &format!("/api/v1/activities/{id}/places"), None).await;
    let pass = &v["data"]["places"][2];
    assert_eq!((&v["data"]["places"][1]["class"], &pass["class"]), (&json!("locality"), &json!("saddle")));
    assert!((pass["lon"].as_f64().unwrap() - 11.0005).abs() < 0.0002, "{pass}");

    // Danach aus dem Datenordner, auch bei abgeschaltetem Abruf
    send(&f, Method::PATCH, "/api/v1/places/settings", Some(json!({ "names_enabled": false }))).await;
    assert_eq!(places(&f, &id).await, near);
    assert_eq!(requests(), loaded);

    // Beschädigte Datei zählt als fehlend
    std::fs::write(find(f.dir.path(), "v2-14-8692-5763.json"), b"{").unwrap();
    assert_eq!(places(&f, &id).await.1, Vec::<String>::new());
    assert_eq!(places(&f, &id).await.0, "disabled");
}

fn find(dir: &std::path::Path, name: &str) -> std::path::PathBuf {
    let mut todo = vec![dir.to_path_buf()];
    while let Some(d) = todo.pop() {
        for e in std::fs::read_dir(d).unwrap().flatten() {
            if e.file_name() == name {
                return e.path();
            }
            if e.path().is_dir() {
                todo.push(e.path());
            }
        }
    }
    panic!("{name} fehlt")
}

#[tokio::test]
async fn unknown_ids_are_not_found() {
    let f = fixture().await;
    for path in ["/api/v1/activities/unbekannt/places", "/api/v1/segments/unbekannt/places"] {
        assert_eq!(send(&f, Method::GET, path, None).await.0, StatusCode::NOT_FOUND);
    }
}

async fn map_tile(f: &Fixture, path: &str) -> (StatusCode, Vec<u8>) {
    let req = Request::builder().uri(format!("/api/v1/map/tiles/{path}")).header("host", HOST).body(Body::empty()).unwrap();
    let (s, _, b) = common::contract::call(&f.app, req).await;
    (s, b.to_vec())
}

#[tokio::test]
async fn map_tiles_pass_through_once_and_follow_the_setting() {
    let f = fixture().await;
    let requests = || f.server.tiles.lock().unwrap().len();
    let allow = async |on: bool| send(&f, Method::PATCH, "/api/v1/places/settings", Some(json!({ "names_enabled": on }))).await;
    allow(false).await;
    assert_eq!(map_tile(&f, "14/8692/5763").await.0, StatusCode::CONFLICT);
    assert_eq!(requests(), 0);
    allow(true).await;
    f.server.broken.store(true, SeqCst);
    assert_eq!(map_tile(&f, "14/8692/5763").await.0, StatusCode::BAD_GATEWAY);
    f.server.broken.store(false, SeqCst);
    let (s, bytes) = map_tile(&f, "14/8692/5763").await;
    assert_eq!(s, StatusCode::OK);
    assert!(bytes.windows(10).any(|w| w == b"Musterdorf"));
    // Ohne Kachel beim Dienst ist die Antwort leer, auch das merkt sich der Server
    assert_eq!(map_tile(&f, "3/4/2").await, (StatusCode::NO_CONTENT, vec![]));
    allow(false).await;
    let loaded = requests();
    assert_eq!(map_tile(&f, "14/8692/5763").await, (StatusCode::OK, bytes));
    assert_eq!(map_tile(&f, "3/4/2").await.0, StatusCode::NO_CONTENT);
    assert_eq!(requests(), loaded);
    for path in ["15/0/0", "3/8/0", "3/0/8", "a/0/0", "3/-1/0"] {
        assert_eq!(map_tile(&f, path).await.0, StatusCode::BAD_REQUEST, "{path}");
    }
}
