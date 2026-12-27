# RFC-0011: Sicherheit und Zugriff

Status: Konsolidierte Regeln, 2026-10-29 (Piggy 006).

## Betriebsgrenze

Ein Benutzer/Haushalt/eigener Rechner (Windows-PC oder Docker-Host, RFC-0005). V1 ausschließlich LAN/VPN, kein direkter Internetzugriff auf TrackCraft. Keine Router-Portfreigabe oder öffentlich zugängliche Proxyroute. Jeder Zugriff über den Browser erlaubt Lesen, Ändern und Löschen; Zugänge für externe Programme lesen nur (Abschnitt „Zugänge“).

Kein App-Login, keine Passwortverwaltung, Login-Sessions oder Rollen in V1. Der feste Benutzer in `users` mit TOML-Profil und Besitzer-/Erstellerreferenzen ist ein Datenobjekt, kein authentifiziertes Konto. Keine Benutzerauswahl; Profil nicht in UI editierbar. Argon2, Authentik, Keycloak, OIDC, Passkeys/MFA sind spätere Optionen, keine Implementierungspflichten für V1.

## Transport, Dienst und Container

HTTPS für alle regulären LAN-/VPN-Clients. Unter Windows terminiert das Backend TLS selbst (rustls, TLS 1.2 und 1.3, Zertifikat aus `[tls]`, RFC-0021), unter Docker der Reverse Proxy. Clientvertrauen, lokale Namensauflösung, Ausstellung/Erneuerung dokumentieren; dauerhafte Zertifikatswarnungs-Ausnahme kein regulärer Betrieb. Der private Schlüssel ist nur für das Dienstkonto lesbar und liegt nicht in der Sicherung; die TOML-Referenzkopie enthält nur die Pfade. Die eigene TrackCraft-CA (RFC-0005) ist per Namensbeschränkung auf die Heimnetz-Namen begrenzt, ihr Schlüssel ist nur für Administratoren lesbar und dem Dienst nicht zugänglich. Wer der CA auf einem Gerät vertraut, vertraut damit nur Zertifikaten für diese Namen.

Windows: Dienstkonto `NT SERVICE\TrackCraft` ohne Administratorrechte, Schreibrecht nur auf Daten- und Sicherungsordner, Konfiguration und Programmordner nur lesbar. Eingehende Firewallregel nur für den TLS-Port, nur `trackcraft.exe`, nur Profil „Privat“. Kein HTTP-Port.

Docker: Backendport nicht direkt veröffentlichen, interne Containerverbindung darf HTTP. Non-root, Least Privilege, soweit möglich readonly Filesystem. Konfiguration readonly, Zugriff auf Daten-/Sicherungs-Volumes nur soweit erforderlich.

## Daten und externe Dienste

Positions-, Aktivitäts- und Gesundheitsdaten lokal; keine Telemetrie oder externe Trainingssynchronisation. Externe Hintergrundkarte ausdrücklich erlaubt, Internet nötig; IP/Kartenausschnitte beim Anbieter können betrachtete Orte verraten. Kein Upload vollständiger Aktivitätstracks dafür. OSM-Standardkarte gemäß Nutzungsrichtlinie, Attribution Pflicht. Ortsvorschlag (RFC-0017): Ohne eigenen Treffer fragt das Backend OpenStreetMap Nominatim mit der auf gut 10 m gerundeten Startkoordinate einer Aktivität; abschaltbar unter Einstellungen → Orte.

PWA keine dauerhafte Offline-Trainings-/API-Kopie auf Clients, nur statische UI-Assets. Flüchtiger Arbeitsspeichercache bleibt möglich.

