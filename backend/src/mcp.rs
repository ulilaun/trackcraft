//! `trackcraft mcp` (#8): MCP-Server über stdio für KI-Assistenten wie Claude Desktop.
//!
//! Der Befehl läuft auf dem Rechner des Assistenten und liest über die REST-API eines TrackCraft-Dienstes, mit
//! dem Token eines Zugangs (#150). Mit „Darf planen“ (#180) schreibt er auch einzelne geplante Einheiten. Er enthält
//! keine eigene Fachlogik: Jedes Werkzeug ruft eine oder zwei freigegebene Operationen auf und kürzt die Antwort auf Kennzahlen mit Einheit im Feldnamen. Welche Werkzeuge
//! erscheinen, folgt aus `GET /access` (Bereiche des Zugangs, Modul an). Koordinaten und Messpunkte liefert die API
//! an Zugänge ohnehin nicht, Herzfrequenz nur mit dem Unterschalter.

use std::future::Future;
use std::str::FromStr;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use anyhow::{Context, bail};
use chrono::{NaiveDate, TimeZone};
use chrono_tz::Tz;
use reqwest::Method;
use rmcp::model::{
    CallToolRequestParams, CallToolResponse, CallToolResult, ContentBlock, Implementation, JsonObject, ListToolsResult,
    PaginatedRequestParams, ServerCapabilities, ServerConfig, Tool, ToolAnnotations,
};
use rmcp::service::RequestContext;
use rmcp::{ErrorData, RoleServer, ServerHandler, ServiceExt};
use serde_json::{Map, Value, json};

/// Umgebungsvariable mit dem Token; so steht es in der Konfiguration des Clients, nicht auf der Kommandozeile.
pub const TOKEN_ENV: &str = "TRACKCRAFT_TOKEN";

/// Zugriff auf `/api/v1`. `path` beginnt mit `/` und enthält die fertig kodierte Abfrage.
pub trait Source: Send + Sync + 'static {
    fn send(&self, method: Method, path: &str, body: Option<&Value>) -> impl Future<Output = anyhow::Result<(u16, Value)>> + Send;
}

/// HTTPS mit Bearer-Token; das Zertifikat prüft der Zertifikatsspeicher des Systems (dort liegt die TrackCraft-CA).
pub struct Http {
    client: reqwest::Client,
    base: String,
    token: String,
}

impl Http {
    pub fn new(url: &str, token: String) -> anyhow::Result<Self> {
        use rustls_platform_verifier::BuilderVerifierExt;
        let url = url.trim_end_matches('/');
        if !url.starts_with("https://") && !is_loopback_http(url) {
            bail!("Die Adresse muss mit https:// beginnen, z. B. https://trackcraft.fritz.box (http:// nur für localhost)");
        }
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let tls = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()?
            .with_platform_verifier()?
            .with_no_client_auth();
        let client = reqwest::Client::builder()
            .tls_backend_preconfigured(tls)
            .user_agent(concat!("TrackCraft-MCP/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(60))
            .build()?;
        Ok(Self { client, base: format!("{url}/api/v1"), token })
    }
}

impl Source for Http {
    async fn send(&self, method: Method, path: &str, body: Option<&Value>) -> anyhow::Result<(u16, Value)> {
        let mut req = self.client.request(method, format!("{}{path}", self.base)).bearer_auth(&self.token);
        if let Some(b) = body {
            req = req.header(reqwest::header::CONTENT_TYPE, "application/json").body(b.to_string());
        }
        let res = req.send().await.with_context(|| format!("{} nicht erreichbar", self.base))?;
        let status = res.status().as_u16();
        let body = res.bytes().await?;
        Ok((status, serde_json::from_slice(&body).unwrap_or(Value::Null)))
    }
}

/// `trackcraft mcp --url …`: prüft Token und Verbindung, dann MCP über stdin/stdout bis der Client schließt.
pub fn run(url: &str) -> anyhow::Result<()> {
    let token = std::env::var(TOKEN_ENV).ok().filter(|t| !t.trim().is_empty());
    let Some(token) = token else {
        bail!("{TOKEN_ENV} ist nicht gesetzt: Token eines Zugangs (Einstellungen → Zugänge) in der Konfiguration des Clients eintragen");
    };
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
    rt.block_on(async {
        let server = Server::connect(Http::new(url, token.trim().to_string())?).await?;
        eprintln!("TrackCraft MCP: verbunden mit {url} als Zugang „{}“", server.me().name);
        let service = server.serve(rmcp::transport::stdio()).await?;
        service.waiting().await?;
        Ok(())
    })
}

/// Eigener Zugang laut `GET /access`.
#[derive(Clone, Debug)]
pub struct Me {
    pub name: String,
    pub usable: Vec<String>,
    pub heart_rate: bool,
    /// „Darf planen“, Bereich Plan frei und Modul an
    pub plan_write: bool,
    pub timezone: Tz,
}

impl Me {
    fn from_json(v: &Value) -> anyhow::Result<Self> {
        let d = &v["data"];
        let tz = d["timezone"].as_str().unwrap_or("UTC");
        Ok(Self {
            name: d["name"].as_str().unwrap_or_default().to_string(),
            usable: d["usable_areas"].as_array().into_iter().flatten().filter_map(|a| a.as_str().map(String::from)).collect(),
            heart_rate: d["heart_rate"].as_bool().unwrap_or(false),
            // Fehlt bei einem Dienst vor #180
            plan_write: d["plan_write"].as_bool().unwrap_or(false),
            timezone: Tz::from_str(tz).map_err(|_| anyhow::anyhow!("Zeitzone {tz} unbekannt"))?,
        })
    }

    fn can(&self, area: &str) -> bool {
        self.usable.iter().any(|a| a == area)
    }
}

pub struct Server<S> {
    src: Arc<S>,
    me: Arc<RwLock<Me>>,
}

impl<S> Clone for Server<S> {
    fn clone(&self) -> Self {
        Self { src: self.src.clone(), me: self.me.clone() }
    }
}

/// Was ein Werkzeug tut; daraus folgen die Hinweise für den Client (Nachfragen) und die nötige Freigabe.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    Read,
    /// Legt etwas an, ohne Vorhandenes zu ändern
    Create,
    /// Ändert oder löscht Vorhandenes
    Change,
}

/// Ein Werkzeug und die Bereiche, von denen mindestens einer frei sein muss (leer: immer).
struct Def {
    name: &'static str,
    kind: Kind,
    areas: &'static [&'static str],
    description: &'static str,
    schema: fn() -> Value,
}

