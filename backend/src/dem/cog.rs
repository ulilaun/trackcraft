//! Leser für die Copernicus-GLO-30-Kacheln (#105): Cloud-Optimized GeoTIFF, Float32, Deflate, Gleitkomma-Prädiktor.
//!
//! Gelesen wird nur die volle Auflösung (erstes IFD); die Übersichten dahinter bleiben unbeachtet. Blöcke werden erst
//! beim ersten Zugriff aus der Datei gelesen und entpackt.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use anyhow::{Context, bail, ensure};

/// Kopfdaten einer Kachel.
#[derive(Debug, Clone)]
pub struct Header {
    pub width: u32,
    pub height: u32,
    pub block_w: u32,
    pub block_h: u32,
    pub offsets: Vec<u64>,
    pub byte_counts: Vec<u64>,
    /// 1 = kein Prädiktor, 3 = Gleitkomma-Prädiktor
    pub predictor: u16,
    /// Länge (Grad) der Pixelmitte in Spalte 0
    pub lon0: f64,
    /// Breite (Grad) der Pixelmitte in Zeile 0
    pub lat0: f64,
    /// Pixelabstand in Grad (Länge, Breite)
    pub step_lon: f64,
    pub step_lat: f64,
}

struct Ifd<'a> {
    b: &'a [u8],
    le: bool,
}

impl Ifd<'_> {
    fn u16(&self, at: usize) -> anyhow::Result<u16> {
        let s: [u8; 2] = self.b.get(at..at + 2).context("TIFF abgeschnitten")?.try_into()?;
        Ok(if self.le { u16::from_le_bytes(s) } else { u16::from_be_bytes(s) })
    }
    fn u32(&self, at: usize) -> anyhow::Result<u32> {
        let s: [u8; 4] = self.b.get(at..at + 4).context("TIFF abgeschnitten")?.try_into()?;
        Ok(if self.le { u32::from_le_bytes(s) } else { u32::from_be_bytes(s) })
    }
    fn f64(&self, at: usize) -> anyhow::Result<f64> {
        let s: [u8; 8] = self.b.get(at..at + 8).context("TIFF abgeschnitten")?.try_into()?;
        Ok(if self.le { f64::from_le_bytes(s) } else { f64::from_be_bytes(s) })
    }

    /// Werte eines Eintrags als Ganzzahlen (Typ SHORT oder LONG).
    fn ints(&self, entry: usize) -> anyhow::Result<Vec<u64>> {
        let typ = self.u16(entry + 2)?;
        let n = self.u32(entry + 4)? as usize;
        let size = match typ {
            3 => 2,
            4 => 4,
            _ => bail!("TIFF-Typ {typ} statt SHORT/LONG"),
        };
        let at = if n * size <= 4 { entry + 8 } else { self.u32(entry + 8)? as usize };
        (0..n).map(|i| if size == 2 { self.u16(at + 2 * i).map(u64::from) } else { self.u32(at + 4 * i).map(u64::from) }).collect()
    }

    fn doubles(&self, entry: usize) -> anyhow::Result<Vec<f64>> {
        ensure!(self.u16(entry + 2)? == 12, "TIFF-Typ DOUBLE erwartet");
        let n = self.u32(entry + 4)? as usize;
        let at = self.u32(entry + 8)? as usize;
        (0..n).map(|i| self.f64(at + 8 * i)).collect()
    }
}