Geheimnisse (#10, z. B. der persönliche Garmin-Schlüssel; später weitere Zugänge) liegen nur verschlüsselt in der Datenbank: AES-256-GCM, je Wert eine eigene Nonce, der Zweck des Werts (`garmin.api_key`) als zusätzliche Daten. Den Schlüssel enthält eine eigene Datei, Vorgabe `secrets.key` neben `trackcraft.toml` (`[secrets] key_file`, RFC-0021), nur für Administratoren und den Dienst lesbar. Das Setup legt sie an (Linux `root:trackcraft` 0640, Windows SYSTEM/Administratoren und Lesen für den Dienst), sonst der erste Start, wenn der Ordner beschreibbar ist. Sie gehört nie in eine Sicherung oder einen Export. Fehlt sie und lässt sie sich nicht anlegen, startet TrackCraft trotzdem: Geheimnisse lassen sich dann nicht speichern (`secrets_unavailable`, Warnung in `GET /system`). Passt ein gespeicherter Wert nicht zur Schlüsseldatei (z. B. nach Wiederherstellung auf einem anderen Rechner), meldet die Oberfläche das, der Garmin-Abruf ruht, bis der Schlüssel neu eingetragen ist (`garmin_key_unreadable`). Klartext aus der Zeit vor #10 wird beim Start verschlüsselt und dabei überschrieben (`secure_delete`, WAL geleert); ältere Sicherungen enthalten ihn noch.

Sicherung unverschlüsselt einschließlich TOML-Referenzkopie und Benutzerprofil (nur Anzeigename); Geheimnisse darin nur verschlüsselt, die Schlüsseldatei nie. Sicherungsziel (USB-Datenträger, zweite Platte oder Netzwerkfreigabe) physisch und zugriffsseitig schützen, Verlust-/Lesbarkeitsrisiko dokumentieren. HTTPS bleibt davon unberührt. Profilangaben nur soweit für die UI benötigt ausgeben, Logredaktion ausdrücklich auch dafür vorsehen.

## Eingaben und Operationen

Request-/Typ-/Bereichsvalidierung, keine internen Fehlerdetails an Clients. FIT/GPX-Uploads auf Format, Struktur und Ressourcen prüfen; Limits 50 MB je Datei und 100.000 Punkte je Aktivität (TOML). Abgewiesene Dateien nicht aufbewahren.

- **XML (GPX)**: Eine Datei mit `<!DOCTYPE` wird abgewiesen, GPX braucht keine DTD. Externe Entitäten und Netzwerkzugriffe werden nie aufgelöst, erlaubt sind nur die fünf vordefinierten Entitäten und Zeichenreferenzen. Damit sind XXE und Entitätsexpansion ausgeschlossen.
- **Dateipfade**: Der Dateiname des Uploads (`import_jobs.original_filename`) dient nur der Anzeige und dem Log und wird nie Teil eines Pfads. Originale werden unter einem serverseitig erzeugten Namen aus `sha256` und Format abgelegt (`original_files.relative_path`). Jeder Pfad aus Datenbank oder Sicherung muss relativ sein, darf kein `..` enthalten und muss nach dem Auflösen unter dem Archiv-Basispfad liegen (ADR-0011), sonst bricht die Operation ab.

Keine beliebige Serverpfadauswahl bei Restore; Auswahl auf konfiguriertes Verzeichnis begrenzen. Untrusted Sicherungen vor Anwendung auf Integrität/Kompatibilität und sichere Pfade prüfen. Ältere/nicht vergleichbare Stände verlangen Warnung/Bestätigung; kein ungeprüftes Restore.

Audit für Import, Ersetzen, Löschen, Backup, Restore; V1 hat keine Loginereignisse. Ablage in der Tabelle `audit_log` (RFC-0001), eine Zeile je Ereignis mit Zeitpunkt, Aktion, Objekt, Ergebnis (`ok`, `failed`) und kurzen Details als JSON (z. B. Importvorgang, Session, Dateiname), geschrieben in derselben Transaktion wie die Änderung. Aufbewahrung ein Jahr (C11). Die Tabelle ist Teil der Datenbank und damit der Sicherung. Keine Tokens, Passwörter oder Sessioncookies loggen.

## Browserschutz

Festgelegt am 01.11.2026. Ohne Login muss die Anwendung selbst unerwünschte Requests aus dem Browser abwehren, LAN allein schützt nicht. Bedrohung ist eine fremde Webseite, die ein Benutzer im LAN oder über VPN öffnet:

- **CSRF**: Die Seite löst Requests an TrackCraft aus, z. B. einen `multipart`-Upload per Formular oder ein `DELETE` per `fetch`.
- **DNS-Rebinding**: Die Seite lässt ihren eigenen Namen auf die Adresse des TrackCraft-Rechners zeigen und kann Antworten dann als eigene Herkunft lesen.

Andere Geräte im Netz sind hier nicht Angreifer, die Vertrauensgrenze bleibt das Netz (ADR-0012).

**Erlaubte Herkunft**: `[server] allowed_origins` (RFC-0021) nennt die Adressen, unter denen TrackCraft im Browser aufgerufen wird, z. B. `https://trackcraft.home.arpa`. Nur sie gelten als eigene Herkunft.

**Prüfungen im Backend** für jeden Request unter `/api/v1`, vor dem Routing:

1. **Host**: Der `Host`-Header muss Host und Port einer erlaubten Herkunft entsprechen, sonst 403 `host_not_allowed`. Das verhindert DNS-Rebinding, auch über einen Zugang ohne TLS-Namensprüfung. Ausgenommen sind `GET /health` und `GET /ready` für den Container-Healthcheck. Unter Windows gilt die Prüfung auch für die ausgelieferten Frontend-Dateien.
2. **Fetch-Metadaten**: Ist `Sec-Fetch-Site` gesetzt und weder `same-origin` noch `none`, wird der Request mit 403 `origin_not_allowed` abgewiesen, auch beim Lesen.
3. **Origin**: `POST`, `PATCH` und `DELETE` brauchen einen `Origin`-Header aus `allowed_origins`, sonst 403 `origin_not_allowed`. Ein fehlender `Origin` wird abgewiesen. Browser senden ihn bei diesen Methoden immer. Anfragen mit `Authorization`-Header (Zugänge) überspringen die Schritte 2 bis 4; für sie gilt Abschnitt „Zugänge“.
4. **Content-Type**: JSON-Bodys nur als `application/json`, `multipart/form-data` nur beim Upload (`POST /activities/import`), sonst 415 `unsupported_media_type`. Ein HTML-Formular kann damit keinen JSON-Request nachbilden.
5. `GET` und `HEAD` ändern nie etwas.

**Kein CORS**: Backend, Nginx und Reverse Proxy (soweit vorhanden) senden keine `Access-Control-Allow-*`-Header, ein Preflight (`OPTIONS`) erhält keine Freigabe. Fremde Seiten können Antworten nicht lesen.

**Kein CSRF-Token und kein Cookie**: Ohne Sitzung gibt es nichts, was ein Token binden könnte. Die Prüfung von Host und Origin ersetzt es.

**Security-Header**: Sie gelten auf beiden Plattformen gleich und stehen nur hier. Unter Windows setzt das Backend sie auf alle Antworten (Frontend-Dateien, API, Fehler), unter Docker Nginx im Frontend-Container, auch auf weitergeleitete API-Antworten (RFC-0005):

| Header | Wert |
| :--- | :--- |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: https:; connect-src 'self'; font-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'` |
| `Strict-Transport-Security` | `max-age=31536000` |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=()` |

Das Backend setzt auf API-Antworten zusätzlich `Cache-Control: no-store` (keine dauerhafte API-Kopie im Client), `Cross-Origin-Resource-Policy: same-origin` und `X-Content-Type-Options: nosniff`, damit der Schutz unter Docker nicht allein an Nginx hängt.

Begründungen:

- **`img-src https:`** statt nur des Kartenhosts: Die Tile-URL steht in der TOML, die nur das Backend liest, Nginx liefert feste Header. Damit beide Plattformen dieselbe CSP haben, gilt das auch unter Windows. Fremde Bilder führen keinen Code aus, `script-src` und `connect-src` bleiben auf `'self'`. Eine Beschränkung auf den Kartenhost ist eine spätere Option.
- **`style-src 'self'`**: Leaflet und Recharts setzen Stile per Skript, das erlaubt die CSP. Braucht eine Bibliothek trotzdem Inline-Stile, wird die Ausnahme hier mit Grund ergänzt. `'unsafe-inline'` und `'unsafe-eval'` für Skripte sind ausgeschlossen.
- **`Referrer-Policy`**: Beim Laden der Kacheln sieht der Kartenanbieter nur die Herkunft (den Namen der TrackCraft-Adresse), keine Seitenpfade. Die OSM-Nutzungsrichtlinie verlangt einen gültigen Referer, deshalb nicht `no-referrer`.
- **HSTS** ohne `includeSubDomains` und `preload`, weil der Name im Heimnetz liegt.

## Zugänge

Festgelegt am 19./20.12.2026 (#150). Programme außerhalb des Browsers (MCP-Server #8, Home-Assistant-Integration #151) bekommen einen eigenen **Zugang**: Name, Token, freigegebene Bereiche und die Unterschalter Herzfrequenz und „Darf planen“. Verwaltet wird er in den Einstellungen unter „Zugänge“ über `/access-tokens`; diese Operationen sind selbst nur aus dem Browser erreichbar.

**Token**: `tc_` und 64 Hexziffern aus der Zufallsquelle des Systems, als `Authorization: Bearer <Token>`. Es wird nur beim Anlegen einmal angezeigt und nur als SHA-256 gespeichert, dazu die letzten vier Zeichen zum Wiedererkennen. Widerrufen = Zugang löschen; das Token gilt sofort nicht mehr. Ein fehlendes, falsch aufgebautes oder unbekanntes Token antwortet 401 `token_invalid`. Tokens stehen nie im Log und nie im Audit-Protokoll.

**Einrichtungscode** (#151, Uli 27.12.2026): Beim Anlegen zeigt TrackCraft neben dem Token einen Code für die Home-Assistant-Integration, damit niemand Adresse, Token und CA-Zertifikat einzeln übertragen muss. Aufbau: `tcsetup1.` und das base64url (ohne `=`) eines JSON-Objekts mit `url`, `token` und `ca` (PEM oder `null`). Er enthält das Token, ist also genauso vertraulich, und wird wie dieses nur einmal angezeigt, nie gespeichert und nie protokolliert.

- `url` ist die Adresse, unter der der Browser TrackCraft gerade benutzt. Ist das `localhost`, nimmt TrackCraft den ersten anderen Namen aus `allowed_origins`, weil `localhost` auf einem anderen Gerät ins Leere führt.
- `ca` ist die selbst signierte CA aus der Kette in `[tls] cert_file`, die das Serverzertifikat ausgestellt hat (`setup` legt sie dort ab). Ein öffentliches Zertifikat hat keine solche CA in der Datei; dann bleibt `ca` leer und es gelten die öffentlichen Stellen. Hinter einem Reverse Proxy kennt TrackCraft das Zertifikat nicht; eine eigene CA wird dann von Hand eingetragen.
- Ein neues Format bekommt eine neue Nummer im Präfix.

**Browserschutz**: Die Host-Prüfung gilt weiter, ein Programm muss TrackCraft also unter einem Namen aus `allowed_origins` aufrufen, nicht per IP. Fetch-Metadaten, `Origin` und Content-Type prüft der Browserschutz bei Anfragen mit `Authorization` nicht: Programme senden sie nicht, und eine fremde Webseite kann den Header ohne CORS-Freigabe nicht setzen. Das Token prüft das Backend nach dem Routing, weil der Bereich an der Pfadvorlage hängt.

**Lesend, außer Planung**: Jede andere Methode als `GET` oder `HEAD` antwortet 403 `access_read_only`. Einzige Ausnahme ist der Schalter **„Darf planen“** (`plan_write`, Vorgabe aus, #180, Uli 27.12.2026): Zusammen mit dem Bereich Plan darf der Zugang `POST /plan/units` sowie `PATCH` und `DELETE /plan/units/{id}`. Dabei gilt:

- Nur einzelne Einheiten: `repeat` und `scope=following` antworten 403 `access_single_unit_only`. An einer Einheit einer Serie ändert sich nur diese eine.
- Mit einer Aktivität verknüpfte Einheiten bleiben gesperrt (403 `access_unit_done`).
- Ziele, Vorlagen, Planungshilfe, Verknüpfen und alles außerhalb des Plans bleiben ohne Schreibzugriff.
- Jede geschriebene Einheit steht einzeln im Audit-Protokoll (Aktion `access`, Ergebnis `ok`; Operation, Kennung, Datum und Titel, beim Löschen der Stand davor).

**Bereiche** entsprechen den Hauptmenüpunkten. Erreichbar ist nur, was hier steht; alles andere antwortet 403 `access_not_allowed`, darunter Tracks, Originale, GPX, Export, Sicherung, Wiederherstellung, Garmin, alle Einstellungen und `/access-tokens`. `GET /health`, `GET /version` und `GET /access` (der eigene Zugang, #8) sind für jeden Zugang offen.

| Bereich | Operationen |
| :--- | :--- |
| Aktivitäten (`activities`) | `GET /activities`, `GET /activities/{id}`, `GET /sub-sports` |
| Segmente (`segments`) | `GET /segments?kind=segment`, `GET /segments/{id}`, `…/leaderboard`, `…/attempts` für Segmente |
| Strecken (`routes`) | dieselben Operationen für Strecken (`kind=route`) |
| Statistik (`statistics`) | `GET /stats`, `GET /stats/periods`, `GET /stats/dashboard` |
| Form (`form`) | `GET /form`, `GET /seasons`, `GET /seasons/{id}` |
| Plan (`plan`) | `GET /plan`, `GET /plan/goals`, `GET /plan/goals/{id}`, `GET /plan/units/{id}` |
| Gesundheit (`health`) | `GET /body-measurements` |

Ob `/segments/{id}…` zu Segmenten oder Strecken gehört, entscheidet die Art des Segments. `GET /segments` ohne `kind` liefert beides und braucht deshalb beide Bereiche, sonst 403 `access_kind_required`. Ein nicht freigegebener Bereich antwortet 403 `access_area_not_granted`. **Module gelten mit**: Ist Form, Plan oder Gesundheit als Modul aus, antwortet der Bereich für alle Zugänge 403 `access_area_disabled`. Die Ähnlichkeitssuche `POST /segments/similar` gehört zum Dialog „Strecke erstellen“ und ist kein Bereich.

**Keine Koordinaten**: Objekte mit `lat` und `lon` (Start und Ziel von Segmenten und Strecken) sind in Antworten an Zugänge `null`, ohne Schalter. Ortsnamen bleiben.

**Unterschalter Herzfrequenz** (Vorgabe aus): Ist er aus, sind Ø/max HF, Herkunft der HF, gemessene Belastung (TRIMP, `load` als Zahl, `load_method`, `training_load`), Zeit in HF-Zonen und die Ist-Werte verknüpfter Plan-Einheiten in allen Antworten `null`. Geplante Belastung, Leistungszonen und die Kurven des Bereichs Form bleiben; Fitness, Ermüdung und Form sind ohne Belastung nicht darstellbar, wer Form freigibt, gibt sie mit.

**Protokoll** (Uli 20.12.2026): Zugelassene Anfragen zählt die Tabelle `access_usage` je Zugang, Operation (Methode und Pfadvorlage) und lokalem Tag mit Anzahl und erstem/letztem Zeitpunkt, dazu `last_used_at` am Zugang; eine Zeile je Anfrage wäre bei minütlicher Abfrage durch Home Assistant über 500.000 Zeilen im Jahr. Die Nutzung ist nicht sicherungsrelevant und wird nach einem Jahr gelöscht. Abgewiesene Anfragen (401, 403) stehen einzeln im Audit-Protokoll (Aktion `access`, Objekt `access_token`, Operation, Status, Code), ohne Antwortinhalt.

**Einstellungen in der Datenbank** (`access_tokens`), nicht in der TOML; Anlegen, Ändern und Widerrufen sind sicherungsrelevant. Eine Wiederherstellung bringt die Zugänge im Stand der Sicherung zurück. Später gehören Zugänge einem Benutzer (#39).

**MCP-Server** (#8, Uli 20.12.2026): `trackcraft mcp --url https://<name>` läuft auf dem Rechner des KI-Assistenten als MCP-Server über stdio und arbeitet nur über diese API, mit dem Token aus der Umgebungsvariable `TRACKCRAFT_TOKEN` (nicht auf der Kommandozeile, damit es nicht in Prozesslisten steht). Das Zertifikat prüft der Zertifikatsspeicher des Systems, nicht die eingebauten öffentlichen Wurzeln; dort steht die TrackCraft-CA nach der Einrichtung. `http://` nimmt der Befehl nur für `localhost`, `127.0.0.1` und `::1` an, das Token verlässt den Rechner dann nicht. `GET /access` nennt einem Token den eigenen Zugang (Bereiche, davon nutzbare, Herzfrequenz, ob er planen darf, Module, Zeitzone); der Server bietet nur Werkzeuge der nutzbaren Bereiche an, `plan_create`, `plan_update` und `plan_delete` nur mit „Darf planen“. Ändern und Löschen tragen `destructiveHint`, damit der Client nachfragen kann. Die Antworten kürzt er auf Kennzahlen mit Einheit im Feldnamen. Was der Assistent liest, geht an dessen Anbieter; deshalb ein eigener Zugang je Assistent. Anleitung: `docs/anleitungen/ki-assistent.md`.
