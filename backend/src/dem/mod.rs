//! Höhenmodell Copernicus GLO-30 für „Höhe korrigieren“ (#105, Uli 02.12.2026).
//!
//! Kacheln zu 1°×1° liegen in `database_dir/dem` als `<Name>.tif`; fehlen sie, lädt TrackCraft sie auf Anforderung von
//! `[elevation_model] url`, wenn das in den Einstellungen erlaubt ist. Für Meer gibt es keine Kachel: dann bleibt eine
//! leere Markierung `<Name>.none`. Abgefragt wird nur die Kachel, kein Punkt des Tracks verlässt den Rechner.
//!
//! Copernicus ist ein Oberflächenmodell (Wald, Gebäude, Brücken). Darum wird die Modellhöhe entlang der Strecke über
//! `[elevation_model] smoothing_m` gemittelt, bevor sie die gespeicherte Höhe ersetzt oder den Versatz bestimmt.

pub mod cog;

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use anyhow::Context;

use crate::domain::track::{Point, e7_to_deg, round_half_away};
use crate::geo::distance_m;

/// Kennung des Modells in `elevation_corrections.model`.
pub const MODEL: &str = "copernicus_glo30";
/// Strecke ab dem Start, über die der Versatz einer Barometerhöhe bestimmt wird.
pub const OFFSET_START_M: f64 = 1000.0;
/// Mindestzahl Punkte für den Versatz am Start; sonst zählt die ganze Strecke.
const OFFSET_MIN_POINTS: usize = 5;
/// Höchstens so viele entpackte Blöcke (je 4 MB) gleichzeitig im Speicher.
const MAX_BLOCKS: usize = 24;

/// Kachel über die südwestliche Ecke in ganzen Grad.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct TileKey {
    pub lat: i32,
    pub lon: i32,
}

impl TileKey {
    pub fn of(lat: f64, lon: f64) -> Self {
        Self { lat: lat.floor() as i32, lon: lon.floor() as i32 }
    }

    /// Name wie im Copernicus-Bucket, z. B. `Copernicus_DSM_COG_10_N48_00_E008_00_DEM`.
    pub fn name(&self) -> String {
        let ns = if self.lat < 0 { 'S' } else { 'N' };
        let ew = if self.lon < 0 { 'W' } else { 'E' };
        format!("Copernicus_DSM_COG_10_{ns}{:02}_00_{ew}{:03}_00_DEM", self.lat.unsigned_abs(), self.lon.unsigned_abs())
    }

    fn file(&self, dir: &Path) -> PathBuf {
        dir.join(format!("{}.tif", self.name()))
    }

    fn none_marker(&self, dir: &Path) -> PathBuf {
        dir.join(format!("{}.none", self.name()))
    }
}

/// Alle Kacheln, die die Punkte mit Position berühren.
pub fn tiles_for(sections: &[Vec<Point>]) -> BTreeSet<TileKey> {
    sections.iter().flatten().filter_map(|p| p.pos).map(|(la, lo)| TileKey::of(e7_to_deg(la), e7_to_deg(lo))).collect()
}

/// Kacheln, die weder als Datei noch als Meer-Markierung im Ordner liegen.
pub fn absent(dir: &Path, keys: &BTreeSet<TileKey>) -> Vec<TileKey> {
    keys.iter().filter(|k| !k.file(dir).is_file() && !k.none_marker(dir).is_file()).copied().collect()
}

static HTTP: OnceLock<reqwest::Client> = OnceLock::new();

fn http() -> anyhow::Result<reqwest::Client> {
    Ok(match HTTP.get() {
        Some(c) => c.clone(),
        None => {
            // Eine Kachel hat gut 40 MB; großzügig, auch für langsame Leitungen
            let c = crate::garmin::client::https_client(Duration::from_secs(15), Duration::from_secs(600))?;
            HTTP.get_or_init(|| c).clone()
        }
    })
}

