//! Einstellungen und Herkunft der Garmin-Aktivitäten (Migration 8).

use std::collections::HashSet;

use serde_json::{Value, json};
use sqlx::Row;

use crate::db::Db;
use crate::import_job::timestamp;
use crate::logging::hidden;
use crate::secrets::{GARMIN_API_KEY, SecretError, Secrets};

/// Versuche, nach denen eine immer wieder scheiternde Aktivität liegen bleibt (bis der Benutzer sie neu anstößt).
pub const MAX_ATTEMPTS: i64 = 5;

#[derive(Clone, Default)]
pub struct Settings {
    /// Entschlüsselter Schlüssel; `None` auch, wenn der gespeicherte Wert nicht lesbar ist.
    pub api_key: Option<String>,
    /// Gespeicherter Schlüssel lässt sich nicht entschlüsseln (andere oder fehlende Schlüsseldatei, #10): Abruf ruht,
    /// bis ein neuer eingetragen ist.
    pub key_unreadable: bool,
    pub key_set_at_ms: Option<i64>,
    pub enabled: bool,
    pub start_date: Option<String>,
    pub interval_minutes: i64,
    pub backfill_done: bool,
    /// Altbestand einmal mit Garmin-Namen versehen (#152)
    pub names_done: bool,
    pub last_run_started_ms: Option<i64>,
    pub last_run_finished_ms: Option<i64>,
    pub last_success_ms: Option<i64>,
    pub last_error_code: Option<String>,
    pub last_error_message: Option<String>,
    /// Gesundheitswerte mit abrufen (#9); gilt nur, solange der Bereich Gesundheit an ist.
    pub health_enabled: bool,
    pub health_backfill_done: bool,
    pub health_last_success_ms: Option<i64>,
    pub health_last_error_code: Option<String>,
    pub health_last_error_message: Option<String>,
}

/// Ohne Schlüssel im Klartext (ADR-0013).
impl std::fmt::Debug for Settings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Settings")
            .field("api_key", &hidden(&self.api_key))
            .field("key_unreadable", &self.key_unreadable)
            .field("key_set_at_ms", &self.key_set_at_ms)
            .field("enabled", &self.enabled)
            .field("start_date", &self.start_date)
            .field("interval_minutes", &self.interval_minutes)
            .field("backfill_done", &self.backfill_done)
            .field("last_run_started_ms", &self.last_run_started_ms)
            .field("last_run_finished_ms", &self.last_run_finished_ms)
            .field("last_success_ms", &self.last_success_ms)
            .field("last_error_code", &self.last_error_code)
            .field("last_error_message", &self.last_error_message)
            .finish()
    }
}

pub async fn load(db: &Db, secrets: &Secrets) -> anyhow::Result<Settings> {
    let r = sqlx::query(
        "SELECT api_key, key_set_at_ms, enabled, start_date, interval_minutes, backfill_done, names_done, last_run_started_ms, \
         last_run_finished_ms, last_success_ms, last_error_code, last_error_message, health_enabled, health_backfill_done, \
         health_last_success_ms, health_last_error_code, health_last_error_message FROM garmin_settings WHERE id = 1",
    )
    .fetch_one(&db.reader)
    .await?;
    let stored: Option<String> = r.get("api_key");
    let (api_key, key_unreadable) = match stored.map(|v| secrets.open_value(GARMIN_API_KEY, &v)) {
        None => (None, false),
        Some(Ok(k)) => (Some(k), false),
        Some(Err(_)) => (None, true),
    };
    Ok(Settings {
        api_key,
        key_unreadable,
        key_set_at_ms: r.get("key_set_at_ms"),
        enabled: r.get::<i64, _>("enabled") == 1,
        start_date: r.get("start_date"),
        interval_minutes: r.get("interval_minutes"),
        backfill_done: r.get::<i64, _>("backfill_done") == 1,
        names_done: r.get::<i64, _>("names_done") == 1,
        last_run_started_ms: r.get("last_run_started_ms"),
        last_run_finished_ms: r.get("last_run_finished_ms"),
        last_success_ms: r.get("last_success_ms"),
        last_error_code: r.get("last_error_code"),
        last_error_message: r.get("last_error_message"),
        health_enabled: r.get::<i64, _>("health_enabled") == 1,
        health_backfill_done: r.get::<i64, _>("health_backfill_done") == 1,
        health_last_success_ms: r.get("health_last_success_ms"),
        health_last_error_code: r.get("health_last_error_code"),
        health_last_error_message: r.get("health_last_error_message"),
    })
}

/// Änderung aus der Oberfläche; `None` = unverändert, `Some(None)` = entfernen.
#[derive(Clone, Default)]
pub struct Change {
    pub api_key: Option<Option<String>>,
    pub enabled: Option<bool>,
    pub start_date: Option<Option<String>>,
    pub interval_minutes: Option<i64>,
    pub health_enabled: Option<bool>,
}

