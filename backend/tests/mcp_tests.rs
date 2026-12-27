//! MCP-Server (#8): Werkzeuge gegen die echte API mit einem Zugang, jede Antwort der API gegen den Vertrag geprüft.
//! Werkzeuge erscheinen nur mit freiem Bereich, Antworten sind knapp und metrisch, Herzfrequenz nur mit Schalter.

mod common;

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use serde_json::{Map, Value, json};
use trackcraft::api::{self, AppState};
use trackcraft::config::{self, Validated};
use trackcraft::db::Db;
use trackcraft::mcp::{Server, Source};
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

/// Browser: Host + Origin, optional JSON.
async fn browser(f: &Fixture, method: Method, path: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(path).header("host", HOST).header("origin", ORIGIN);
    if body.is_some() {
        req = req.header("content-type", "application/json");
    }
    let req = req.body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty)).unwrap();
    common::contract::call_json(&f.app, req).await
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

/// Die API im Prozess, wie `trackcraft mcp` sie über HTTPS sieht: Host + Bearer.
struct Local {
    app: Router,
    token: String,
}

impl Source for Local {
    async fn send(&self, method: Method, path: &str, body: Option<&Value>) -> anyhow::Result<(u16, Value)> {
        let req = Request::builder()
            .method(method)
            .uri(format!("/api/v1{path}"))
            .header("host", HOST)
            .header("authorization", format!("Bearer {}", self.token))
            .body(body.map(|b| Body::from(b.to_string())).unwrap_or_else(Body::empty))?;
        let (s, v) = common::contract::call_json(&self.app, req).await;
        Ok((s.as_u16(), v))
    }
}

async fn server(f: &Fixture, areas: Value, heart_rate: bool) -> Server<Local> {
    let (_, token) = new_access(f, json!({ "name": "Claude", "areas": areas, "heart_rate": heart_rate })).await;
    Server::connect(Local { app: f.app.clone(), token }).await.unwrap()
}

async fn call(s: &Server<Local>, name: &str, args: Value) -> Result<Value, String> {
    let args: Map<String, Value> = serde_json::from_value(args).unwrap();
    s.call(name, &args).await
}

async fn names(s: &Server<Local>) -> Vec<String> {
    s.tools().await.into_iter().map(|t| t.name.to_string()).collect()
}

const ALL: [&str; 7] = ["activities", "segments", "routes", "statistics", "form", "plan", "health"];

#[tokio::test]
async fn tools_follow_areas_and_modules() {
    let f = fixture().await;
    let s = server(&f, json!(["activities"]), false).await;
    assert_eq!(names(&s).await, ["whoami", "search_activities", "get_activity"]);
    let v = call(&s, "whoami", json!({})).await.unwrap();
    assert_eq!((v["access"].clone(), v["areas"].clone()), (json!("Claude"), json!(["activities"])));
    assert!(v["today"].as_str().unwrap().len() == 10 && v["timezone"].is_string(), "{v}");
    let e = call(&s, "statistics", json!({})).await.unwrap_err();
    assert!(e.contains("nicht freigegeben"), "{e}");

    let s = server(&f, json!(ALL), false).await;
    assert_eq!(names(&s).await.len(), 10);
    let (st, _) = browser(&f, Method::PATCH, "/api/v1/modules", Some(json!({ "form": false, "health": false }))).await;
    assert_eq!(st, StatusCode::OK);
    let n = names(&s).await;
    assert!(!n.contains(&"form".into()) && !n.contains(&"seasons".into()) && !n.contains(&"health".into()), "Modul aus: {n:?}");
    assert!(n.contains(&"plan".into()), "{n:?}");

    let s = server(&f, json!(["routes"]), false).await;
    assert_eq!(names(&s).await, ["whoami", "search_segments", "segment_efforts"]);

    let (st, _) = browser(&f, Method::GET, "/api/v1/access", None).await;
    assert_eq!(st, StatusCode::UNAUTHORIZED, "ohne Token kein eigener Zugang");
    let bad = Server::connect(Local { app: f.app.clone(), token: "tc_falsch".into() }).await;
    assert!(bad.err().unwrap().to_string().contains("Token ungültig"));
}

