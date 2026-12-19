//! Fahrzeugvermerk (Issue #153, RFC-0008 Abschnitt 5.1, Uli 19.12.2026): Eine Session mit erkanntem Fahrzeugabschnitt
//! wird importiert und markiert (`flagged`) statt gesperrt; markierte Aktivitäten werden nicht ausgewertet
//! ([`crate::activities::evaluated`]). Jede Änderung am Zuschnitt prüft erneut (`flagged` ↔ `cleared`), „Kein Fahrzeug,
//! trotzdem werten“ bestätigt von Hand (`confirmed`).
//!
//! Die erneute Prüfung liest die Originaldatei(en) (bei zusammengefügten Aktivitäten auch die der Teile) und lässt nur
//! die Rohpunkte in den Zeitabschnitten gelten, die nach den Schnitten übrig sind. So zählen Gerätegeschwindigkeit und
//! Distanz der Records wie beim Import.

use sqlx::Row;

use crate::config::Validated;
use crate::db::Db;
use crate::domain::track::Point;
use crate::import::process::{self, VehicleFinding};
use crate::import::{self, ParsedSession, RawPoint};

#[derive(Debug)]
pub enum Error {
    NotFound,
    /// Kein Fahrzeugvermerk, der sich bestätigen oder zurücknehmen ließe
    NoFinding,
    Internal(anyhow::Error),
}

impl From<anyhow::Error> for Error {
    fn from(e: anyhow::Error) -> Self {
        Self::Internal(e)
    }
}

impl From<sqlx::Error> for Error {
    fn from(e: sqlx::Error) -> Self {
        Self::Internal(e.into())
    }
}

/// Zeitabschnitte `[von, bis]` der verbliebenen Punkte, je Abschnitt nach den Schnitten.
fn spans(kept: &[Vec<Point>]) -> Vec<(i64, i64)> {
    kept.iter()
        .filter_map(|s| {
            let first = s.iter().find_map(|p| p.t_ms)?;
            let last = s.iter().rev().find_map(|p| p.t_ms)?;
            Some((first.min(last), first.max(last)))
        })
        .collect()
}

/// Rohpunkte innerhalb der Zeitabschnitte, je Abschnitt der Datei und Zeitabschnitt ein eigener Abschnitt.
fn within(sections: Vec<Vec<RawPoint>>, spans: &[(i64, i64)]) -> Vec<Vec<RawPoint>> {
    let mut out = Vec::new();
    for s in sections {
        for &(a, b) in spans {
            let part: Vec<RawPoint> = s.iter().filter(|p| p.point.t_ms.is_some_and(|t| t >= a && t <= b)).cloned().collect();
            if !part.is_empty() {
                out.push(part);
            }
        }
    }
    out
}

