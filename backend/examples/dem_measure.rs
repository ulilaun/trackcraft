//! Misst für #105, welche Glättung der Copernicus-Höhe den Aufstieg der Geräte am besten trifft.
//!
//! `cargo run --release --example dem_measure -- <trackcraft.db> <dem-ordner> [max-aktivitäten]`
//! Liest die Datenbank nur. Fehlende Kacheln werden aus dem öffentlichen Copernicus-Bucket geladen.

use std::collections::BTreeSet;
use std::path::PathBuf;

use sqlx::Row;
use sqlx::sqlite::SqliteConnectOptions;
use trackcraft::dem;
use trackcraft::domain::track;
use trackcraft::import::process::hysteresis;

const WINDOWS: [f64; 6] = [100.0, 150.0, 200.0, 300.0, 400.0, 600.0];
const THRESHOLDS: [f64; 3] = [3.0, 5.0, 10.0];

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let args: Vec<String> = std::env::args().collect();
    let db = PathBuf::from(&args[1]);
    let dir = PathBuf::from(&args[2]);
    let max: usize = args.get(3).map_or(Ok(usize::MAX), |s| s.parse())?;
    let pool = sqlx::SqlitePool::connect_with(SqliteConnectOptions::new().filename(&db).read_only(true)).await?;
    let ids: Vec<(String, f64, String)> = sqlx::query(
        "SELECT id, elevation_gain_file_m, sport_class FROM activities WHERE elevation_gain_file_m > 50 AND has_position = 1 ORDER BY start_time_ms DESC",
    )
    .fetch_all(&pool)
    .await?
    .iter()
    .map(|r| (r.get("id"), r.get("elevation_gain_file_m"), r.get("sport_class")))
    .take(max)
    .collect();
    eprintln!("{} Aktivitäten", ids.len());

    let mut rows = Vec::new();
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
        dem::download("https://copernicus-dem-30m.s3.amazonaws.com", &dir, &dem::absent(&dir, &keys)).await?;
        let raw = dem::sample(&dir, &secs)?;
        if dem::coverage(&secs, &raw) < 0.95 {
            continue;
        }
        let diffs: Vec<f64> =
            secs.iter().flatten().zip(raw.iter().flatten()).filter_map(|(p, h)| Some(h.as_ref()? - p.ele_dm? as f64 / 10.0)).collect();
        let mean = diffs.iter().sum::<f64>() / diffs.len() as f64;
        let sd = (diffs.iter().map(|d| (d - mean).powi(2)).sum::<f64>() / diffs.len() as f64).sqrt();
        let step: Vec<f64> = raw.iter().flatten().flatten().copied().collect::<Vec<_>>().windows(2).map(|w| (w[1] - w[0]).abs()).collect();
        let n_pts = secs.iter().map(Vec::len).sum::<usize>();
        let dist = trackcraft::import::process::gps_distance(&secs).unwrap_or(0.0);
        eprintln!(
            "{id}: Punkte {n_pts}, {:.1} km, Modell−Baro Mittel {mean:.1} m, Streuung {sd:.1} m, mittl. Sprung Modell {:.2} m",
            dist / 1000.0,
            step.iter().sum::<f64>() / step.len() as f64
        );
        let baro = hysteresis(&secs, 3.0).map_or(f64::NAN, |e| e.gain_m);
        let mut gains = Vec::new();
        for w in WINDOWS {
            let sm = dem::smooth(&secs, &raw, w);
            let (pts, _) = dem::apply(&secs, &sm, dem::Method::Dem).expect("dem");
            for t in THRESHOLDS {
                gains.push(hysteresis(&pts, t).map_or(f64::NAN, |e| e.gain_m));
            }
        }
        println!("{id};{class};{file_gain:.0};{baro:.0};{}", gains.iter().map(|g| format!("{g:.0}")).collect::<Vec<_>>().join(";"));
        rows.push((*file_gain, gains));
    }
    eprintln!("\nFenster  mittl. Abw. %  Median Abw. %  mittl. |Abw.| %   (Copernicus gegen Gerät, n = {})", rows.len());
    for (k, (w, t)) in WINDOWS.iter().flat_map(|w| THRESHOLDS.iter().map(move |t| (w, t))).enumerate() {
        let mut rel: Vec<f64> = rows.iter().map(|(f, g)| (g[k] - f) / f * 100.0).collect();
        let mean = rel.iter().sum::<f64>() / rel.len() as f64;
        let abs = rel.iter().map(|r| r.abs()).sum::<f64>() / rel.len() as f64;
        rel.sort_by(f64::total_cmp);
        eprintln!("{w:>6.0} m / {t:>2.0} m {mean:>+12.1}  {:>+13.1}  {abs:>15.1}", rel[rel.len() / 2]);
    }
    Ok(())
}
