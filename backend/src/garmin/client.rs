//! HTTP-Zugriff auf die persönliche Garmin-API: Token aus dem Schlüssel, Aktivitätenliste, Download.
//! Schlüssel und Token stehen nur in Headern, nie in URLs oder im Log (C7).

use std::io::Read;
use std::sync::Arc;
use std::time::Duration;

use serde::Deserialize;

/// Fehler eines Aufrufs, nach Folge für den Abruf unterschieden.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ClientError {
    /// 401/403: Schlüssel abgelaufen, widerrufen oder falsch
    KeyInvalid,
    /// 429: später erneut
    RateLimited,
    /// Aktivität gibt es nicht (mehr)
    NotFound,
    /// Andere HTTP-Antwort
    Status(u16),
    /// Verbindung, Zeitüberschreitung, TLS
    Network(String),
    /// Antwort nicht im erwarteten Format
    Format(String),
}

impl ClientError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::KeyInvalid => "garmin_key_invalid",
            Self::RateLimited => "garmin_rate_limited",
            Self::NotFound => "garmin_not_found",
            Self::Status(_) => "garmin_http_error",
            Self::Network(_) => "garmin_unreachable",
            Self::Format(_) => "garmin_bad_response",
        }
    }

    /// Deutsche Meldung für Status und Oberfläche.
    pub fn message(&self) -> String {
        match self {
            Self::KeyInvalid => "Garmin lehnt den Schlüssel ab (abgelaufen oder ungültig). Bitte einen neuen Schlüssel eintragen.".into(),
            Self::RateLimited => "Garmin meldet zu viele Anfragen; der nächste Lauf macht weiter.".into(),
            Self::NotFound => "Die Aktivität gibt es in Garmin Connect nicht mehr.".into(),
            Self::Status(s) => format!("Garmin antwortet mit HTTP {s}."),
            Self::Network(e) => format!("Garmin ist nicht erreichbar: {e}"),
            Self::Format(e) => format!("Unerwartete Antwort von Garmin: {e}"),
        }
    }
}

impl std::fmt::Display for ClientError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message())
    }
}

/// Eintrag der Aktivitätenliste; nur die Felder, die der Abruf braucht.
#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct ListEntry {
    #[serde(rename = "activityId")]
    pub activity_id: i64,
    /// Start in UTC, Millisekunden
    #[serde(rename = "beginTimestamp")]
    pub begin_ms: i64,
    #[serde(rename = "activityType", default)]
    pub activity_type: Option<ActivityType>,
    /// Name in Garmin Connect (#152), auch Garmins Standardname
    #[serde(rename = "activityName", default)]
    pub name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
}

impl ListEntry {
    /// Name ohne Leerraum am Rand; leer = keiner
    pub fn name(&self) -> Option<String> {
        clean(self.name.as_deref())
    }

    pub fn description(&self) -> Option<String> {
        clean(self.description.as_deref())
    }
}