impl Def {
    fn allowed(&self, me: &Me) -> bool {
        (self.areas.is_empty() || self.areas.iter().any(|a| me.can(a))) && (self.kind == Kind::Read || me.plan_write)
    }
}

const DEFS: &[Def] = &[
    Def {
        name: "whoami",
        kind: Kind::Read,
        areas: &[],
        description: "Zugang, freie Bereiche, heutiges Datum und Zeitzone. Zuerst aufrufen, um relative Angaben wie „letzten Monat“ in Daten umzurechnen.",
        schema: || obj(json!({}), &[]),
    },
    Def {
        name: "search_activities",
        kind: Kind::Read,
        areas: &["activities"],
        description: "Aktivitäten (Touren, Läufe, Einheiten) suchen und filtern, mit Summe über alle Treffer. Für Fragen wie „Wie viele km im Oktober?“ reicht die Summe; Einzelwerte je Aktivität stehen in `activities`. `moving_min` ist die Zeit ohne Pausen (Grundlage für Schnitt und Summen), `duration_min` die Gesamtzeit.",
        schema: || {
            obj(
                json!({
                    "from": date("Lokales Startdatum ab (inklusive)"),
                    "to": date("Lokales Startdatum bis (inklusive)"),
                    "sport_class": sport_class(),
                    "q": {"type": "string", "description": "Text in Titel, Beschreibung oder Ort"},
                    "sort": {"type": "string", "enum": ["-start_time", "start_time", "-distance_m", "-total_time_ms", "-moving_time_ms", "-elevation_gain_m", "-load", "-avg_speed_kmh"], "description": "Vorgabe -start_time (neueste zuerst)"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "Vorgabe 20"},
                    "offset": {"type": "integer", "minimum": 0}
                }),
                &[],
            )
        },
    },
    Def {
        name: "get_activity",
        kind: Kind::Read,
        areas: &["activities"],
        description: "Eine Aktivität mit allen Kennzahlen, Beschreibung und Belastung.",
        schema: || obj(json!({"id": {"type": "string", "description": "id aus search_activities"}}), &["id"]),
    },
    Def {
        name: "statistics",
        kind: Kind::Read,
        areas: &["statistics"],
        description: "Summen je Sportklasse und Rekorde (längste, höchste, längste Zeit, schnellste) für einen Zeitraum, wahlweise je Monat oder Woche.",
        schema: || {
            obj(
                json!({
                    "from": date("Erster lokaler Tag (inklusive); ohne Angabe ab Beginn"),
                    "to": date("Letzter lokaler Tag (inklusive)"),
                    "sport_class": sport_class(),
                    "group": {"type": "string", "enum": ["none", "month", "week"], "description": "Vorgabe none"}
                }),
                &[],
            )
        },
    },
    Def {
        name: "search_segments",
        kind: Kind::Read,
        areas: &["segments", "routes"],
        description: "Segmente (Abschnitte wie Anstiege) und Strecken (ganze Touren) suchen, mit Bestzeit und Zahl der Versuche.",
        schema: || {
            obj(
                json!({
                    "q": {"type": "string", "description": "Text in Name, Beschreibung oder Ort"},
                    "kind": {"type": "string", "enum": ["segment", "route"]},
                    "sport_class": {"type": "string", "enum": ["cycling", "ebike", "running", "skiing"]},
                    "category": {"type": "string", "enum": ["climb", "descent", "rolling", "loop", "out_and_back", "point_to_point"]},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "Vorgabe 20"}
                }),
                &[],
            )
        },
    },
    Def {
        name: "segment_efforts",
        kind: Kind::Read,
        areas: &["segments", "routes"],
        description: "Bestenliste (schnellste Versuche) oder alle Versuche eines Segments bzw. einer Strecke.",
        schema: || {
            obj(
                json!({
                    "id": {"type": "string", "description": "id aus search_segments"},
                    "view": {"type": "string", "enum": ["leaderboard", "attempts"], "description": "Vorgabe leaderboard"},
                    "period": {"type": "string", "enum": ["all", "year", "month", "season"], "description": "Nur Bestenliste; year/month brauchen year, season braucht season_id"},
                    "year": {"type": "integer", "minimum": 1970, "maximum": 9999},
                    "month": {"type": "integer", "minimum": 1, "maximum": 12},
                    "season_id": {"type": "string"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 50, "description": "Vorgabe 10"}
                }),
                &["id"],
            )
        },
    },
    Def {
        name: "form",
        kind: Kind::Read,
        areas: &["form"],
        description: "Trainingszustand: Fitness, Ermüdung und Form (Banister-Modell) heute und im Verlauf, wahlweise mit Vorschau.",
        schema: || {
            obj(
                json!({
                    "from": date("Verlauf ab"),
                    "to": date("Verlauf bis"),
                    "daily": {"type": "boolean", "description": "Tageswerte im Zeitraum mitliefern; Vorgabe false"},
                    "forecast": {"type": "string", "enum": ["rest", "steady", "plan"], "description": "Vorschau: Ruhe, gleichbleibend oder geplante Einheiten"},
                    "forecast_days": {"type": "integer", "minimum": 1, "maximum": 90}
                }),
                &[],
            )
        },
    },
    Def {
        name: "plan",
        kind: Kind::Read,
        areas: &["plan"],
        description: "Geplante Einheiten (mit Ist-Werten, wenn erledigt) und alle Ziele (Wettkämpfe, Termine).",
        schema: || obj(json!({"from": date("Vorgabe heute − 7 Tage"), "to": date("Vorgabe heute + 28 Tage")}), &[]),
    },
    Def {
        name: "plan_create",
        kind: Kind::Create,
        areas: &["plan"],
        description: "Eine geplante Einheit anlegen. Umfang entweder als zone_minutes (bevorzugt) oder als duration_min mit target_load. Vorher mit plan nachsehen, was an dem Tag schon geplant ist. Eine Einheit je Aufruf, keine Serien.",
        schema: || obj(Value::Object(unit_props()), &["date", "sport_class", "title"]),
    },
    Def {
        name: "plan_update",
        kind: Kind::Change,
        areas: &["plan"],
        description: "Eine geplante Einheit verschieben (date) oder ändern; nur die angegebenen Felder ändern sich. Erledigte Einheiten sind gesperrt, bei einer Serie ändert sich nur diese eine.",
        schema: || {
            let mut props = unit_props();
            props.insert("id".into(), json!({"type": "string", "description": "id aus plan"}));
            props
                .insert("status".into(), json!({"type": "string", "enum": ["planned", "skipped"], "description": "skipped = ausgelassen"}));
            obj(Value::Object(props), &["id"])
        },
    },
    Def {
        name: "plan_delete",
        kind: Kind::Change,
        areas: &["plan"],
        description: "Eine geplante Einheit endgültig löschen. Zum Verschieben plan_update nehmen. Erledigte Einheiten sind gesperrt, bei einer Serie verschwindet nur diese eine.",
        schema: || obj(json!({"id": {"type": "string", "description": "id aus plan"}}), &["id"]),
    },
    Def {
        name: "seasons",
        kind: Kind::Read,
        areas: &["form"],
        description: "Saisons mit Zeitraum und Lage (laufend, beendet, kommend); die Daten taugen als from/to für andere Werkzeuge.",
        schema: || obj(json!({}), &[]),
    },
    Def {
        name: "health",
        kind: Kind::Read,
        areas: &["health"],
        description: "Körpermessungen: Gewicht, Körperfett, Wasser, Muskel- und Knochenmasse, BMI.",
        schema: || {
            obj(
                json!({
                    "from": date("Ab diesem lokalen Tag"),
                    "to": date("Bis zu diesem lokalen Tag"),
                    "limit": {"type": "integer", "minimum": 1, "maximum": 200, "description": "Die letzten n Messungen; Vorgabe 30"}
                }),
                &[],
            )
        },
    },
];

