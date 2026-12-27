# TrackCraft im KI-Assistenten (MCP)

*English version: [ki-assistent.en.md](ki-assistent.en.md)*

Mit `trackcraft mcp` beantwortet ein KI-Assistent wie Claude Desktop Fragen zu deinen Trainingsdaten, etwa „Wie
viele km bin ich im Oktober gefahren?“ oder „Meine schnellsten Zeiten am Anstieg X?“. Der Befehl ist ein
MCP-Server (Model Context Protocol): Der Assistent startet ihn auf deinem Rechner, und er liest über die REST-API
deines TrackCraft-Dienstes. Ändern kann er nichts, außer du erlaubst ihm ausdrücklich, Trainingseinheiten zu planen.

**Datenschutz:** Was der Assistent liest, geht an dessen Anbieter. Du legst deshalb einen eigenen Zugang an und
gibst nur die Bereiche frei, die der Assistent sehen soll. Koordinaten und Messpunkte bekommt er nie,
Herzfrequenz nur, wenn du den Unterschalter einschaltest.

## 1. Zugang anlegen

1. In TrackCraft **Einstellungen → Zugänge** öffnen und auf **Zugang** klicken.
2. Einen Namen vergeben, etwa „Claude“, und die Bereiche einschalten (Aktivitäten, Segmente, Strecken,
   Statistik, Form, Plan, Gesundheit). Herzfrequenz nach Bedarf. Soll der Assistent auch planen, unter Plan
   zusätzlich **Darf planen** einschalten (siehe [Planen](#planen)).
3. **Anlegen** wählen und das Token kopieren. Es wird nur dieses eine Mal angezeigt.

Welche Werkzeuge der Assistent bekommt, richtet sich nach den Bereichen. Änderst du sie später, gilt das ab dem
nächsten Aufruf eines Werkzeugs. Neue Werkzeuge zeigt der Assistent, sobald er die Werkzeugliste neu lädt; TrackCraft
meldet ihm die Änderung, sonst hilft ein Neustart des Assistenten.

## 2. Programm und Zertifikat

`trackcraft mcp` ist Teil des normalen Programms (`trackcraft.exe` unter Windows, `trackcraft` unter Linux). Läuft
TrackCraft auf einem anderen Rechner, etwa einem Server im Heimnetz, reicht auf dem Rechner mit dem Assistenten
das entpackte Paket aus dem [Release](https://github.com/ulilaun/trackcraft/releases/latest); eine Einrichtung
mit `setup` ist nicht nötig.

Der Befehl prüft das Zertifikat des Dienstes mit dem Zertifikatsspeicher des Systems. Ist die TrackCraft-CA auf
diesem Rechner schon vertrauenswürdig (der Browser zeigt TrackCraft ohne Warnung), ist nichts weiter zu tun. Sonst
die CA einmal importieren, wie in der Betriebsanleitung deiner Installation beschrieben.

Die Adresse muss ein Name aus `allowed_origins` des Dienstes sein, keine IP-Adresse.

## 3. Im Assistenten eintragen

Claude Desktop startet lokale MCP-Server aus einer Konfigurationsdatei. Der Chat und der Code-Tab haben je eine
eigene; trage TrackCraft dort ein, wo du fragen willst. Die Einstellungsseiten der App ändern sich von Version zu
Version, die Dateien bleiben.

Den Server in beiden Fällen so eintragen (Pfad, Adresse und Token anpassen):

```json
"trackcraft": {
  "command": "C:\\Program Files\\TrackCraft\\trackcraft.exe",
  "args": ["mcp", "--url", "https://trackcraft.fritz.box"],
  "env": { "TRACKCRAFT_TOKEN": "tc_…" }
}
```

Das Token steht in `env`, nicht in `args`, damit es nicht in Prozesslisten erscheint. In JSON braucht jeder
Backslash im Pfad einen zweiten.

### Chat

Datei `claude_desktop_config.json`, Eintrag unter `"mcpServers"`:

- Installation aus dem Microsoft Store: `%LOCALAPPDATA%\Packages\Claude_<Kennung>\LocalCache\Roaming\Claude\`
- sonst: `%APPDATA%\Claude\`

Gibt es die Datei noch nicht, sieht sie mit TrackCraft als einzigem Server so aus:

```json
{
  "mcpServers": {
    "trackcraft": { "command": "…", "args": ["mcp", "--url", "…"], "env": { "TRACKCRAFT_TOKEN": "tc_…" } }
  }
}
```

Danach Claude Desktop ganz beenden (auch im Infobereich der Taskleiste) und neu starten.

### Code-Tab (Claude Code)

Datei `%USERPROFILE%\.claude.json`, Eintrag unter dem obersten `"mcpServers"` (gilt dann für alle Projekte), mit
zusätzlich `"type": "stdio"`. Die Datei enthält viele andere Einstellungen: nur diesen Eintrag ergänzen und die
App vorher beenden. Wer die Kommandozeile `claude` installiert hat, nimmt stattdessen:

```powershell
claude mcp add --scope user trackcraft --env TRACKCRAFT_TOKEN=tc_… -- "C:\Program Files\TrackCraft\trackcraft.exe" mcp --url https://trackcraft.fritz.box
```

Die Werkzeuge stehen in jeder danach begonnenen Sitzung bereit.

Andere MCP-Clients, die lokale Server über stdio starten, richtest du genauso ein.

## Werkzeuge

| Werkzeug | Bereich | Liefert |
| :--- | :--- | :--- |
| `whoami` | immer | Name des Zugangs, freie Bereiche, heutiges Datum, Zeitzone |
| `search_activities` | Aktivitäten | Aktivitäten nach Zeitraum, Sportklasse oder Text, mit Summe über alle Treffer |
| `get_activity` | Aktivitäten | eine Aktivität mit allen Kennzahlen und Beschreibung |
| `statistics` | Statistik | Summen je Sportklasse und Rekorde, wahlweise je Monat oder Woche |
| `search_segments` | Segmente oder Strecken | Segmente und Strecken mit Bestzeit und Zahl der Versuche |
| `segment_efforts` | Segmente oder Strecken | Bestenliste oder alle Versuche eines Segments bzw. einer Strecke |
| `form` | Form | Fitness, Ermüdung und Form heute und im Verlauf, wahlweise mit Vorschau |
| `plan` | Plan | geplante Einheiten und Ziele |
| `plan_create` | Plan mit „Darf planen“ | legt eine Einheit an |
| `plan_update` | Plan mit „Darf planen“ | verschiebt oder ändert eine Einheit |
| `plan_delete` | Plan mit „Darf planen“ | löscht eine Einheit |
| `seasons` | Form | Saisons mit Zeitraum |
| `health` | Gesundheit | Gewicht, Körperfett, Muskel- und Knochenmasse, BMI |

Die Antworten sind knappes JSON in metrischen Einheiten; die Einheit steht im Feldnamen (`distance_km`,
`duration_min`, `time_s`). `moving_min` ist die Zeit ohne Pausen, `duration_min` die Gesamtzeit. Zeiten gelten in der Zeitzone des Dienstes. Den Satz formuliert der Assistent selbst.

## Planen

Mit **Darf planen** versteht der Assistent auch „Plane mir für Donnerstag eine lockere Stunde Rad“ oder „Verschieb
die Intervalle auf Freitag“. Er kann geplante Einheiten einzeln anlegen, ändern, verschieben und löschen, sonst
nichts:

- Erledigte Einheiten (mit einer Aktivität verknüpft) bleiben gesperrt.
- Serien legt er nicht an. Gehört eine Einheit zu einer Serie, ändert oder löscht er nur diese eine.
- Ziele, Vorlagen und die Planungshilfe bleiben dir vorbehalten.

Ändern und Löschen sind für den Assistenten als eingreifend gekennzeichnet. Ob er vorher nachfragt, entscheidet
seine eigene Einstellung für Werkzeuge; lass dort die Rückfrage an, denn Gelöschtes kommt nur aus einer Sicherung
zurück. Der Schalter ist von Haus aus aus und gilt je Zugang.

## Wenn es nicht klappt

Zuerst den Befehl von Hand in PowerShell starten (Token und Adresse wie in der Konfiguration):

```powershell
$env:TRACKCRAFT_TOKEN = "tc_…"; & "C:\Program Files\TrackCraft\trackcraft.exe" mcp --url https://trackcraft.fritz.box
```

Klappt die Verbindung, meldet er `TrackCraft MCP: verbunden mit … als Zugang „…“` und wartet auf den Assistenten;
mit Strg+C beenden. Sonst nennt er den Grund:

| Meldung | Ursache |
| :--- | :--- |
| `TRACKCRAFT_TOKEN ist nicht gesetzt` | `env` fehlt in der Konfiguration oder ist leer |
| `Token ungültig oder Zugang widerrufen` | Token falsch kopiert, oder der Zugang wurde gelöscht |
| `… nicht erreichbar` | Adresse falsch, Dienst aus, oder das Zertifikat gilt auf diesem Rechner nicht (CA fehlt) |
| `GET /access antwortet 403 host_not_allowed` | Die Adresse ist kein Name aus `allowed_origins` des Dienstes |
| `Der Dienst kennt GET /access nicht` | TrackCraft auf dem Server ist älter als der Befehl; den Dienst aktualisieren |

Läuft der Befehl von Hand, der Assistent zeigt die Werkzeuge aber nicht: Pfad und JSON der Konfiguration prüfen
(fehlendes Komma, einfacher Backslash) und den Assistenten ganz neu starten.
