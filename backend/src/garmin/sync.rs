//! Ein Abruflauf: Liste seitenweise lesen, unbekannte Aktivitäten laden, entpacken und ohne Rückfrage
//! durch die Importstrecke schicken. Gleiche Datei oder Duplikatkandidat → nur verknüpfen (Uli 14.11.2026);
//! gesperrte Sessions bleiben mit Grund stehen. Der Garmin-Typ ersetzt den `source_sport` der Datei, Name und
//! Beschreibung aus Garmin Connect ersetzen den Ersatztitel bzw. eine fehlende Beschreibung (#152).

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use chrono::{NaiveDate, TimeZone};
use serde_json::{Value, json};

use super::client::{self, Client, ClientError, FileKind};
use super::names;
use super::store::{self, Outcome, Todo};
use super::{Progress, Runner};
use crate::config::Validated;
use crate::db::{Db, new_id};
use crate::import_job::{self, ConfirmError, CreateError, DecisionAction, ImportDecision, SessionDecision};
use crate::secrets::Secrets;

/// Seitengröße der Liste.
const PAGE: usize = 100;
/// So viele Downloads hintereinander dürfen am Netz scheitern, dann bricht der Lauf ab.
const MAX_NETWORK_FAILURES: u32 = 3;

/// Abbruch eines ganzen Laufs.
#[derive(Debug)]
pub enum RunError {
    NotConfigured,
    Client(ClientError),
    Internal(anyhow::Error),
}

impl<E: Into<anyhow::Error>> From<E> for RunError {
    fn from(e: E) -> Self {
        Self::Internal(e.into())
    }
}