fn obj(props: Value, required: &[&str]) -> Value {
    json!({ "type": "object", "properties": props, "required": required, "additionalProperties": false })
}

fn date(description: &str) -> Value {
    json!({ "type": "string", "format": "date", "description": format!("{description}, JJJJ-MM-TT") })
}

fn sport_class() -> Value {
    json!({ "type": "string", "enum": ["cycling", "ebike", "running", "skiing", "swimming", "studio"] })
}

/// Felder einer geplanten Einheit; `plan_update` nimmt zusätzlich `id` und `status`.
fn unit_props() -> Map<String, Value> {
    let Value::Object(m) = json!({
        "date": date("Tag der Einheit"),
        "sport_class": sport_class(),
        "title": {"type": "string", "minLength": 1, "maxLength": 120},
        "note": {"type": "string", "description": "Beschreibung, z. B. Ablauf der Intervalle; leerer Text löscht sie"},
        "zone_minutes": {"type": "array", "items": {"type": "integer", "minimum": 0}, "minItems": 5, "maxItems": 5, "description": "Minuten je Herzfrequenzzone 1 bis 5, z. B. [10, 50, 0, 0, 0] für eine lockere Stunde. TrackCraft rechnet daraus Dauer und Belastung"},
        "duration_min": {"type": "integer", "minimum": 1, "maximum": 1440, "description": "Nur ohne zone_minutes, zusammen mit target_load"},
        "target_load": {"type": "number", "minimum": 0, "maximum": 1000, "description": "Belastung (TRIMP), nur ohne zone_minutes"},
        "intensive_pct": {"type": "integer", "minimum": 0, "maximum": 100, "description": "Intensiver Anteil der target_load, Vorgabe 0"}
    }) else {
        unreachable!()
    };
    m
}

const INSTRUCTIONS: &str = "TrackCraft: eigene Trainingsdaten (Rad, Lauf, Ski …). Ändern lassen sich nur \
geplante Einheiten, und nur mit den Werkzeugen plan_create, plan_update und plan_delete, falls vorhanden. Werte sind metrisch, die Einheit steht \
im Feldnamen (distance_km, duration_min, time_s). Zeiten sind lokal in der Zeitzone aus whoami. Fehlt ein Werkzeug, ist es \
für diesen Zugang nicht freigegeben.";

impl<S: Source> Server<S> {
    /// Liest den eigenen Zugang; ein falsches Token oder eine falsche Adresse fällt hier auf.
    pub async fn connect(src: S) -> anyhow::Result<Self> {
        let src = Arc::new(src);
        let me = fetch_me(&*src).await?;
        Ok(Self { src, me: Arc::new(RwLock::new(me)) })
    }

    pub fn me(&self) -> Me {
        self.me.read().expect("me").clone()
    }

    /// Liest den eigenen Zugang neu, damit geänderte Bereiche ohne Neustart gelten. `true`, wenn sich Bereiche oder
    /// der Herzfrequenz-Schalter geändert haben (dann ändert sich die Werkzeugliste). Ist der Dienst gerade nicht
    /// erreichbar, bleibt der letzte Stand; die API prüft ohnehin jede Anfrage selbst.
    pub async fn refresh(&self) -> bool {
        let Ok(me) = fetch_me(&*self.src).await else { return false };
        let mut cur = self.me.write().expect("me");
        let changed = cur.usable != me.usable || cur.heart_rate != me.heart_rate || cur.plan_write != me.plan_write;
        *cur = me;
        changed
    }

