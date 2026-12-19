//! Garmin-Namen (#152, Uli 19.12.2026): Name und Beschreibung aus Garmin Connect ersetzen nur, was TrackCraft selbst
//! erzeugt hat. Ein Titel wird nur ersetzt, solange er der Ersatztitel ist (RFC-0008 Abschnitt 6), eine Beschreibung
//! nur gesetzt, wenn keine da ist. Ein in TrackCraft vergebener Titel wird nie überschrieben.

use sqlx::{Row, SqliteConnection};

use crate::config::Validated;
use crate::import::process;
use crate::sports::SportMapping;

/// Ist `title` der Ersatztitel zu Sportklasse, Untertyp und Start (auch dem ursprünglichen, falls korrigiert)?
/// Gilt mit der Bezeichnung des Untertyps wie mit der der Sportklasse.
pub fn is_fallback_title(title: &str, class: &str, sub_label: Option<&str>, starts: &[i64], tz: chrono_tz::Tz) -> bool {
    starts
        .iter()
        .any(|&s| title == process::fallback_title(sub_label, class, s, tz) || title == process::fallback_title(None, class, s, tz))
}

/// Übernimmt Name und Beschreibung, soweit erlaubt. `true`, wenn sich etwas geändert hat (Revision ist dann erhöht,
/// die Sicherungsrevision zählt der Aufrufer hoch).
pub async fn apply(
    cfg: &Validated,
    conn: &mut SqliteConnection,
    mapping: &SportMapping,
    activity_id: &str,
    name: Option<&str>,
    description: Option<&str>,
    now: i64,
) -> anyhow::Result<bool> {
    if name.is_none() && description.is_none() {
        return Ok(false);
    }
    let Some(r) = sqlx::query(
        "SELECT title, description, sport_class, sub_sport, start_time_ms, start_time_original_ms FROM activities WHERE id = ?",
    )
    .bind(activity_id)
    .fetch_optional(&mut *conn)
    .await?
    else {
        return Ok(false);
    };
    let title: String = r.get("title");
    let class: String = r.get("sport_class");
    let sub: Option<String> = r.get("sub_sport");
    let starts: Vec<i64> = [Some(r.get::<i64, _>("start_time_ms")), r.get("start_time_original_ms")].into_iter().flatten().collect();
    let label = sub.as_deref().and_then(|k| mapping.label(&class, k));
    let new_title = name.filter(|n| *n != title && is_fallback_title(&title, &class, label, &starts, cfg.timezone));
    let old_description: Option<String> = r.get("description");
    let new_description = description.filter(|_| old_description.as_deref().is_none_or(|d| d.trim().is_empty()));
    if new_title.is_none() && new_description.is_none() {
        return Ok(false);
    }
    sqlx::query(
        "UPDATE activities SET title = coalesce(?, title), description = coalesce(?, description), revision = revision + 1, \
         updated_at_ms = ? WHERE id = ?",
    )
    .bind(new_title)
    .bind(new_description)
    .bind(now)
    .bind(activity_id)
    .execute(&mut *conn)
    .await?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fallback_title_is_recognised() {
        let tz: chrono_tz::Tz = "Europe/Berlin".parse().unwrap();
        // 02.07.2023 10:02 MESZ = 08:02 UTC
        let s = 1_688_284_920_000;
        assert!(is_fallback_title("Rennrad 02.07.2023 10:02", "cycling", Some("Rennrad"), &[s], tz));
        assert!(is_fallback_title("Radfahren 02.07.2023 10:02", "cycling", Some("Rennrad"), &[s], tz));
        // korrigierter Start: der ursprüngliche zählt auch
        assert!(is_fallback_title("Rennrad 02.07.2023 10:02", "cycling", Some("Rennrad"), &[s + 3_600_000, s], tz));
        assert!(!is_fallback_title("Morgenrunde", "cycling", Some("Rennrad"), &[s], tz));
        assert!(!is_fallback_title("Rennrad 02.07.2023 10:03", "cycling", Some("Rennrad"), &[s], tz));
    }
}
