# Von Strava zu TrackCraft

*English version: [strava.en.md](strava.en.md)*

Diese Anleitung beschreibt, wie du deine Aktivitäten aus Strava in TrackCraft übernimmst. Der Weg führt über den
Datenexport von Strava: Strava schickt dir ein ZIP mit den Originaldateien deiner Aktivitäten, und die importierst
du in TrackCraft. Eine Verbindung zu Strava richtet TrackCraft nicht ein, es gibt keinen automatischen Abruf.

## Was übernommen wird

| Aus Strava | In TrackCraft |
| :--- | :--- |
| Aktivitäten mit Aufzeichnung (FIT, GPX) | ja, mit Strecke, Zeiten, Höhe, Herzfrequenz, Leistung und Trittfrequenz, soweit die Datei sie enthält |
| Aktivitäten als TCX | nein, TCX liest TrackCraft nicht; der Import überspringt sie. Ausweg: die Aktivität in Strava einzeln als GPX exportieren (siehe unten) |
| Manuell eingetragene Aktivitäten ohne Aufzeichnung | nein, TrackCraft braucht zu jeder Aktivität eine Datei |
| Sportart | ja, aus `activities.csv`, wenn die Datei keine Sportart nennt oder du sie in Strava geändert hast; sonst gilt die genauere Angabe der Datei (etwa Rennrad statt Radfahren) |
| Titel und Beschreibung | ja, aus `activities.csv` |
| Ausrüstung, Fotos, Kudos, Kommentare | nein |
| Strava-Segmente und Bestzeiten | nein. In TrackCraft legst du eigene Segmente an, sie gelten rückwirkend für alle Aktivitäten |

## 1. Export bei Strava anfordern

Der Export geht nur auf der Strava-Website, nicht in der App.

1. Auf strava.com anmelden.
2. Oben rechts über deinen Namen fahren, **Einstellungen** wählen und links den Reiter **Mein Konto**.
3. Unter **Konto herunterladen** auf **Start** klicken, auf der nächsten Seite **Download anfordern**.
   In der englischen Oberfläche: **Settings** → **My Account** → **Download your account** → **Get Started** → **Request download**.
4. Strava schickt nach einiger Zeit, laut Strava „einige Stunden“, eine E-Mail mit einem Link zum ZIP. Das ZIP ist
   je nach Zahl der Aktivitäten einige hundert MB groß.

## 2. Was im Export steckt

Entpacken musst du das ZIP nicht, TrackCraft liest es direkt. Zum Nachsehen (unter Windows: Rechtsklick → **Alle
extrahieren**) findest du darin unter anderem:

- `activities/`: je Aktivität eine Datei, benannt nach der Strava-ID, z. B. `16726696527.fit.gz`. Die meisten sind
  `.fit.gz`, dazu kommen `.gpx.gz` und `.tcx.gz`. Die Endung `.gz` heißt: einzeln gepackt.
- `activities.csv`: eine Zeile je Aktivität mit Name, Datum (in UTC), Sportart, Beschreibung, Ausrüstung und Kennzahlen.
  Die Spalte `Filename` nennt die Datei in `activities/`. Zeilen ohne Datei sind manuell eingetragene Aktivitäten.
- Viele weitere Dateien (Profil, Anmeldungen, Kontakte, Nachrichten, Fotos). TrackCraft liest nur `activities.csv` und
  den Ordner `activities/`, alles andere bleibt auf deinem Rechner: Der Browser lädt nur die Aktivitätsdateien hoch.

Der Export enthält persönliche Daten, auch deinen Wohnort in jeder Strecke. Bewahre ihn sicher auf und lösche ihn,
wenn der Import erledigt ist.

## 3. Reihenfolge mit Garmin Connect

Nutzt du auch den Abruf aus Garmin Connect (Einstellungen → Quellen), kommt es auf die Reihenfolge an:

- **Erst Strava, dann Garmin** ist der bequeme Weg. Der Garmin-Abruf erkennt Aktivitäten, die schon da sind, und
  verknüpft sie ohne Rückfrage.
- **Garmin ist schon abgerufen:** Dann sind die meisten Strava-Dateien Duplikate. Der Import fragt bei jedem vermuteten
  Duplikat einzeln nach. Wähle dort **Nicht importieren**, die vorhandene Aktivität bleibt dann unverändert. Bei vielen
  Aktivitäten lohnt es sich, nur die Dateien zu importieren, die in Garmin Connect fehlen, etwa die aus Zeiten vor
  deinem Garmin-Gerät: ZIP entpacken und `activities.csv` zusammen mit den gewünschten Dateien aus `activities/`
  auswählen (siehe unten).