#[tokio::test]
async fn tools_answer_short_and_metric() {
    let f = fixture().await;
    let (a, segment, route) = seed(&f).await;
    let (st, v) = browser(
        &f,
        Method::POST,
        "/api/v1/body-measurements",
        Some(json!({ "measured_at": "2026-07-02T07:05:00+02:00", "weight_g": 80_450, "body_fat_pct": 17.84 })),
    )
    .await;
    assert_eq!(st, StatusCode::CREATED, "{v}");
    let s = server(&f, json!(ALL), false).await;

    let v = call(&s, "search_activities", json!({ "from": "2026-07-01", "to": "2026-07-31" })).await.unwrap();
    assert_eq!((v["total"].clone(), v["summary"]["count"].clone()), (json!(2), json!(2)), "{v}");
    let first = &v["activities"][0];
    assert_eq!(first["title"], "B", "neueste zuerst");
    assert_eq!(first["start"], "2026-07-02 10:00", "lokal (Europe/Berlin)");
    assert!(first["distance_km"].as_f64().unwrap() > 0.1 && first["duration_min"].is_number(), "{first}");
    assert!(first.get("distance_m").is_none() && first.get("avg_heart_rate_bpm").is_none(), "ohne Herzfrequenzschalter: {first}");
    let text = v.to_string();
    assert!(!text.contains("\"lat\"") && !text.contains("null"), "keine Koordinaten, keine null: {text}");

    let e = call(&s, "search_activities", json!({ "from": "Juli" })).await.unwrap_err();
    assert!(e.contains("JJJJ-MM-TT"), "{e}");

    let v = call(&s, "get_activity", json!({ "id": a })).await.unwrap();
    assert_eq!(v["title"], "A");
    let e = call(&s, "get_activity", json!({ "id": "../access-tokens" })).await.unwrap_err();
    assert!(e.contains("Kennung"), "{e}");

    let v = call(&s, "statistics", json!({ "from": "2026-07-01", "to": "2026-07-31", "group": "month" })).await.unwrap();
    assert!(v["summaries"].as_array().is_some_and(|x| !x.is_empty()), "{v}");
    assert_eq!(v["by_month"][0]["month"], "2026-07", "{v}");
    assert!(v["records"][0]["activity_title"].is_string(), "{v}");

    let v = call(&s, "search_segments", json!({ "kind": "segment" })).await.unwrap();
    assert_eq!(v["segments"][0]["name"], "Anstieg", "{v}");
    assert!(v["segments"][0]["length_km"].is_number(), "{v}");
    let v = call(&s, "search_segments", json!({})).await.unwrap();
    assert_eq!(v["total"], 2, "beide Arten: {v}");
    let v = call(&s, "segment_efforts", json!({ "id": segment })).await.unwrap();
    assert_eq!(v["segment"]["name"], "Anstieg");
    assert_eq!(v["efforts"][0]["rank"], 1, "{v}");
    assert!(v["efforts"][0]["time_s"].is_number(), "{v}");
    let v = call(&s, "segment_efforts", json!({ "id": route, "view": "attempts" })).await.unwrap();
    assert_eq!(v["view"], "attempts");

    let v = call(&s, "form", json!({ "from": "2026-07-01", "to": "2026-07-10", "daily": true, "forecast": "rest", "forecast_days": 7 }))
        .await
        .unwrap();
    assert!(v["current"]["fitness"].is_number(), "{v}");
    assert_eq!(v["days"].as_array().unwrap().len(), 10, "{v}");
    assert!(v["forecast"]["days"].is_array(), "{v}");
    let v = call(&s, "form", json!({})).await.unwrap();
    assert!(v.get("days").is_none() && v.get("forecast").is_none(), "{v}");

    let v = call(&s, "plan", json!({})).await.unwrap();
    assert!(v["units"].is_array() && v["goals"].is_array(), "{v}");
    let v = call(&s, "seasons", json!({})).await.unwrap();
    assert!(v["seasons"].is_array(), "{v}");

    let v = call(&s, "health", json!({ "from": "2026-07-02", "to": "2026-07-02" })).await.unwrap();
    assert_eq!(v["measurements"], json!([{ "measured": "2026-07-02 07:05", "weight_kg": 80.5, "body_fat_pct": 17.8 }]), "{v}");
    let v = call(&s, "health", json!({ "to": "2026-07-01" })).await.unwrap();
    assert_eq!(v["total"], 0, "Ende des Vortags: {v}");
}