/// Ohne Schlüssel im Klartext (ADR-0013).
impl std::fmt::Debug for Change {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Change")
            .field("api_key", &self.api_key.as_ref().map(hidden))
            .field("enabled", &self.enabled)
            .field("start_date", &self.start_date)
            .field("interval_minutes", &self.interval_minutes)
            .field("health_enabled", &self.health_enabled)
            .finish()
    }
}

/// Schreibt die Änderung; ein neuer Schlüssel wird verschlüsselt (#10), ohne Geheimnisspeicher scheitert das.
pub async fn update(db: &Db, secrets: &Secrets, change: &Change, now: i64) -> anyhow::Result<()> {
    let sealed = match &change.api_key {
        Some(Some(k)) => Some(Some(secrets.seal(GARMIN_API_KEY, k)?)),
        Some(None) => Some(None),
        None => None,
    };
    let mut tx = db.writer.begin().await?;
    let old: Option<String> = sqlx::query_scalar("SELECT start_date FROM garmin_settings WHERE id = 1").fetch_one(&mut *tx).await?;
    if let Some(key) = &sealed {
        // Neuer Schlüssel: alter Fehler (meist „abgelaufen“) ist erledigt.
        sqlx::query(
            "UPDATE garmin_settings SET api_key = ?, key_set_at_ms = ?, last_error_code = NULL, last_error_message = NULL WHERE id = 1",
        )
        .bind(key)
        .bind(key.as_ref().map(|_| now))
        .execute(&mut *tx)
        .await?;
    }
    if let Some(e) = change.enabled {
        sqlx::query("UPDATE garmin_settings SET enabled = ? WHERE id = 1").bind(e as i64).execute(&mut *tx).await?;
    }
    if let Some(d) = &change.start_date {
        // Früheres Anfangsdatum (oder keines mehr): der Gesamtimport muss weiter zurück.
        let earlier = match (d, &old) {
            (None, Some(_)) => true,
            (Some(new), Some(o)) => new < o,
            _ => false,
        };
        sqlx::query("UPDATE garmin_settings SET start_date = ? WHERE id = 1").bind(d).execute(&mut *tx).await?;
        if earlier {
            sqlx::query("UPDATE garmin_settings SET backfill_done = 0 WHERE id = 1").execute(&mut *tx).await?;
        }
    }
    if let Some(h) = change.health_enabled {
        sqlx::query("UPDATE garmin_settings SET health_enabled = ? WHERE id = 1").bind(h as i64).execute(&mut *tx).await?;
    }
    if let Some(m) = change.interval_minutes {
        sqlx::query("UPDATE garmin_settings SET interval_minutes = ? WHERE id = 1").bind(m).execute(&mut *tx).await?;
    }
    sqlx::query("UPDATE garmin_settings SET updated_at_ms = ? WHERE id = 1").bind(now).execute(&mut *tx).await?;
    tx.commit().await?;
    Ok(())
}