/// Lädt fehlende Kacheln. Gibt es eine Kachel nicht (Meer), entsteht die Markierung `.none`.
pub async fn download(base_url: &str, dir: &Path, keys: &[TileKey]) -> anyhow::Result<()> {
    if keys.is_empty() {
        return Ok(());
    }
    tokio::fs::create_dir_all(dir).await.with_context(|| format!("{} nicht anlegbar", dir.display()))?;
    let http = http()?;
    for k in keys {
        let name = k.name();
        let url = format!("{}/{name}/{name}.tif", base_url.trim_end_matches('/'));
        tracing::info!(kachel = %name, "Höhenmodell-Kachel wird geladen");
        let resp = http.get(&url).send().await.map_err(|e| anyhow::anyhow!("Kachel {name}: {}", e.without_url()))?;
        // S3 antwortet bei fehlenden Objekten mit 403 oder 404: Meer, keine Kachel
        if matches!(resp.status().as_u16(), 403 | 404) {
            tokio::fs::write(k.none_marker(dir), b"").await?;
            continue;
        }
        let resp = resp.error_for_status().map_err(|e| anyhow::anyhow!("Kachel {name}: {}", e.without_url()))?;
        let bytes = resp.bytes().await.map_err(|e| anyhow::anyhow!("Kachel {name}: {}", e.without_url()))?;
        cog::parse_header(&bytes).with_context(|| format!("Kachel {name} ist kein lesbares GeoTIFF"))?;
        let part = dir.join(format!("{name}.tif.part"));
        tokio::fs::write(&part, &bytes).await?;
        tokio::fs::rename(&part, k.file(dir)).await?;
    }
    Ok(())
}

/// Modellhöhe je Punkt (ungeglättet), `None` ohne Position oder ohne Kachel. Liest Dateien: im Blocking-Thread aufrufen.
pub fn sample(dir: &Path, sections: &[Vec<Point>]) -> anyhow::Result<Vec<Vec<Option<f64>>>> {
    let mut tiles: HashMap<TileKey, Option<cog::Tile>> = HashMap::new();
    let mut out = Vec::with_capacity(sections.len());
    for s in sections {
        let mut hs = Vec::with_capacity(s.len());
        for p in s {
            let Some((la, lo)) = p.pos else {
                hs.push(None);
                continue;
            };
            let (lat, lon) = (e7_to_deg(la), e7_to_deg(lo));
            let key = TileKey::of(lat, lon);
            if !tiles.contains_key(&key) {
                if tiles.values().flatten().map(cog::Tile::loaded_blocks).sum::<usize>() > MAX_BLOCKS {
                    tiles.values_mut().flatten().for_each(cog::Tile::drop_blocks);
                }
                let f = key.file(dir);
                tiles.insert(key, if f.is_file() { Some(cog::Tile::open(&f)?) } else { None });
            }
            hs.push(match tiles.get_mut(&key).expect("eingefügt") {
                Some(t) => t.sample(lat, lon)?,
                None => None,
            });
        }
        out.push(hs);
    }
    Ok(out)
}

/// Rechteckiger Ausschnitt in Grad mit einem Raster, dessen äußere Punkte auf dem Rand liegen.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Area {
    pub west: f64,
    pub south: f64,
    pub east: f64,
    pub north: f64,
    /// Je mindestens 2.
    pub columns: usize,
    pub rows: usize,
}

impl Area {
    /// Die letzte Zeile und Spalte liegen genau auf dem Rand: gerundet fielen sie sonst in eine Nachbarkachel.
    fn lat(&self, row: usize) -> f64 {
        if row + 1 == self.rows {
            return self.south;
        }
        self.north - (self.north - self.south) * row as f64 / (self.rows - 1) as f64
    }

    fn lon(&self, column: usize) -> f64 {
        if column + 1 == self.columns {
            return self.east;
        }
        self.west + (self.east - self.west) * column as f64 / (self.columns - 1) as f64
    }

    pub fn tiles(&self) -> BTreeSet<TileKey> {
        let (a, b) = (TileKey::of(self.south, self.west), TileKey::of(self.north, self.east));
        (a.lat..=b.lat).flat_map(|lat| (a.lon..=b.lon).map(move |lon| TileKey { lat, lon })).collect()
    }
}

/// Höhen im Raster in ganzen Metern, zeilenweise von Nordwest; ohne Wert (Meer) und darunter 0. Kachel für Kachel,
/// damit nie mehr als eine entpackt im Speicher liegt. Liest Dateien: im Blocking-Thread aufrufen.
pub fn grid(dir: &Path, area: &Area) -> anyhow::Result<Vec<i32>> {
    let mut out = vec![0; area.columns * area.rows];
    for key in area.tiles() {
        let f = key.file(dir);
        if !f.is_file() {
            continue;
        }
        let mut tile = cog::Tile::open(&f)?;
        let columns: Vec<(usize, f64)> =
            (0..area.columns).map(|c| (c, area.lon(c))).filter(|&(_, lon)| lon.floor() as i32 == key.lon).collect();
        for r in (0..area.rows).filter(|&r| area.lat(r).floor() as i32 == key.lat) {
            for &(c, lon) in &columns {
                if let Some(h) = tile.sample(area.lat(r), lon)? {
                    out[r * area.columns + c] = h.round().max(0.0) as i32;
                }
            }
        }
    }
    Ok(out)
}

