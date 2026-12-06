//! Misst für #105, welche Glättung der Copernicus-Höhe den Aufstieg der Geräte am besten trifft.
//!
//! `cargo run --release --example dem_measure -- <trackcraft.db> <dem-ordner> [max-kacheln]`
//! Liest die Datenbank nur. Fehlende Kacheln werden aus dem öffentlichen Copernicus-Bucket geladen, höchstens
//! `max-kacheln` im Ordner (Vorgabe 12); Aktivitäten, die mehr bräuchten, werden übersprungen.
//! Verglichen wird mit dem Aufstieg aus der Datei (Barometer), Hysterese 3 m wie die Vorgabe.

use std::collections::{BTreeMap, BTreeSet};
use std::path::PathBuf;

use sqlx::Row;
use sqlx::sqlite::SqliteConnectOptions;
use trackcraft::dem;
use trackcraft::domain::track;
use trackcraft::import::process::hysteresis;

const WINDOWS: [f64; 8] = [100.0, 150.0, 200.0, 250.0, 300.0, 350.0, 400.0, 500.0];
const URL: &str = "https://copernicus-dem-30m.s3.amazonaws.com";

fn summary(label: &str, rows: &[(f64, Vec<f64>)]) {
    if rows.is_empty() {
        return;
    }
    eprintln!("\n{label}, n = {}: Abweichung Copernicus gegen Gerät in % (Mittel / Median / mittl. Betrag)", rows.len());
    for (k, w) in WINDOWS.iter().enumerate() {
        let mut rel: Vec<f64> = rows.iter().map(|(f, g)| (g[k] - f) / f * 100.0).collect();
        let mean = rel.iter().sum::<f64>() / rel.len() as f64;
        let abs = rel.iter().map(|r| r.abs()).sum::<f64>() / rel.len() as f64;
        rel.sort_by(f64::total_cmp);
        eprintln!("  {w:>4.0} m  {mean:>+7.1}  {:>+7.1}  {abs:>6.1}", rel[rel.len() / 2]);
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let args: Vec<String> = std::env::args().collect();
    let db = PathBuf::from(&args[1]);
    let dir = PathBuf::from(&args[2]);
    let max_tiles: usize = args.get(3).map_or(Ok(12), |s| s.parse())?;
    let pool = sqlx::SqlitePool::connect_with(SqliteConnectOptions::new().filename(&db).read_only(true)).await?;
    let ids: Vec<(String, f64, String)> = sqlx::query(
        "SELECT id, elevation_gain_file_m, sport_class FROM activities WHERE elevation_gain_file_m > 50 AND has_position = 1 ORDER BY start_time_ms DESC",
    )
    .fetch_all(&pool)
    .await?
    .iter()
    .map(|r| (r.get("id"), r.get("elevation_gain_file_m"), r.get("sport_class")))
    .collect();
    eprintln!("{} Aktivitäten mit Aufstieg aus der Datei", ids.len());

    let mut by_class: BTreeMap<String, Vec<(f64, Vec<f64>)>> = BTreeMap::new();
    let (mut skipped_tiles, mut skipped_cover) = (0, 0);
    for (id, file_gain, class) in &ids {
        let secs: Vec<Vec<track::Point>> =
            sqlx::query("SELECT point_count, data FROM track_sections WHERE activity_id = ? ORDER BY section_index")
                .bind(id)
                .fetch_all(&pool)
                .await?
                .iter()
                .map(|r| track::decode(&r.get::<Vec<u8>, _>("data"), Some(r.get::<i64, _>("point_count") as usize)))
                .collect::<Result<_, _>>()?;
        let keys: BTreeSet<_> = dem::tiles_for(&secs);
        let missing = dem::absent(&dir, &keys);
        let present = std::fs::read_dir(&dir).map_or(0, |d| d.count());
        if !missing.is_empty() && present + missing.len() > max_tiles {
            skipped_tiles += 1;
            continue;
        }
        dem::download(URL, &dir, &missing).await?;
        let raw = dem::sample(&dir, &secs)?;
        if dem::coverage(&secs, &raw) < 0.95 {
            skipped_cover += 1;
            continue;
        }
        let gains: Vec<f64> = WINDOWS
            .iter()
            .map(|&w| {
                let (pts, _) = dem::apply(&secs, &dem::smooth(&secs, &raw, w), dem::Method::Dem).expect("dem");
                hysteresis(&pts, 3.0).map_or(f64::NAN, |e| e.gain_m)
            })
            .collect();
        println!("{id};{class};{file_gain:.0};{}", gains.iter().map(|g| format!("{g:.0}")).collect::<Vec<_>>().join(";"));
        by_class.entry(class.clone()).or_default().push((*file_gain, gains));
    }
    eprintln!("übersprungen: {skipped_tiles} (Kachelgrenze), {skipped_cover} (Abdeckung unter 95 %)");
    let all: Vec<_> = by_class.values().flatten().cloned().collect();
    summary("alle", &all);
    for (c, rows) in &by_class {
        summary(c, rows);
    }
    Ok(())
}