impl RunError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotConfigured => "garmin_not_configured",
            Self::Client(c) => c.code(),
            Self::Internal(_) => "internal_error",
        }
    }

    pub fn message(&self) -> String {
        match self {
            Self::NotConfigured => "Kein Garmin-Schlüssel eingetragen.".into(),
            Self::Client(c) => c.message(),
            Self::Internal(_) => "Interner Fehler beim Abruf; Einzelheiten im Log.".into(),
        }
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Beginn des Anfangsdatums in der Konfigurationszone.
pub fn start_limit_ms(date: Option<&str>, tz: chrono_tz::Tz) -> Option<i64> {
    let d = NaiveDate::parse_from_str(date?, "%Y-%m-%d").ok()?;
    let local = d.and_hms_opt(0, 0, 0)?;
    tz.from_local_datetime(&local).earliest().map(|t| t.timestamp_millis())
}

/// Führt einen Lauf aus und hält Fortschritt und Status fest.
pub async fn run(cfg: &Arc<Validated>, db: &Db, runner: &Runner, secrets: &Secrets) -> Result<Progress, RunError> {
    let settings = store::load(db, secrets).await?;
    let Some(key) = settings.api_key.clone() else {
        return Err(RunError::NotConfigured);
    };
    store::run_started(db, now_ms()).await?;
    runner.set_progress(Progress { phase: "token", ..Default::default() });
    let mut backfill_done = false;
    let result = run_inner(cfg, db, runner, &key, &settings, &mut backfill_done).await;
    let progress = runner.progress();
    match &result {
        Ok(()) => {
            store::run_finished(db, now_ms(), None, backfill_done).await?;
            tracing::info!(
                imported = progress.imported,
                linked = progress.linked,
                locked = progress.locked,
                rejected = progress.rejected,
                failed = progress.failed,
                "Garmin-Abruf beendet"
            );
        }
        Err(e) => {
            if let RunError::Internal(err) = e {
                tracing::error!(error = format!("{err:#}"), "Garmin-Abruf abgebrochen");
            } else {
                tracing::warn!(code = e.code(), "Garmin-Abruf abgebrochen: {}", e.message());
            }
            store::run_finished(db, now_ms(), Some((e.code(), &e.message())), backfill_done).await?;
        }
    }
    result.map(|()| progress)
}

async fn run_inner(
    cfg: &Arc<Validated>,
    db: &Db,
    runner: &Runner,
    key: &str,
    settings: &store::Settings,
    backfill_done: &mut bool,
) -> Result<(), RunError> {
    let client = Client::new(&cfg.raw.garmin.api_base_url)?;
    let token = client.token(key).await.map_err(RunError::Client)?;
    let limit = start_limit_ms(settings.start_date.as_deref(), cfg.timezone);
    let settled = store::settled_ids(db).await?;

    // Erst die Liste lesen, dann laden: so steht die Gesamtzahl für den Fortschritt fest. Ganz gelesen wird sie bis
    // zum Ende des Gesamtimports und einmal für die Nachbenennung des Altbestands (#152).
    runner.update(|p| p.phase = "list");
    let full = !settings.backfill_done || !settings.names_done;
    let (mut todo, listed, list_complete) = collect(&client, &token, &settled, limit, full).await?;
    // Früher gescheiterte Abrufe, die die Liste diesmal nicht erreicht hat.
    let mut queued: HashSet<i64> = todo.iter().map(|t| t.garmin_id).collect();
    for t in store::retryable(db).await? {
        if !settled.contains(&t.garmin_id) && limit.is_none_or(|l| t.begin_ms >= l) && queued.insert(t.garmin_id) {
            todo.push(t);
        }
    }
    runner.update(|p| p.total = todo.len() as u64);

    let mut ctx = Ctx { cfg, db, runner, client: &client, token: &token, network_failures: 0 };
    for t in &todo {
        ctx.process(t).await?;
    }
    // Erst wenn alles aus der vollständig gelesenen Liste bearbeitet ist, gilt der Gesamtimport als fertig.
    *backfill_done = list_complete;
    if !settings.names_done && list_complete {
        rename_existing(cfg, db, &listed).await?;
        store::names_finished(db).await?;
    }

    // Gesundheit (#9): eigener Schritt; ein Fehler wird dort vermerkt und bricht den Lauf nicht ab.
    if settings.health_enabled && crate::modules::get(db).await?.health {
        runner.update(|p| p.phase = "health");
        health_step(cfg, db, runner, &client, &token, settings.health_backfill_done).await?;
    }
    Ok(())
}

/// Tage, die nach dem ersten vollständigen Abruf erneut gelesen werden (spät synchronisierte oder geänderte Messungen).
const HEALTH_RECENT_DAYS: i64 = 30;

async fn health_step(
    cfg: &Arc<Validated>,
    db: &Db,
    runner: &Runner,
    client: &Client,
    token: &str,
    backfill_done: bool,
) -> Result<(), RunError> {
    let today = chrono::Utc::now().with_timezone(&cfg.timezone).date_naive();
    let from = if backfill_done {
        today - chrono::Duration::days(HEALTH_RECENT_DAYS)
    } else {
        NaiveDate::from_ymd_opt(2000, 1, 1).expect("Datum")
    };
    // Ein Tag Zugabe gegen Zeitzonenränder
    match client.weight_range(token, from, today + chrono::Duration::days(1)).await {
        Ok(range) => {
            let samples = health_samples(&range, cfg.timezone);
            let applied = crate::health::apply_garmin(db, &samples, now_ms()).await?;
            runner.update(|p| {
                p.health_new = applied.new;
                p.health_updated = applied.updated;
            });
            store::health_finished(db, now_ms(), None).await?;
            tracing::info!(read = samples.len(), new = applied.new, updated = applied.updated, "Garmin-Gesundheitswerte übernommen");
        }
        Err(e) => {
            tracing::warn!(code = e.code(), "Garmin-Gesundheitswerte nicht abrufbar: {}", e.message());
            store::health_finished(db, now_ms(), Some((e.code(), &e.message()))).await?;
        }
    }
    Ok(())
}

/// Messungen aus der Garmin-Antwort. Ohne Gewicht oder ohne `date` übergangen; vor 2019 fehlt `timestampGMT`, dann
/// gilt `date` als Ortszeit der Konfigurationszone.
pub fn health_samples(range: &client::WeightRange, tz: chrono_tz::Tz) -> Vec<crate::health::GarminSample> {
    let mut out = vec![];
    for m in range.days.iter().flat_map(|d| &d.metrics) {
        let (Some(weight), Some(date)) = (m.weight, m.date) else {
            continue;
        };
        let at = m.timestamp_gmt.or_else(|| {
            let naive = chrono::DateTime::from_timestamp_millis(date)?.naive_utc();
            tz.from_local_datetime(&naive).earliest().map(|t| t.timestamp_millis())
        });
        let Some(at) = at else {
            continue;
        };
        out.push(crate::health::GarminSample {
            key: format!("{}:{date}", m.sample_pk.unwrap_or(0)),
            measured_at_ms: at,
            weight_g: weight.round() as i64,
            body_fat_pct: m.body_fat.map(|v| (v * 10.0).round() / 10.0),
            body_water_pct: m.body_water.map(|v| (v * 10.0).round() / 10.0),
            muscle_mass_g: m.muscle_mass.map(|v| v.round() as i64),
            bone_mass_g: m.bone_mass.map(|v| v.round() as i64),
            bmi: m.bmi.map(|v| (v * 10.0).round() / 10.0),
            source_type: m.source_type.clone().filter(|s| !s.is_empty()),
        });
    }
    out
}

/// Altbestand einmal nachbenennen (#152): Aktivitäten zu gelesenen Einträgen bekommen Name und Beschreibung aus
/// Garmin Connect, soweit [`names::apply`] es erlaubt.
async fn rename_existing(cfg: &Arc<Validated>, db: &Db, listed: &[Todo]) -> Result<(), RunError> {
    let linked = store::with_activity(db).await?;
    let mapping = crate::sports::load(db).await?;
    let now = now_ms();
    let mut tx = db.writer.begin().await?;
    let mut renamed = 0;
    for t in listed {
        if let Some(id) = linked.get(&t.garmin_id)
            && names::apply(cfg, &mut tx, &mapping, id, t.name.as_deref(), t.description.as_deref(), now).await?
        {
            renamed += 1;
        }
    }
    if renamed > 0 {
        crate::db::bump_revision(&mut tx, now).await?;
    }
    tx.commit().await?;
    tracing::info!(renamed, "Garmin-Namen für vorhandene Aktivitäten übernommen");
    Ok(())
}

/// Noch zu bearbeitende Einträge der Liste (neueste zuerst), alle gelesenen Einträge und ob die Liste bis zum Ende
/// bzw. bis zum Anfangsdatum gelesen wurde. Ohne `full` genügt es, bis zur ersten Seite ohne Neues zu lesen.
async fn collect(
    client: &Client,
    token: &str,
    settled: &HashSet<i64>,
    limit: Option<i64>,
    full: bool,
) -> Result<(Vec<Todo>, Vec<Todo>, bool), RunError> {
    let mut todo = vec![];
    let mut listed = vec![];
    let mut seen = HashSet::new();
    let mut start = 0;
    loop {
        let page = client.list(token, start, PAGE).await.map_err(RunError::Client)?;
        if page.is_empty() {
            return Ok((todo, listed, true));
        }
        let mut anything_new = false;
        let mut reached_limit = false;
        for e in &page {
            if limit.is_some_and(|l| e.begin_ms < l) {
                reached_limit = true;
                continue;
            }
            if !seen.insert(e.activity_id) {
                continue;
            }
            let t = Todo {
                garmin_id: e.activity_id,
                begin_ms: e.begin_ms,
                type_key: e.type_key().map(str::to_string),
                name: e.name(),
                description: e.description(),
            };
            if !settled.contains(&e.activity_id) {
                anything_new = true;
                todo.push(t.clone());
            }
            listed.push(t);
        }
        if reached_limit {
            return Ok((todo, listed, true));
        }
        if !full && !anything_new {
            return Ok((todo, listed, false));
        }
        start += page.len();
    }
}

struct Ctx<'a> {
    cfg: &'a Arc<Validated>,
    db: &'a Db,
    runner: &'a Runner,
    client: &'a Client,
    token: &'a str,
    network_failures: u32,
}

