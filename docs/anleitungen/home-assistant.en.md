# TrackCraft in Home Assistant

*Deutsche Fassung: [home-assistant.md](home-assistant.md)*

Home Assistant shows values from TrackCraft as sensors: kilometres this week, fitness and form, the next planned
session, days until your goal, and your weight if you like. Use them for dashboards, reminders and voice questions through Assist. Home Assistant
only reads; it cannot change anything.

## Recommended: the integration

The integration [ha-trackcraft](https://github.com/ulilaun/ha-trackcraft) creates all sensors and calendars by itself,
without any files. It needs Home Assistant 2026.3 or later and HACS.

1. [Install](https://github.com/ulilaun/ha-trackcraft/blob/main/README.en.md#install) the integration.
2. In TrackCraft, create an access "Home Assistant" with the areas you want under **Settings → Access tokens** and copy
   the **setup code**. It contains the token, so treat it like a password.
3. Add **TrackCraft** in Home Assistant and paste the code.

## Without the integration: sensors from a YAML file

The rest of this guide is for you if you do not want to install an integration. The sensors query the REST API with `curl`, which is part of the Home Assistant container. The usual REST sensor of
Home Assistant does not trust the TrackCraft CA and would only let you turn certificate checking off altogether; `curl`
checks against the CA file. Tested with Home Assistant 2026.12.

## 1. Create an access

1. In TrackCraft open **Settings → Access tokens** and click **Access**.
2. Name it "Home Assistant" and turn on the areas **Statistics**, **Form** and **Plan**, plus
   **Health** for weight and body fat. Leave "May plan" off.
3. Choose **Create** and copy the token under "Other programs". It is shown only this once.

## 2. Put the files into Home Assistant

Create a folder `trackcraft` next to `configuration.yaml`, for example with the "File editor" or "Studio Code Server"
app. It holds three files.

**`TrackCraft-CA.crt`** is the public CA certificate of your service:

- Windows: `C:\ProgramData\TrackCraft\TrackCraft-CA.crt`
- Linux: `/etc/trackcraft/TrackCraft-CA.crt`
- Docker behind Caddy: Caddy's `root.crt`, renamed (see the [Docker guide](../../infrastructure/docker/BETRIEB.en.md))

**`curl.conf`** holds the token and the path to the CA:

```text
header = "Authorization: Bearer tc_…"
cacert = "trackcraft/TrackCraft-CA.crt"
silent
show-error
fail
max-time = 10
```

This keeps the token out of command lines and logs. The file does end up in Home Assistant backups. The token can only
read the areas you granted, and you can revoke it at any time.

**`trackcraft.yaml`** holds the sensors. Replace `trackcraft.fritz.box` everywhere with the name of your service (one
from `allowed_origins`, not an IP address, with the port if it is not 443). Delete what you do not need:

```yaml
command_line:
  # Statistics
  - sensor:
      name: "TrackCraft Kilometres this week"
      unique_id: trackcraft_week_km
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/stats/dashboard"
      scan_interval: 900
      value_template: >-
        {{ (value_json.data.week.summaries | selectattr('sport_class', 'eq', 'all')
           | map(attribute='distance_m') | first | default(0) / 1000) | round(1) }}
      unit_of_measurement: km
  - sensor:
      name: "TrackCraft Hours this week"
      unique_id: trackcraft_week_hours
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/stats/dashboard"
      scan_interval: 900
      value_template: >-
        {{ (value_json.data.week.summaries | selectattr('sport_class', 'eq', 'all')
           | map(attribute='moving_time_ms') | first | default(0) / 3600000) | round(1) }}
      unit_of_measurement: h
  - sensor:
      name: "TrackCraft Kilometres this month"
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
      name: "TrackCraft Fatigue"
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
      name: "TrackCraft Next session"
      unique_id: trackcraft_next_unit
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan"
      scan_interval: 900
      value_template: >-
        {% set u = value_json.data.units | selectattr('status', 'eq', 'planned')
           | selectattr('date', 'ge', value_json.data.today) | sort(attribute='date') | first | default(none) %}
        {{ u.title if u else 'nothing planned' }}
  - sensor:
      name: "TrackCraft Next session on"
      unique_id: trackcraft_next_unit_date
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan"
      scan_interval: 900
      value_template: >-
        {% set u = value_json.data.units | selectattr('status', 'eq', 'planned')
           | selectattr('date', 'ge', value_json.data.today) | sort(attribute='date') | first | default(none) %}
        {{ u.date if u else none }}
      device_class: date
  - sensor:
      name: "TrackCraft Next session duration"
      unique_id: trackcraft_next_unit_minutes
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan"
      scan_interval: 900
      value_template: >-
        {% set u = value_json.data.units | selectattr('status', 'eq', 'planned')
           | selectattr('date', 'ge', value_json.data.today) | sort(attribute='date') | first | default(none) %}
        {{ u.load.minutes if u else none }}
      unit_of_measurement: min
  - sensor:
      name: "TrackCraft Next goal"
      unique_id: trackcraft_next_goal
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan"
      scan_interval: 900
      value_template: >-
        {% set g = value_json.data.goals | selectattr('date', 'ge', value_json.data.today)
           | sort(attribute='date') | first | default(none) %}
        {{ g.name if g else 'no goal' }}
  - sensor:
      name: "TrackCraft Days until goal"
      unique_id: trackcraft_next_goal_days
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan"
      scan_interval: 900
      value_template: >-
        {% set g = value_json.data.goals | selectattr('date', 'ge', value_json.data.today)
           | sort(attribute='date') | first | default(none) %}
        {{ (as_datetime(g.date) - as_datetime(value_json.data.today)).days if g else none }}
      unit_of_measurement: "days"
  # Health (only with the area Health granted to the access)
  - sensor:
      name: "TrackCraft Weight"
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
      name: "TrackCraft Body fat"
      unique_id: trackcraft_body_fat
      command: "curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/body-measurements"
      scan_interval: 900
      value_template: >-
        {% set m = value_json.data | rejectattr('body_fat_pct', 'none') | list | last | default(none) %}
        {{ m.body_fat_pct | round(1) if m else none }}
      unit_of_measurement: "%"
      state_class: measurement
```

Form, Plan and Health only work if the area is granted to the access and not hidden in TrackCraft. Without Health, leave
out the last block. Weight and body fat show the latest measurement; Home Assistant does not take over older values, its
history starts when you set this up.

## 3. Include them

Add this to `configuration.yaml`. If it already has `homeassistant:`, only add `packages` below it:

```yaml
homeassistant:
  packages:
    trackcraft: !include trackcraft/trackcraft.yaml
```

Then check the configuration under **Developer tools → YAML** and restart Home Assistant. The sensors are called
`sensor.trackcraft_…` and update every 15 minutes.

## Example: reminder in the afternoon

A message at 5 pm if a session is still open for today. Replace `notify.mobile_app_phone` with your device:

```yaml
alias: Training today
triggers:
  - trigger: time
    at: "17:00:00"
conditions:
  - condition: template
    value_template: "{{ states('sensor.trackcraft_next_session_on') == now().date() | string }}"
actions:
  - action: notify.mobile_app_phone
    data:
      message: >-
        Today: {{ states('sensor.trackcraft_next_session') }}
        ({{ states('sensor.trackcraft_next_session_duration') }} min)
```

## Voice questions with Assist

Expose the sensors to Assist under **Settings → Voice assistants → Expose**, ideally with an alias such as "training
kilometres". If your assistant uses a cloud model, the exposed values go to its provider; better not expose
health values then.

## Troubleshooting

Errors are listed under **Settings → System → Logs** for `command_line`. To see the reason, run the command by hand in
the folder of `configuration.yaml` (for example with the "Terminal & SSH" app):

```bash
curl -K trackcraft/curl.conf https://trackcraft.fritz.box/api/v1/plan
```

| Message | Cause |
| :--- | :--- |
| `Could not resolve host` | Home Assistant does not know the name; it has to be in your home network's DNS |
| `SSL certificate problem` | Wrong or missing CA file, or TrackCraft has a new CA by now |
| `returned error: 401` | Token copied incorrectly, or the access was revoked |
| `returned error: 403` | Area not granted or hidden, or the name is not in `allowed_origins` |

If a request fails, the sensors keep their last value.