    /// Werkzeuge, deren Bereich frei ist, nach dem aktuellen Stand des Zugangs.
    pub async fn tools(&self) -> Vec<Tool> {
        self.refresh().await;
        let me = self.me();
        DEFS.iter()
            .filter(|d| d.allowed(&me))
            .map(|d| {
                let Value::Object(schema) = (d.schema)() else { unreachable!() };
                let mut annotations = ToolAnnotations::new();
                annotations.read_only_hint = Some(d.kind == Kind::Read);
                annotations.destructive_hint = Some(d.kind == Kind::Change);
                annotations.idempotent_hint = Some(d.kind != Kind::Create);
                annotations.open_world_hint = Some(false);
                Tool::new(d.name, d.description, schema).with_annotations(annotations)
            })
            .collect()
    }

    /// Ein Werkzeug ausführen; `Err` ist eine Meldung für das Modell (falsche Eingabe, Bereich gesperrt …).
    pub async fn call(&self, name: &str, args: &Map<String, Value>) -> Result<Value, String> {
        self.refresh().await;
        let me = self.me();
        let def = DEFS.iter().find(|d| d.name == name).ok_or_else(|| format!("Werkzeug {name} gibt es nicht"))?;
        if !def.areas.is_empty() && !def.areas.iter().any(|a| me.can(a)) {
            return Err(format!("Der Bereich von {name} ist für den Zugang „{}“ nicht freigegeben", me.name));
        }
        if !def.allowed(&me) {
            return Err(format!("Der Zugang „{}“ darf nicht planen (Einstellungen → Zugänge → Plan → Darf planen)", me.name));
        }
        let a = Args(args);
        match name {
            "whoami" => Ok(self.whoami(&me)),
            "search_activities" => self.search_activities(&me, &a).await,
            "get_activity" => self.get_activity(&me, &a).await,
            "statistics" => self.statistics(&me, &a).await,
            "search_segments" => self.search_segments(&me, &a).await,
            "segment_efforts" => self.segment_efforts(&me, &a).await,
            "form" => self.form(&a).await,
            "plan" => self.plan(&a).await,
            "plan_create" => self.plan_create(&a).await,
            "plan_update" => self.plan_update(&a).await,
            "plan_delete" => self.plan_delete(&a).await,
            "seasons" => self.seasons().await,
            "health" => self.health(&me, &a).await,
            _ => unreachable!(),
        }
    }

    async fn api(&self, path: &str, query: &[(&str, Option<String>)]) -> Result<Value, String> {
        self.request(Method::GET, &with_query(path, query), None).await
    }

    async fn request(&self, method: Method, path: &str, body: Option<&Value>) -> Result<Value, String> {
        let (status, body) = self.src.send(method, path, body).await.map_err(|e| format!("{e:#}"))?;
        if (200..300).contains(&status) {
            return Ok(body);
        }
        let code = body["error"]["code"].as_str().unwrap_or("error");
        let message = body["error"]["message"].as_str().unwrap_or("ohne Meldung");
        // Bei falschen Eingaben steht der Grund am Feld.
        let fields: String = body["error"]["details"]["fields"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|f| format!("; {}: {}", f["field"].as_str().unwrap_or("?"), f["message"].as_str().unwrap_or("ungültig")))
            .collect();
        Err(format!("TrackCraft antwortet {status} {code}: {message}{fields}"))
    }

    fn whoami(&self, me: &Me) -> Value {
        let today = chrono::Utc::now().with_timezone(&me.timezone).date_naive();
        json!({
            "access": me.name,
            "areas": me.usable,
            "heart_rate": me.heart_rate,
            "plan_write": me.plan_write,
            "timezone": me.timezone.name(),
            "today": today.to_string(),
        })
    }

    async fn search_activities(&self, me: &Me, a: &Args<'_>) -> Result<Value, String> {
        let limit = a.int("limit").unwrap_or(20).clamp(1, 50);
        let v = self
            .api(
                "/activities",
                &[
                    ("from", a.date("from")?),
                    ("to", a.date("to")?),
                    ("sport_class", a.str("sport_class")),
                    ("q", a.str("q")),
                    ("sort", a.str("sort")),
                    ("limit", Some(limit.to_string())),
                    ("offset", a.int("offset").map(|o| o.to_string())),
                ],
            )
            .await?;
        let s = &v["meta"]["summary"];
        let activities: Vec<Value> = v["data"].as_array().into_iter().flatten().map(|x| activity(x, me, false)).collect();
        Ok(json!({
            "total": v["meta"]["total"],
            "shown": activities.len(),
            "summary": clean(json!({
                "count": s["count"],
                "distance_km": km(&s["distance_m"]),
                "moving_min": minutes(&s["moving_time_ms"]),
                "duration_min": minutes(&s["total_time_ms"]),
                "elevation_gain_m": round(&s["elevation_gain_m"], 0),
                "avg_speed_kmh": round(&s["avg_speed_kmh"], 1),
                "avg_heart_rate_bpm": s["avg_heart_rate_bpm"],
                "load": round(&s["load"], 0),
                "avg_power_w": round(&s["avg_power_w"], 0),
                "tss": round(&s["tss"], 0),
                "segment_successes": nonzero(&s["segment_success_count"]),
                "without_distance": nonzero(&s["activities_without_distance"]),
            })),
            "activities": activities,
        }))
    }

    async fn get_activity(&self, me: &Me, a: &Args<'_>) -> Result<Value, String> {
        let id = a.id("id")?;
        let v = self.api(&format!("/activities/{id}"), &[]).await?;
        Ok(activity(&v["data"], me, true))
    }

