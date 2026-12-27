//! Zugänge für externe Programme (#150): Token mit freigegebenen Bereichen, lesend; mit dem Schalter „Darf planen“
//! (#180) auch geplante Einheiten einzeln anlegen, ändern und löschen.
//!
//! Das Token wird nur beim Anlegen einmal herausgegeben und nur als SHA-256 gespeichert. Ein Bereich entspricht
//! einem Hauptmenüpunkt; welche Operationen dazugehören, legt [`area_for`] fest. Daten und Einstellungen sind
//! nie ein Bereich. Nutzung wird je Zugang, Operation und lokalem Tag zusammengefasst (Uli 20.12.2026).

use std::collections::BTreeSet;

use ring::rand::{SecureRandom, SystemRandom};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::Row;
use sqlx::sqlite::SqliteRow;

use crate::db::{Db, bump_revision, new_id};
use crate::import_job::timestamp;

/// Präfix der Tokens, damit man sie in Konfigurationen und Geheimnis-Scannern erkennt.
pub const TOKEN_PREFIX: &str = "tc_";
/// Aufbewahrung der Nutzungszeilen, wie das Audit-Protokoll.
pub const USAGE_RETENTION_DAYS: i64 = 365;
pub const NAME_MAX: usize = 80;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Area {
    Activities,
    Segments,
    Routes,
    Statistics,
    Form,
    Plan,
    Health,
}

impl Area {
    pub const ALL: [Area; 7] = [Area::Activities, Area::Segments, Area::Routes, Area::Statistics, Area::Form, Area::Plan, Area::Health];

    pub fn key(self) -> &'static str {
        match self {
            Area::Activities => "activities",
            Area::Segments => "segments",
            Area::Routes => "routes",
            Area::Statistics => "statistics",
            Area::Form => "form",
            Area::Plan => "plan",
            Area::Health => "health",
        }
    }

    pub fn parse(key: &str) -> Option<Area> {
        Area::ALL.into_iter().find(|a| a.key() == key)
    }
}

/// Wofür eine lesende Operation steht. `Segment` hängt von der Art des Segments ab (Segment oder Strecke).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Scope {
    /// Für jeden Zugang ohne Bereich (Version, Gesundheitszustand).
    Open,
    Area(Area),
    /// `GET /segments`: je nach `kind` Segmente, Strecken oder beides.
    SegmentList,
    /// `GET /segments/{id}…`: Art steht am Segment.
    Segment,
}

/// Lesende Operationen (Pfadvorlage ohne `/api/v1`), die ein Zugang erreichen kann. Alles andere ist gesperrt,
/// auch Tracks, Originale, GPX, Export, Sicherung und alle Einstellungen.
pub fn area_for(path: &str) -> Option<Scope> {
    use Area::*;
    let scope = match path {
        "/health" | "/version" | "/access" => Scope::Open,
        "/activities" | "/activities/{id}" | "/sub-sports" => Scope::Area(Activities),
        "/segments" => Scope::SegmentList,
        "/segments/{id}" | "/segments/{id}/leaderboard" | "/segments/{id}/attempts" => Scope::Segment,
        "/stats" | "/stats/periods" | "/stats/dashboard" => Scope::Area(Statistics),
        "/form" | "/seasons" | "/seasons/{id}" => Scope::Area(Form),
        "/plan" | "/plan/goals" | "/plan/goals/{id}" | "/plan/units/{id}" => Scope::Area(Plan),
        "/body-measurements" => Scope::Area(Health),
        _ => return None,
    };
    Some(scope)
}

/// Schreibende Operationen, die ein Zugang mit „Darf planen“ erreichen kann (#180). Alles andere bleibt gesperrt,
/// auch Ziele, Vorlagen, Planungshilfe und das Verknüpfen mit Aktivitäten.
pub fn is_plan_write(method: &str, path: &str) -> bool {
    matches!((method, path), ("POST", "/plan/units") | ("PATCH" | "DELETE", "/plan/units/{id}"))
}

/// Bereich zur Segmentart (`segment` oder `route`).
pub fn area_of_kind(kind: &str) -> Area {
    if kind == "route" { Area::Routes } else { Area::Segments }
}

#[derive(Debug, Clone)]
pub struct Access {
    pub id: String,
    pub name: String,
    pub token_hint: String,
    pub areas: BTreeSet<Area>,
    pub heart_rate: bool,
    /// „Darf planen“; wirkt nur mit dem Bereich Plan
    pub plan_write: bool,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub last_used_at_ms: Option<i64>,
}

impl Access {
    pub fn has(&self, area: Area) -> bool {
        self.areas.contains(&area)
    }

