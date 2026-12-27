//! Einrichtungscode für die Home-Assistant-Integration (#151, RFC-0011 „Zugänge“): Adresse, Token und CA in einem Text.
//! Er ist so vertraulich wie das Token und steht nur in der Antwort beim Anlegen eines Zugangs.

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};

use crate::cert;
use crate::config::{Origin, Validated};

/// Präfix mit Formatnummer.
pub const PREFIX: &str = "tcsetup1.";

/// `setup` in der Antwort von `POST /access-tokens`. `browser` ist die Herkunft der Anfrage.
pub fn for_access(cfg: &Validated, browser: Option<&str>, token: &str) -> Value {
    let url = address(&cfg.origins, browser);
    let ca = cfg.raw.tls.as_ref().and_then(|tls| std::fs::read_to_string(&tls.cert_file).ok()).and_then(|pem| cert::own_ca(&pem));
    json!({ "code": encode(url, token, ca.as_deref()), "url": url, "ca_included": ca.is_some() })
}

/// Adresse für ein anderes Gerät: die des Browsers, statt `localhost` der erste andere Name.
fn address<'a>(origins: &'a [Origin], browser: Option<&str>) -> &'a str {
    let current = origins.iter().find(|o| Some(o.origin.as_str()) == browser && o.host != "localhost");
    let network = || origins.iter().find(|o| o.host != "localhost");
    current.or_else(network).or(origins.first()).map(|o| o.origin.as_str()).unwrap_or_default()
}

fn encode(url: &str, token: &str, ca: Option<&str>) -> String {
    format!("{PREFIX}{}", URL_SAFE_NO_PAD.encode(json!({ "url": url, "token": token, "ca": ca }).to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin(host: &str) -> Origin {
        Origin { origin: format!("https://{host}"), host: host.into(), port: 443 }
    }

    #[test]
    fn address_works_from_another_device() {
        let all = [origin("localhost"), origin("trackcraft.home.arpa"), origin("rad.home.arpa")];
        assert_eq!(address(&all, Some("https://rad.home.arpa")), "https://rad.home.arpa");
        assert_eq!(address(&all, Some("https://localhost")), "https://trackcraft.home.arpa");
        assert_eq!(address(&all, None), "https://trackcraft.home.arpa");
        assert_eq!(address(&all[..1], Some("https://localhost")), "https://localhost");
    }
}