/// Liest den Kopf aus den ersten Bytes der Datei (bei Copernicus stehen alle Kopfdaten in den ersten 2 KB).
pub fn parse_header(b: &[u8]) -> anyhow::Result<Header> {
    let le = match b.get(..2) {
        Some(b"II") => true,
        Some(b"MM") => false,
        _ => bail!("keine TIFF-Datei"),
    };
    let r = Ifd { b, le };
    ensure!(r.u16(2)? == 42, "nur klassisches TIFF (kein BigTIFF)");
    let ifd = r.u32(4)? as usize;
    let n = r.u16(ifd)? as usize;
    let mut tags = std::collections::HashMap::new();
    for i in 0..n {
        let e = ifd + 2 + 12 * i;
        tags.insert(r.u16(e)?, e);
    }
    let int = |tag: u16| -> anyhow::Result<u64> {
        let e = *tags.get(&tag).with_context(|| format!("TIFF-Tag {tag} fehlt"))?;
        r.ints(e)?.first().copied().context("TIFF-Tag leer")
    };
    let ints = |tag: u16| -> anyhow::Result<Vec<u64>> { r.ints(*tags.get(&tag).with_context(|| format!("TIFF-Tag {tag} fehlt"))?) };
    let doubles = |tag: u16| -> anyhow::Result<Vec<f64>> { r.doubles(*tags.get(&tag).with_context(|| format!("TIFF-Tag {tag} fehlt"))?) };

    ensure!(int(258)? == 32, "nur 32 Bit je Wert");
    ensure!(int(259)? == 8, "nur Deflate-Kompression");
    ensure!(tags.get(&277).map_or(Ok(1), |_| int(277))? == 1, "nur ein Kanal");
    ensure!(tags.get(&339).map_or(Ok(3), |_| int(339))? == 3, "nur Gleitkommawerte");
    let predictor = tags.get(&317).map_or(Ok(1), |_| int(317))? as u16;
    ensure!(predictor == 1 || predictor == 3, "Prädiktor {predictor} nicht unterstützt");

    let width = int(256)? as u32;
    let height = int(257)? as u32;
    let block_w = int(322)? as u32;
    let block_h = int(323)? as u32;
    let offsets = ints(324)?;
    let byte_counts = ints(325)?;
    let blocks = width.div_ceil(block_w) as usize * height.div_ceil(block_h) as usize;
    ensure!(offsets.len() == blocks && byte_counts.len() == blocks, "Blockzahl passt nicht");

    let scale = doubles(33550)?;
    let tie = doubles(33922)?;
    ensure!(scale.len() >= 2 && tie.len() >= 6, "Georeferenz unvollständig");
    // GTRasterTypeGeoKey (1025): 1 = Pixel als Fläche (Ecke), 2 = Pixel als Punkt (Mitte)
    let pixel_is_point = tags
        .get(&34735)
        .map(|&e| r.ints(e))
        .transpose()?
        .is_some_and(|k| k.chunks(4).skip(1).any(|c| c.len() == 4 && c[0] == 1025 && c[1] == 0 && c[3] == 2));
    let (step_lon, step_lat) = (scale[0], scale[1]);
    let half = if pixel_is_point { 0.0 } else { 0.5 };
    Ok(Header {
        width,
        height,
        block_w,
        block_h,
        offsets,
        byte_counts,
        predictor,
        lon0: tie[3] + (half - tie[0]) * step_lon,
        lat0: tie[4] - (half - tie[1]) * step_lat,
        step_lon,
        step_lat,
    })
}

/// Entpackt einen Block in Zeilen von `block_w` Werten.
pub fn decode_block(h: &Header, raw: &[u8]) -> anyhow::Result<Vec<f32>> {
    let w = h.block_w as usize;
    let n = w * h.block_h as usize;
    let mut bytes = Vec::with_capacity(n * 4);
    flate2::read::ZlibDecoder::new(raw).read_to_end(&mut bytes).context("Block nicht entpackbar")?;
    ensure!(bytes.len() == n * 4, "Blockgröße {} statt {}", bytes.len(), n * 4);
    let mut out = Vec::with_capacity(n);
    for row in bytes.chunks_exact_mut(w * 4) {
        if h.predictor == 3 {
            // Gleitkomma-Prädiktor: Bytes der Zeile sind Differenzen, danach nach Bytestelle sortiert (höchste zuerst).
            for i in 1..row.len() {
                row[i] = row[i].wrapping_add(row[i - 1]);
            }
            for i in 0..w {
                out.push(f32::from_be_bytes([row[i], row[w + i], row[2 * w + i], row[3 * w + i]]));
            }
        } else {
            for c in row.as_chunks::<4>().0 {
                out.push(f32::from_le_bytes(*c));
            }
        }
    }
    Ok(out)
}