/// Gleitender Mittelwert über ±`window_m`/2 entlang der Strecke, je Abschnitt.
pub fn smooth(sections: &[Vec<Point>], raw: &[Vec<Option<f64>>], window_m: f64) -> Vec<Vec<Option<f64>>> {
    let half = window_m / 2.0;
    sections
        .iter()
        .zip(raw)
        .map(|(s, r)| {
            // Laufende Distanz; Punkte ohne Position behalten die bisherige.
            let mut dist = Vec::with_capacity(s.len());
            let (mut d, mut prev) = (0.0, None);
            for p in s {
                if let Some(pos) = p.pos {
                    if let Some(q) = prev {
                        d += distance_m(q, pos);
                    }
                    prev = Some(pos);
                }
                dist.push(d);
            }
            let idx: Vec<usize> = (0..s.len()).filter(|&i| r[i].is_some()).collect();
            let mut out = vec![None; s.len()];
            let (mut lo, mut hi, mut sum) = (0usize, 0usize, 0.0);
            for &i in &idx {
                while hi < idx.len() && dist[idx[hi]] <= dist[i] + half {
                    sum += r[idx[hi]].expect("mit Wert");
                    hi += 1;
                }
                while dist[idx[lo]] < dist[i] - half {
                    sum -= r[idx[lo]].expect("mit Wert");
                    lo += 1;
                }
                out[i] = Some(sum / (hi - lo) as f64);
            }
            out
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Method {
    /// Höhe durch das Modell ersetzen (keine Höhe oder GPS-Höhe)
    Dem,
    /// Verlauf behalten, nur den Versatz am Start angleichen (Barometer)
    Offset,
}

impl Method {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Dem => "dem",
            Self::Offset => "offset",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "dem" => Some(Self::Dem),
            "offset" => Some(Self::Offset),
            _ => None,
        }
    }
}

/// Anteil der Punkte mit Position, für die das Modell eine Höhe hat.
pub fn coverage(sections: &[Vec<Point>], model: &[Vec<Option<f64>>]) -> f64 {
    let with_pos = sections.iter().flatten().filter(|p| p.pos.is_some()).count();
    let covered = model.iter().flatten().filter(|h| h.is_some()).count();
    if with_pos == 0 { 0.0 } else { covered as f64 / with_pos as f64 }
}

/// Versatz Modell minus Aufzeichnung als Median über die ersten [`OFFSET_START_M`] (sonst über alles).
pub fn start_offset(sections: &[Vec<Point>], model: &[Vec<Option<f64>>]) -> Option<f64> {
    let mut start = Vec::new();
    let mut all = Vec::new();
    let mut d = 0.0;
    for (s, m) in sections.iter().zip(model) {
        let mut prev = None;
        for (p, h) in s.iter().zip(m) {
            if let Some(pos) = p.pos {
                if let Some(q) = prev {
                    d += distance_m(q, pos);
                }
                prev = Some(pos);
            }
            if let (Some(e), Some(h)) = (p.ele_dm, h) {
                let diff = h - e as f64 / 10.0;
                all.push(diff);
                if d <= OFFSET_START_M {
                    start.push(diff);
                }
            }
        }
    }
    let mut v = if start.len() >= OFFSET_MIN_POINTS { start } else { all };
    if v.is_empty() {
        return None;
    }
    v.sort_by(f64::total_cmp);
    let n = v.len();
    Some(if n % 2 == 1 { v[n / 2] } else { (v[n / 2 - 1] + v[n / 2]) / 2.0 })
}

/// Punkte mit korrigierter Höhe. `model` ist die geglättete Modellhöhe. `None`, wenn die Methode nicht passt
/// (Versatz ohne aufgezeichnete Höhe). Zeit, Position und Herzfrequenz bleiben unverändert.
pub fn apply(sections: &[Vec<Point>], model: &[Vec<Option<f64>>], method: Method) -> Option<(Vec<Vec<Point>>, Option<f64>)> {
    match method {
        Method::Dem => {
            let out = sections
                .iter()
                .zip(model)
                .map(|(s, m)| {
                    s.iter()
                        .zip(m)
                        .map(|(p, h)| {
                            let ele_dm = match (h, p.pos) {
                                (Some(h), _) => Some(round_half_away(h * 10.0) as i32),
                                // Ohne Modellwert keine Höhe, außer der Punkt hätte sonst gar keinen Wert mehr
                                (None, _) if p.t_ms.is_none() && p.pos.is_none() && p.hr.is_none() => p.ele_dm,
                                (None, _) => None,
                            };
                            Point { ele_dm, ..*p }
                        })
                        .collect()
                })
                .collect();
            Some((out, None))
        }
        Method::Offset => {
            let off = start_offset(sections, model)?;
            let shift = round_half_away(off * 10.0) as i32;
            let out = sections
                .iter()
                .map(|s| s.iter().map(|p| Point { ele_dm: p.ele_dm.map(|e| e.saturating_add(shift)), ..*p }).collect())
                .collect();
            Some((out, Some(shift as f64 / 10.0)))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::track::deg_to_e7;

    fn pt(lat: f64, lon: f64, ele_m: Option<f64>) -> Point {
        Point {
            t_ms: Some(0),
            pos: Some((deg_to_e7(lat), deg_to_e7(lon))),
            ele_dm: ele_m.map(|e| (e * 10.0) as i32),
            hr: None,
            ..Default::default()
        }
    }

    #[test]
    fn tile_names_match_the_bucket() {
        assert_eq!(TileKey::of(48.47, 8.93).name(), "Copernicus_DSM_COG_10_N48_00_E008_00_DEM");
        assert_eq!(TileKey::of(-0.5, -0.5).name(), "Copernicus_DSM_COG_10_S01_00_W001_00_DEM");
        assert_eq!(TileKey::of(47.0, 11.99).name(), "Copernicus_DSM_COG_10_N47_00_E011_00_DEM");
    }

    #[test]
    fn tiles_and_absent_files() {
        let s = vec![vec![pt(48.5, 8.9, None), pt(48.5, 9.1, None), Point { hr: Some(100), ..Default::default() }]];
        let keys = tiles_for(&s);
        assert_eq!(keys.len(), 2);
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(TileKey::of(48.5, 9.1).none_marker(dir.path()), b"").unwrap();
        assert_eq!(absent(dir.path(), &keys), vec![TileKey::of(48.5, 8.9)]);
    }

    #[test]
    fn smoothing_averages_within_window() {
        // Punkte gut 11 m auseinander (0,0001° Breite)
        let s: Vec<Point> = (0..10).map(|i| pt(48.0 + i as f64 * 0.0001, 9.0, None)).collect();
        let raw: Vec<Option<f64>> = (0..10).map(|i| Some(if i == 5 { 130.0 } else { 100.0 })).collect();
        let none = smooth(std::slice::from_ref(&s), std::slice::from_ref(&raw), 0.0);
        assert_eq!(none[0], raw);
        let sm = smooth(std::slice::from_ref(&s), std::slice::from_ref(&raw), 25.0);
        // Fenster ±12,5 m: drei Punkte
        assert!((sm[0][5].unwrap() - 110.0).abs() < 1e-9);
        assert!((sm[0][4].unwrap() - 110.0).abs() < 1e-9);
        assert!((sm[0][2].unwrap() - 100.0).abs() < 1e-9);
        assert!((sm[0][0].unwrap() - 100.0).abs() < 1e-9);
    }

    #[test]
    fn dem_replaces_and_offset_shifts() {
        let s = vec![vec![pt(48.0, 9.0, Some(300.0)), pt(48.001, 9.0, Some(310.0)), pt(48.002, 9.0, None)]];
        let model = vec![vec![Some(350.0), Some(355.04), None]];
        let (d, off) = apply(&s, &model, Method::Dem).unwrap();
        assert_eq!(off, None);
        assert_eq!(d[0].iter().map(|p| p.ele_dm).collect::<Vec<_>>(), vec![Some(3500), Some(3550), None]);
        assert_eq!(d[0][0].pos, s[0][0].pos);

        let (o, off) = apply(&s, &model, Method::Offset).unwrap();
        // Differenzen 50 und 45,04 → Median 47,52 → 47,5 m
        assert_eq!(off, Some(47.5));
        assert_eq!(o[0].iter().map(|p| p.ele_dm).collect::<Vec<_>>(), vec![Some(3475), Some(3575), None]);

        let no_ele = vec![vec![pt(48.0, 9.0, None)]];
        assert!(apply(&no_ele, &[vec![Some(1.0)]], Method::Offset).is_none());
        assert!((coverage(&s, &model) - 2.0 / 3.0).abs() < 1e-9);
    }
}
