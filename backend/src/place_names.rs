//! Namen von Orten, Pässen und Gipfeln entlang einer Strecke für das Höhenprofil-Fenster (#128, RFC-0020).
//!
//! Quelle sind Vektorkacheln von OpenFreeMap (OpenStreetMap-Daten, Schema OpenMapTiles) in Zoom 14. Geladen werden nur
//! Kacheln, die die Strecke berührt, und die Nachbarn von Start und Ziel, nur auf Anforderung und nur, wenn die Einstellung es erlaubt; Punkte, Zeiten und
//! Messwerte verlassen den Rechner nicht. Aus jeder Kachel bleiben nur die benannten Punkte, als kleine JSON-Datei in
//! `database_dir/place-names`. Wie oft und wo die Strecke vorbeikommt, bestimmt die Oberfläche aus dem Profil.

use std::collections::BTreeSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, OnceLock};
use std::time::Duration;

use anyhow::{Context, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::config::Validated;
use crate::db::Db;
use crate::domain::track::deg_to_e7;
use crate::geo;

const ZOOM: u32 = 14;
/// Höchstens so viele Abrufe zugleich (Nutzungsbedingungen von OpenFreeMap).
const PARALLEL: usize = 4;
/// Deutlich unter der dort genannten Obergrenze von 3000 Kacheln; reicht für über 1000 km.
const MAX_TILES: usize = 1500;
/// Eine Kachel in Zoom 14 hat selten mehr als einige hundert KB.
const MAX_TILE_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Named {
    pub name: String,
    /// `saddle`, `peak`, `volcano`, `viewpoint`, `city`, `town`, `village`, `hamlet` oder `locality` (Ortsteil, Hof)
    pub class: String,
    pub lat: f64,
    pub lon: f64,
    /// Höhe laut Karte, nur bei Pässen und Gipfeln.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ele: Option<f64>,
}

/// So weit darf ein Punkt neben der Strecke liegen; `None`: Art wird nicht gezeigt. Weit gefasst für Start, Ziel und
/// Gipfel, deren Name oft ein Stück abseits steht; was unterwegs zählt, entscheidet die Oberfläche.
fn radius_m(class: &str) -> Option<f64> {
    match class {
        "saddle" => Some(300.0),
        "peak" | "volcano" => Some(1000.0),
        "viewpoint" => Some(200.0),
        "city" => Some(5000.0),
        "town" => Some(3000.0),
        "village" => Some(1750.0),
        "hamlet" => Some(900.0),
        "locality" => Some(400.0),
        _ => None,
    }
}

/// Art im Ergebnis aus `class` und `subclass` der Kachel.
fn kind(class: String, subclass: Option<String>) -> String {
    match class.as_str() {
        "suburb" | "quarter" | "neighbourhood" | "isolated_dwelling" => "locality".into(),
        _ if subclass.as_deref() == Some("viewpoint") => "viewpoint".into(),
        _ => class,
    }
}

type Tile = (u32, u32);

fn tile_of(lat: f64, lon: f64) -> Tile {
    let n = f64::from(1u32 << ZOOM);
    let x = (lon + 180.0) / 360.0 * n;
    let y = (1.0 - lat.to_radians().tan().asinh() / std::f64::consts::PI) / 2.0 * n;
    (x.clamp(0.0, n - 1.0) as u32, y.clamp(0.0, n - 1.0) as u32)
}

fn file(dir: &Path, (x, y): Tile) -> PathBuf {
    dir.join(format!("v2-{ZOOM}-{x}-{y}.json"))
}

/// Stand bis 1.6.0-beta.3, ohne Aussichtspunkte, Ortsteile und Höhen; gilt, bis die Kachel neu geladen ist.
fn old_file(dir: &Path, (x, y): Tile) -> PathBuf {
    dir.join(format!("{ZOOM}-{x}-{y}.json"))
}

/// Berührte Kacheln, an Start und Ziel auch die ringsum: Der Ort steht oft erst in der nächsten.
fn tiles_for(pts: &[(f64, f64)]) -> BTreeSet<Tile> {
    let mut out: BTreeSet<Tile> = pts.iter().map(|&(la, lo)| tile_of(la, lo)).collect();
    let n = 1u32 << ZOOM;
    for &(la, lo) in [pts.first(), pts.last()].into_iter().flatten() {
        let (x, y) = tile_of(la, lo);
        for dx in [n - 1, 0, 1] {
            out.extend((y.saturating_sub(1)..=(y + 1).min(n - 1)).map(|v| ((x + dx) % n, v)));
        }
    }
    out
}

/// Positionen aus einer Track-Antwort (`lat`/`lon` spaltenweise).
fn positions(columns: &Value) -> Vec<(f64, f64)> {
    let col = |k: &str| columns[k].as_array().map(Vec::as_slice).unwrap_or_default();
    col("lat").iter().zip(col("lon")).filter_map(|(a, b)| Some((a.as_f64()?, b.as_f64()?))).collect()
}

/// Genauer braucht es die Suche im Umkreis nicht.
const TRACK_POINTS: usize = 20_000;

/// Namen entlang einer Aktivität; `None`, wenn es sie nicht gibt.
pub async fn for_activity(cfg: &Validated, db: &Db, id: &str) -> anyhow::Result<Option<Value>> {
    let Some(t) = crate::activities::track(db, id, None, Some(TRACK_POINTS), false).await? else { return Ok(None) };
    let pts: Vec<_> = t["data"]["sections"].as_array().into_iter().flatten().flat_map(positions).collect();
    along(cfg, db, pts).await.map(Some)
}

/// Namen entlang eines Segments oder einer Strecke; `None`, wenn es sie nicht gibt.
pub async fn for_segment(cfg: &Validated, db: &Db, id: &str) -> anyhow::Result<Option<Value>> {
    let Some(t) = crate::segments::store::track(db, id, Some(TRACK_POINTS)).await? else { return Ok(None) };
    along(cfg, db, positions(&t["data"])).await.map(Some)
}

/// `status`: `ok`; `disabled`, wenn Kacheln fehlen und nicht geladen werden dürfen; `unavailable`, wenn das Laden scheitert.
/// Schon geladene Kacheln zählen immer.
async fn along(cfg: &Validated, db: &Db, pts: Vec<(f64, f64)>) -> anyhow::Result<Value> {
    let dir = cfg.place_names_dir();
    let tiles = tiles_for(&pts);
    let mut status = "ok";
    if tiles.iter().any(|&t| !file(&dir, t).is_file()) {
        let on: i64 = sqlx::query_scalar("SELECT names_enabled FROM place_settings WHERE id = 1").fetch_one(&db.reader).await?;
        if on == 0 {
            status = "disabled";
        } else if let Err(e) = download(&cfg.raw.places.tiles_url, &dir, &tiles).await {
            tracing::warn!(error = format!("{e:#}"), "Namen für das Höhenprofil nicht ladbar");
            status = "unavailable";
        }
    }
    let places = tokio::task::spawn_blocking(move || near(&dir, &tiles, &pts)).await.context("Namenssuche abgebrochen")?;
    Ok(json!({ "data": { "status": status, "places": places } }))
}

/// Benannte Punkte der vorhandenen Kacheln, die nah genug an der Strecke liegen. Unlesbare Dateien zählen als fehlend.
fn near(dir: &Path, tiles: &BTreeSet<Tile>, pts: &[(f64, f64)]) -> Vec<Named> {
    let mut out: Vec<Named> = Vec::new();
    for &t in tiles {
        let path = [file(dir, t), old_file(dir, t)].into_iter().find(|p| p.is_file());
        let Some((path, bytes)) = path.and_then(|p| std::fs::read(&p).ok().map(|b| (p, b))) else { continue };
        let Ok(names) = serde_json::from_slice::<Vec<Named>>(&bytes) else {
            let _ = std::fs::remove_file(path); // beschädigt: beim nächsten Mal neu laden
            continue;
        };
        for n in names {
            let Some(r) = radius_m(&n.class) else { continue };
            let at = (deg_to_e7(n.lat), deg_to_e7(n.lon));
            // Breitengrad zuerst: billig und schließt fast alles aus
            let reach = r / 111_000.0;
            let hit = pts.iter().any(|&(la, lo)| (la - n.lat).abs() <= reach && geo::distance_m(at, (deg_to_e7(la), deg_to_e7(lo))) <= r);
            // Kacheln überlappen am Rand leicht, derselbe Punkt kommt dann doppelt
            if hit
                && !out
                    .iter()
                    .any(|o| o.name == n.name && o.class == n.class && geo::distance_m(at, (deg_to_e7(o.lat), deg_to_e7(o.lon))) < 50.0)
            {
                out.push(n);
            }
        }
    }
    out
}

static HTTP: OnceLock<reqwest::Client> = OnceLock::new();
/// Nur ein Ladevorgang zugleich: hält die Obergrenze ein und lädt nichts doppelt.
static LOADING: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(Default::default);

/// Höchstens [`PARALLEL`] Abrufe zugleich, auch wenn Namen und Kartenbild gleichzeitig laden.
static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(PARALLEL);

fn http() -> anyhow::Result<reqwest::Client> {
    Ok(match HTTP.get() {
        Some(c) => c.clone(),
        None => {
            let c = crate::garmin::client::https_client(Duration::from_secs(10), Duration::from_secs(20))?;
            HTTP.get_or_init(|| c).clone()
        }
    })
}

/// Lädt die fehlenden Kacheln. Bricht beim ersten Fehler ab; schon Geladenes bleibt.
async fn download(base: &str, dir: &Path, tiles: &BTreeSet<Tile>) -> anyhow::Result<()> {
    let _one = LOADING.lock().await;
    let missing: Vec<Tile> = tiles.iter().copied().filter(|&t| !file(dir, t).is_file()).collect();
    if missing.is_empty() {
        return Ok(());
    }
    ensure!(missing.len() <= MAX_TILES, "{} Kacheln sind zu viele für einen Abruf", missing.len());
    tokio::fs::create_dir_all(dir).await.with_context(|| format!("{} nicht anlegbar", dir.display()))?;
    let template = tile_template(base).await?;
    tracing::info!(kacheln = missing.len(), "Namen für das Höhenprofil werden geladen");
    let mut queue = missing.into_iter();
    let mut running = tokio::task::JoinSet::new();
    loop {
        while running.len() < PARALLEL {
            let Some(t) = queue.next() else { break };
            let url = template.replace("{z}", &ZOOM.to_string()).replace("{x}", &t.0.to_string()).replace("{y}", &t.1.to_string());
            let (path, old) = (file(dir, t), old_file(dir, t));
            running.spawn(async move {
                // Ohne Kachel (Meer) gibt es dort keine Namen
                let names = match fetch(&url).await? {
                    Some(b) => decode(&b, t).with_context(|| format!("Kachel {ZOOM}/{}/{} unlesbar", t.0, t.1))?,
                    None => Vec::new(),
                };
                let part = path.with_extension("part");
                tokio::fs::write(&part, serde_json::to_vec(&names)?).await?;
                tokio::fs::rename(&part, &path).await?;
                let _ = tokio::fs::remove_file(&old).await;
                anyhow::Ok(())
            });
        }
        match running.join_next().await {
            Some(r) => r.context("Abruf abgebrochen")??,
            None => return Ok(()),
        }
    }
}

/// Adresse der Kacheln mit `{z}`, `{x}` und `{y}`. Sie enthält den Stand der Daten und steht darum im TileJSON.
pub(crate) async fn tile_template(base: &str) -> anyhow::Result<String> {
    let meta: Value =
        serde_json::from_slice(&fetch(base).await?.context("Kachelverzeichnis fehlt")?).context("Kachelverzeichnis unlesbar")?;
    let template = meta["tiles"][0].as_str().context("Kachelverzeichnis ohne Adresse")?.to_string();
    ensure!(crate::config::outbound_url_ok(&template), "Kacheladresse ohne https://");
    Ok(template)
}

/// Inhalt einer Adresse, `None` bei 204 oder 404.
pub(crate) async fn fetch(url: &str) -> anyhow::Result<Option<Vec<u8>>> {
    let _slot = SLOTS.acquire().await?;
    let resp = http()?.get(url).send().await.map_err(reqwest::Error::without_url)?;
    if matches!(resp.status().as_u16(), 204 | 404) {
        return Ok(None);
    }
    let resp = resp.error_for_status().map_err(reqwest::Error::without_url)?;
    ensure!(resp.content_length().unwrap_or(0) <= MAX_TILE_BYTES, "Antwort zu groß");
    let bytes = resp.bytes().await.map_err(reqwest::Error::without_url)?;
    if !bytes.starts_with(&[0x1f, 0x8b]) {
        return Ok(Some(bytes.to_vec()));
    }
    let mut out = Vec::new();
    flate2::read::GzDecoder::new(&bytes[..]).take(4 * MAX_TILE_BYTES).read_to_end(&mut out)?;
    Ok(Some(out))
}

// Mapbox Vector Tile (Protobuf), nur was hier nötig ist: benannte Punkte der Ebenen `place`, `mountain_peak` und `poi`.

struct Reader<'a>(&'a [u8]);