## 4. In TrackCraft importieren

1. In TrackCraft die Seite **Daten** öffnen (Abschnitt **Abruf & Import**).
2. Das ZIP von Strava unverändert in das Feld ziehen oder über **Dateien auswählen** wählen. TrackCraft erkennt den
   Export an `activities.csv` und nennt vorab, wie viele Aktivitäten importiert und wie viele übersprungen werden
   (TCX-Dateien und Aktivitäten ohne Datei).
3. TrackCraft lädt die Aktivitäten nacheinander hoch, jede einzeln mit Sportart, Titel und Beschreibung aus
   `activities.csv`. Je Aktivität sind bis 50 MB erlaubt (Vorgabe), Strava-Dateien sind meist deutlich kleiner; das
   ganze ZIP darf größer sein. Aktivitäten ohne Konflikt werden sofort gespeichert. Vermutete Duplikate und Dateien
   ohne Zeitangabe warten auf deine Entscheidung.
4. Die Seite während des Hochladens offen lassen. Bei mehreren tausend Aktivitäten dauert das einige Minuten. Offene
   Entscheidungen verfallen nach 24 Stunden; importierst du das ZIP danach noch einmal, gelten schon gespeicherte
   Aktivitäten als „bereits importiert“.

**Nur einen Teil importieren:** Das ZIP entpacken und `activities.csv` zusammen mit den gewünschten Dateien aus
`activities/` auswählen. Die gepackten `.fit.gz`- und `.gpx.gz`-Dateien nimmt TrackCraft direkt an, du musst sie
nicht entpacken. Ohne `activities.csv` fehlen Sportart, Titel und Beschreibung aus Strava.

Abgewiesene Dateien stehen mit Grund in der Liste, zum Beispiel beschädigte Dateien.

## 5. Nacharbeiten

- **Sportart:** Die Strava-Typen erscheinen unter Einstellungen → Sportarten als eigene Einträge, etwa `strava:ride`
  oder `strava:nordic_ski`. Dort legst du fest, zu welcher Sportklasse und welchem Untertyp sie gehören; das gilt für
  spätere Importe. Einzelne Aktivitäten änderst du auf ihrer Detailseite über **Bearbeiten**. Strava kennt manche
  Untertypen nicht: Eine Skating-Runde ist in Strava „Nordic Ski“ und kommt als Nordic an, wenn die Datei selbst
  nichts Genaueres sagt.
- **Titel und Beschreibung:** Ändern auf der Detailseite über **Bearbeiten**.
- **TCX-Aktivitäten:** In Strava die Aktivität öffnen, im Menü **…** (Mehr) **GPX exportieren** wählen und die GPX-Datei
  importieren.
- **Einzelne Aktivitäten** ohne Gesamtexport: im selben Menü **Original exportieren** liefert die hochgeladene Datei,
  meist FIT.

## Gut zu wissen

- Strava gibt beim Export die Datei so zurück, wie sie hochgeladen wurde, aber nicht immer bytegleich: Eine FIT-Datei
  vom Gerät und dieselbe Fahrt aus dem Strava-Export sind für TrackCraft zwei verschiedene Dateien. Die
  Duplikaterkennung (Start ±60 s, Gesamtzeit und Distanz ±5 %) erkennt sie trotzdem.
- Hast du eine Aktivität doppelt zu Strava hochgeladen, steckt sie auch doppelt im Export. TrackCraft erkennt das:
  Eine bytegleiche Datei wird als „bereits importiert“ übersprungen, eine ähnliche landet als vermutetes Duplikat in
  der Einzelentscheidung.
- Distanz und Zeit rechnet TrackCraft selbst aus den Messpunkten. Sie können von den Werten in Strava abweichen, vor
  allem wenn du die Aktivität in Strava zugeschnitten oder bearbeitet hast; im Export steckt die hochgeladene Fassung.
- Aktivitäten, die über andere Dienste zu Strava kamen, liegen im Export oft als von Strava erzeugte FIT-Datei vor. Sie
  enthalten meist nur Sportart, Zeit, Position und Sensorwerte, keine Geräteangaben und keinen Untertyp.