#[tokio::test]
async fn heart_rate_only_with_switch() {
    let f = fixture().await;
    let (_, segment, _) = seed(&f).await;
    let s = server(&f, json!(["activities", "segments"]), true).await;
    let v = call(&s, "search_activities", json!({})).await.unwrap();
    assert_eq!(v["activities"][0]["avg_heart_rate_bpm"], 140, "{v}");
    assert_eq!(v["summary"]["avg_heart_rate_bpm"], 140, "{v}");
    let v = call(&s, "segment_efforts", json!({ "id": segment })).await.unwrap();
    assert_eq!(v["efforts"][0]["avg_heart_rate_bpm"], 140, "{v}");
    let v = call(&s, "whoami", json!({})).await.unwrap();
    assert_eq!(v["heart_rate"], true);
}

/// Das Protokoll wie bei Claude Desktop: JSON-RPC zeilenweise über einen Datenstrom.
/// #180: Mit „Darf planen“ einzelne Einheiten anlegen, verschieben und löschen; ohne den Schalter fehlen die Werkzeuge.
#[tokio::test]
async fn plan_tools_need_the_switch() {
    let f = fixture().await;
    let s = server(&f, json!(["plan"]), false).await;
    assert_eq!(names(&s).await, ["whoami", "plan"]);
    let e = call(&s, "plan_create", json!({ "date": "2026-07-10" })).await.unwrap_err();
    assert!(e.contains("darf nicht planen"), "{e}");

    let (id, token) = new_access(&f, json!({ "name": "Claude", "areas": ["plan"], "plan_write": true })).await;
    let s = Server::connect(Local { app: f.app.clone(), token }).await.unwrap();
    assert_eq!(names(&s).await, ["whoami", "plan", "plan_create", "plan_update", "plan_delete"]);
    let hints: Vec<_> = s
        .tools()
        .await
        .iter()
        .map(|t| t.annotations.as_ref().unwrap())
        .map(|a| (a.read_only_hint.unwrap(), a.destructive_hint.unwrap()))
        .collect();
    assert_eq!(hints, [(true, false), (true, false), (false, false), (false, true), (false, true)]);

    let v = call(
        &s,
        "plan_create",
        json!({ "date": "2026-07-10", "sport_class": "cycling", "title": "Locker", "note": "flach", "zone_minutes": [10, 50, 0, 0, 0] }),
    )
    .await
    .unwrap();
    let u = &v["created"];
    assert_eq!((u["duration_min"].clone(), u["status"].clone()), (json!(60), json!("planned")), "{v}");
    let unit = u["id"].as_str().unwrap().to_string();

    // Verschieben lässt den Rest stehen; leere Notiz löscht sie
    let v = call(&s, "plan_update", json!({ "id": unit, "date": "2026-07-11", "note": "" })).await.unwrap();
    let u = &v["updated"];
    assert_eq!(
        (u["date"].clone(), u["title"].clone(), u["duration_min"].clone()),
        (json!("2026-07-11"), json!("Locker"), json!(60)),
        "{v}"
    );
    assert!(u.get("note").is_none(), "{v}");
    let v = call(&s, "plan", json!({ "from": "2026-07-01", "to": "2026-07-31" })).await.unwrap();
    assert_eq!(v["units"][0]["id"], json!(unit), "{v}");

    // Eingabefehler nennen das Feld
    let e = call(&s, "plan_update", json!({ "id": unit, "duration_min": 90 })).await.unwrap_err();
    assert!(e.contains("target_load"), "{e}");
    let e = call(&s, "plan_update", json!({ "id": unit, "duration_min": 90, "zone_minutes": [90, 0, 0, 0, 0] })).await.unwrap_err();
    assert!(e.contains("nicht beides"), "{e}");
    let e = call(&s, "plan_update", json!({ "id": unit })).await.unwrap_err();
    assert!(e.contains("Nichts zu ändern"), "{e}");
    let e = call(&s, "plan_delete", json!({ "id": "../goals/x" })).await.unwrap_err();
    assert!(e.contains("keine gültige Kennung"), "{e}");

    let v = call(&s, "plan_delete", json!({ "id": unit })).await.unwrap();
    assert_eq!(v["deleted"], json!(unit));
    let v = call(&s, "plan", json!({ "from": "2026-07-01", "to": "2026-07-31" })).await.unwrap();
    assert_eq!(v["units"], json!([]), "{v}");

    // Schalter wieder aus: gilt ab dem nächsten Aufruf
    let (st, _) = browser(&f, Method::PATCH, &format!("/api/v1/access-tokens/{id}"), Some(json!({ "plan_write": false }))).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(names(&s).await, ["whoami", "plan"]);
}