impl Ctx<'_> {
    /// Holt und importiert eine Aktivität. Fehler des Schlüssels oder der Rate brechen den Lauf ab, andere
    /// werden an der Aktivität vermerkt.
    async fn process(&mut self, t: &Todo) -> Result<(), RunError> {
        let garmin_id = t.garmin_id;
        let delay = self.cfg.raw.garmin.request_delay_ms;
        if delay > 0 {
            tokio::time::sleep(Duration::from_millis(delay)).await;
        }
        self.runner.update(|p| p.phase = "download");
        let max = self.cfg.raw.import.max_file_size_mb * 1024 * 1024;
        let outcome = match self.client.download(self.token, garmin_id, max).await {
            Err(e @ (ClientError::KeyInvalid | ClientError::RateLimited)) => return Err(RunError::Client(e)),
            Err(e @ ClientError::Network(_)) => {
                self.network_failures += 1;
                if self.network_failures >= MAX_NETWORK_FAILURES {
                    return Err(RunError::Client(e));
                }
                failed(&e)
            }
            Err(e @ ClientError::NotFound) => rejected(e.code(), e.message()),
            Err(e) => failed(&e),
            Ok(bytes) => {
                self.network_failures = 0;
                match client::extract_activity(&bytes, max) {
                    Err(msg) => rejected("invalid_archive", msg),
                    Ok((data, kind)) => {
                        self.runner.update(|p| p.phase = "import");
                        // FIT mit Fahrzeugabschnitt: erst den GPX-Export versuchen, sonst markiert übernehmen (#144, #153)
                        let fit = kind == FileKind::Fit;
                        let first = import(self.cfg, self.db, t, data.clone(), kind, fit).await?;
                        if fit && first.status == "locked" && first.reason_code.as_deref() == Some(DEFERRED_VEHICLE) {
                            match self.trimmed_fallback(t, max).await? {
                                Some(o) => o,
                                None => import(self.cfg, self.db, t, data, kind, false).await?,
                            }
                        } else {
                            first
                        }
                    }
                }
            }
        };
        store::record(self.db, t, &outcome, now_ms()).await?;
        // Schon vorhanden: Name und Beschreibung nur statt Ersatztitel bzw. leerer Beschreibung (#152)
        if outcome.status == "linked"
            && let Some(id) = &outcome.activity_id
        {
            let mapping = crate::sports::load(self.db).await?;
            let now = now_ms();
            let mut tx = self.db.writer.begin().await?;
            if names::apply(self.cfg, &mut tx, &mapping, id, t.name.as_deref(), t.description.as_deref(), now).await? {
                crate::db::bump_revision(&mut tx, now).await?;
            }
            tx.commit().await?;
        }
        self.runner.update(|p| {
            p.processed += 1;
            match outcome.status {
                "imported" => p.imported += 1,
                "linked" => p.linked += 1,
                "locked" => p.locked += 1,
                "rejected" => p.rejected += 1,
                _ => p.failed += 1,
            }
        });
        Ok(())
    }
}