fn clean(s: Option<&str>) -> Option<String> {
    s.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct ActivityType {
    #[serde(rename = "typeKey", default)]
    pub type_key: Option<String>,
}

impl ListEntry {
    pub fn type_key(&self) -> Option<&str> {
        self.activity_type.as_ref().and_then(|t| t.type_key.as_deref()).filter(|k| !k.trim().is_empty())
    }
}

/// Antwort von `weight/range` (#9, an Ulis Konto geprüft 03.12.2026): je Tag alle Messungen.
#[derive(Debug, Clone, Deserialize, Default)]
pub struct WeightRange {
    #[serde(rename = "dailyWeightSummaries", default)]
    pub days: Vec<WeightDay>,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct WeightDay {
    #[serde(rename = "allWeightMetrics", default)]
    pub metrics: Vec<WeightMetric>,
}

/// Eine Messung. Massen in Gramm, Anteile in Prozent. `timestamp_gmt` fehlt vor 2019; `date` (Millisekunden) ist
/// immer da und gilt dann als Ortszeit. `sample_pk` ist bei alten Einträgen nur 1–999, daher Schlüssel mit `date`.
#[derive(Debug, Clone, Deserialize, Default, PartialEq)]
pub struct WeightMetric {
    #[serde(rename = "samplePk", default)]
    pub sample_pk: Option<i64>,
    #[serde(default)]
    pub date: Option<i64>,
    #[serde(rename = "timestampGMT", default)]
    pub timestamp_gmt: Option<i64>,
    #[serde(default)]
    pub weight: Option<f64>,
    #[serde(rename = "bodyFat", default)]
    pub body_fat: Option<f64>,
    #[serde(rename = "bodyWater", default)]
    pub body_water: Option<f64>,
    #[serde(rename = "muscleMass", default)]
    pub muscle_mass: Option<f64>,
    #[serde(rename = "boneMass", default)]
    pub bone_mass: Option<f64>,
    #[serde(default)]
    pub bmi: Option<f64>,
    #[serde(rename = "sourceType", default)]
    pub source_type: Option<String>,
}

const TOKEN_PATH: &str = "/personalapitoken-service/personal-api/personal-api-key/token";
const LIST_PATH: &str = "/activitylist-service/activities/search/activities";
const DOWNLOAD_PATH: &str = "/download-service/files/activity";
/// GPX, von Garmin bei Anforderung aus dem aktuellen (auch gekürzten) Stand erzeugt (#144)
const EXPORT_GPX_PATH: &str = "/download-service/export/gpx/activity";
const WEIGHT_PATH: &str = "/weight-service/weight/range";

pub struct Client {
    http: reqwest::Client,
    base: String,
}

fn network(e: reqwest::Error) -> ClientError {
    // Ohne URL: sie enthält zwar kein Geheimnis, die Meldung bleibt aber kurz.
    ClientError::Network(e.without_url().to_string())
}

fn check(status: reqwest::StatusCode) -> Result<(), ClientError> {
    match status.as_u16() {
        200..=299 => Ok(()),
        401 | 403 => Err(ClientError::KeyInvalid),
        404 => Err(ClientError::NotFound),
        429 => Err(ClientError::RateLimited),
        s => Err(ClientError::Status(s)),
    }
}

/// HTTP-Client nach außen: rustls mit ring und den Mozilla-Wurzeln, gleich auf Windows, Linux und im Container.
/// Kennung nur „TrackCraft/<Version>“, keine Daten der Installation.
pub fn https_client(connect: Duration, total: Duration) -> anyhow::Result<reqwest::Client> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let roots = rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
    let tls = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(reqwest::Client::builder()
        .tls_backend_preconfigured(tls)
        .user_agent(concat!("TrackCraft/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(connect)
        .timeout(total)
        .build()?)
}

impl Client {
    pub fn new(base: &str) -> anyhow::Result<Self> {
        let http = https_client(Duration::from_secs(20), Duration::from_secs(180))?;
        Ok(Self { http, base: base.trim_end_matches('/').to_string() })
    }

    /// Zugriffstoken (24 h gültig); die Antwort ist das Token als Text.
    pub async fn token(&self, api_key: &str) -> Result<String, ClientError> {
        let resp = self
            .http
            .post(format!("{}{TOKEN_PATH}", self.base))
            .header(reqwest::header::AUTHORIZATION, format!("ApiKey {api_key}"))
            .send()
            .await
            .map_err(network)?;
        check(resp.status())?;
        let text = resp.text().await.map_err(network)?;
        let token = text.trim().trim_matches('"').to_string();
        if token.is_empty() || token.len() > 16 * 1024 || token.contains(char::is_whitespace) {
            return Err(ClientError::Format("Token fehlt".into()));
        }
        Ok(token)
    }

    /// Eine Seite der Aktivitätenliste, neueste zuerst.
    pub async fn list(&self, token: &str, start: usize, limit: usize) -> Result<Vec<ListEntry>, ClientError> {
        let resp = self
            .http
            .get(format!("{}{LIST_PATH}?start={start}&limit={limit}", self.base))
            .bearer_auth(token)
            .send()
            .await
            .map_err(network)?;
        check(resp.status())?;
        let bytes = resp.bytes().await.map_err(network)?;
        serde_json::from_slice(&bytes).map_err(|e| ClientError::Format(format!("Aktivitätenliste: {e}")))
    }

    /// Gewicht und Körperzusammensetzung von `from` bis `to` (Kalendertage, je einschließlich); die ganze Historie
    /// kommt in einem Abruf (gut 1 MB für 14 Jahre).
    pub async fn weight_range(&self, token: &str, from: chrono::NaiveDate, to: chrono::NaiveDate) -> Result<WeightRange, ClientError> {
        let resp = self
            .http
            .get(format!("{}{WEIGHT_PATH}/{from}/{to}?includeAll=true", self.base))
            .bearer_auth(token)
            .send()
            .await
            .map_err(network)?;
        check(resp.status())?;
        let bytes = resp.bytes().await.map_err(network)?;
        serde_json::from_slice(&bytes).map_err(|e| ClientError::Format(format!("Gewicht: {e}")))
    }

    /// Originaldatei der Aktivität (ZIP mit einer FIT, bei als GPX hochgeladenen Aktivitäten mit einer GPX);
    /// höchstens `max_bytes`.
    pub async fn download(&self, token: &str, activity_id: i64, max_bytes: u64) -> Result<Vec<u8>, ClientError> {
        self.fetch(token, &format!("{DOWNLOAD_PATH}/{activity_id}"), max_bytes).await
    }

    /// GPX-Export der Aktivität im Stand von Garmin Connect, also nach einem Kürzen dort; höchstens `max_bytes`.
    pub async fn export_gpx(&self, token: &str, activity_id: i64, max_bytes: u64) -> Result<Vec<u8>, ClientError> {
        self.fetch(token, &format!("{EXPORT_GPX_PATH}/{activity_id}"), max_bytes).await
    }

    async fn fetch(&self, token: &str, path: &str, max_bytes: u64) -> Result<Vec<u8>, ClientError> {
        let mut resp = self.http.get(format!("{}{path}", self.base)).bearer_auth(token).send().await.map_err(network)?;
        check(resp.status())?;
        if resp.content_length().is_some_and(|n| n > max_bytes) {
            return Err(ClientError::Format("Datei größer als die Importgrenze".into()));
        }
        let mut out = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(network)? {
            out.extend_from_slice(&chunk);
            if out.len() as u64 > max_bytes {
                return Err(ClientError::Format("Datei größer als die Importgrenze".into()));
            }
        }
        Ok(out)
    }
}

/// Art der geladenen Aktivitätsdatei; bestimmt die Endung des Dateinamens beim Import.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
    Fit,
    Gpx,
}

impl FileKind {
    pub fn extension(self) -> &'static str {
        match self {
            FileKind::Fit => "fit",
            FileKind::Gpx => "gpx",
        }
    }
}

/// Sieht nach GPX aus: XML mit `<gpx` am Anfang (nach BOM, Leerraum und XML-Kopf).
fn looks_like_gpx(bytes: &[u8]) -> bool {
    let head = &bytes[..bytes.len().min(1024)];
    let text = String::from_utf8_lossy(head);
    let t = text.trim_start_matches('\u{feff}').trim_start();
    t.starts_with("<gpx") || (t.starts_with("<?xml") && t.contains("<gpx"))
}

/// Aktivitätsdatei aus dem Download: schon FIT oder GPX, sonst ZIP mit genau einer `.fit`, ohne FIT mit genau einer
/// `.gpx` (als GPX zu Garmin hochgeladene Aktivitäten, #144).
pub fn extract_activity(bytes: &[u8], max_bytes: u64) -> Result<(Vec<u8>, FileKind), String> {
    if bytes.len() >= 12 && &bytes[8..12] == b".FIT" {
        return Ok((bytes.to_vec(), FileKind::Fit));
    }
    if looks_like_gpx(bytes) {
        return Ok((bytes.to_vec(), FileKind::Gpx));
    }
    if !bytes.starts_with(b"PK") {
        return Err("weder ZIP noch FIT noch GPX".into());
    }
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes)).map_err(|e| format!("ZIP unlesbar: {e}"))?;
    let (mut fits, mut gpxs) = (vec![], vec![]);
    for i in 0..zip.len() {
        let f = zip.by_index_raw(i).map_err(|e| format!("ZIP unlesbar: {e}"))?;
        let name = f.name().map(|n| n.to_ascii_lowercase()).unwrap_or_default();
        if f.is_file() && name.ends_with(".fit") {
            fits.push(i);
        } else if f.is_file() && name.ends_with(".gpx") {
            gpxs.push(i);
        }
    }
    let (i, kind) = match (fits.as_slice(), gpxs.as_slice()) {
        ([i], _) => (*i, FileKind::Fit),
        ([_, _, ..], _) => return Err("ZIP enthält mehr als eine FIT-Datei".into()),
        ([], [i]) => (*i, FileKind::Gpx),
        ([], [_, _, ..]) => return Err("ZIP enthält mehr als eine GPX-Datei".into()),
        ([], []) => return Err("ZIP enthält weder FIT- noch GPX-Datei".into()),
    };
    let f = zip.by_index(i).map_err(|e| format!("ZIP unlesbar: {e}"))?;
    let mut out = Vec::new();
    // Größe beim Entpacken begrenzen, nicht nur nach Angabe im ZIP.
    f.take(max_bytes + 1).read_to_end(&mut out).map_err(|e| format!("ZIP unlesbar: {e}"))?;
    if out.len() as u64 > max_bytes {
        return Err("Aktivitätsdatei größer als die Importgrenze".into());
    }
    Ok((out, kind))
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;

    fn zip_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut buf = std::io::Cursor::new(Vec::new());
        {
            let mut w = zip::ZipWriter::new(&mut buf);
            let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
            for (name, data) in files {
                w.start_file(*name, opts).unwrap();
                w.write_all(data).unwrap();
            }
            w.finish().unwrap();
        }
        buf.into_inner()
    }

    #[test]
    fn extracts_single_fit() {
        let z = zip_of(&[("123_ACTIVITY.fit", b"0123456789abcdef")]);
        assert_eq!(extract_activity(&z, 1000).unwrap(), (b"0123456789abcdef".to_vec(), FileKind::Fit));
    }

    #[test]
    fn extracts_gpx_without_fit_and_prefers_fit() {
        let gpx: &[u8] = b"<?xml version=\"1.0\"?><gpx version=\"1.1\"></gpx>";
        assert_eq!(extract_activity(&zip_of(&[("123.gpx", gpx)]), 1000).unwrap(), (gpx.to_vec(), FileKind::Gpx));
        let both = zip_of(&[("123.gpx", gpx), ("123_ACTIVITY.fit", b"fit")]);
        assert_eq!(extract_activity(&both, 1000).unwrap().1, FileKind::Fit);
        assert_eq!(extract_activity(gpx, 1000).unwrap(), (gpx.to_vec(), FileKind::Gpx), "GPX-Export kommt ohne ZIP");
    }

    #[test]
    fn rejects_missing_double_and_oversized() {
        assert!(extract_activity(&zip_of(&[("a.txt", b"x")]), 1000).unwrap_err().contains("weder FIT- noch GPX"));
        assert!(extract_activity(&zip_of(&[("a.fit", b"x"), ("b.FIT", b"y")]), 1000).unwrap_err().contains("mehr als eine FIT"));
        assert!(extract_activity(&zip_of(&[("a.gpx", b"x"), ("b.gpx", b"y")]), 1000).unwrap_err().contains("mehr als eine GPX"));
        assert!(extract_activity(&zip_of(&[("a.fit", &[0u8; 100])]), 10).unwrap_err().contains("größer"));
        assert!(extract_activity(b"hello world!", 1000).is_err());
    }

    #[test]
    fn passes_plain_fit() {
        let mut fit = vec![14u8, 0x10, 0, 0, 0, 0, 0, 0];
        fit.extend_from_slice(b".FIT");
        assert_eq!(extract_activity(&fit, 1000).unwrap(), (fit, FileKind::Fit));
    }

    #[test]
    fn weight_range_reads_garmin_fields() {
        let w: WeightRange = serde_json::from_str(
            r#"{"dailyWeightSummaries":[{"summaryDate":"2026-12-01","numOfWeightEntries":1,"allWeightMetrics":[
              {"samplePk":1764570000123,"date":1764573000000,"calendarDate":"2026-12-01","weight":81300.0,"bmi":24.5,
               "bodyFat":18.2,"bodyWater":59.1,"boneMass":3400,"muscleMass":61200,"visceralFat":null,
               "sourceType":"INDEX_SCALE","timestampGMT":1764569400000,"weightDelta":-200.0}]},
              {"allWeightMetrics":[{"samplePk":7,"date":1340000000000,"weight":84000.0,"timestampGMT":null,"bodyFat":null}]}],
             "totalAverage":{}}"#,
        )
        .unwrap();
        let m = &w.days[0].metrics[0];
        assert_eq!(
            (m.sample_pk, m.weight, m.muscle_mass, m.source_type.as_deref()),
            (Some(1764570000123), Some(81300.0), Some(61200.0), Some("INDEX_SCALE"))
        );
        let old = &w.days[1].metrics[0];
        assert_eq!((old.timestamp_gmt, old.body_fat, old.date), (None, None, Some(1340000000000)));
    }

    #[test]
    fn list_entry_reads_garmin_fields() {
        let e: Vec<ListEntry> = serde_json::from_str(
            r#"[{"activityId": 24814633380, "beginTimestamp": 1792653637000, "activityType": {"typeId": 10, "typeKey": "road_biking"}, "x": 1}]"#,
        )
        .unwrap();
        assert_eq!(e[0].activity_id, 24814633380);
        assert_eq!(e[0].type_key(), Some("road_biking"));
    }
}