#[tokio::test]
async fn speaks_mcp_over_a_stream() {
    use rmcp::ServiceExt;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let f = fixture().await;
    seed(&f).await;
    let s = server(&f, json!(["activities"]), false).await;
    let (ours, theirs) = tokio::io::duplex(1 << 20);
    let running = tokio::spawn(async move { s.serve(theirs).await.unwrap().waiting().await });
    let (read, mut write) = tokio::io::split(ours);
    let mut lines = BufReader::new(read).lines();
    let mut ask = async |msg: Value| -> Option<Value> {
        write.write_all(format!("{msg}\n").as_bytes()).await.unwrap();
        msg.get("id")?; // Benachrichtigung: keine Antwort
        let line = lines.next_line().await.unwrap().unwrap();
        Some(serde_json::from_str(&line).unwrap())
    };

    let init = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } } });
    let v = ask(init).await.unwrap();
    assert_eq!(v["result"]["serverInfo"]["name"], "trackcraft", "{v}");
    assert!(v["result"]["capabilities"]["tools"].is_object(), "{v}");
    ask(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).await;

    let v = ask(json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" })).await.unwrap();
    let tools = v["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 3, "{v}");
    assert_eq!(tools[1]["annotations"]["readOnlyHint"], true, "{v}");

    let call = json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "search_activities", "arguments": { "limit": 1 } } });
    let v = ask(call).await.unwrap();
    assert_eq!(v["result"]["isError"], false, "{v}");
    let text: Value = serde_json::from_str(v["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!((text["total"].clone(), text["shown"].clone()), (json!(2), json!(1)), "{text}");

    let call = json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": { "name": "form", "arguments": {} } });
    let v = ask(call).await.unwrap();
    assert_eq!(v["result"]["isError"], true, "Bereich nicht frei: {v}");

    drop(ask);
    running.abort();
}

/// Bereiche ändern sich bei laufendem Server: der nächste Aufruf kennt sie, der Client erfährt es.
#[tokio::test]
async fn area_changes_apply_without_restart() {
    use rmcp::ServiceExt;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    let f = fixture().await;
    seed(&f).await;
    let (id, token) = new_access(&f, json!({ "name": "Claude", "areas": ["routes"] })).await;
    let s = Server::connect(Local { app: f.app.clone(), token }).await.unwrap();
    let (ours, theirs) = tokio::io::duplex(1 << 20);
    let running = tokio::spawn(async move { s.serve(theirs).await.unwrap().waiting().await });
    let (read, mut write) = tokio::io::split(ours);
    let mut lines = BufReader::new(read).lines();
    // Schickt eine Nachricht; bei Anfragen alle Zeilen bis zur Antwort (Benachrichtigungen davor mit).
    let mut ask = async |msg: Value| -> Vec<Value> {
        write.write_all(format!("{msg}\n").as_bytes()).await.unwrap();
        let mut got = Vec::new();
        if msg.get("id").is_some() {
            loop {
                let v: Value = serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
                let done = v.get("id").is_some();
                got.push(v);
                if done {
                    break;
                }
            }
        }
        got
    };

    let init = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {
        "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } } });
    let v = ask(init).await;
    assert_eq!(v[0]["result"]["capabilities"]["tools"]["listChanged"], true, "{v:?}");
    ask(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).await;

    let (st, v) =
        browser(&f, Method::PATCH, &format!("/api/v1/access-tokens/{id}"), Some(json!({ "areas": ["routes", "activities"] }))).await;
    assert_eq!(st, StatusCode::OK, "{v}");

    let call = json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": { "name": "search_activities", "arguments": {} } });
    let v = ask(call).await;
    assert_eq!(v.len(), 2, "Benachrichtigung vor der Antwort: {v:?}");
    assert_eq!(v[0]["method"], "notifications/tools/list_changed", "{v:?}");
    assert_eq!(v[1]["result"]["isError"], false, "ohne Neustart frei: {v:?}");

    let v = ask(json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": { "name": "whoami", "arguments": {} } })).await;
    assert_eq!(v.len(), 1, "keine Änderung, keine Benachrichtigung: {v:?}");
    let text: Value = serde_json::from_str(v[0]["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(text["areas"], json!(["activities", "routes"]), "{text}");

    drop(ask);
    running.abort();
}