impl Ctx<'_> {
    /// Fahrzeug in der Original-FIT (#144): Garmin kürzt nur seine Darstellung, die Originaldatei behält die
    /// Autofahrt. Der GPX-Export entsteht aus dem gekürzten Stand; ist er sauber, wird er übernommen. `None`, wenn der
    /// Export fehlt, unbrauchbar ist oder auch einen Fahrzeugabschnitt hat: dann wird die FIT markiert übernommen (#153).
    async fn trimmed_fallback(&mut self, t: &Todo, max: u64) -> Result<Option<Outcome>, RunError> {
        let garmin_id = t.garmin_id;
        let delay = self.cfg.raw.garmin.request_delay_ms;
        if delay > 0 {
            tokio::time::sleep(Duration::from_millis(delay)).await;
        }
        let gpx = match self.client.export_gpx(self.token, garmin_id, max).await {
            Ok(b) => b,
            Err(e) => {
                tracing::info!(garmin_id, error = %e.message(), "GPX-Export von Garmin nicht abrufbar, FIT wird markiert übernommen");
                return Ok(None);
            }
        };
        let Ok((data, FileKind::Gpx)) = client::extract_activity(&gpx, max) else {
            tracing::info!(garmin_id, "GPX-Export von Garmin unbrauchbar, FIT wird markiert übernommen");
            return Ok(None);
        };
        let o = import(self.cfg, self.db, t, data, FileKind::Gpx, true).await?;
        Ok(match o.status {
            "imported" => Some(Outcome { reason_code: Some("gpx_export".into()), reason: Some(GPX_EXPORT_NOTE.into()), ..o }),
            "linked" => Some(o),
            _ => None,
        })
    }
}

/// Vermerk an einer aus dem GPX-Export übernommenen Aktivität
pub const GPX_EXPORT_NOTE: &str = "Aus dem GPX-Export von Garmin übernommen: Die Originaldatei enthält noch eine Fahrzeugstrecke, die in Garmin Connect gekürzt wurde. GPX hat keine Runden und Geräteangaben.";

fn failed(e: &ClientError) -> Outcome {
    Outcome { status: "failed", activity_id: None, reason_code: Some(e.code().into()), reason: Some(e.message()) }
}

fn rejected(code: &str, reason: String) -> Outcome {
    Outcome { status: "rejected", activity_id: None, reason_code: Some(code.into()), reason: Some(reason) }
}

/// `reason_code` einer zurückgestellten Session mit Fahrzeugabschnitt (`defer_vehicle`); wird nie gespeichert,
/// weil danach der GPX-Export oder der markierte Import folgt.
const DEFERRED_VEHICLE: &str = "vehicle_deferred";

