//! Wählbare Bereiche (Issue #135): Gesundheit, Form und Plan einzeln ein-/ausschaltbar, für alle Geräte.
//! Ausschalten blendet nur aus; die Daten bleiben erhalten.

use serde::Deserialize;
use serde_json::{Value, json};
use sqlx::Row;

use crate::db::{Db, bump_revision};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Modules {
    pub health: bool,
    pub form: bool,
    pub plan: bool,
}

impl Modules {
    pub fn to_json(&self) -> Value {
        json!({ "health": self.health, "form": self.form, "plan": self.plan })
    }
}

/// Änderung; fehlende Felder bleiben, wie sie sind.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input {
    pub health: Option<bool>,
    pub form: Option<bool>,
    pub plan: Option<bool>,
}

pub async fn get(db: &Db) -> anyhow::Result<Modules> {
    let row = sqlx::query("SELECT health, form, plan FROM module_settings WHERE id = 1").fetch_one(&db.reader).await?;
    Ok(Modules { health: row.get::<i64, _>("health") == 1, form: row.get::<i64, _>("form") == 1, plan: row.get::<i64, _>("plan") == 1 })
}

pub async fn update(db: &Db, input: &Input) -> anyhow::Result<Modules> {
    let now = chrono::Utc::now().timestamp_millis();
    let mut tx = db.writer.begin().await?;
    sqlx::query(
        "UPDATE module_settings SET health = COALESCE(?, health), form = COALESCE(?, form), plan = COALESCE(?, plan),
         updated_at_ms = ? WHERE id = 1",
    )
    .bind(input.health.map(i64::from))
    .bind(input.form.map(i64::from))
    .bind(input.plan.map(i64::from))
    .bind(now)
    .execute(&mut *tx)
    .await?;
    bump_revision(&mut tx, now).await?;
    tx.commit().await?;
    get(db).await
}