enum Field<'a> {
    Number(u64),
    Bytes(&'a [u8]),
}

impl<'a> Reader<'a> {
    fn varint(&mut self) -> anyhow::Result<u64> {
        let mut v = 0u64;
        for shift in (0..64).step_by(7) {
            let (&b, rest) = self.0.split_first().context("Ende mitten in einer Zahl")?;
            self.0 = rest;
            v |= u64::from(b & 0x7f) << shift;
            if b < 0x80 {
                return Ok(v);
            }
        }
        bail!("Zahl zu lang")
    }

    fn take(&mut self, n: u64) -> anyhow::Result<&'a [u8]> {
        let n = usize::try_from(n)?;
        ensure!(n <= self.0.len(), "Feld länger als die Kachel");
        let (a, rest) = self.0.split_at(n);
        self.0 = rest;
        Ok(a)
    }

    /// Nächstes Feld mit Nummer; `None` am Ende.
    fn field(&mut self) -> anyhow::Result<Option<(u64, Field<'a>)>> {
        if self.0.is_empty() {
            return Ok(None);
        }
        let key = self.varint()?;
        let value = match key & 7 {
            0 => Field::Number(self.varint()?),
            1 => Field::Bytes(self.take(8)?),
            2 => {
                let n = self.varint()?;
                Field::Bytes(self.take(n)?)
            }
            5 => Field::Bytes(self.take(4)?),
            w => bail!("unbekannter Feldtyp {w}"),
        };
        Ok(Some((key >> 3, value)))
    }
}