/// Importiert eine geladene FIT- oder GPX-Datei ohne Rückfrage über die normale Importstrecke. Mit `defer_vehicle`
/// wird eine Session mit Fahrzeugabschnitt nicht gespeichert (`locked` mit [`DEFERRED_VEHICLE`]), sonst markiert (#153).
/// Typ, Name und Beschreibung aus der Garmin-Liste gehen wie beim Strava-Export neben der Datei mit (#152).
pub async fn import(cfg: &Arc<Validated>, db: &Db, t: &Todo, fit: Vec<u8>, kind: FileKind, defer_vehicle: bool) -> anyhow::Result<Outcome> {
    let garmin_id = t.garmin_id;
    let id = new_id();
    let dir = import_job::staging_dir(cfg, &id);
    tokio::fs::create_dir_all(&dir).await?;
    let sha = import_job::sha256_hex(&fit);
    let size = fit.len() as i64;
    if let Err(e) = tokio::fs::write(import_job::upload_path(cfg, &id), &fit).await {
        import_job::remove_staging(cfg, &id);
        return Err(e.into());
    }
    let filename = format!("garmin-{garmin_id}.{}", kind.extension());
    let overrides = import_job::Overrides { source_sport: t.type_key.clone(), title: t.name.clone(), description: t.description.clone() };
    let view = match import_job::create_with(cfg, db, &id, &filename, size, &sha, &overrides).await {
        Ok(v) => v,
        Err(CreateError::Rejected(e)) => return Ok(rejected(e.code(), e.to_string())),
        Err(CreateError::Internal(e)) => return Err(e),
    };
    // Eine Wiederholung, falls sich zwischen Anlegen und Bestätigen etwas ändert (etwa ein paralleler Import).
    let mut view = view;
    for attempt in 0..2 {
        let plan = plan(&view, defer_vehicle)?;
        match import_job::confirm(cfg, db, &id, &plan.decision).await {
            Ok(done) => return Ok(plan.outcome(&done.job)),
            Err(ConfirmError::StateChanged) if attempt == 0 => {
                view = import_job::view(cfg, db, &id).await?.ok_or_else(|| anyhow::anyhow!("Vorgang {id} fehlt"))?;
            }
            Err(e) => {
                let _ = import_job::cancel(cfg, db, &id).await;
                return Err(anyhow::anyhow!("Bestätigen fehlgeschlagen: {e:?}"));
            }
        }
    }
    unreachable!("die Schleife endet mit return")
}

struct Plan {
    decision: ImportDecision,
    linked: Option<String>,
    locked: Option<(String, String)>,
    /// Meldung, wenn eine übernommene Session einen Fahrzeugabschnitt hat (#153)
    flagged: Option<String>,
}

impl Plan {
    fn outcome(&self, job: &Value) -> Outcome {
        let imported = job["imported_activity_ids"].as_array().and_then(|a| a.first()).and_then(Value::as_str).map(str::to_string);
        if job["status"] != "done" {
            let e = &job["error"];
            return Outcome {
                status: "failed",
                activity_id: None,
                reason_code: e["code"].as_str().map(str::to_string),
                reason: e["message"].as_str().map(str::to_string),
            };
        }
        if let Some(id) = imported {
            let (reason_code, reason) = match &self.flagged {
                Some(r) => (Some("vehicle_flagged".to_string()), Some(r.clone())),
                None => (None, None),
            };
            return Outcome { status: "imported", activity_id: Some(id), reason_code, reason };
        }
        if let Some(id) = &self.linked {
            return Outcome { status: "linked", activity_id: Some(id.clone()), reason_code: None, reason: None };
        }
        let (code, reason) = self.locked.clone().unwrap_or_else(|| ("no_session".into(), "Keine Session übernommen.".into()));
        Outcome { status: "locked", activity_id: None, reason_code: Some(code), reason: Some(reason) }
    }
}