/// Prüft die verbliebenen Abschnitte erneut. `None`, wenn keine Originaldatei lesbar ist (Vermerk bleibt).
async fn detect(cfg: &Validated, db: &Db, id: &str, source_sport: Option<String>) -> anyhow::Result<Option<Option<VehicleFinding>>> {
    let mut conn = db.reader.acquire().await?;
    let kept = crate::calculation::sections(&mut conn, id).await?;
    let originals = sqlx::query(
        "SELECT o.relative_path, a.session_index FROM activities a JOIN original_files o ON o.id = a.original_file_id WHERE a.id = ?1 \
         UNION ALL SELECT o.relative_path, p.session_index FROM activity_merge_parts p \
         JOIN original_files o ON o.id = p.original_file_id WHERE p.activity_id = ?1",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await?;
    drop(conn);

    let spans = spans(&kept);
    let mut raw = Vec::new();
    let mut readable = false;
    for r in &originals {
        let index: i64 = r.get("session_index");
        let path = crate::import_job::archive_path(cfg, &r.get::<String, _>("relative_path"))?;
        let Ok(bytes) = tokio::fs::read(&path).await else {
            tracing::debug!(id, path = %path.display(), "Original für die Fahrzeugprüfung nicht lesbar");
            continue;
        };
        let Ok(Ok(parsed)) = tokio::task::spawn_blocking(move || import::parse(&bytes)).await else { continue };
        if let Some(s) = parsed.sessions.into_iter().find(|s| s.session_index as i64 == index) {
            readable = true;
            raw.extend(within(s.sections, &spans));
        }
    }
    if !readable {
        return Ok(None);
    }
    let session = ParsedSession { source_sport, sections: raw, ..Default::default() };
    Ok(Some(process::detect_vehicle(&session, &kept, &cfg.raw)))
}

/// Erneute Prüfung nach einer Änderung am Zuschnitt (RFC-0008 Abschnitt 5.1). Nur `flagged` und `cleared` werden
/// geprüft. Wechselt die Aktivität zwischen ausgewertet und nicht ausgewertet, wird sie neu ausgewertet.
pub async fn recheck(cfg: &Validated, db: &Db, id: &str) -> anyhow::Result<()> {
    let Some(r) = sqlx::query("SELECT vehicle_status, source_sport, sport_class FROM activities WHERE id = ?")
        .bind(id)
        .fetch_optional(&db.reader)
        .await?
    else {
        return Ok(());
    };
    let old: Option<String> = r.get("vehicle_status");
    if !matches!(old.as_deref(), Some("flagged" | "cleared")) {
        return Ok(());
    }
    let class: String = r.get("sport_class");
    let Some(found) = detect(cfg, db, id, r.get("source_sport")).await? else {
        return Ok(());
    };
    let status = if found.is_some() { "flagged" } else { "cleared" };
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    let changed = old.as_deref() != Some(status);
    match &found {
        Some(f) => {
            let message = process::vehicle_message(f, &class, cfg.timezone, cfg.raw.processing.vehicle_detection.window_s);
            sqlx::query("UPDATE activities SET vehicle_status = ?, vehicle_finding = ? WHERE id = ?")
                .bind(status)
                .bind(f.to_json(&message).to_string())
                .bind(id)
                .execute(&mut *tx)
                .await?;
        }
        // Der letzte Fund bleibt zur Anzeige stehen
        None => {
            sqlx::query("UPDATE activities SET vehicle_status = ? WHERE id = ?").bind(status).bind(id).execute(&mut *tx).await?;
        }
    }
    if changed {
        crate::track_edit::reevaluate(&mut tx, id, now).await?;
    }
    tx.commit().await?;
    if changed {
        crate::load::wake();
        tracing::info!(activity = id, status, "Fahrzeugvermerk nach dem Zuschneiden geändert");
    }
    Ok(())
}

/// „Kein Fahrzeug, trotzdem werten“ (`confirmed = true`) oder die Bestätigung zurücknehmen (`false`, prüft erneut).
pub async fn set_confirmed(cfg: &Validated, db: &Db, id: &str, confirmed: bool) -> Result<(), Error> {
    let status: Option<Option<String>> =
        sqlx::query_scalar("SELECT vehicle_status FROM activities WHERE id = ?").bind(id).fetch_optional(&db.reader).await?;
    let status = status.ok_or(Error::NotFound)?;
    let now = chrono::Utc::now().timestamp_millis();
    match (status.as_deref(), confirmed) {
        (Some("confirmed"), true) | (Some("flagged" | "cleared"), false) => Ok(()),
        (Some(old @ ("flagged" | "cleared")), true) => {
            let mut tx = db.writer.begin().await?;
            sqlx::query("UPDATE activities SET vehicle_status = 'confirmed' WHERE id = ?").bind(id).execute(&mut *tx).await?;
            if old == "flagged" {
                crate::track_edit::reevaluate(&mut tx, id, now).await?;
            }
            tx.commit().await?;
            crate::load::wake();
            tracing::info!(activity = id, "Fahrzeugvermerk von Hand bestätigt: kein Fahrzeug");
            Ok(())
        }
        (Some("confirmed"), false) => {
            // Zurück auf den Stand vor der Bestätigung, dann erneut prüfen (zugeschnitten: evtl. `cleared`)
            let mut tx = db.writer.begin().await?;
            sqlx::query("UPDATE activities SET vehicle_status = 'flagged' WHERE id = ?").bind(id).execute(&mut *tx).await?;
            crate::track_edit::reevaluate(&mut tx, id, now).await?;
            tx.commit().await?;
            crate::load::wake();
            recheck(cfg, db, id).await?;
            Ok(())
        }
        _ => Err(Error::NoFinding),
    }
}