    async fn statistics(&self, me: &Me, a: &Args<'_>) -> Result<Value, String> {
        let v = self.api("/stats", &[("from", a.date("from")?), ("to", a.date("to")?), ("sport_class", a.str("sport_class"))]).await?;
        let d = &v["data"];
        let sums = |x: &Value| {
            clean(json!({
                    "sport_class": x["sport_class"],
                    "count": x["count"],
                    "distance_km": km(&x["distance_m"]),
                    "moving_min": minutes(&x["moving_time_ms"]),
            "duration_min": minutes(&x["total_time_ms"]),
                    "elevation_gain_m": round(&x["elevation_gain_m"], 0),
                }))
        };
        let records: Vec<Value> = d["records"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|r| {
                let (field, value) = match r["kind"].as_str() {
                    Some("distance") => ("distance_km", km(&r["value"])),
                    Some("elevation") => ("elevation_gain_m", round(&r["value"], 0)),
                    Some("time") => ("duration_min", minutes(&r["value"])),
                    _ => ("speed_kmh", round(&r["value"], 1)),
                };
                let mut o = json!({
                    "sport_class": r["sport_class"],
                    "kind": r["kind"],
                    "activity_id": r["activity"]["id"],
                    "activity_title": r["activity"]["title"],
                    "start": local(&r["activity"]["start_time"], me),
                });
                o[field] = value;
                clean(o)
            })
            .collect();
        let mut out = json!({
            "from": d["from"],
            "to": d["to"],
            "first_day": d["first_day"],
            "last_day": d["last_day"],
            "summaries": d["summaries"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|x| x["count"].as_i64() != Some(0))
                .map(sums)
                .collect::<Vec<_>>(),
            "records": records,
        });
        match a.str("group").as_deref() {
            Some("month") => {
                out["by_month"] = d["by_month"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|m| {
                        let mut o = sums(m);
                        o["month"] = m["month"].clone();
                        o
                    })
                    .collect();
            }
            Some("week") => {
                out["by_week"] = d["by_week"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|w| {
                        let mut o = sums(w);
                        o["week"] = w["week"].clone();
                        o["week_start"] = w["week_start"].clone();
                        o["load"] = round(&w["load"], 0);
                        clean(o)
                    })
                    .collect();
            }
            _ => {}
        }
        Ok(clean(out))
    }

    async fn search_segments(&self, me: &Me, a: &Args<'_>) -> Result<Value, String> {
        // Ohne kind verlangt die API beide Bereiche; mit nur einem gilt dessen Art.
        let kind = match (a.str("kind"), me.can("segments"), me.can("routes")) {
            (Some(k), _, _) => Some(k),
            (None, true, false) => Some("segment".to_string()),
            (None, false, true) => Some("route".to_string()),
            _ => None,
        };
        let limit = a.int("limit").unwrap_or(20).clamp(1, 50);
        let v = self
            .api(
                "/segments",
                &[
                    ("q", a.str("q")),
                    ("kind", kind),
                    ("sport_class", a.str("sport_class")),
                    ("category", a.str("category")),
                    ("limit", Some(limit.to_string())),
                ],
            )
            .await?;
        let segments: Vec<Value> = v["data"].as_array().into_iter().flatten().map(|s| segment(s, me)).collect();
        Ok(json!({ "total": v["meta"]["total"], "shown": segments.len(), "segments": segments }))
    }

    async fn segment_efforts(&self, me: &Me, a: &Args<'_>) -> Result<Value, String> {
        let id = a.id("id")?;
        let limit = a.int("limit").unwrap_or(10).clamp(1, 50);
        let seg = self.api(&format!("/segments/{id}"), &[]).await?;
        let view = a.str("view").unwrap_or_else(|| "leaderboard".into());
        let list = if view == "attempts" {
            self.api(&format!("/segments/{id}/attempts"), &[("limit", Some(limit.to_string()))]).await?
        } else {
            self.api(
                &format!("/segments/{id}/leaderboard"),
                &[
                    ("period", a.str("period")),
                    ("year", a.int("year").map(|y| y.to_string())),
                    ("month", a.int("month").map(|m| m.to_string())),
                    ("season_id", a.str("season_id")),
                ],
            )
            .await?
        };
        let efforts: Vec<Value> = list["data"].as_array().into_iter().flatten().take(limit as usize).map(|e| effort(e, me)).collect();
        Ok(json!({ "segment": segment(&seg["data"], me), "view": view, "total": list["meta"]["total"], "efforts": efforts }))
    }

    async fn form(&self, a: &Args<'_>) -> Result<Value, String> {
        let forecast = a.str("forecast");
        let v = self
            .api(
                "/form",
                &[
                    ("from", a.date("from")?),
                    ("to", a.date("to")?),
                    ("forecast_days", if forecast.is_some() { a.int("forecast_days").map(|d| d.to_string()) } else { Some("0".into()) }),
                    ("forecast", forecast.clone()),
                ],
            )
            .await?;
        let d = &v["data"];
        let day = |x: &Value| {
            clean(json!({
                "date": x["date"], "load": round(&x["load"], 0), "fitness": round(&x["fitness"], 1),
                "fatigue": round(&x["fatigue"], 1), "form": round(&x["form"], 1),
            }))
        };
        let mut out = json!({
            "today": d["today"],
            "from": d["from"],
            "to": d["to"],
            "first_date": d["first_date"],
            "pending_calculations": nonzero(&d["pending"]),
            "current": rounded(&d["current"], 1),
            "explanation": "fitness = Langzeitbelastung, fatigue = Kurzzeitbelastung, form = Fitness − Ermüdung des Vortags (positiv = erholt)",
        });
        if a.bool("daily") {
            out["days"] = d["days"].as_array().into_iter().flatten().map(day).collect();
        }
        if forecast.is_some() {
            out["forecast"] = json!({
                "mode": d["forecast"]["mode"],
                "daily_load": round(&d["forecast"]["daily_load"], 0),
                "days": d["forecast"]["days"].as_array().into_iter().flatten().map(day).collect::<Vec<_>>(),
            });
        }
        Ok(clean(out))
    }

