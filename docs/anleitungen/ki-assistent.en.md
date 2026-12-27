# TrackCraft in an AI assistant (MCP)

*Deutsche Fassung: [ki-assistent.md](ki-assistent.md)*

With `trackcraft mcp`, an AI assistant such as Claude Desktop answers questions about your training data, for
example "How many km did I ride in October?" or "My fastest times on climb X?". The command is an MCP server
(Model Context Protocol): the assistant starts it on your computer, and it reads through the REST API of your
TrackCraft service. It cannot change anything unless you explicitly allow it to plan training
sessions.

**Privacy:** whatever the assistant reads goes to its provider. That is why you create a separate access and
enable only the areas the assistant should see. It never gets coordinates or track points, and heart rate only
if you turn on the sub-switch.

## 1. Create an access

1. In TrackCraft open **Settings → Access tokens** and click **Access**.
2. Give it a name, for example "Claude", and turn on the areas (Activities, Segments, Routes, Statistics, Form,
   Plan, Health). Heart rate as needed. If the assistant should also plan, turn on **May plan** under Plan as well
   (see [Planning](#planning)).
3. Choose **Create** and copy the token. It is shown only this once.

The tools the assistant gets follow the areas. If you change them later, the change applies from the
next tool call. The assistant shows new tools once it reloads the tool list; TrackCraft tells it about the change,
otherwise restarting the assistant helps.

## 2. Program and certificate

`trackcraft mcp` is part of the normal program (`trackcraft.exe` on Windows, `trackcraft` on Linux). If
TrackCraft runs on another computer, for example a server in your home network, the unpacked package from the
[release](https://github.com/ulilaun/trackcraft/releases/latest) is enough on the computer with the assistant; no
`setup` is needed.

The command checks the service's certificate against the system certificate store. If the TrackCraft CA is already
trusted on this computer (the browser shows TrackCraft without a warning), there is nothing more to do. Otherwise
import the CA once, as described in the operating guide of your installation.

The address must be a name from the service's `allowed_origins`, not an IP address.

## 3. Add it to the assistant

Claude Desktop starts local MCP servers from a configuration file. Chat and the Code tab each have their own; add
TrackCraft where you want to ask. The app's settings pages change from version to version, the files stay.

In both cases the server entry looks like this (adjust path, address and token):

```json
"trackcraft": {
  "command": "C:\\Program Files\\TrackCraft\\trackcraft.exe",
  "args": ["mcp", "--url", "https://trackcraft.fritz.box"],
  "env": { "TRACKCRAFT_TOKEN": "tc_…" }
}
```

The token goes in `env`, not in `args`, so it does not show up in process lists. In JSON every backslash in the
path needs a second one.

### Chat

File `claude_desktop_config.json`, entry under `"mcpServers"`:

- installed from the Microsoft Store: `%LOCALAPPDATA%\Packages\Claude_<id>\LocalCache\Roaming\Claude\`
- otherwise: `%APPDATA%\Claude\`

If the file does not exist yet, with TrackCraft as the only server it looks like this:

```json
{
  "mcpServers": {
    "trackcraft": { "command": "…", "args": ["mcp", "--url", "…"], "env": { "TRACKCRAFT_TOKEN": "tc_…" } }
  }
}
```

Then quit Claude Desktop completely (including the notification area of the taskbar) and start it again.

### Code tab (Claude Code)

File `%USERPROFILE%\.claude.json`, entry under the top-level `"mcpServers"` (it then applies to all projects), with
an additional `"type": "stdio"`. The file holds many other settings: only add this entry, and quit the app first.
If you have the `claude` command line installed, use this instead:

```powershell
claude mcp add --scope user trackcraft --env TRACKCRAFT_TOKEN=tc_… -- "C:\Program Files\TrackCraft\trackcraft.exe" mcp --url https://trackcraft.fritz.box
```

The tools are available in every session started afterwards.

Other MCP clients that start local servers over stdio are set up the same way.

## Tools

| Tool | Area | Returns |
| :--- | :--- | :--- |
| `whoami` | always | access name, enabled areas, today's date, time zone |
| `search_activities` | Activities | activities by period, sport class or text, with a total over all matches |
| `get_activity` | Activities | one activity with all metrics and its description |
| `statistics` | Statistics | totals per sport class and records, optionally per month or week |
| `search_segments` | Segments or Routes | segments and routes with best time and number of attempts |
| `segment_efforts` | Segments or Routes | leaderboard or all attempts of a segment or route |
| `form` | Form | fitness, fatigue and form today and over time, optionally with a forecast |
| `plan` | Plan | planned sessions and goals |
| `plan_create` | Plan with "May plan" | creates a session |
| `plan_update` | Plan with "May plan" | moves or changes a session |
| `plan_delete` | Plan with "May plan" | deletes a session |
| `seasons` | Form | seasons with their date range |
| `health` | Health | weight, body fat, muscle and bone mass, BMI |

Answers are compact JSON in metric units; the unit is part of the field name (`distance_km`, `duration_min`,
`time_s`). `moving_min` is the time without pauses, `duration_min` the total time. Times are in the service's time zone. The assistant writes the sentences itself. Messages from the
command are in German.

## Planning

With **May plan**, the assistant also understands "Plan an easy hour on the bike for Thursday" or "Move the intervals
to Friday". It can create, change, move and delete single planned sessions, and nothing else:

- Completed sessions (linked to an activity) stay locked.
- It does not create series. If a session belongs to a series, it changes or deletes only that one.
- Goals, templates and the planning assistant remain yours.

Changing and deleting are marked as destructive for the assistant. Whether it asks first is up to its own tool
settings; keep the confirmation on, because deleted sessions only come back from a backup. The switch is off by
default and applies per access.

## Troubleshooting

First start the command by hand in PowerShell (token and address as in the configuration):

```powershell
$env:TRACKCRAFT_TOKEN = "tc_…"; & "C:\Program Files\TrackCraft\trackcraft.exe" mcp --url https://trackcraft.fritz.box
```

If the connection works, it reports `TrackCraft MCP: verbunden mit … als Zugang „…“` and waits for the assistant;
stop it with Ctrl+C. Otherwise it names the reason:

| Message | Cause |
| :--- | :--- |
| `TRACKCRAFT_TOKEN ist nicht gesetzt` | `env` is missing from the config or empty |
| `Token ungültig oder Zugang widerrufen` | token copied wrongly, or the access was deleted |
| `… nicht erreichbar` | wrong address, service down, or the certificate is not trusted on this computer (CA missing) |
| `GET /access antwortet 403 host_not_allowed` | the address is not a name from the service's `allowed_origins` |
| `Der Dienst kennt GET /access nicht` | TrackCraft on the server is older than the command; update the service |

If the command works by hand but the assistant does not show the tools: check the path and the JSON of the
configuration (missing comma, single backslash) and restart the assistant completely.
