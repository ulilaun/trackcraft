//! Gelände und Kartenbild für die Karte im Höhenprofil-Fenster (#128, RFC-0020 „Karte und Relief“).
//!
//! Höhen kommen aus den Kacheln des Höhenmodells, die auch „Höhe korrigieren“ nutzt ([`crate::dem`]), das Kartenbild aus
//! den Vektorkacheln von OpenFreeMap. Beides geht über diesen Server, damit die Oberfläche nur mit ihm spricht, jede
//! Kachel nur einmal geladen wird und die Einstellungen zum Laden auch hier gelten.

use std::path::Path;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use anyhow::Context;
use serde_json::{Value, json};

use crate::config::Validated;
use crate::db::Db;
use crate::{dem, place_names};

/// Mehr Kacheln des Höhenmodells (je gut 40 MB) lädt ein Ausschnitt nicht.
const MAX_MODEL_TILES: usize = 6;
/// Höchster Zoom der Vektorkacheln.
pub const MAX_ZOOM: u32 = 14;

/// Nur ein Ladevorgang zugleich, sonst lüden zwei Fenster dieselbe große Kachel doppelt.
static LOADING: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(Default::default);

/// Höhen im Ausschnitt als Raster, zeilenweise von Nordwest. `status`: `ok`; `disabled`, wenn Kacheln fehlen und nicht
/// geladen werden dürfen (oder `download` das ausschließt); `unavailable`, wenn das Laden scheitert; `too_large`, wenn
/// der Ausschnitt zu viele Kacheln berührt. Höhen gibt es nur bei `ok`; wo das Modell nichts kennt (Meer), gilt 0.
pub async fn relief(cfg: &Validated, db: &Db, area: dem::Area, download: bool) -> anyhow::Result<Value> {
    let dir = cfg.dem_dir();
    let keys = area.tiles();
    let answer = |status: &str, heights: Option<Vec<i32>>| json!({ "data": { "status": status, "heights": heights } });
    if keys.len() > MAX_MODEL_TILES {
        return Ok(answer("too_large", None));
    }
    if !dem::absent(&dir, &keys).is_empty() {
        let on: i64 = sqlx::query_scalar("SELECT download_enabled FROM elevation_settings WHERE id = 1").fetch_one(&db.reader).await?;
        if on == 0 || !download {
            return Ok(answer("disabled", None));
        }
        let _one = LOADING.lock().await;
        if let Err(e) = dem::download(&cfg.raw.elevation_model.url, &dir, &dem::absent(&dir, &keys)).await {
            tracing::warn!(error = format!("{e:#}"), "Gelände für die Karte nicht ladbar");
            return Ok(answer("unavailable", None));
        }
    }
    let heights = tokio::task::spawn_blocking(move || dem::grid(&dir, &area)).await.context("Höhenmodell-Abfrage abgebrochen")??;
    Ok(answer("ok", Some(heights)))
}

pub enum MapTile {
    /// Vector Tile, ausgepackt; leer, wo es keine Kachel gibt.
    Found(Vec<u8>),
    /// Liegt nicht im Datenordner und darf nicht geladen werden.
    Disabled,
    Unavailable,
}

/// Eine Vektorkachel aus dem Datenordner, sonst von `[places] tiles_url`.
pub async fn map_tile(cfg: &Validated, db: &Db, z: u32, x: u32, y: u32) -> anyhow::Result<MapTile> {
    let dir = cfg.map_tiles_dir();
    let path = dir.join(format!("{z}-{x}-{y}.pbf"));
    if let Ok(b) = tokio::fs::read(&path).await {
        return Ok(MapTile::Found(b));
    }
    let on: i64 = sqlx::query_scalar("SELECT names_enabled FROM place_settings WHERE id = 1").fetch_one(&db.reader).await?;
    if on == 0 {
        return Ok(MapTile::Disabled);
    }
    match load(&cfg.raw.places.tiles_url, &path, z, x, y).await {
        Ok(b) => Ok(MapTile::Found(b)),
        Err(e) => {
            tracing::warn!(error = format!("{e:#}"), "Kartenkachel {z}/{x}/{y} nicht ladbar");
            // Die Adresse enthält den Stand der Daten und kann veraltet sein
            *TEMPLATE.lock().expect("nicht vergiftet") = None;
            Ok(MapTile::Unavailable)
        }
    }
}

/// Adresse der Kacheln je Verzeichnis; nicht für jede Kachel neu erfragt.
static TEMPLATE: Mutex<Option<(String, String, Instant)>> = Mutex::new(None);
const TEMPLATE_KEPT: Duration = Duration::from_secs(3600);

async fn template(base: &str) -> anyhow::Result<String> {
    if let Some((b, t, at)) = &*TEMPLATE.lock().expect("nicht vergiftet")
        && b == base
        && at.elapsed() < TEMPLATE_KEPT
    {
        return Ok(t.clone());
    }
    let t = place_names::tile_template(base).await?;
    *TEMPLATE.lock().expect("nicht vergiftet") = Some((base.to_string(), t.clone(), Instant::now()));
    Ok(t)
}

async fn load(base: &str, path: &Path, z: u32, x: u32, y: u32) -> anyhow::Result<Vec<u8>> {
    let url = template(base).await?.replace("{z}", &z.to_string()).replace("{x}", &x.to_string()).replace("{y}", &y.to_string());
    let bytes = place_names::fetch(&url).await?.unwrap_or_default();
    let dir = path.parent().context("Ordner fehlt")?;
    tokio::fs::create_dir_all(dir).await.with_context(|| format!("{} nicht anlegbar", dir.display()))?;
    // Eigener Name je Abruf: zwei Fenster dürfen dieselbe Kachel zugleich laden
    let part = path.with_extension(format!("{}.part", uuid::Uuid::now_v7()));
    tokio::fs::write(&part, &bytes).await?;
    tokio::fs::rename(&part, path).await?;
    Ok(bytes)
}