/// Eine geöffnete Kachel mit den bereits entpackten Blöcken.
pub struct Tile {
    pub header: Header,
    file: File,
    blocks: Vec<Option<Vec<f32>>>,
}

impl Tile {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        let mut file = File::open(path).with_context(|| format!("{} nicht lesbar", path.display()))?;
        let mut head = vec![0u8; 64 * 1024];
        let len = file.read(&mut head)?;
        head.truncate(len);
        let header = parse_header(&head).with_context(|| format!("{} ist keine passende Höhenkachel", path.display()))?;
        let blocks = vec![None; header.offsets.len()];
        Ok(Self { header, file, blocks })
    }

    fn value(&mut self, col: u32, row: u32) -> anyhow::Result<Option<f32>> {
        let h = &self.header;
        let per_row = h.width.div_ceil(h.block_w);
        let b = ((row / h.block_h) * per_row + col / h.block_w) as usize;
        if self.blocks[b].is_none() {
            let mut raw = vec![0u8; h.byte_counts[b] as usize];
            self.file.seek(SeekFrom::Start(h.offsets[b]))?;
            self.file.read_exact(&mut raw)?;
            self.blocks[b] = Some(decode_block(h, &raw)?);
        }
        let v = self.blocks[b].as_ref().expect("geladen")[((row % h.block_h) * h.block_w + col % h.block_w) as usize];
        // Copernicus kennt keinen Leerwert im Land; Meer hat keine Kachel. Unsinnige Werte gelten als fehlend.
        Ok((v.is_finite() && v > -1000.0).then_some(v))
    }

    /// Höhe an der Stelle, bilinear zwischen den vier nächsten Pixelmitten; am Rand der Kachel der Randwert.
    pub fn sample(&mut self, lat: f64, lon: f64) -> anyhow::Result<Option<f64>> {
        let h = &self.header;
        let x = ((lon - h.lon0) / h.step_lon).clamp(0.0, (h.width - 1) as f64);
        let y = ((h.lat0 - lat) / h.step_lat).clamp(0.0, (h.height - 1) as f64);
        let (c0, r0) = (x.floor() as u32, y.floor() as u32);
        let (c1, r1) = ((c0 + 1).min(h.width - 1), (r0 + 1).min(h.height - 1));
        let (fx, fy) = (x - c0 as f64, y - r0 as f64);
        let mut sum = 0.0;
        let mut weight = 0.0;
        for (c, r, w) in [(c0, r0, (1.0 - fx) * (1.0 - fy)), (c1, r0, fx * (1.0 - fy)), (c0, r1, (1.0 - fx) * fy), (c1, r1, fx * fy)] {
            if w > 0.0
                && let Some(v) = self.value(c, r)?
            {
                sum += v as f64 * w;
                weight += w;
            }
        }
        Ok((weight > 0.0).then_some(sum / weight))
    }

    /// Bereits entpackte Blöcke (für die Begrenzung des Speichers).
    pub fn loaded_blocks(&self) -> usize {
        self.blocks.iter().filter(|b| b.is_some()).count()
    }

    pub fn drop_blocks(&mut self) {
        self.blocks.iter_mut().for_each(|b| *b = None);
    }
}

#[doc(hidden)]
/// Testkacheln für Unit- und API-Tests.
pub mod fixture {
    use std::io::Write;