    pub fn to_json(&self) -> Value {
        json!({
            "id": self.id,
            "name": self.name,
            "token_hint": self.token_hint,
            "areas": self.areas.iter().map(|a| a.key()).collect::<Vec<_>>(),
            "heart_rate": self.heart_rate,
            "plan_write": self.plan_write,
            "created_at": timestamp(self.created_at_ms),
            "updated_at": timestamp(self.updated_at_ms),
            "last_used_at": self.last_used_at_ms.map(timestamp),
        })
    }

    fn from_row(r: &SqliteRow) -> Access {
        let areas: Vec<String> = serde_json::from_str(&r.get::<String, _>("areas")).unwrap_or_default();
        Access {
            id: r.get("id"),
            name: r.get("name"),
            token_hint: r.get("token_hint"),
            areas: areas.iter().filter_map(|a| Area::parse(a)).collect(),
            heart_rate: r.get::<i64, _>("heart_rate") == 1,
            plan_write: r.get::<i64, _>("plan_write") == 1,
            created_at_ms: r.get("created_at_ms"),
            updated_at_ms: r.get("updated_at_ms"),
            last_used_at_ms: r.get("last_used_at_ms"),
        }
    }
}

/// Fehler bei der Eingabe: Feld, Code, Meldung.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invalid(pub &'static str, pub &'static str, pub &'static str);

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    pub name: Option<String>,
    pub areas: Option<Vec<String>>,
    pub heart_rate: Option<bool>,
    pub plan_write: Option<bool>,
}

struct Checked {
    name: Option<String>,
    areas: Option<BTreeSet<Area>>,
    heart_rate: Option<bool>,
    plan_write: Option<bool>,
}

fn check(input: &Input) -> Result<Checked, Invalid> {
    let name = match &input.name {
        Some(n) => {
            let n = n.trim();
            if n.is_empty() {
                return Err(Invalid("name", "required", "Name must not be empty"));
            }
            if n.chars().count() > NAME_MAX {
                return Err(Invalid("name", "too_long", "Name is too long"));
            }
            Some(n.to_string())
        }
        None => None,
    };
    let areas = match &input.areas {
        Some(list) => {
            let mut set = BTreeSet::new();
            for key in list {
                let Some(a) = Area::parse(key) else {
                    return Err(Invalid("areas", "invalid_value", "Unknown area"));
                };
                if !set.insert(a) {
                    return Err(Invalid("areas", "duplicate", "Area listed twice"));
                }
            }
            Some(set)
        }
        None => None,
    };
    Ok(Checked { name, areas, heart_rate: input.heart_rate, plan_write: input.plan_write })
}

/// SHA-256 des Tokens, klein hexadezimal.
pub fn hash_token(token: &str) -> String {
    hex(&Sha256::digest(token.as_bytes()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// Neues Token: Präfix + 32 Zufallsbytes hexadezimal.
fn new_token() -> anyhow::Result<String> {
    let mut bytes = [0u8; 32];
    SystemRandom::new().fill(&mut bytes).map_err(|_| anyhow::anyhow!("Zufallsquelle nicht verfügbar"))?;
    Ok(format!("{TOKEN_PREFIX}{}", hex(&bytes)))
}

const COLUMNS: &str = "id, name, token_hint, areas, heart_rate, plan_write, created_at_ms, updated_at_ms, last_used_at_ms";

pub async fn list(db: &Db) -> anyhow::Result<Vec<Access>> {
    let rows = sqlx::query(sqlx::AssertSqlSafe(format!("SELECT {COLUMNS} FROM access_tokens ORDER BY created_at_ms, id")))
        .fetch_all(&db.reader)
        .await?;
    Ok(rows.iter().map(Access::from_row).collect())
}

pub async fn get(db: &Db, id: &str) -> anyhow::Result<Option<Access>> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!("SELECT {COLUMNS} FROM access_tokens WHERE id = ?")))
        .bind(id)
        .fetch_optional(&db.reader)
        .await?;
    Ok(row.as_ref().map(Access::from_row))
}

/// Zugang zum Token, falls es einen gibt.
pub async fn by_token(db: &Db, token: &str) -> anyhow::Result<Option<Access>> {
    let row = sqlx::query(sqlx::AssertSqlSafe(format!("SELECT {COLUMNS} FROM access_tokens WHERE token_hash = ?")))
        .bind(hash_token(token))
        .fetch_optional(&db.reader)
        .await?;
    Ok(row.as_ref().map(Access::from_row))
}

fn areas_json(areas: &BTreeSet<Area>) -> String {
    serde_json::to_string(&areas.iter().map(|a| a.key()).collect::<Vec<_>>()).unwrap_or_else(|_| "[]".into())
}