    async fn plan(&self, a: &Args<'_>) -> Result<Value, String> {
        let v = self.api("/plan", &[("from", a.date("from")?), ("to", a.date("to")?)]).await?;
        let d = &v["data"];
        let units: Vec<Value> = d["units"].as_array().into_iter().flatten().map(planned_unit).collect();
        let goals: Vec<Value> = d["goals"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|g| {
                clean(json!({
                    "date": g["date"], "name": g["name"], "sport_class": g["sport_class"], "description": g["description"],
                    "url": g["url"], "distance_km": km(&g["distance_m"]),
                    "target_time_min": g["target_time_s"].as_f64().map(|s| (s / 6.0).round() / 10.0),
                }))
            })
            .collect();
        Ok(json!({ "today": d["today"], "units": units, "goals": goals }))
    }

    async fn plan_create(&self, a: &Args<'_>) -> Result<Value, String> {
        let v = self.request(Method::POST, "/plan/units", Some(&unit_input(a)?)).await?;
        Ok(json!({ "created": planned_unit(&v["data"]) }))
    }

    async fn plan_update(&self, a: &Args<'_>) -> Result<Value, String> {
        let path = format!("/plan/units/{}", a.id("id")?);
        let input = unit_input(a)?;
        if input.as_object().is_none_or(Map::is_empty) {
            return Err("Nichts zu ändern: mindestens ein Feld außer id angeben".into());
        }
        let v = self.request(Method::PATCH, &path, Some(&input)).await?;
        Ok(json!({ "updated": planned_unit(&v["data"]) }))
    }

    async fn plan_delete(&self, a: &Args<'_>) -> Result<Value, String> {
        let id = a.id("id")?;
        self.request(Method::DELETE, &format!("/plan/units/{id}"), None).await?;
        Ok(json!({ "deleted": id }))
    }

    async fn seasons(&self) -> Result<Value, String> {
        let v = self.api("/seasons", &[]).await?;
        let seasons: Vec<Value> = v["data"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|s| json!({ "id": s["id"], "name": s["name"], "from": s["start_date"], "to": s["end_date"], "state": s["state"] }))
            .collect();
        Ok(clean(json!({ "default_season_id": v["meta"]["default_season_id"], "seasons": seasons })))
    }

    async fn health(&self, me: &Me, a: &Args<'_>) -> Result<Value, String> {
        let from = a.date("from")?.map(|d| day_bound(&d, me, false)).transpose()?;
        let to = a.date("to")?.map(|d| day_bound(&d, me, true)).transpose()?;
        let limit = a.int("limit").unwrap_or(30).clamp(1, 200) as usize;
        let v = self.api("/body-measurements", &[("from", from), ("to", to)]).await?;
        let all = v["data"].as_array().cloned().unwrap_or_default();
        let skip = all.len().saturating_sub(limit);
        let kg = |x: &Value| x.as_f64().map(|g| (g / 100.0).round() / 10.0);
        let rows: Vec<Value> = all[skip..]
            .iter()
            .map(|m| {
                clean(json!({
                    "measured": local(&m["measured_at"], me), "weight_kg": kg(&m["weight_g"]), "body_fat_pct": round(&m["body_fat_pct"], 1),
                    "body_water_pct": round(&m["body_water_pct"], 1), "muscle_mass_kg": kg(&m["muscle_mass_g"]),
                    "bone_mass_kg": kg(&m["bone_mass_g"]), "bmi": round(&m["bmi"], 1), "note": m["note"],
                }))
            })
            .collect();
        Ok(json!({ "total": all.len(), "shown": rows.len(), "measurements": rows }))
    }
}

async fn fetch_me<S: Source>(src: &S) -> anyhow::Result<Me> {
    let (status, body) = src.send(Method::GET, "/access", None).await?;
    match status {
        200 => Me::from_json(&body),
        401 => bail!("Token ungültig oder Zugang widerrufen ({TOKEN_ENV} prüfen)"),
        404 => bail!("Der Dienst kennt GET /access nicht: TrackCraft auf dem Server ist älter als dieser Befehl"),
        s => bail!("GET /access antwortet {s}: {}", body["error"]["message"].as_str().unwrap_or("ohne Meldung")),
    }
}

impl<S: Source> ServerHandler for Server<S> {
    fn get_info(&self) -> ServerConfig {
        ServerConfig::new(ServerCapabilities::builder().enable_tools().enable_tool_list_changed().build())
            .with_server_info(Implementation::new("trackcraft", crate::version::APP_VERSION))
            .with_instructions(INSTRUCTIONS)
    }

    async fn list_tools(
        &self,
        _request: Option<PaginatedRequestParams>,
        _context: RequestContext<RoleServer>,
    ) -> Result<ListToolsResult, ErrorData> {
        Ok(ListToolsResult::with_all_items(self.tools().await))
    }

    async fn call_tool(&self, request: CallToolRequestParams, context: RequestContext<RoleServer>) -> Result<CallToolResponse, ErrorData> {
        let args: JsonObject = request.arguments.unwrap_or_default();
        let tools = |me: Me| (me.usable, me.plan_write);
        let before = tools(self.me());
        let outcome = self.call(&request.name, &args).await;
        if tools(self.me()) != before {
            // Freigaben geändert: der Client soll die Werkzeugliste neu holen.
            let _ = context.peer.notify_tool_list_changed().await;
        }
        let result = match outcome {
            Ok(v) => CallToolResult::success(vec![ContentBlock::text(v.to_string())]),
            Err(e) => CallToolResult::error(vec![ContentBlock::text(e)]),
        };
        Ok(result.into())
    }
}

/// Argumente eines Aufrufs mit knappen Prüfungen; die genaue Prüfung macht die API.
struct Args<'a>(&'a Map<String, Value>);

