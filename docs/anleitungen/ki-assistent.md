# TrackCraft im KI-Assistenten (MCP)

*English version: [ki-assistent.en.md](ki-assistent.en.md)*

Mit `trackcraft mcp` beantwortet ein KI-Assistent wie Claude Desktop Fragen zu deinen Trainingsdaten, etwa „Wie
viele km bin ich im Oktober gefahren?“ oder „Meine schnellsten Zeiten am Anstieg X?“. Der Befehl ist ein
MCP-Server (Model Context Protocol): Der Assistent startet ihn auf deinem Rechner, und er liest über die REST-API
deines TrackCraft-Dienstes. Er liest nur, ändern kann er nichts.

**Datenschutz:** Was der Assistent liest, geht an dessen Anbieter. Du legst deshalb einen eigenen Zugang an und
gibst nur die Bereiche frei, die der Assistent sehen soll. Koordinaten und Messpunkte bekommt er nie,
Herzfrequenz nur, wenn du den Unterschalter einschaltest.

## 1. Zugang anlegen

1. In TrackCraft **Einstellungen → Zugänge** öffnen und auf **Zugang** klicken.
2. Einen Namen vergeben, etwa „Claude“, und die Bereiche einschalten (Aktivitäten, Segmente, Strecken,
   Statistik, Form, Plan, Gesundheit). Herzfrequenz nach Bedarf.
3. **Anlegen** wählen und das Token kopieren. Es wird nur dieses eine Mal angezeigt.

Welche Werkzeuge der Assistent bekommt, richtet sich nach den Bereichen. Änderst du sie später, gilt das, sobald
der Assistent die Werkzeugliste neu abfragt; spätestens nach einem Neustart des Assistenten.

## 2. Programm und Zertifikat

`trackcraft mcp` ist Teil des normalen Programms (`trackcraft.exe` unter Windows, `trackcraft` unter Linux). Läuft
TrackCraft auf einem anderen Rechner, etwa einem Server im Heimnetz, reicht auf dem Rechner mit dem Assistenten
das entpackte Paket aus dem [Release](https://github.com/ulilaun/trackcraft/releases/latest); eine Einrichtung
mit `setup` ist nicht nötig.

Der Befehl prüft das Zertifikat des Dienstes mit dem Zertifikatsspeicher des Systems. Ist die TrackCraft-CA auf
diesem Rechner schon vertrauenswürdig (der Browser zeigt TrackCraft ohne Warnung), ist nichts weiter zu tun. Sonst
die CA einmal importieren, wie in der Betriebsanleitung deiner Installation beschrieben.

Die Adresse muss ein Name aus `allowed_origins` des Dienstes sein, keine IP-Adresse.

## 3. Claude Desktop einrichten

In Claude Desktop **Einstellungen → Entwickler → Konfiguration bearbeiten** öffnet die Datei
`claude_desktop_config.json`. Dort den Server eintragen (Pfad, Adresse und Token anpassen):

```json
{
  "mcpServers": {
    "trackcraft": {
      "command": "C:\\Program Files\\TrackCraft\\trackcraft.exe",
      "args": ["mcp", "--url", "https://trackcraft.fritz.box"],
      "env": { "TRACKCRAFT_TOKEN": "tc_…" }
    }
  }
}
```

Das Token steht in `env`, nicht in `args`, damit es nicht in Prozesslisten erscheint. Danach Claude Desktop ganz
beenden und neu starten. Andere MCP-Clients, die lokale Server über stdio starten, richtest du genauso ein.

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
| `seasons` | Form | Saisons mit Zeitraum |
| `health` | Gesundheit | Gewicht, Körperfett, Muskel- und Knochenmasse, BMI |

Die Antworten sind knappes JSON in metrischen Einheiten; die Einheit steht im Feldnamen (`distance_km`,
`duration_min`, `time_s`). Zeiten gelten in der Zeitzone des Dienstes. Den Satz formuliert der Assistent selbst.

## Wenn es nicht klappt

Meldungen des Befehls zeigt Claude Desktop im Protokoll des Servers (**Einstellungen → Entwickler**).

| Meldung | Ursache |
| :--- | :--- |
| `TRACKCRAFT_TOKEN ist nicht gesetzt` | `env` fehlt in der Konfiguration oder ist leer |
| `Token ungültig oder Zugang widerrufen` | Token falsch kopiert, oder der Zugang wurde gelöscht |
| `… nicht erreichbar` | Adresse falsch, Dienst aus, oder das Zertifikat gilt auf diesem Rechner nicht (CA fehlt) |
| `GET /access antwortet 403 host_not_allowed` | Die Adresse ist kein Name aus `allowed_origins` des Dienstes |
| `Der Dienst kennt GET /access nicht` | TrackCraft auf dem Server ist älter als der Befehl; den Dienst aktualisieren |