/// Legt einen Zugang an; das Token gibt es nur in dieser Antwort.
pub async fn create(db: &Db, input: &Input) -> anyhow::Result<Result<(Access, String), Invalid>> {
    let checked = match check(input) {
        Ok(c) => c,
        Err(e) => return Ok(Err(e)),
    };
    let Some(name) = checked.name else {
        return Ok(Err(Invalid("name", "required", "Name is required")));
    };
    let areas = checked.areas.unwrap_or_default();
    let token = new_token()?;
    let hint = token[token.len() - 4..].to_string();
    let id = new_id();
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    sqlx::query(
        "INSERT INTO access_tokens (id, name, token_hash, token_hint, areas, heart_rate, plan_write, created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(&name)
    .bind(hash_token(&token))
    .bind(&hint)
    .bind(areas_json(&areas))
    .bind(i64::from(checked.heart_rate.unwrap_or(false)))
    .bind(i64::from(checked.plan_write.unwrap_or(false)))
    .bind(now)
    .bind(now)
    .execute(&mut *tx)
    .await?;
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    let access = get(db, &id).await?.ok_or_else(|| anyhow::anyhow!("Zugang nach dem Anlegen nicht lesbar"))?;
    Ok(Ok((access, token)))
}

/// Ändert Name, Bereiche oder Schalter; `None`, wenn es den Zugang nicht gibt.
pub async fn update(db: &Db, id: &str, input: &Input) -> anyhow::Result<Option<Result<Access, Invalid>>> {
    let checked = match check(input) {
        Ok(c) => c,
        Err(e) => return Ok(Some(Err(e))),
    };
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let done = sqlx::query(
        "UPDATE access_tokens SET name = COALESCE(?, name), areas = COALESCE(?, areas), heart_rate = COALESCE(?, heart_rate),
         plan_write = COALESCE(?, plan_write), updated_at_ms = ? WHERE id = ?",
    )
    .bind(checked.name)
    .bind(checked.areas.as_ref().map(areas_json))
    .bind(checked.heart_rate.map(i64::from))
    .bind(checked.plan_write.map(i64::from))
    .bind(now)
    .bind(id)
    .execute(&mut *tx)
    .await?;
    if done.rows_affected() == 0 {
        return Ok(None);
    }
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    Ok(get(db, id).await?.map(Ok))
}

/// Widerruft einen Zugang (löscht ihn samt Nutzung); `false`, wenn es ihn nicht gab.
pub async fn delete(db: &Db, id: &str) -> anyhow::Result<bool> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let done = sqlx::query("DELETE FROM access_tokens WHERE id = ?").bind(id).execute(&mut *tx).await?;
    if done.rows_affected() == 0 {
        return Ok(false);
    }
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    Ok(true)
}

