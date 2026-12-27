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

## Seite Karte (#113)

Eigene Seite **Karte** (`/karte`), in der Kopfzeile nach „Strecken“. Sie zeigt alles auf einer großen Karte, gefiltert wie in der Statistik.

- **Inhalt**: Aktivitäten, Segmente oder Strecken. Aktivitäten filtern nach Sportklasse und Untertyp, Saison, Jahr oder Datum von–bis; Segmente und Strecken nach Sportklasse. Anfangs das laufende Jahr.
- **Darstellung**: **Übersicht** mit einzelnen Linien in der Farbe der Sportklasse oder **Heatmap**. Die Heatmap gibt es nur für Aktivitäten. Sie zählt je Stelle, wie viele Aktivitäten dort waren: mehrere Runden derselben Aktivität zählen einmal.
- **Farben der Heatmap** (Uli, 27.12.2026): ein Verlauf, im hellen Design von hellblau bis dunkelblau (je öfter, desto dunkler), im dunklen von dunkelorange bis fast weiß (je öfter, desto heller). Abgestuft wird logarithmisch, damit seltene Wege neben der Hausstrecke Unterschiede zeigen. Der meistgefahrene Weg im Kartenausschnitt bekommt die kräftigste Farbe; eine Legende nennt die Zahlen dazu. Ein weicher Rand lässt Linien ineinander übergehen.
- **Liste** rechts, auf dem Handy unter der Karte: nur was im Kartenausschnitt liegt, neueste zuerst. Verschieben und Zoomen aktualisiert sie. Überfahren hebt die Linie hervor, ein Klick öffnet den Eintrag.
- Die Karte selbst wählt nichts aus: Wer an einer Stelle sucht, zoomt hinein und nimmt den Eintrag aus der Liste (Uli, 27.12.2026).
- **URL**: Inhalt, Darstellung und Filter stehen in der Adresse, nicht der Kartenausschnitt (er verrät Orte, etwa im Browserverlauf). Beim Öffnen passt die Karte alles Gefilterte ein; ein geänderter Filter behält den Ausschnitt, „Alles zeigen“ passt neu ein. Den letzten Ausschnitt merkt sich die Seite nur im Arbeitsspeicher, damit die Karte nach „Zurück“ aus einer Aktivität wie vorher steht.
- **Hintergrundkarte** bei der Heatmap entsättigt, im dunklen Design umgekehrt (dunkel); sonst wie bei den übrigen Karten.
- **Vollbild** wie bei den übrigen Karten (#89).
- Aktivitäten ohne GPS erscheinen nicht; die Seite nennt ihre Zahl. Aktivitäten mit Fahrzeugvermerk `flagged` fehlen wie in der Statistik.

**Daten**: Das Backend liefert je Aktivität, Segment und Strecke vereinfachte Linien (`/map/activities`, `/map/segments`; Douglas-Peucker, höchstens 10 m Abweichung), getrennt je Abschnitt, ohne Zeit und Messwerte. Sie entstehen beim ersten Aufruf und bleiben im Speicher, bis sich die Messpunkte einer Aktivität ändern (Import, Zuschneiden, Zusammenfügen); eine eigene Tabelle ist nicht nötig: Mit 3024 Aktivitäten und 8,6 Mio. Messpunkten dauerte der erste Aufruf 1,0 s, jeder weitere 0,09 s, die Antwort hatte 3,3 MB (27.12.2026). Linien sind Koordinaten: Zugänge (RFC-0011) bekommen sie nie.

**Zeichnen**: im Browser auf ein Canvas, ohne Kacheln aus dem Backend und ohne zusätzliche Bibliothek. Je Zoomstufe entfallen Punkte, die weniger als 3 Pixel auseinanderliegen; gezeichnet wird nach dem Verschieben, nicht währenddessen. Die Heatmap zählt je Bildpunkt selbst, statt halbdurchsichtige Linien zu addieren: Das Canvas rundet halb bedeckte Pixel und zählte einzelne Aktivitäten stellenweise doppelt.

Messung vom 27.12.2026 (fertige Seite, 3000 Linien aus Demo-Touren im selben Gebiet, Chromium ohne Grafikkarte, 1440 × 960), je Verschieben oder Zoomen: höchstens 0,41 s für Linien und 0,26 s für die Heatmap; auf ein Viertel gedrosselt (Handy) 2,4 s und 1,5 s. Wird es auf echten Geräten zu langsam, zeichnet die Seite in Teilen.