    /// Baut eine kleine Kachel `w`×`h` in einem Block mit Gleitkomma-Prädiktor, wie GDAL sie schreibt (Pixel als Punkt,
    /// Mitte von Zeile 0/Spalte 0 bei `lat0`/`lon0`).
    pub fn tiny_tiff(values: &[f32], w: u32, h: u32, lon0: f64, lat0: f64, step: f64) -> Vec<u8> {
        let mut rows = Vec::new();
        for r in 0..h as usize {
            let vals = &values[r * w as usize..(r + 1) * w as usize];
            let mut row = vec![0u8; w as usize * 4];
            for (i, v) in vals.iter().enumerate() {
                let b = v.to_be_bytes();
                for k in 0..4 {
                    row[k * w as usize + i] = b[k];
                }
            }
            for i in (1..row.len()).rev() {
                row[i] = row[i].wrapping_sub(row[i - 1]);
            }
            rows.extend_from_slice(&row);
        }
        let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        z.write_all(&rows).unwrap();
        let data = z.finish().unwrap();

        let mut b: Vec<u8> = b"II*\0".to_vec();
        b.extend_from_slice(&8u32.to_le_bytes());
        let entries: Vec<(u16, u16, u32, u32)> = vec![
            (256, 3, 1, w),
            (257, 3, 1, h),
            (258, 3, 1, 32),
            (259, 3, 1, 8),
            (277, 3, 1, 1),
            (317, 3, 1, 3),
            (322, 3, 1, w),
            (323, 3, 1, h),
            (324, 4, 1, 0), // Offset folgt
            (325, 4, 1, data.len() as u32),
            (339, 3, 1, 3),
            (33550, 12, 3, 0),
            (33922, 12, 6, 0),
            (34735, 3, 8, 0),
        ];
        let ifd_len = 2 + 12 * entries.len() + 4;
        let extra = 8 + ifd_len;
        let scale_at = extra;
        let tie_at = scale_at + 24;
        let keys_at = tie_at + 48;
        let data_at = keys_at + 16;
        b.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        for (tag, typ, n, v) in entries {
            b.extend_from_slice(&tag.to_le_bytes());
            b.extend_from_slice(&typ.to_le_bytes());
            b.extend_from_slice(&n.to_le_bytes());
            let v = match tag {
                324 => data_at as u32,
                33550 => scale_at as u32,
                33922 => tie_at as u32,
                34735 => keys_at as u32,
                _ => v,
            };
            if typ == 3 && n == 1 {
                b.extend_from_slice(&(v as u16).to_le_bytes());
                b.extend_from_slice(&[0, 0]);
            } else {
                b.extend_from_slice(&v.to_le_bytes());
            }
        }
        b.extend_from_slice(&0u32.to_le_bytes());
        for d in [step, step, 0.0, 0.0, 0.0, 0.0, lon0, lat0, 0.0] {
            b.extend_from_slice(&d.to_le_bytes());
        }
        for k in [1u16, 1, 0, 1, 1025, 0, 1, 2] {
            b.extend_from_slice(&k.to_le_bytes());
        }
        b.extend_from_slice(&data);
        b
    }
}

#[cfg(test)]
mod tests {
    use super::fixture::tiny_tiff;
    use super::*;

    #[test]
    fn reads_values_with_float_predictor_and_interpolates() {
        let vals = [100.0, 110.0, 120.0, 130.0, 200.0, 210.0, 220.0, 230.0];
        let bytes = tiny_tiff(&vals, 4, 2, 8.0, 49.0, 0.25);
        let h = parse_header(&bytes).unwrap();
        assert_eq!((h.width, h.height, h.predictor), (4, 2, 3));
        assert_eq!((h.lon0, h.lat0), (8.0, 49.0));
        let block = decode_block(&h, &bytes[h.offsets[0] as usize..]).unwrap();
        assert_eq!(block, vals);

        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("t.tif");
        std::fs::write(&p, &bytes).unwrap();
        let mut t = Tile::open(&p).unwrap();
        assert_eq!(t.sample(49.0, 8.0).unwrap(), Some(100.0));
        assert_eq!(t.sample(48.75, 8.25).unwrap(), Some(210.0));
        // Mitte zwischen 100, 110, 200, 210
        assert!((t.sample(48.875, 8.125).unwrap().unwrap() - 155.0).abs() < 1e-9);
        // außerhalb: Randwert
        assert_eq!(t.sample(50.0, 7.0).unwrap(), Some(100.0));
        assert_eq!(t.loaded_blocks(), 1);
    }

    #[test]
    fn rejects_other_files() {
        assert!(parse_header(b"PK\x03\x04").is_err());
        assert!(parse_header(b"II+\0\0\0\0\0").is_err());
    }
}
