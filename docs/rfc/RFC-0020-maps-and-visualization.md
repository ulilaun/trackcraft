# RFC-0020: Karten und Visualisierung

Status: Konsolidierte V1-Regeln, 2026-10-29 (Piggy 006).

Leaflet ist die einzige Kartenbibliothek (Diagramme: Recharts, ADR-0004). Standardkarte ist die OSM-Standardkarte (`tile.openstreetmap.org`), Nutzung gemäß OSM-Nutzungsrichtlinie, Attribution „© OpenStreetMap-Mitwirkende“ Pflicht. Keine parallele MapLibre-Festlegung.

V1 nur eine externe Standard-Hintergrundkarte. Tile-URL und Attribution in TOML, Initialwert OSM-Standard. Satellit/Topo und lokale/offline Tiles nur spätere Optionen. Die Heatmap kommt mit der Seite Karte in 1.6 (unten).

## Datenschutz und Verfügbarkeit

Internet erforderlich; IP und Kartenausschnitte beim Anbieter können betrachtete Orte verraten. Kein Upload kompletter Trainingsdateien/Tracks dafür. Ohne Internet oder bei Störung/Sperrung keine Hintergrundkarte: Track auf neutralem Hintergrund mit Hinweis, Segmenterstellung gesperrt; sonstige lokale Kernfunktionen bei erreichbarer NAS nicht blockieren.

PWA keine dauerhafte Offline-Trainingskopie. Ein Kartendienst ist kein Ersatz für die Verbindung zum TrackCraft-Rechner.

## Darstellung

Aktivitätsroute, Start/Ziel und bekannte Distanz, Segmentroute/Start/Ziel und Versuche, Höhenprofil aus geeigneten Daten. GPX-Tracks/Tracksegmente als getrennte Abschnitte ohne künstliche Verbindungslinien. Ohne GPS Hinweis statt erfundener Route.

Visualisierung fehlender/ungültiger Punkte und detaillierter Höhen-/Abstandskennzahlen benötigt noch den finalen Geo-/Datenvertrag.

## Seite Karte (#113, Entwurf für 1.6)

Eigene Seite **Karte** (`/karte`), in der Kopfzeile nach „Strecken“. Sie zeigt alles auf einer großen Karte, gefiltert wie in der Statistik.

- **Inhalt**: Aktivitäten, Segmente oder Strecken. Aktivitäten filtern nach Sportklasse und Untertyp, Saison, Jahr oder Datum von–bis; Segmente und Strecken nach Sportklasse. Anfangs das laufende Jahr.
- **Darstellung**: **Übersicht** mit einzelnen Linien in der Farbe der Sportklasse oder **Heatmap**. Die Heatmap gibt es nur für Aktivitäten. Sie zählt je Stelle, wie viele Aktivitäten dort waren: mehrere Runden derselben Aktivität zählen einmal.
- **Liste** rechts, auf dem Handy unter der Karte: nur was im Kartenausschnitt liegt, neueste zuerst. Verschieben und Zoomen aktualisiert sie. Überfahren hebt die Linie hervor, ein Klick öffnet den Eintrag.
- **Klick auf die Karte**: Liegen mehrere Linien an der Stelle, zeigt die Liste nur diese, bis man die Auswahl aufhebt. Liegt dort genau eine, wird sie hervorgehoben.
- **URL**: Inhalt, Darstellung und Filter stehen in der Adresse, nicht der Kartenausschnitt (er verrät Orte, etwa im Browserverlauf). Beim Öffnen passt die Karte alles Gefilterte ein.
- **Vollbild** wie bei den übrigen Karten (#89).
- Aktivitäten ohne GPS erscheinen nicht; die Seite nennt ihre Zahl.

**Daten**: Das Backend liefert je Aktivität vereinfachte Linien (Douglas-Peucker, höchstens 10 m Abweichung), getrennt je Abschnitt, ohne Zeit und Messwerte. Sie sind abgeleitete Daten in einer eigenen Tabelle, entstehen beim Import, beim Zuschneiden und Zusammenfügen neu und werden für vorhandene Aktivitäten beim Update einmal im Hintergrund erzeugt. Linien sind Koordinaten: Zugänge (RFC-0011) bekommen sie nie.

**Zeichnen**: im Browser auf ein Canvas, ohne Kacheln aus dem Backend und ohne zusätzliche Bibliothek. Je Zoomstufe entfallen Punkte, die weniger als 3 Pixel auseinanderliegen; gezeichnet wird nach dem Verschieben, nicht währenddessen.

Messung vom 27.12.2026 (3000 Linien aus Demo-Touren im selben Gebiet, Chromium ohne Grafikkarte, 1200 × 800): 2,3 MB Übertragung ohne Komprimierung, höchstens 0,36 s für Linien und 0,52 s für die Heatmap; auf ein Viertel gedrosselt (Handy) 1,8 s und 2,4 s. Wird es auf echten Geräten zu langsam, zeichnet die Seite in Teilen.