/// Verschlüsselt einen Klartext-Schlüssel aus der Zeit vor #10 (Start, auch nach einer Wiederherstellung). Der alte
/// Wert wird dabei überschrieben (`secure_delete`) und das WAL geleert, damit er nicht in der Datei liegen bleibt.
/// `true`, wenn etwas umgestellt wurde.
pub async fn seal_plaintext(db: &Db, secrets: &Secrets) -> anyhow::Result<bool> {
    let stored: Option<String> = sqlx::query_scalar("SELECT api_key FROM garmin_settings WHERE id = 1").fetch_one(&db.reader).await?;
    let Some(plain) = stored.filter(|v| !Secrets::is_sealed(v)) else {
        return Ok(false);
    };
    let sealed = match secrets.seal(GARMIN_API_KEY, &plain) {
        Ok(v) => v,
        Err(SecretError::Unavailable(_)) => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    let mut conn = db.writer.acquire().await?;
    sqlx::query("PRAGMA secure_delete = ON").execute(&mut *conn).await?;
    let updated = sqlx::query("UPDATE garmin_settings SET api_key = ? WHERE id = 1 AND api_key = ?")
        .bind(&sealed)
        .bind(&plain)
        .execute(&mut *conn)
        .await;
    sqlx::query("PRAGMA secure_delete = OFF").execute(&mut *conn).await?;
    let changed = updated?.rows_affected() > 0;
    if changed {
        sqlx::query("PRAGMA wal_checkpoint(TRUNCATE)").execute(&mut *conn).await?;
    }
    Ok(changed)
}

pub async fn run_started(db: &Db, now: i64) -> anyhow::Result<()> {
    sqlx::query("UPDATE garmin_settings SET last_run_started_ms = ? WHERE id = 1").bind(now).execute(&db.writer).await?;
    Ok(())
}

/// Ende eines Laufs; `error` = (Code, Meldung) oder Erfolg.
pub async fn run_finished(db: &Db, now: i64, error: Option<(&str, &str)>, backfill_done: bool) -> anyhow::Result<()> {
    match error {
        None => sqlx::query(
            "UPDATE garmin_settings SET last_run_finished_ms = ?, last_success_ms = ?, last_error_code = NULL, \
             last_error_message = NULL, backfill_done = max(backfill_done, ?) WHERE id = 1",
        )
        .bind(now)
        .bind(now)
        .bind(backfill_done as i64),
        Some((code, message)) => sqlx::query(
            "UPDATE garmin_settings SET last_run_finished_ms = ?, last_error_code = ?, last_error_message = ?, \
             backfill_done = max(backfill_done, ?) WHERE id = 1",
        )
        .bind(now)
        .bind(code)
        .bind(message)
        .bind(backfill_done as i64),
    }
    .execute(&db.writer)
    .await?;
    Ok(())
}

/// Ende des Gesundheitsschritts (#9); `error` = (Code, Meldung) oder Erfolg. Nach dem ersten Erfolg genügen die letzten Tage.
pub async fn health_finished(db: &Db, now: i64, error: Option<(&str, &str)>) -> anyhow::Result<()> {
    match error {
        None => sqlx::query(
            "UPDATE garmin_settings SET health_last_success_ms = ?, health_backfill_done = 1, health_last_error_code = NULL, \
             health_last_error_message = NULL WHERE id = 1",
        )
        .bind(now),
        Some((code, message)) => {
            sqlx::query("UPDATE garmin_settings SET health_last_error_code = ?, health_last_error_message = ? WHERE id = 1")
                .bind(code)
                .bind(message)
        }
    }
    .execute(&db.writer)
    .await?;
    Ok(())
}

/// Garmin-IDs, die nicht erneut geholt werden: alles außer `failed` unterhalb der Versuchsgrenze.
pub async fn settled_ids(db: &Db) -> anyhow::Result<HashSet<i64>> {
    let ids: Vec<i64> = sqlx::query_scalar("SELECT garmin_id FROM garmin_activities WHERE status <> 'failed' OR attempts >= ?")
        .bind(MAX_ATTEMPTS)
        .fetch_all(&db.reader)
        .await?;
    Ok(ids.into_iter().collect())
}

/// Gescheiterte Abrufe für einen weiteren Versuch: `(garmin_id, start_ms, type_key)`.
/// Ein zu holender Eintrag der Garmin-Liste
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Todo {
    pub garmin_id: i64,
    pub begin_ms: i64,
    pub type_key: Option<String>,
    /// Name und Beschreibung aus Garmin Connect (#152)
    pub name: Option<String>,
    pub description: Option<String>,
}

pub async fn retryable(db: &Db) -> anyhow::Result<Vec<Todo>> {
    let rows = sqlx::query(
        "SELECT garmin_id, start_time_ms, type_key, name, description FROM garmin_activities WHERE status = 'failed' AND attempts < ? \
         ORDER BY start_time_ms DESC",
    )
    .bind(MAX_ATTEMPTS)
    .fetch_all(&db.reader)
    .await?;
    Ok(rows
        .iter()
        .map(|r| Todo {
            garmin_id: r.get("garmin_id"),
            begin_ms: r.get("start_time_ms"),
            type_key: r.get("type_key"),
            name: r.get("name"),
            description: r.get("description"),
        })
        .collect())
}

/// Altbestand ist nachbenannt (#152).
pub async fn names_finished(db: &Db) -> anyhow::Result<()> {
    sqlx::query("UPDATE garmin_settings SET names_done = 1 WHERE id = 1").execute(&db.writer).await?;
    Ok(())
}

/// Garmin-Aktivitäten mit TrackCraft-Aktivität, für die Nachbenennung
pub async fn with_activity(db: &Db) -> anyhow::Result<std::collections::HashMap<i64, String>> {
    let rows =
        sqlx::query("SELECT garmin_id, activity_id FROM garmin_activities WHERE activity_id IS NOT NULL").fetch_all(&db.reader).await?;
    Ok(rows.iter().map(|r| (r.get("garmin_id"), r.get("activity_id"))).collect())
}

/// Ergebnis für eine Garmin-Aktivität.
#[derive(Debug, Clone, PartialEq)]
pub struct Outcome {
    pub status: &'static str,
    pub activity_id: Option<String>,
    pub reason_code: Option<String>,
    pub reason: Option<String>,
}

pub async fn record(db: &Db, t: &Todo, o: &Outcome, now: i64) -> anyhow::Result<()> {
    sqlx::query(
        "INSERT INTO garmin_activities (garmin_id, start_time_ms, type_key, name, description, status, activity_id, reason_code, \
         reason, attempts, created_at_ms, updated_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?) \
         ON CONFLICT (garmin_id) DO UPDATE SET status = excluded.status, activity_id = excluded.activity_id, \
         reason_code = excluded.reason_code, reason = excluded.reason, type_key = excluded.type_key, \
         name = excluded.name, description = excluded.description, \
         attempts = garmin_activities.attempts + 1, updated_at_ms = excluded.updated_at_ms",
    )
    .bind(t.garmin_id)
    .bind(t.begin_ms)
    .bind(&t.type_key)
    .bind(&t.name)
    .bind(&t.description)
    .bind(o.status)
    .bind(&o.activity_id)
    .bind(&o.reason_code)
    .bind(&o.reason)
    .bind(now)
    .bind(now)
    .execute(&db.writer)
    .await?;
    Ok(())
}

pub async fn counts(db: &Db) -> anyhow::Result<Value> {
    let mut out = json!({ "imported": 0, "linked": 0, "locked": 0, "rejected": 0, "failed": 0 });
    for r in sqlx::query("SELECT status, count(*) AS n FROM garmin_activities GROUP BY status").fetch_all(&db.reader).await? {
        out[r.get::<String, _>("status")] = json!(r.get::<i64, _>("n"));
    }
    Ok(out)
}

pub const LIST_STATUSES: &[&str] = &["imported", "linked", "locked", "rejected", "failed"];

/// Einträge der gewählten Status (leer = alle), neueste zuerst; liefert Seite und Gesamtzahl. Die Status sind
/// vorher gegen [`LIST_STATUSES`] geprüft.
pub async fn list(db: &Db, statuses: &[&str], limit: i64, offset: i64) -> anyhow::Result<(Vec<Value>, i64)> {
    let filter = if statuses.is_empty() { String::new() } else { format!("WHERE g.status IN ({})", vec!["?"; statuses.len()].join(", ")) };
    let sql = format!(
        "SELECT g.garmin_id, g.start_time_ms, g.type_key, g.status, g.activity_id, g.reason_code, g.reason, g.attempts, \
         g.updated_at_ms, a.title FROM garmin_activities g LEFT JOIN activities a ON a.id = g.activity_id {filter} \
         ORDER BY g.start_time_ms DESC, g.garmin_id DESC LIMIT ? OFFSET ?"
    );
    let count_sql = format!("SELECT count(*) FROM garmin_activities g {filter}");
    let mut q = sqlx::query(sqlx::AssertSqlSafe(sql));
    let mut c = sqlx::query_scalar::<_, i64>(sqlx::AssertSqlSafe(count_sql));
    for s in statuses {
        q = q.bind(*s);
        c = c.bind(*s);
    }
    let rows = q.bind(limit).bind(offset).fetch_all(&db.reader).await?;
    let total = c.fetch_one(&db.reader).await?;
    let data = rows
        .iter()
        .map(|r| {
            json!({
                // Als Text: Garmin-IDs überschreiten 2^53 nicht, bleiben aber IDs, keine Zahlen.
                "garmin_id": r.get::<i64, _>("garmin_id").to_string(),
                "start_time": timestamp(r.get("start_time_ms")),
                "type_key": r.get::<Option<String>, _>("type_key"),
                "status": r.get::<String, _>("status"),
                "activity_id": r.get::<Option<String>, _>("activity_id"),
                "activity_title": r.get::<Option<String>, _>("title"),
                "reason_code": r.get::<Option<String>, _>("reason_code"),
                "reason": r.get::<Option<String>, _>("reason"),
                "attempts": r.get::<i64, _>("attempts"),
                "updated_at": timestamp(r.get("updated_at_ms")),
            })
        })
        .collect();
    Ok((data, total))
}

/// Gesperrte, abgewiesene und aufgegebene Einträge erneut holen lassen (z. B. nach geänderten Grenzen). Der
/// Gesamtimport muss die Liste dafür noch einmal ganz lesen.
pub async fn reset_unsettled(db: &Db) -> anyhow::Result<u64> {
    let mut tx = db.writer.begin().await?;
    let n = sqlx::query("DELETE FROM garmin_activities WHERE status IN ('locked', 'rejected', 'failed')")
        .execute(&mut *tx)
        .await?
        .rows_affected();
    if n > 0 {
        sqlx::query("UPDATE garmin_settings SET backfill_done = 0 WHERE id = 1").execute(&mut *tx).await?;
    }
    tx.commit().await?;
    Ok(n)
}