/// Entscheidung je Session aus der Ansicht des Vorgangs.
fn plan(view: &Value, defer_vehicle: bool) -> anyhow::Result<Plan> {
    let token = view["state_token"].as_str().ok_or_else(|| anyhow::anyhow!("Vorgang ohne state_token"))?.to_string();
    let mut sessions = vec![];
    let (mut linked, mut locked, mut flagged) = (None, None, None);
    for s in view["sessions"].as_array().into_iter().flatten() {
        let index = s["session_index"].as_i64().ok_or_else(|| anyhow::anyhow!("Session ohne Index"))?;
        let candidate = s["duplicate_candidates"].as_array().and_then(|c| c.first()).and_then(|c| c["activity_id"].as_str());
        let action = match s["state"].as_str() {
            Some("selectable") if s["time_input_required"] == json!(true) => {
                locked.get_or_insert(("no_start_time".to_string(), "Die Datei enthält keine Startzeit.".to_string()));
                DecisionAction::Skip
            }
            Some("selectable") if candidate.is_some() => {
                linked.get_or_insert(candidate.unwrap_or_default().to_string());
                DecisionAction::Skip
            }
            Some("selectable") if defer_vehicle && s["vehicle_reason"].is_string() => {
                locked.get_or_insert((DEFERRED_VEHICLE.to_string(), s["vehicle_reason"].as_str().unwrap_or_default().to_string()));
                DecisionAction::Skip
            }
            Some("selectable") => {
                if let Some(r) = s["vehicle_reason"].as_str() {
                    flagged.get_or_insert(r.to_string());
                }
                DecisionAction::Import
            }
            Some("locked_existing") => {
                if let Some(id) = s["existing_activity_id"].as_str() {
                    linked.get_or_insert(id.to_string());
                }
                DecisionAction::Skip
            }
            other => {
                let code = other.unwrap_or("locked").to_string();
                let reason = s["lock_reason"].as_str().unwrap_or("Session gesperrt.").to_string();
                locked.get_or_insert((code, reason));
                DecisionAction::Skip
            }
        };
        sessions.push(SessionDecision {
            session_index: index,
            action,
            replace_activity_id: None,
            title: None,
            carry_over: None,
            start_time: None,
            total_time_ms: None,
        });
    }
    Ok(Plan { decision: ImportDecision { state_token: token, sessions }, linked, locked, flagged })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn start_limit_is_local_midnight() {
        let tz: chrono_tz::Tz = "Europe/Berlin".parse().unwrap();
        // 01.01.2020 00:00 MEZ = 31.12.2019 23:00 UTC
        assert_eq!(start_limit_ms(Some("2020-01-01"), tz), Some(1_577_833_200_000));
        assert_eq!(start_limit_ms(None, tz), None);
        assert_eq!(start_limit_ms(Some("kein Datum"), tz), None);
    }

    #[test]
    fn plan_imports_links_and_locks() {
        let view = json!({
            "state_token": "st_x",
            "sessions": [
                { "session_index": 0, "state": "selectable", "time_input_required": false, "duplicate_candidates": [] },
                { "session_index": 1, "state": "selectable", "time_input_required": false,
                  "duplicate_candidates": [{ "activity_id": "a1" }] },
                { "session_index": 2, "state": "locked_limit", "lock_reason": "Zu viele Punkte", "duplicate_candidates": [] },
                { "session_index": 3, "state": "locked_existing", "existing_activity_id": "a2", "duplicate_candidates": [] },
            ],
        });
        let p = plan(&view, true).unwrap();
        let actions: Vec<_> = p.decision.sessions.iter().map(|s| s.action).collect();
        assert_eq!(actions, [DecisionAction::Import, DecisionAction::Skip, DecisionAction::Skip, DecisionAction::Skip]);
        assert_eq!(p.linked.as_deref(), Some("a1"));
        assert_eq!(p.locked, Some(("locked_limit".into(), "Zu viele Punkte".into())));
        let o = p.outcome(&json!({ "status": "done", "imported_activity_ids": ["n1"] }));
        assert_eq!((o.status, o.activity_id.as_deref()), ("imported", Some("n1")));
        let o = p.outcome(&json!({ "status": "done", "imported_activity_ids": [] }));
        assert_eq!((o.status, o.activity_id.as_deref()), ("linked", Some("a1")));
    }

    #[test]
    fn plan_defers_or_flags_vehicle() {
        let view = json!({
            "state_token": "st_x",
            "sessions": [{ "session_index": 0, "state": "selectable", "time_input_required": false,
                           "vehicle_reason": "Auto", "duplicate_candidates": [] }],
        });
        // erst zurückstellen (GPX-Export versuchen)
        let p = plan(&view, true).unwrap();
        assert_eq!(p.decision.sessions[0].action, DecisionAction::Skip);
        assert_eq!(p.locked, Some((DEFERRED_VEHICLE.into(), "Auto".into())));
        // dann markiert übernehmen (#153)
        let p = plan(&view, false).unwrap();
        assert_eq!(p.decision.sessions[0].action, DecisionAction::Import);
        let o = p.outcome(&json!({ "status": "done", "imported_activity_ids": ["n1"] }));
        assert_eq!((o.status, o.reason_code.as_deref(), o.reason.as_deref()), ("imported", Some("vehicle_flagged"), Some("Auto")));
    }
}
