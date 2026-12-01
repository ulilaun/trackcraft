# Von Strava zu TrackCraft

*English version: [strava.en.md](strava.en.md)*

Diese Anleitung beschreibt, wie du deine Aktivitäten aus Strava in TrackCraft übernimmst. Der Weg führt über den
Datenexport von Strava: Strava schickt dir ein ZIP mit den Originaldateien deiner Aktivitäten, und die importierst
du in TrackCraft. Eine Verbindung zu Strava richtet TrackCraft nicht ein, es gibt keinen automatischen Abruf.

## Was übernommen wird

| Aus Strava | In TrackCraft |
| :--- | :--- |
| Aktivitäten mit Aufzeichnung (FIT, GPX) | ja, mit Strecke, Zeiten, Höhe, Herzfrequenz, Leistung und Trittfrequenz, soweit die Datei sie enthält |
| Aktivitäten als TCX | nein, TCX liest TrackCraft nicht. Ausweg: die Aktivität in Strava einzeln als GPX exportieren (siehe unten) |
| Manuell eingetragene Aktivitäten ohne Aufzeichnung | nein, TrackCraft braucht zu jeder Aktivität eine Datei |
| Titel | bei GPX ja; FIT-Dateien haben kein Titelfeld, TrackCraft vergibt dann einen eigenen Titel wie `Rennrad 02.07.2023 10:02` |
| Beschreibung, Ausrüstung, Fotos, Kudos, Kommentare | nein (die Werte stehen im Export in `activities.csv`, TrackCraft liest sie nicht) |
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

Nach dem Entpacken des ZIP (unter Windows: Rechtsklick → **Alle extrahieren**) findest du unter anderem:

- `activities/`: je Aktivität eine Datei, benannt nach der Strava-ID, z. B. `16726696527.fit.gz`. Die meisten sind
  `.fit.gz`, dazu kommen `.gpx.gz` und `.tcx.gz`. Die Endung `.gz` heißt: einzeln gepackt.
- `activities.csv`: eine Zeile je Aktivität mit Name, Datum (in UTC), Sportart, Beschreibung, Ausrüstung und Kennzahlen.
  Die Spalte `Filename` nennt die Datei in `activities/`. Zeilen ohne Datei sind manuell eingetragene Aktivitäten.
- Viele weitere Dateien (Profil, Anmeldungen, Kontakte, Nachrichten, Fotos). Für TrackCraft brauchst du nur den
  Ordner `activities/`.

Der Export enthält persönliche Daten, auch deinen Wohnort in jeder Strecke. Bewahre ihn sicher auf und lösche ihn,
wenn der Import erledigt ist.

## 3. Dateien entpacken

TrackCraft nimmt keine gepackten Dateien an. Entpacke deshalb alle `.gz`-Dateien in `activities/`.

**Windows** (PowerShell im entpackten Exportordner öffnen, also dort, wo `activities.csv` liegt):

```powershell
Get-ChildItem .\activities -Filter *.gz | ForEach-Object {
    $ziel = Join-Path $_.DirectoryName $_.BaseName
    $ein  = $_.OpenRead()
    $gz   = New-Object System.IO.Compression.GZipStream($ein, [System.IO.Compression.CompressionMode]::Decompress)
    $aus  = [System.IO.File]::Create($ziel)
    $gz.CopyTo($aus)
    $aus.Close(); $gz.Close(); $ein.Close()
}
```

Alternativ entpackt [7-Zip](https://www.7-zip.org/) alle markierten `.gz`-Dateien auf einmal (Rechtsklick → 7-Zip → **Hier entpacken**).

**Linux und macOS** (Terminal im Exportordner):

```sh
gunzip activities/*.gz
```

Danach liegen in `activities/` Dateien mit den Endungen `.fit`, `.gpx` und `.tcx`. Für den Import brauchst du die
`.fit`- und `.gpx`-Dateien.

## 4. Reihenfolge mit Garmin Connect

Nutzt du auch den Abruf aus Garmin Connect (Einstellungen → Garmin Connect), kommt es auf die Reihenfolge an:

- **Erst Strava, dann Garmin** ist der bequeme Weg. Der Garmin-Abruf erkennt Aktivitäten, die schon da sind, und
  verknüpft sie ohne Rückfrage.
- **Garmin ist schon abgerufen:** Dann sind die meisten Strava-Dateien Duplikate. Der Import fragt bei jedem vermuteten
  Duplikat einzeln nach. Wähle dort **Nicht importieren**, die vorhandene Aktivität bleibt dann unverändert. Bei vielen
  Aktivitäten lohnt es sich, aus `activities/` nur die Dateien zu importieren, die in Garmin Connect fehlen, etwa die
  aus Zeiten vor deinem Garmin-Gerät.

## 5. In TrackCraft importieren

1. In TrackCraft die Seite **Import** öffnen.
2. Die `.fit`- und `.gpx`-Dateien aus `activities/` in das Feld ziehen oder über **Dateien auswählen** markieren. Du
   kannst viele Dateien auf einmal wählen; je Datei sind bis 50 MB erlaubt (Vorgabe), Strava-Dateien sind meist
   deutlich kleiner.
3. TrackCraft lädt die Dateien nacheinander hoch. Dateien ohne Konflikt werden sofort gespeichert. Vermutete Duplikate
   und Dateien ohne Zeitangabe warten auf deine Entscheidung.
4. Die Seite während des Hochladens offen lassen. Bei mehreren tausend Dateien dauert das eine Weile; du kannst die
   Dateien auch in Portionen von einigen hundert importieren. Offene Entscheidungen verfallen nach 24 Stunden, die
   betroffenen Dateien importierst du dann einfach noch einmal.

Abgewiesene Dateien stehen mit Grund in der Liste, zum Beispiel `.tcx`-Dateien („Weder FIT noch GPX“) oder beschädigte Dateien.

## 6. Nacharbeiten

- **Sportart:** Strava liefert seine Dateien oft ohne Untertyp. Ein Mountainbike-Ausritt kommt dann als „Radfahren“ an,
  Aktivitäten mit allgemeinem Sporttyp als „Unbekannt“. Ändern kannst du das auf der Detailseite der Aktivität
  über **Bearbeiten**.
  Unter Einstellungen → Sportarten legst du fest, welcher Sporttyp aus der Datei zu welcher Sportklasse gehört; das
  gilt für alle späteren Importe. Hast du in Strava die Sportart nachträglich geändert, etwa einen Lauf, den das Gerät
  als Radfahrt aufgezeichnet hat, steht das nicht in der Datei. Die Sportart laut Strava findest du in
  `activities.csv` (Spalte `Activity Type`).
- **Titel:** Ändern auf der Detailseite über **Bearbeiten**. Den Strava-Namen findest du in `activities.csv` (Spalte `Activity Name`).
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