fn numbers(b: &[u8]) -> anyhow::Result<Vec<u64>> {
    let mut r = Reader(b);
    let mut out = Vec::new();
    while !r.0.is_empty() {
        out.push(r.varint()?);
    }
    Ok(out)
}

fn decode(tile: &[u8], at: Tile) -> anyhow::Result<Vec<Named>> {
    let mut out = Vec::new();
    let mut r = Reader(tile);
    while let Some((no, f)) = r.field()? {
        if let (3, Field::Bytes(b)) = (no, f) {
            layer(b, at, &mut out)?;
        }
    }
    Ok(out)
}

fn layer(b: &[u8], (tx, ty): Tile, out: &mut Vec<Named>) -> anyhow::Result<()> {
    let (mut name, mut extent) = (&b""[..], 4096.0);
    let (mut features, mut keys, mut values) = (Vec::new(), Vec::new(), Vec::new());
    let mut r = Reader(b);
    while let Some((no, f)) = r.field()? {
        match (no, f) {
            (1, Field::Bytes(v)) => name = v,
            (2, Field::Bytes(v)) => features.push(v),
            (3, Field::Bytes(v)) => keys.push(v),
            (4, Field::Bytes(v)) => values.push(v),
            (5, Field::Number(v)) if v > 0 => extent = v as f64,
            _ => {}
        }
    }
    if ![&b"place"[..], b"mountain_peak", b"poi"].contains(&name) {
        return Ok(());
    }
    let text = |i: u64| -> Option<String> {
        let mut r = Reader(values.get(usize::try_from(i).ok()?)?);
        while let Ok(Some((no, f))) = r.field() {
            if let (1, Field::Bytes(s)) = (no, f) {
                return String::from_utf8(s.to_vec()).ok();
            }
        }
        None
    };
    // Zahlenwert eines Merkmals (Gleitkomma, ganzzahlig oder im Zickzack-Format)
    let number = |i: u64| -> Option<f64> {
        let mut r = Reader(values.get(usize::try_from(i).ok()?)?);
        match r.field().ok()?? {
            (2, Field::Bytes(v)) => Some(f32::from_le_bytes(v.try_into().ok()?).into()),
            (3, Field::Bytes(v)) => Some(f64::from_le_bytes(v.try_into().ok()?)),
            (4 | 5, Field::Number(v)) => Some(v as i64 as f64),
            (6, Field::Number(v)) => Some(((v >> 1) as i64 ^ -((v & 1) as i64)) as f64),
            _ => None,
        }
        .filter(|v| (-500.0..9000.0).contains(v))
    };
    for f in features {
        let (mut tags, mut geometry) = (Vec::new(), Vec::new());
        let mut r = Reader(f);
        while let Some((no, v)) = r.field()? {
            match (no, v) {
                (2, Field::Bytes(v)) => tags = numbers(v)?,
                (4, Field::Bytes(v)) => geometry = numbers(v)?,
                _ => {}
            }
        }
        let value = |key: &[u8]| {
            tags.as_chunks::<2>()
                .0
                .iter()
                .find(|t| usize::try_from(t[0]).ok().and_then(|k| keys.get(k)).is_some_and(|k| *k == key))
                .map(|t| t[1])
        };
        let tag = |key: &[u8]| value(key).and_then(text);
        // Erster Punkt: Befehl MoveTo, dann x und y im Zickzack-Format
        let [cmd, x, y, ..] = geometry[..] else { continue };
        let (Some(name), Some(class)) = (tag(b"name"), tag(b"class")) else { continue };
        let class = kind(class, tag(b"subclass"));
        if cmd & 7 != 1 || name.trim().is_empty() || radius_m(&class).is_none() {
            continue;
        }
        let zigzag = |v: u64| ((v >> 1) as i64 ^ -((v & 1) as i64)) as f64;
        let n = f64::from(1u32 << ZOOM);
        let (u, v) = ((f64::from(tx) + zigzag(x) / extent) / n, (f64::from(ty) + zigzag(y) / extent) / n);
        let round = |d: f64| (d * 1e6).round() / 1e6;
        out.push(Named {
            name: name.trim().to_string(),
            class,
            lat: round((std::f64::consts::PI * (1.0 - 2.0 * v)).sinh().atan().to_degrees()),
            lon: round(u * 360.0 - 180.0),
            ele: value(b"ele").and_then(number),
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiles_follow_the_web_mercator_grid() {
        assert_eq!(tile_of(47.0, 11.0), (8692, 5762));
        assert_eq!(tile_of(0.0, -180.0), (0, 8192));
        assert_eq!(tile_of(89.9, 180.0), (16383, 0));
    }

    #[test]
    fn start_and_finish_bring_their_neighbours() {
        let t = tiles_for(&[(47.0, 11.0), (47.0, 11.05), (47.0, 11.1)]);
        assert!(t.contains(&(8691, 5761)) && t.contains(&tile_of(47.0, 11.05)));
        assert_eq!(t.len(), 19);
        // am Rand der Karte geht es auf der anderen Seite weiter
        assert!(tiles_for(&[(0.0, -180.0)]).contains(&(16383, 8192)));
        assert!(tiles_for(&[]).is_empty());
    }

    #[test]
    fn broken_tiles_are_errors_not_panics() {
        for b in [&b"\x1a\xff"[..], b"\x1a\x05ab", b"\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff", b"\x1b"] {
            assert!(decode(b, (0, 0)).is_err());
        }
        assert_eq!(decode(b"", (0, 0)).unwrap(), vec![]);
    }
}