impl Args<'_> {
    fn str(&self, k: &str) -> Option<String> {
        match self.0.get(k)? {
            Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        }
    }

    fn int(&self, k: &str) -> Option<i64> {
        match self.0.get(k)? {
            Value::Number(n) => n.as_i64(),
            Value::String(s) => s.trim().parse().ok(),
            _ => None,
        }
    }

    fn is_set(&self, k: &str) -> bool {
        self.0.get(k).is_some_and(|v| !v.is_null())
    }

    fn bool(&self, k: &str) -> bool {
        matches!(self.0.get(k), Some(Value::Bool(true)))
    }

    fn date(&self, k: &str) -> Result<Option<String>, String> {
        match self.str(k) {
            None => Ok(None),
            Some(s) => NaiveDate::parse_from_str(&s, "%Y-%m-%d")
                .map(|d| Some(d.to_string()))
                .map_err(|_| format!("{k} muss ein Datum JJJJ-MM-TT sein, nicht „{s}“")),
        }
    }

    /// Kennungen gehen in den Pfad: nur Buchstaben, Ziffern und Bindestriche.
    fn id(&self, k: &str) -> Result<String, String> {
        let id = self.str(k).ok_or_else(|| format!("{k} fehlt"))?;
        if id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
            return Err(format!("{k} „{id}“ ist keine gültige Kennung"));
        }
        Ok(id)
    }
}

/// Geplante Einheit, knapp; `id` brauchen `plan_update` und `plan_delete`.
fn planned_unit(u: &Value) -> Value {
    clean(json!({
        "id": u["id"], "date": u["date"], "title": u["title"], "sport_class": u["sport_class"], "sub_sport": u["sub_sport"],
        "status": u["status"], "duration_min": u["load"]["minutes"], "planned_load": round(&u["load"]["total"], 0),
        "intensive_pct": u["intensive_pct"], "zone_minutes": u["zone_minutes"], "note": u["note"],
        "activity_id": u["activity_id"], "actual": rounded(&u["actual"], 0),
    }))
}

/// Eingabe für `/plan/units` aus den gesetzten Argumenten. Die Art der Vorgabe folgt daraus: Minuten je Zone, sonst
/// Dauer und Belastung; beides zusammen wäre mehrdeutig.
fn unit_input(a: &Args<'_>) -> Result<Value, String> {
    let mut m = Map::new();
    if let Some(d) = a.date("date")? {
        m.insert("date".into(), json!(d));
    }
    for k in ["sport_class", "title", "status"] {
        if let Some(v) = a.str(k) {
            m.insert(k.into(), json!(v));
        }
    }
    // Ein leerer Text löscht die Notiz.
    if let Some(Value::String(n)) = a.0.get("note") {
        m.insert("note".into(), json!(n));
    }
    let target: Vec<&str> = ["duration_min", "target_load", "intensive_pct"].into_iter().filter(|k| a.is_set(k)).collect();
    if a.is_set("zone_minutes") {
        if !target.is_empty() {
            return Err(format!("Entweder zone_minutes oder {} angeben, nicht beides", target.join(", ")));
        }
        m.insert("mode".into(), json!("zones"));
        m.insert("zone_minutes".into(), a.0["zone_minutes"].clone());
    } else if !target.is_empty() {
        m.insert("mode".into(), json!("target"));
        for k in target {
            m.insert(k.into(), a.0[k].clone());
        }
    }
    Ok(Value::Object(m))
}

fn with_query(path: &str, query: &[(&str, Option<String>)]) -> String {
    let parts: Vec<String> = query.iter().filter_map(|(k, v)| v.as_ref().map(|v| format!("{k}={}", encode(v)))).collect();
    if parts.is_empty() { path.to_string() } else { format!("{path}?{}", parts.join("&")) }
}

fn encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// `http://` nur zum eigenen Rechner (Entwicklung, Dienst ohne TLS hinter einem Proxy): das Token verlässt ihn nicht.
fn is_loopback_http(url: &str) -> bool {
    let Some(rest) = url.strip_prefix("http://") else { return false };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    if host.contains('@') {
        return false;
    }
    let host = if host.starts_with('[') { host.split(']').next().map(|h| &h[1..]) } else { host.split(':').next() };
    matches!(host, Some("localhost" | "127.0.0.1" | "::1"))
}

