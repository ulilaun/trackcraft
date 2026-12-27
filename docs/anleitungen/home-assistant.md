# TrackCraft in Home Assistant

*English version: [home-assistant.en.md](home-assistant.en.md)*

Home Assistant zeigt Werte aus TrackCraft als Sensoren: Kilometer der Woche, Fitness und Form, die nächste geplante
Einheit, Tage bis zum Ziel, auf Wunsch auch das Gewicht. Damit gehen Dashboards, Erinnerungen und Sprachfragen über Assist. Home Assistant liest
nur, ändern kann es nichts.

## Empfohlen: die Integration

Die Integration [ha-trackcraft](https://github.com/ulilaun/ha-trackcraft) legt alle Sensoren und Kalender selbst an, ganz
ohne Dateien. Sie braucht Home Assistant ab 2026.3 und HACS.

1. Die Integration [installieren](https://github.com/ulilaun/ha-trackcraft#installieren).
2. In TrackCraft unter **Einstellungen → Zugänge** einen Zugang „Home Assistant“ mit den gewünschten Bereichen anlegen
   und den **Einrichtungscode** kopieren. Er enthält das Token, behandle ihn also wie ein Passwort.
3. In Home Assistant **TrackCraft** hinzufügen und den Code einfügen.

## Ohne Integration: Sensoren aus einer YAML-Datei

Der Rest dieser Anleitung gilt, wenn du keine Integration installieren möchtest. Die Sensoren rufen die REST-API mit `curl` ab, das im Container von Home Assistant enthalten ist. Der übliche
REST-Sensor von Home Assistant vertraut der TrackCraft-CA nicht und hätte dafür nur den Schalter, die
Zertifikatsprüfung ganz abzuschalten; `curl` prüft gegen die CA-Datei. Getestet mit Home Assistant 2026.12.

## 1. Zugang anlegen

1. In TrackCraft **Einstellungen → Zugänge** öffnen und auf **Zugang** klicken.
2. Name „Home Assistant“, Bereiche **Statistik**, **Form** und **Plan** einschalten, für Gewicht und
   Körperfett auch **Gesundheit**. „Darf planen“ bleibt aus.
3. **Anlegen** wählen und unter „Andere Programme“ das Token kopieren. Es wird nur dieses eine Mal angezeigt.

## 2. Dateien in Home Assistant ablegen

Neben der `configuration.yaml` einen Ordner `trackcraft` anlegen, etwa mit der App „File editor“ oder „Studio Code
Server“. Hinein kommen drei Dateien.

**`TrackCraft-CA.crt`** ist das öffentliche CA-Zertifikat deines Dienstes:

- Windows: `C:\ProgramData\TrackCraft\TrackCraft-CA.crt`
- Linux: `/etc/trackcraft/TrackCraft-CA.crt`
- Docker mit vorgeschaltetem Caddy: dessen `root.crt`, umbenannt (siehe [Docker-Anleitung](../../infrastructure/docker/BETRIEB.md))

**`curl.conf`** enthält das Token und den Pfad zur CA:

```text
header = "Authorization: Bearer tc_…"
cacert = "trackcraft/TrackCraft-CA.crt"
silent
show-error
fail
max-time = 10
```

Das Token steht damit in keiner Kommandozeile und nicht im Protokoll. Die Datei landet aber in den Sicherungen von
Home Assistant. Mit dem Token lassen sich nur die freigegebenen Bereiche lesen; widerrufen kannst du es jederzeit.

**`trackcraft.yaml`** enthält die Sensoren. Ersetze `trackcraft.fritz.box` überall durch den Namen deines Dienstes
(einer aus `allowed_origins`, keine IP-Adresse, bei anderem Port als 443 mit Port). Was du nicht brauchst, löschst du:

```yaml
command_line:
  # Statistik
  - sensor:
      name: "TrackCraft Kilometer diese Woche"
      unique_id: trackcraft_week_km
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/stats/dashboard"
      scan_interval: 900
      value_template: >-
        {{ (value_json.data.week.summaries | selectattr('sport_class', 'eq', 'all')
           | map(attribute='distance_m') | first | default(0) / 1000) | round(1) }}
      unit_of_measurement: km
  - sensor:
      name: "TrackCraft Stunden diese Woche"
      unique_id: trackcraft_week_hours
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/stats/dashboard"
      scan_interval: 900
      value_template: >-
        {{ (value_json.data.week.summaries | selectattr('sport_class', 'eq', 'all')
           | map(attribute='moving_time_ms') | first | default(0) / 3600000) | round(1) }}
      unit_of_measurement: h
  - sensor:
      name: "TrackCraft Kilometer diesen Monat"
      unique_id: trackcraft_month_km
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/stats/dashboard"
      scan_interval: 900
      value_template: >-
        {{ (value_json.data.month.summaries | selectattr('sport_class', 'eq', 'all')
           | map(attribute='distance_m') | first | default(0) / 1000) | round(1) }}
      unit_of_measurement: km
  # Form
  - sensor:
      name: "TrackCraft Fitness"
      unique_id: trackcraft_fitness
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/form"
      scan_interval: 900
      value_template: >-
        {{ value_json.data.current.fitness }}
      state_class: measurement
  - sensor:
      name: "TrackCraft Ermüdung"
      unique_id: trackcraft_fatigue
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/form"
      scan_interval: 900
      value_template: >-
        {{ value_json.data.current.fatigue }}
      state_class: measurement
  - sensor:
      name: "TrackCraft Form"
      unique_id: trackcraft_form
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/form"
      scan_interval: 900
      value_template: >-
        {{ value_json.data.current.form }}
      state_class: measurement
  # Plan
  - sensor:
      name: "TrackCraft Nächste Einheit"
      unique_id: trackcraft_next_unit
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan"
      scan_interval: 900
      value_template: >-
        {% set u = value_json.data.units | selectattr('status', 'eq', 'planned')
           | selectattr('date', 'ge', value_json.data.today) | sort(attribute='date') | first | default(none) %}
        {{ u.title if u else 'nichts geplant' }}
  - sensor:
      name: "TrackCraft Nächste Einheit am"
      unique_id: trackcraft_next_unit_date
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan"
      scan_interval: 900
      value_template: >-
        {% set u = value_json.data.units | selectattr('status', 'eq', 'planned')
           | selectattr('date', 'ge', value_json.data.today) | sort(attribute='date') | first | default(none) %}
        {{ u.date if u else none }}
      device_class: date
  - sensor:
      name: "TrackCraft Nächste Einheit Dauer"
      unique_id: trackcraft_next_unit_minutes
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan"
      scan_interval: 900
      value_template: >-
        {% set u = value_json.data.units | selectattr('status', 'eq', 'planned')
           | selectattr('date', 'ge', value_json.data.today) | sort(attribute='date') | first | default(none) %}
        {{ u.load.minutes if u else none }}
      unit_of_measurement: min
  - sensor:
      name: "TrackCraft Nächstes Ziel"
      unique_id: trackcraft_next_goal
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan"
      scan_interval: 900
      value_template: >-
        {% set g = value_json.data.goals | selectattr('date', 'ge', value_json.data.today)
           | sort(attribute='date') | first | default(none) %}
        {{ g.name if g else 'kein Ziel' }}
  - sensor:
      name: "TrackCraft Tage bis zum Ziel"
      unique_id: trackcraft_next_goal_days
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan"
      scan_interval: 900
      value_template: >-
        {% set g = value_json.data.goals | selectattr('date', 'ge', value_json.data.today)
           | sort(attribute='date') | first | default(none) %}
        {{ (as_datetime(g.date) - as_datetime(value_json.data.today)).days if g else none }}
      unit_of_measurement: "Tage"
  # Gesundheit (nur mit dem Bereich Gesundheit im Zugang)
  - sensor:
      name: "TrackCraft Gewicht"
      unique_id: trackcraft_weight
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/body-measurements"
      scan_interval: 900
      value_template: >-
        {% set m = value_json.data | last | default(none) %}
        {{ (m.weight_g / 1000) | round(1) if m else none }}
      unit_of_measurement: kg
      device_class: weight
      state_class: measurement
  - sensor:
      name: "TrackCraft Körperfett"
      unique_id: trackcraft_body_fat
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/body-measurements"
      scan_interval: 900
      value_template: >-
        {% set m = value_json.data | rejectattr('body_fat_pct', 'none') | list | last | default(none) %}
        {{ m.body_fat_pct | round(1) if m else none }}
      unit_of_measurement: "%"
      state_class: measurement
```

Form, Plan und Gesundheit gibt es nur, wenn der Bereich im Zugang freigegeben und in TrackCraft nicht ausgeblendet ist.
Ohne Gesundheit den letzten Block weglassen. Gewicht und Körperfett zeigen die jeweils letzte Messung; ältere Werte
übernimmt Home Assistant nicht, der Verlauf beginnt mit dem Einrichten.

## 3. Einbinden

In der `configuration.yaml` ergänzen. Gibt es `homeassistant:` dort schon, nur `packages` darunter einfügen:

```yaml
homeassistant:
  packages:
    trackcraft: !include trackcraft/trackcraft.yaml
```

Dann unter **Entwicklerwerkzeuge → YAML** die Konfiguration prüfen und Home Assistant neu starten. Die Sensoren
heißen `sensor.trackcraft_…` und fragen alle 15 Minuten ab. Umlaute fallen in der Kennung weg, aus „Nächste Einheit“
wird `sensor.trackcraft_nachste_einheit`.

## Beispiel: Erinnerung am Nachmittag

Um 17 Uhr eine Nachricht, wenn für heute noch eine Einheit offen ist. `notify.mobile_app_handy` durch dein Gerät
ersetzen:

```yaml
alias: Training heute
triggers:
  - trigger: time
    at: "17:00:00"
conditions:
  - condition: template
    value_template: "{{ states('sensor.trackcraft_nachste_einheit_am') == now().date() | string }}"
actions:
  - action: notify.mobile_app_handy
    data:
      message: >-
        Heute: {{ states('sensor.trackcraft_nachste_einheit') }}
        ({{ states('sensor.trackcraft_nachste_einheit_dauer') }} min)
```

## Sprachfragen mit Assist

Unter **Einstellungen → Sprachassistenten → Freigeben** die Sensoren für Assist freigeben, am besten mit einem Alias wie
„Trainingskilometer“. Nutzt dein Assistent ein Cloud-Modell, gehen die freigegebenen Werte an dessen Anbieter;
Gesundheitswerte gibst du dann besser nicht frei.

## Wenn es nicht klappt

Fehler stehen unter **Einstellungen → System → Protokolle** bei `command_line`. Den Grund zeigt der Befehl von Hand,
ausgeführt im Ordner der `configuration.yaml` (z. B. mit der App „Terminal & SSH“):

```bash
curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan
```

| Meldung | Ursache |
| :--- | :--- |
| `Could not resolve host` | Home Assistant kennt den Namen nicht; er muss im DNS des Heimnetzes stehen |
| `SSL certificate problem` | Falsche oder fehlende CA-Datei, oder TrackCraft hat inzwischen eine neue CA |
| `returned error: 401` | Token falsch kopiert, oder der Zugang wurde widerrufen |
| `returned error: 403` | Bereich nicht freigegeben oder ausgeblendet, oder der Name steht nicht in `allowed_origins` |

Schlägt ein Abruf fehl, behalten die Sensoren ihren letzten Wert.
