<p align="center"><img src="docs/assets/trackcraft-icon.svg" width="96" alt="TrackCraft"></p>

# TrackCraft

<p align="center"><b>Eigene Segmente und Bestenlisten wie bei Strava – rückwirkend über alle Aktivitäten, mit Garmin-Import, ohne Cloud und ohne Abo.</b></p>

<p align="center"><a href="README.en.md">English</a> · <a href="#ausprobieren">In zwei Minuten ausprobieren</a> · <a href="#installation">Installation</a> · <a href="#häufige-fragen">Häufige Fragen</a></p>

**Deine Trainingsdaten auf deinem eigenen Rechner.** TrackCraft ist eine selbst gehostete Trainingsplattform für FIT- und GPX-Dateien: Aktivitäten importieren, auf der Karte ansehen, eigene Segmente und Strecken anlegen, Bestzeiten über Jahre und Saisons verfolgen, Puls und Leistung in Zonen auswerten, Belastung, Form und Gewicht beobachten und das Training bis zum nächsten Ziel planen. Ohne Cloud, ohne Konto, im eigenen Heimnetz.

Stand: Version 1.5. Die Oberfläche gibt es auf Deutsch und Englisch, metrisch oder imperial (Einstellungen → Darstellung, Datum und Zahlen getrennt wählbar), die Betriebsanleitungen auf Deutsch und Englisch, die Spezifikation auf Deutsch. TrackCraft ist für **eine Person** im eigenen Heimnetz gedacht und hat bewusst **kein Login** (siehe [Sicherheit](#sicherheit-nur-fürs-heimnetz)).

**Ausprobieren ohne Installation:** Die [Demo](#ausprobieren) mit erfundenen Mallorca-Daten läuft unter Windows per Doppelklick oder mit einem `docker compose`-Befehl.

<p align="center"><img src="docs/screenshots/segment-erstellen.gif" width="720" alt="Animation: Beim Segment-Erstellen auf einer Fahrt blättert man durch die vorgeschlagenen Anstiege und Abfahrten, wählt den Anstieg nach Lluc und legt ihn als Segment an. TrackCraft wertet alle Aktivitäten aus und zeigt die Bestzeiten-Entwicklung."></p>
<p align="center"><sub>Vorgeschlagenen Anstieg wählen (oder selbst markieren), anlegen, fertig: TrackCraft findet das Segment sofort in allen bisherigen Fahrten.</sub></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/aktivitaet-dunkel.png">
  <img src="docs/screenshots/aktivitaet-hell.png" alt="Aktivitätsdetail einer Rennradfahrt mit Kennzahlen samt Leistung, Karte und Verlauf von Höhe und Leistung mit Leistungszonen">
</picture>

| Segment mit Bestenliste | Statistik |
| :---: | :---: |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/segment-dunkel.png"><img src="docs/screenshots/segment-hell.png" alt="Segment Sa Calobra mit Karte, Höhenprofil und Bestzeiten"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/statistik-dunkel.png"><img src="docs/screenshots/statistik-hell.png" alt="Statistik mit Saisons, Monatsdistanz und Verteilung je Sportklasse"></picture> |
| **Dashboard** | **Aktivitätenliste** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-dunkel.png"><img src="docs/screenshots/dashboard-hell.png" alt="Dashboard mit letzten Aktivitäten, Woche, Form, nächstem Ziel, Monat und Jahr"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/aktivitaeten-dunkel.png"><img src="docs/screenshots/aktivitaeten-hell.png" alt="Aktivitätenliste mit Filtern und Summen"></picture> |
| **Form** | **Plan** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/form-dunkel.png"><img src="docs/screenshots/form-hell.png" alt="Formkurve mit Fitness, Ermüdung und Form samt Vorschau"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/plan-dunkel.png"><img src="docs/screenshots/plan-hell.png" alt="Trainingsplan im Kalender mit erledigten und geplanten Einheiten und einem Ziel"></picture> |
| **MTB-Tour mit Pulszonen** | **Gesundheit** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/aktivitaet-mtb-dunkel.png"><img src="docs/screenshots/aktivitaet-mtb-hell.png" alt="MTB-Tour: Karte in den Farben der Pulszonen, Verlauf mit Zonenbändern und Zeit je Zone"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/gesundheit-dunkel.png"><img src="docs/screenshots/gesundheit-hell.png" alt="Seite Gesundheit mit Kacheln und Gewichtsverlauf samt Trend"></picture> |

Alle Bilder zeigen erfundene Beispieldaten auf Mallorca ([scripts/demo](scripts/demo/README.md)); eine Tablet-Ansicht liegt unter [docs/screenshots](docs/screenshots).

## Was TrackCraft heute kann

**Import**
- FIT- und GPX-Dateien per Drag-and-drop, viele auf einmal; Dateien ohne Konflikt werden ohne Rückfrage gespeichert.
- Erkennt Duplikate, korrigiert falsche Gerätezeiten und merkt sich abgelehnte Dateien.
- Filtert GPS-Ausreißer, glättet die Höhe und erkennt Fahrten im Auto oder Zug: Solche Aktivitäten werden importiert und markiert und zählen erst in Auswertungen, wenn sie zugeschnitten oder als „kein Fahrzeug“ bestätigt sind. Die Liste zeigt sie auf Wunsch allein („Nur mit Fahrzeug“).
- Liest auch FIT-Dateien mit falscher Prüfsumme, solange sie lesbar sind.
- Übernimmt Herzfrequenz, Leistung (Watt) und Trittfrequenz aus FIT und GPX; schon vorhandene Aktivitäten bekommen Leistung und Trittfrequenz beim Update einmalig aus den gespeicherten Originalen nachgelesen.
- **Umzug von Strava:** den Datenexport von Strava als ganzes ZIP hochladen (auch gepackte `.gz`-Dateien); Sportart, Titel und Beschreibung kommen mit ([Anleitung](docs/anleitungen/strava.md)).
- **Garmin Connect:** holt mit der persönlichen Garmin-API alle Aktivitäten ab einem Startdatum und danach regelmäßig die neuen (mit Fortschrittsanzeige), auf Wunsch auch Gewicht und Körperwerte; als GPX hochgeladene und in Garmin gekürzte Aktivitäten kommen ebenfalls mit. Name und Beschreibung aus Garmin Connect werden übernommen, ein in TrackCraft vergebener Titel bleibt.

**Aktivitäten**
- Liste mit Filtern (Sportklasse, Zeitraum, Saison, Strecke) und Summenzeile, nach jeder Spalte sortierbar (auch Titel, Geschwindigkeit, Puls, Ø Leistung und TSS); Export als CSV über das Menü „⋯“.
- Detailseite mit Kennzahlen, Karte (OpenStreetMap) und Verlauf mit zwei wählbaren Kurven (Höhe, Geschwindigkeit, Puls, Leistung, Trittfrequenz), Karte und Verlauf mit gemeinsamer Markierung; Glättung je Werteklasse (ungeglättet, leicht, stark), im Vergleich ebenso; Karten am PC und Tablet auch im Vollbild.
- **Zonen:** farbige Puls- oder Leistungszonen hinter der Kurve und die Zeit je Zone darunter, auch für einen herangezoomten Ausschnitt; die Karte zeigt die Linie dann in den Zonenfarben. Den Ausschnitt wählt man über eine Schiene mit Griffen unter dem Diagramm, auch per Touch, die Karte hebt ihn hervor.
- **Leistung:** Kacheln mit Ø und max. Leistung, NP, Arbeit (kJ), IF und TSS sowie Ø Trittfrequenz (beim Laufen Schrittfrequenz).
- Titel, Sportart, Ort, Beschreibung und Zeit bearbeiten; ein leerer Ort wird aus deinen anderen Aktivitäten oder per OpenStreetMap vorgeschlagen, ein Titel auf Knopfdruck aus der erkannten Strecke oder sehr ähnlichen Aktivitäten. Löschen mit Vorschau, was dabei wegfällt.
- Zwei ähnliche Aktivitäten vergleichen: Kacheln mit dem Unterschied, beide Tracks auf einer Karte mit den gemeinsamen Segmenten daneben, Diagramm beider Aktivitäten über der Distanz synchron zur Karte, mit Pulszonen und auch für Leistung und Trittfrequenz.
- Track zuschneiden: Start oder Ende abschneiden (Aufzeichnung im Auto vergessen) oder einen Abschnitt als Lücke ausschneiden; nur Punkte wegnehmen, sichtbar markiert, jederzeit zurücknehmbar. Das Profil zeigt dabei Höhe oder Geschwindigkeit über Zeit oder Distanz und zoomt auf die Auswahl; ein erkannter Fahrzeugabschnitt ist hervorgehoben und lässt sich mit einem Klick auswählen.
- **Bewegungszeit:** Pausen werden erkannt und zählen nicht im Schnitt, in Summen und im Plan; die Gesamtzeit steht daneben.
- Aktivitäten zusammenfügen: versehentlich gestoppt und neu gestartet? Den direkten Nachfolger anhängen, auch mehrmals; die Pause zählt nicht, ein Segment über die Stoppstelle wird gefunden, „Wieder trennen“ macht alles rückgängig.
- Zuschneiden, Zusammenfügen und Höhe korrigieren starten im Bearbeiten-Dialog; wer abbricht, landet wieder dort.
- **Höhe korrigieren:** fehlende oder ungenaue GPS-Höhen auf Wunsch durch das Höhenmodell Copernicus GLO-30 ersetzen oder beim Barometer den Verlauf behalten und nur den Versatz am Start angleichen, mit Vorschau; die Originaldatei bleibt unverändert, die Korrektur lässt sich zurücknehmen.
- Sportklassen Radfahren, E-Bike, Laufen, Skifahren, Schwimmen und Studio, Untertypen (z. B. Rennrad, MTB, Trail) in der Oberfläche pflegbar.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/vergleich-dunkel.png"><img src="docs/screenshots/vergleich-hell.png" width="720" alt="Vergleich zweier Fahrten: Kacheln mit dem Unterschied, beide Tracks auf einer Karte, gemeinsame Segmente daneben und Diagramm über der Distanz"></picture></p>

**Segmente und Strecken**
- Abschnitt direkt auf der Karte einer Aktivität markieren und als Segment oder ganze Strecke speichern, auch auf dem Tablet per Touch.
- **Vorschläge:** Beim Anlegen eines Segments schlägt TrackCraft die Anstiege der Aktivität vor (ab 1 km, 50 Höhenmetern und 3 % Steigung), bei Rad, E-Bike und Ski auch die Abfahrten; mit ◀ ▶ blättern, schon vorhandene Segmente werden übersprungen.
- TrackCraft findet jedes Segment in allen bisherigen und künftigen Aktivitäten wieder, auch bei GPS-Versatz und Lücken.
- Bestenlisten gesamt, je Jahr und je Saison, mit Plakette für die Saisonbestzeit, Verlaufsdiagramm und Belastung je Versuch.
- Segmentliste nach jeder Spalte sortierbar (Kategorie, Steigung, Anzahl Versuche, Bestzeit, letzter Versuch …).
- Erkennt Rundkurse und warnt, wenn eine neue Strecke einer vorhandenen gleicht.
- Nicht gewertete Versuche (z. B. mit einem Abstecher) stehen nicht in der Bestenliste; der **Prüfmodus** legt sie auf der Karte über die Referenz und zeigt, wo und wie weit sie abweichen. Weicht ein Versuch nur minimal ab (höchstens 1 % der Länge, mindestens 100 m, einstellbar), lässt er sich mit **Trotzdem werten** von Hand in die Bestenliste nehmen und wieder herausnehmen.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/pruefen-dunkel.png"><img src="docs/screenshots/pruefen-hell.png" width="720" alt="Prüfmodus: eine Fahrt mit Abstecher auf der Karte über der Referenz des Segments Sa Calobra, Abweichung rot markiert"></picture></p>

**Auswertung**
- Dashboard mit den letzten Aktivitäten samt Kartenvorschau, daneben laufende Woche (erledigt gegen geplant), Form, nächstes Ziel, Monat und Jahr.
- Statistikseite mit Summen und Verteilung je Sportklasse über frei wählbare Zeiträume; die Wochenübersicht zeigt wahlweise Distanz, Zeit oder Belastung.
- **Saisons:** frei benannte Zeiträume (z. B. „Sommer 2026“), in der Oberfläche gepflegt, wirken auf Bestenlisten, Filter und Statistik.

**Belastung und Form**
- Herzfrequenzzonen im Konto, allgemein oder je Sportklasse und mit Gültigkeitsdatum; die maximale HF wird aus dem Geburtstag vorgeschlagen.
- Leistungszonen ebenso: FTP und sieben Zonen nach Coggan (Grenzen änderbar), allgemein oder je Sportklasse; daraus IF, TSS und Zeit in den Leistungszonen.
- Belastung je Aktivität aus der Herzfrequenz (TRIMP nach Banister) und Zeit in den Zonen; ohne Pulsdaten geschätzt und so gekennzeichnet. TSS ist eine zusätzliche Kennzahl, Form rechnet weiter mit TRIMP.
- Seite **Form** mit Fitness, Ermüdung und Form über die Zeit und einer Vorschau (Ruhe, gleichbleibend oder nach Plan); Modell wählbar, jede Einstellung mit Erklärung.

**Gesundheit**
- Gewicht, Körperfett, Körperwasser, Muskel- und Knochenmasse selbst eintragen oder von Garmin Connect holen (z. B. von der Index-Waage); BMI aus der Körpergröße im Konto.
- Seite **Gesundheit** mit Kacheln, bis zu zwei Kurven mit 7-Tage-Trend, Zeitraum von 30 Tagen bis alles, Liste der Messungen und CSV-Export.

**Planung**
- Kalender mit geplanten Einheiten (Zielbelastung oder Minuten je Zone), Serien, Vorlagen und Verschieben per Drag-and-drop.
- Ziele wie Wettkämpfe oder Touren im Kalender; die **Planungshilfe** schlägt die Einheiten bis zum Ziel vor (Minuten je Wochentag, Steigerung, Entlastungswochen).
- Eine Aktivität lässt sich der geplanten Einheit des Tages zuordnen (TrackCraft schlägt sie vor); die Formvorschau rechnet den offenen Plan mit ein.

**Betrieb**
- Läuft als Windows-Dienst, als Linux-systemd-Dienst (z. B. in einem Proxmox-Container) oder mit Docker.
- Eigenes HTTPS mit einer Heimnetz-Zertifizierungsstelle, die das Setup anlegt; Handy und Tablet vertrauen ihr nach einmaligem Import.
- **Zugänge für andere Programme:** unter Einstellungen → Zugänge ein Token anlegen und die Bereiche freigeben, die ein Programm lesen darf. Ändern kann ein Zugang nichts außer geplanten Einheiten, und das nur mit „Darf planen“; Koordinaten und Messpunkte bekommt er nie, Herzfrequenz nur auf Wunsch.
- **KI-Assistent:** `trackcraft mcp` verbindet einen Assistenten wie Claude Desktop über einen solchen Zugang mit deinen Daten und plant auf Wunsch Trainingseinheiten ([Anleitung](docs/anleitungen/ki-assistent.md)).
- **Home Assistant:** Umfang, Form, Trainingsplan als Kalender und auf Wunsch Gesundheitswerte, mit eigener [Integration](https://github.com/ulilaun/ha-trackcraft). Eingerichtet mit einem Code aus TrackCraft ([Anleitung](docs/anleitungen/home-assistant.md)).
- Bedienbar am PC, Tablet und Handy, helles und dunkles Design.
- **Wählbare Bereiche:** Gesundheit, Form und Plan lassen sich unter Einstellungen einzeln ausblenden; die Daten bleiben erhalten.
- Eine Datenbank (SQLite) und die unveränderten Originaldateien; jede Kennzahl lässt sich aus den Originalen neu berechnen.
- **Sicherung:** täglich in ein Sicherungsziel deiner Wahl, Uhrzeit und Anzahl der Stände einstellbar; Wiederherstellen mit Vorschau und Prüfung direkt in der Oberfläche (Seite **Daten**).
- Gespeicherte Geheimnisse wie der Garmin-Schlüssel liegen nur verschlüsselt in der Datenbank.
- Einstellungen → **System** zeigt Version, Plattform, Speicherplatz und Warnungen (z. B. fehlgeschlagene Sicherung, wenig Platz, ablaufendes Zertifikat).
- **Export:** alle Daten als ZIP (Originale, GPX je Aktivität, Fachdaten als JSON), je Aktivität Original oder GPX, die gefilterte Aktivitätenliste als CSV.

**Noch nicht enthalten:** Später denkbar und als [Issues](../../issues) beschrieben: ein Höhenprofil-Fenster mit 3D-Ansicht, Ausrüstung und Wartung, Laufprognosen, Leistungskurve (Bestwerte je Dauer), mehrere Benutzer mit Anmeldung, zuschaltbare Erweiterungen (Auswertungen), weitere Importquellen, Routenplanung mit Übertragung aufs Gerät, eine Kartenübersicht aller Aktivitäten als Heatmap, weitere Sprachen, Titel und Orte über KI-Assistenten und deren Zugang über das Netzwerk.

## Sicherheit: nur fürs Heimnetz

TrackCraft hat in V1 **kein Login**. Wer die Oberfläche erreicht, darf alles lesen, ändern und löschen. Deshalb gehört TrackCraft ins eigene LAN oder hinter ein VPN (z. B. Tailscale oder WireGuard), **nie per Portfreigabe ins Internet**. Schutz im Browser über HTTPS, Host- und Origin-Prüfung und eine strenge Content-Security-Policy (ADR-0012, RFC-0011). Sicherheitslücken bitte wie in [SECURITY.md](SECURITY.md) beschrieben melden.

## Ausprobieren

Eine Demo mit den erfundenen Mallorca-Daten von oben läuft ohne Installation auf dem eigenen Rechner. Die Daten werden
beim Start so verschoben, dass die letzte Aktivität gestern war. Ein Hinweisband zeigt, dass es eine Demo ist. Eine
eigene TrackCraft-Installation bleibt unberührt.

- **Windows:** `trackcraft-<version>-windows-demo.zip` aus dem [neuesten Release](https://github.com/ulilaun/trackcraft/releases/latest)
  entpacken und `demo.cmd` doppelklicken. Keine Administratorrechte nötig. Der Browser öffnet sich mit
  <https://localhost:8443>. Neu beginnen, Port und Entfernen stehen in `DEMO.md`.
- **Docker:** `compose.demo.yaml` aus `trackcraft-<version>-docker.zip` nehmen und
  `docker compose -f compose.demo.yaml up` ausführen, dann <https://localhost:8443> öffnen. Die Demo-Datenbank wird
  beim ersten Start aus dem Release geladen. Beenden und alles entfernen: `docker compose -f compose.demo.yaml down -v`.

**Zertifikatswarnung:** Der Browser warnt beim ersten Aufruf („Ihre Verbindung ist nicht privat“). Das ist bei der
Demo erwartet: Sie erstellt beim ersten Start ein eigenes Zertifikat, das kein Gerät kennt. Weiter über **Erweitert**
und **Weiter zu localhost**, nur für diese Demo-Adresse. Bei der richtigen [Installation](#installation) gibt es
diese Warnung nicht.

## Installation

Fertige Pakete gibt es unter [Releases](../../releases), jeweils mit `SHA256SUMS.txt`.

| Plattform | Voraussetzungen | Paket | Anleitung |
| :--- | :--- | :--- | :--- |
| Windows | Windows 11, x86-64, 2 GB freier Arbeitsspeicher | `trackcraft-<version>-windows-x86_64.zip`, Start über `setup.cmd` | [infrastructure/windows/BETRIEB.md](infrastructure/windows/BETRIEB.md) |
| Linux | x86-64 oder arm64 mit systemd und glibc ≥ 2.35 (z. B. Debian 12/13, Ubuntu 22.04 und neuer), 1 GB freier Arbeitsspeicher | `trackcraft-<version>-linux-x86_64.tar.gz` bzw. `-linux-aarch64.tar.gz`, Start über `setup.sh` | [infrastructure/linux/BETRIEB.md](infrastructure/linux/BETRIEB.md) |
| Docker | x86-64- oder arm64-Host mit Docker Engine und dem Compose-Plugin (`docker compose`), davor ein Reverse Proxy für HTTPS | `trackcraft-<version>-docker.zip` mit `compose.yaml`; Images `ghcr.io/ulilaun/trackcraft-backend` und `-frontend`, ohne Anmeldung ladbar | [infrastructure/docker/BETRIEB.md](infrastructure/docker/BETRIEB.md) |

Unter Windows und Linux fragt das Setup nach dem Namen des Rechners im Heimnetz (z. B. `trackcraft.home.arpa`), legt Zertifikate und Konfiguration an und startet den Dienst. Ein Update ist dasselbe Setup aus dem neueren Paket; die Datenbank wird dabei automatisch migriert. Im Browser genügt eine aktuelle Version von Firefox, Chrome, Edge oder Safari.

**Kartenkacheln:** Ohne eigene Einstellung lädt der Browser die Karten direkt von den Servern der OpenStreetMap Foundation (`tile.openstreetmap.org`). Das ist für gelegentliche private Nutzung gedacht und unterliegt deren [Nutzungsrichtlinie](https://operations.osmfoundation.org/policies/tiles/), die Namensnennung blendet TrackCraft ein. Wer viel lädt oder TrackCraft für mehrere Personen betreibt, trägt in der Konfiguration einen eigenen Kachelanbieter ein:

```toml
[maps]
tile_url    = "https://tiles.example.org/{z}/{x}/{y}.png"
attribution = "© OpenStreetMap-Mitwirkende, Kacheln: Beispielanbieter"
```

**Ortsvorschlag:** Findet TrackCraft keinen bekannten Ort in der Nähe des Starts, fragt der Server den Dienst Nominatim von OpenStreetMap (`nominatim.openstreetmap.org`) mit der auf gut 10 m gerundeten Startkoordinate. Das lässt sich unter Einstellungen → Orte und Höhe abschalten; mit `[places] nominatim_url` geht auch eine eigene Nominatim-Instanz.

**Höhenmodell:** Nur wenn du bei einer Aktivität „Höhe korrigieren“ wählst, lädt der Server die nötigen Kacheln des Höhenmodells Copernicus GLO-30 (je Grad Länge und Breite eine Kachel, einige zehn MB) einmal herunter und legt sie im Datenordner unter `database/dem` ab; die Sicherung lässt sie aus, sie werden bei Bedarf neu geladen. Der Download lässt sich unter Einstellungen → Orte und Höhe abschalten (dann nur mit selbst abgelegten Kacheln); mit `[elevation_model] url` geht auch ein eigener Spiegel.

## Häufige Fragen

**Warum gibt es kein Login?**
Bewusste Entscheidung für V1: TrackCraft ist für eine Person im eigenen Netz gebaut. Von unterwegs erreichst du es
über ein VPN wie Tailscale oder WireGuard, nicht über eine Portfreigabe. So bleibt die Angriffsfläche klein und es
gibt kein Passwort, das verloren gehen kann. Mehrere Benutzer mit Anmeldung sind als
[Erweiterung](../../issues/39) beschrieben.

**Ist das ein Strava-Ersatz?**
Für die eigene Auswertung ja: Segmente, Bestenlisten, Statistik, Puls- und Leistungszonen, Form, Gewicht und Planung. Für Soziales nein, es gibt keine
Freunde, Kudos oder öffentlichen Bestenlisten. Deine Segmente gelten nur für deine eigenen Aktivitäten, dafür
rückwirkend für alle, auch die von vor zehn Jahren.

**Wie kommen meine alten Aktivitäten hinein?**
Per Garmin Connect (persönlicher API-Schlüssel, holt die ganze Historie) oder als FIT- und GPX-Dateien per
Drag-and-drop, etwa aus dem Datenexport einer anderen Plattform (auch gepackt als `.gz`; den Strava-Export nimmt
TrackCraft als ganzes ZIP). Duplikate
erkennt TrackCraft selbst. Den Umzug von Strava beschreibt [docs/anleitungen/strava.md](docs/anleitungen/strava.md).

**Wie sichere ich meine Daten?**
Alles steckt in einem Datenordner: eine SQLite-Datenbank und die unveränderten Originaldateien. TrackCraft
sichert beides täglich in ein Sicherungsziel deiner Wahl (USB-Laufwerk, zweite Platte oder Netzwerkfreigabe),
nur bei Änderungen, und behält die letzten fünf Stände (Uhrzeit und Anzahl einstellbar); vor jeder Datenbankmigration zusätzlich.
Wiederherstellen und den Export aller Daten als ZIP gibt es auf der Seite Daten. Beim Umzug auf einen anderen Rechner
die Schlüsseldatei `secrets.key` mitnehmen (siehe Betriebsanleitung), sonst muss der Garmin-Schlüssel neu eingetragen werden.

**Was verlässt mein Netz?**
Nur die Abrufe von Kartenkacheln (Browser → OpenStreetMap oder dein Anbieter), der abschaltbare Ortsvorschlag
(Server → Nominatim, gerundete Startkoordinate), beim Höhe-Korrigieren das abschaltbare Laden einer Höhenmodell-Kachel
(Server → Copernicus, nur das Gebiet, kein Track) und, falls eingerichtet, der Abruf bei Garmin Connect (Aktivitäten und auf Wunsch Gesundheitswerte). Verbindest du einen
KI-Assistenten, geht an dessen Anbieter, was er aus den freigegebenen Bereichen liest. Keine
Telemetrie, keine Konten, keine Cloud.

**Läuft es auf einem Raspberry Pi oder NAS?**
Ja, mit 64-Bit-Betriebssystem (Raspberry Pi 4/5, arm64-NAS): Es gibt ein Linux-Paket für arm64
(aarch64) und die Docker-Images für amd64 und arm64. Auf echter Pi-Hardware ist es noch nicht durchgespielt;
Rückmeldungen sind willkommen. Daten besser auf einer SSD als auf der SD-Karte. Ein Proxmox-Container mit Debian
reicht ebenfalls völlig aus.

## Fragen, Fehler und Beiträge

TrackCraft ist ein Freizeitprojekt mit einem Betreuer. Fragen, Fehler und Ideen bitte als [Issue](../../issues) melden, gern mit Version (Einstellungen → System) und Plattform; Sicherheitslücken vertraulich wie in [SECURITY.md](SECURITY.md). Code-Beiträge bitte erst im Issue absprechen, Einzelheiten in [CONTRIBUTING.md](CONTRIBUTING.md).

## Entwicklung

Rust-Backend (Axum, SQLx/SQLite, rustls) und React-Frontend (React 19, TypeScript, Vite, Tailwind, Leaflet, Recharts). Unter Windows mit Rust stable (MSVC) und Node 24:

```powershell
cd backend; cargo fmt --check; cargo clippy --all-targets -- -D warnings; cargo test
cd frontend; npm ci; npm run lint; npm test; npm run build
```

Lokal ausprobieren: eine TOML mit `listen = "127.0.0.1:8443"`, `[tls]` und `allowed_origins = ["https://localhost:5173"]` anlegen, `TRACKCRAFT_CONFIG` darauf zeigen lassen und `cargo run` im Ordner `backend` starten. Dann `npm run dev` im Ordner `frontend` und `http://localhost:5173` öffnen; Vite leitet `/api` an das Backend weiter.

| Ordner | Inhalt |
| :--- | :--- |
| `backend/` | Rust/Axum, Programm `trackcraft` (RFC-0004, RFC-0007) |
| `frontend/` | React/TypeScript/Vite/Tailwind (RFC-0006) |
| `infrastructure/` | Betriebsanleitungen, Setup-Skripte, Dockerfiles, Compose |
| `scripts/` | Windows- und Linux-Paket, Coverage-Auswertung, Beispieldaten und Screenshots (`scripts/demo`) |
| `docs/` | [Spezifikation](docs/README.md): ADRs, RFCs, [OpenAPI-Vertrag](docs/api/openapi.yaml) |
| `.github/workflows/` | `ci` (Pull Requests, inkl. Lint des API-Vertrags mit Redocly), `release` (Tags `v*`), `linux-package` |

Die Spezifikation ist verbindlich (Spec first): Änderungen am Verhalten stehen zuerst im zugehörigen RFC. Die Backend-Tests prüfen jede API-Antwort gegen den [OpenAPI-Vertrag](docs/api/openapi.yaml); den Vertrag selbst prüft `npx @redocly/cli lint docs/api/openapi.yaml`. Echte Trainingsdateien enthalten Positionen und liegen nie im Repository; Tests mit eigenen Dateien laufen nur lokal über `TRACKCRAFT_TEST_CORPUS` (RFC-0014).

## Lizenz

TrackCraft steht unter der [GNU Affero General Public License v3.0 oder später](LICENSE). Kartendaten © [OpenStreetMap](https://www.openstreetmap.org/copyright)-Mitwirkende (ODbL). Höhenmodell Copernicus GLO-30: © DLR e.V. 2010–2014 und © Airbus Defence and Space GmbH 2014–2018, bereitgestellt im Rahmen von COPERNICUS durch die Europäische Union und die ESA. Lizenzen der Abhängigkeiten liegen jedem Paket als `THIRD-PARTY-LICENSES.txt` bei.