/// Lokaler Tagesanfang bzw. -ende als RFC 3339 (Körpermessungen filtern nach Zeitpunkt).
fn day_bound(date: &str, me: &Me, end: bool) -> Result<String, String> {
    let d = NaiveDate::parse_from_str(date, "%Y-%m-%d").map_err(|e| e.to_string())?;
    let t = if end { d.and_hms_opt(23, 59, 59) } else { d.and_hms_opt(0, 0, 0) }.expect("Uhrzeit");
    let local = me.timezone.from_local_datetime(&t).earliest().ok_or("Uhrzeit fehlt in der Zeitzone")?;
    Ok(local.with_timezone(&chrono::Utc).to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

fn local(v: &Value, me: &Me) -> Value {
    v.as_str()
        .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
        .map(|t| Value::String(t.with_timezone(&me.timezone).format("%Y-%m-%d %H:%M").to_string()))
        .unwrap_or(Value::Null)
}

fn round(v: &Value, digits: i32) -> Value {
    match v.as_f64() {
        Some(x) => {
            let f = 10f64.powi(digits);
            let r = (x * f).round() / f + 0.0; // ohne −0
            if digits == 0 { json!(r as i64) } else { json!(r) }
        }
        None => Value::Null,
    }
}

fn km(v: &Value) -> Value {
    v.as_f64().map(|m| json!((m / 10.0).round() / 100.0)).unwrap_or(Value::Null)
}

fn minutes(v: &Value) -> Value {
    v.as_f64().map(|ms| json!((ms / 6_000.0).round() / 10.0)).unwrap_or(Value::Null)
}

fn seconds(v: &Value) -> Value {
    v.as_f64().map(|ms| json!((ms / 100.0).round() / 10.0)).unwrap_or(Value::Null)
}

fn nonzero(v: &Value) -> Value {
    if v.as_i64() == Some(0) { Value::Null } else { v.clone() }
}

/// Alle Gleitkommazahlen eines Baums runden.
fn rounded(v: &Value, digits: i32) -> Value {
    match v {
        Value::Number(n) if n.is_f64() => round(v, digits),
        Value::Array(a) => Value::Array(a.iter().map(|x| rounded(x, digits)).collect()),
        Value::Object(o) => Value::Object(o.iter().map(|(k, x)| (k.clone(), rounded(x, digits))).collect()),
        _ => v.clone(),
    }
}

/// `null`, leere Listen und leere Objekte weglassen: spart Platz im Kontext des Modells.
fn clean(v: Value) -> Value {
    match v {
        Value::Object(o) => Value::Object(
            o.into_iter()
                .map(|(k, x)| (k, clean(x)))
                .filter(|(_, x)| match x {
                    Value::Null => false,
                    Value::Object(o) => !o.is_empty(),
                    _ => true,
                })
                .collect(),
        ),
        Value::Array(a) => Value::Array(a.into_iter().map(clean).collect()),
        x => x,
    }
}

fn activity(x: &Value, me: &Me, detail: bool) -> Value {
    let mut o = json!({
        "id": x["id"],
        "title": x["title"],
        "start": local(&x["start_time"], me),
        "sport_class": x["sport_class"],
        "sub_sport": x["sub_sport"],
        "location": x["location"],
        "distance_km": km(&x["distance_m"]),
        "moving_min": minutes(&x["moving_time_ms"]),
        "duration_min": minutes(&x["total_time_ms"]),
        "elevation_gain_m": round(&x["elevation_gain_m"], 0),
        "avg_speed_kmh": round(&x["avg_speed_kmh"], 1),
        "avg_heart_rate_bpm": x["avg_heart_rate_bpm"],
        "load": round(&x["load"], 0),
        "avg_power_w": round(&x["avg_power_w"], 0),
        "tss": round(&x["tss"], 0),
        "segment_successes": nonzero(&x["segment_success_count"]),
    });
    if detail {
        o["description"] = x["description"].clone();
        o["max_heart_rate_bpm"] = x["max_heart_rate_bpm"].clone();
        o["training_load"] = rounded(&x["training_load"], 1);
        o["edited_track"] = if x["track_edit"].is_object() { json!(true) } else { Value::Null };
        o["merged_parts"] = x["merge"]["part_count"].clone();
    }
    clean(o)
}

fn segment(s: &Value, me: &Me) -> Value {
    let sum = &s["summary"];
    clean(json!({
        "id": s["id"],
        "name": s["name"],
        "kind": s["kind"],
        "sport_class": s["sport_class"],
        "category": s["category"],
        "location": s["location"],
        "length_km": km(&s["length_m"]),
        "elevation_gain_m": round(&s["elevation_gain_m"], 0),
        "average_grade_pct": s["average_grade_pct"],
        "attempts": sum["attempt_count"],
        "ranked_attempts": sum["valid_attempt_count"],
        "best_time_s": seconds(&sum["best"]["duration_ms"]),
        "best_date": local(&sum["best"]["start_time"], me),
        "avg_time_s": seconds(&sum["average_duration_ms"]),
        "last_attempt": local(&sum["last_attempt_time"], me),
    }))
}

fn effort(e: &Value, me: &Me) -> Value {
    clean(json!({
        "rank": e["rank"],
        "time_s": seconds(&e["duration_ms"]),
        "start": local(&e["start_time"], me),
        "activity_id": e["activity_id"],
        "activity_title": e["activity_title"],
        "status": e["status"],
        "record": e["record_kind"],
        "improvement_s": seconds(&e["improvement_ms"]),
        "avg_heart_rate_bpm": e["avg_heart_rate_bpm"],
        "max_heart_rate_bpm": e["max_heart_rate_bpm"],
        "load": round(&e["load"], 0),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_is_encoded_and_skips_empty() {
        assert_eq!(with_query("/x", &[("q", Some("Café & Ü".into())), ("a", None)]), "/x?q=Caf%C3%A9%20%26%20%C3%9C");
        assert_eq!(with_query("/x", &[("a", None)]), "/x");
    }

    #[test]
    fn units_and_rounding() {
        assert_eq!(km(&json!(42_195.0)), json!(42.2));
        assert_eq!(minutes(&json!(5_430_000)), json!(90.5));
        assert_eq!(seconds(&json!(61_234)), json!(61.2));
        assert_eq!(round(&json!(812.6), 0), json!(813));
        assert_eq!(round(&json!(-0.01), 1).to_string(), "0.0");
        assert_eq!(clean(json!({"a": null, "b": {}, "c": [1], "d": {"e": null}})), json!({"c": [1]}));
    }

    #[test]
    fn ids_cannot_leave_the_path() {
        let m: Map<String, Value> = serde_json::from_value(json!({"id": "../access-tokens"})).unwrap();
        assert!(Args(&m).id("id").is_err());
        let m: Map<String, Value> = serde_json::from_value(json!({"id": "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"})).unwrap();
        assert!(Args(&m).id("id").is_ok());
    }

    #[test]
    fn plain_http_only_to_this_computer() {
        assert!(is_loopback_http("http://localhost:8459"));
        assert!(is_loopback_http("http://127.0.0.1"));
        assert!(is_loopback_http("http://[::1]:8443/"));
        assert!(!is_loopback_http("http://trackcraft.fritz.box"));
        assert!(!is_loopback_http("http://localhost.evil.example"));
        assert!(!is_loopback_http("http://127.0.0.1.evil.example"));
        assert!(!is_loopback_http("http://localhost:80@evil.example"), "Benutzerteil vor dem Host");
        assert!(Http::new("http://trackcraft.fritz.box", "t".into()).is_err());
    }

    #[test]
    fn local_day_bounds() {
        let me = Me { name: "t".into(), usable: vec![], heart_rate: false, plan_write: false, timezone: chrono_tz::Europe::Berlin };
        assert_eq!(day_bound("2026-07-01", &me, false).unwrap(), "2026-06-30T22:00:00Z");
        assert_eq!(day_bound("2026-12-01", &me, true).unwrap(), "2026-12-01T22:59:59Z");
        assert_eq!(local(&json!("2026-07-01T08:00:00Z"), &me), json!("2026-07-01 10:00"));
    }
}