/// Zählt eine erfolgreiche Anfrage. Nicht sicherungsrelevant (kein `bump_revision`), sonst stünde nach jeder
/// Abfrage von Home Assistant eine Sicherung an.
pub async fn record_use(db: &Db, access_id: &str, operation: &str, day: &str, now_ms: i64) -> anyhow::Result<()> {
    let mut tx = db.writer.begin().await?;
    sqlx::query(
        "INSERT INTO access_usage (access_id, day, operation, count, first_at_ms, last_at_ms) VALUES (?, ?, ?, 1, ?, ?)
         ON CONFLICT (access_id, day, operation) DO UPDATE SET count = count + 1, last_at_ms = excluded.last_at_ms",
    )
    .bind(access_id)
    .bind(day)
    .bind(operation)
    .bind(now_ms)
    .bind(now_ms)
    .execute(&mut *tx)
    .await?;
    sqlx::query("UPDATE access_tokens SET last_used_at_ms = ? WHERE id = ?").bind(now_ms).bind(access_id).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

/// Nutzung eines Zugangs ab `from_day` (einschließlich), neueste Tage zuerst.
pub async fn usage(db: &Db, access_id: &str, from_day: &str) -> anyhow::Result<Vec<Value>> {
    let rows = sqlx::query(
        "SELECT day, operation, count, first_at_ms, last_at_ms FROM access_usage WHERE access_id = ? AND day >= ?
         ORDER BY day DESC, operation",
    )
    .bind(access_id)
    .bind(from_day)
    .fetch_all(&db.reader)
    .await?;
    Ok(rows
        .iter()
        .map(|r| {
            json!({
                "day": r.get::<String, _>("day"),
                "operation": r.get::<String, _>("operation"),
                "count": r.get::<i64, _>("count"),
                "first_at": timestamp(r.get("first_at_ms")),
                "last_at": timestamp(r.get("last_at_ms")),
            })
        })
        .collect())
}

/// Löscht Nutzungszeilen vor `before_day`.
pub async fn cleanup(db: &Db, before_day: &str) -> sqlx::Result<u64> {
    Ok(sqlx::query("DELETE FROM access_usage WHERE day < ?").bind(before_day).execute(&db.writer).await?.rows_affected())
}

/// Bereitet eine Antwort für einen Zugang auf: Koordinaten (Objekte mit `lat` und `lon`) werden immer `null`,
/// ohne Unterschalter Herzfrequenz auch Ø/max HF, Herkunft der HF, gemessene Belastung (TRIMP) samt Methode und
/// Zeit in HF-Zonen. Leistungszonen (`power`) und geplante Belastung bleiben. Für den Bereich Form gilt der
/// Unterschalter nicht: dessen Kurven sind die Belastung selbst (der Aufrufer lässt `heart_rate` dort an).
pub fn filter(value: &mut Value, heart_rate: bool) {
    walk(value, heart_rate, "", false);
}

fn walk(value: &mut Value, heart_rate: bool, parent: &str, in_power: bool) {
    match value {
        Value::Object(map) => {
            for (key, v) in map.iter_mut() {
                if is_position(v) || (!heart_rate && !in_power && is_heart_rate_field(key, v, parent)) {
                    *v = Value::Null;
                } else {
                    walk(v, heart_rate, key, in_power || key == "power");
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|v| walk(v, heart_rate, parent, in_power)),
        _ => {}
    }
}

fn is_heart_rate_field(key: &str, v: &Value, parent: &str) -> bool {
    match key {
        "avg_heart_rate_bpm" | "max_heart_rate_bpm" | "heart_rate_origin" | "load_method" | "training_load" | "zone_seconds" => true,
        // Gemessene Belastung ist eine Zahl; `PlannedUnit.load` ist ein Objekt (geplant) und bleibt.
        "load" => v.is_number(),
        // Ist-Werte einer verknüpften Plan-Einheit
        "anaerobic" => parent == "actual",
        _ => false,
    }
}

fn is_position(v: &Value) -> bool {
    v.as_object().is_some_and(|o| o.contains_key("lat") && o.contains_key("lon"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_removes_positions_always_and_heart_rate_on_request() {
        let mut v = json!({ "data": [{ "start": { "lat": 48.1, "lon": 9.2 }, "avg_heart_rate_bpm": 140, "load": 12.0,
            "training_load": { "trimp": 80 }, "distance_m": 1000, "sensors": { "power": { "zone_seconds": [1] } },
            "plan": { "load": { "total": 50.0 }, "actual": { "load": 40.0, "anaerobic": 5.0 } } }] });
        filter(&mut v, true);
        assert_eq!(v["data"][0]["start"], Value::Null);
        assert_eq!(v["data"][0]["avg_heart_rate_bpm"], 140);
        filter(&mut v, false);
        assert_eq!(v["data"][0]["avg_heart_rate_bpm"], Value::Null);
        assert_eq!(v["data"][0]["load"], Value::Null);
        assert_eq!(v["data"][0]["training_load"], Value::Null);
        assert_eq!(v["data"][0]["distance_m"], 1000);
        assert_eq!(v["data"][0]["sensors"]["power"]["zone_seconds"], json!([1]), "Leistungszonen bleiben");
        assert_eq!(v["data"][0]["plan"]["load"]["total"], 50.0, "geplante Belastung bleibt");
        assert_eq!(v["data"][0]["plan"]["actual"], json!({ "load": null, "anaerobic": null }));
    }

    #[test]
    fn token_is_prefixed_and_hashed() {
        let t = new_token().unwrap();
        assert!(t.starts_with(TOKEN_PREFIX));
        assert_eq!(t.len(), TOKEN_PREFIX.len() + 64);
        assert_eq!(hash_token(&t).len(), 64);
        assert_ne!(hash_token(&t), hash_token("tc_other"));
    }

    #[test]
    fn every_area_has_a_key() {
        for a in Area::ALL {
            assert_eq!(Area::parse(a.key()), Some(a));
        }
        assert_eq!(area_for("/activities/{id}/track"), None);
        assert_eq!(area_for("/export"), None);
        assert_eq!(area_for("/access-tokens"), None);
    }

    #[test]
    fn only_single_units_are_writable() {
        assert!(is_plan_write("POST", "/plan/units"));
        assert!(is_plan_write("PATCH", "/plan/units/{id}") && is_plan_write("DELETE", "/plan/units/{id}"));
        for (m, p) in [
            ("POST", "/plan/goals"),
            ("DELETE", "/plan/goals/{id}"),
            ("POST", "/plan/templates"),
            ("POST", "/plan/suggestion/apply"),
            ("PUT", "/plan/units/{id}/activity"),
            ("POST", "/plan/units/{id}/decline"),
            ("PATCH", "/activities/{id}"),
        ] {
            assert!(!is_plan_write(m, p), "{m} {p}");
        }
    }
}
