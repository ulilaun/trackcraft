# TrackCraft in an AI assistant (MCP)

*Deutsche Fassung: [ki-assistent.md](ki-assistent.md)*

With `trackcraft mcp`, an AI assistant such as Claude Desktop answers questions about your training data, for
example "How many km did I ride in October?" or "My fastest times on climb X?". The command is an MCP server
(Model Context Protocol): the assistant starts it on your computer, and it reads through the REST API of your
TrackCraft service. It only reads; it cannot change anything.

**Privacy:** whatever the assistant reads goes to its provider. That is why you create a separate access and
enable only the areas the assistant should see. It never gets coordinates or track points, and heart rate only
if you turn on the sub-switch.

## 1. Create an access

1. In TrackCraft open **Settings → Access tokens** and click **Access**.
2. Give it a name, for example "Claude", and turn on the areas (Activities, Segments, Routes, Statistics, Form,
   Plan, Health). Heart rate as needed.
3. Choose **Create** and copy the token. It is shown only this once.

The tools the assistant gets follow the areas. If you change them later, the change applies as soon as the
assistant asks for the tool list again, at the latest after restarting the assistant.

## 2. Program and certificate

`trackcraft mcp` is part of the normal program (`trackcraft.exe` on Windows, `trackcraft` on Linux). If
TrackCraft runs on another computer, for example a server in your home network, the unpacked package from the
[release](https://github.com/ulilaun/trackcraft/releases/latest) is enough on the computer with the assistant; no
`setup` is needed.

The command checks the service's certificate against the system certificate store. If the TrackCraft CA is already
trusted on this computer (the browser shows TrackCraft without a warning), there is nothing more to do. Otherwise
import the CA once, as described in the operating guide of your installation.

The address must be a name from the service's `allowed_origins`, not an IP address.

## 3. Set up Claude Desktop

In Claude Desktop, **Settings → Developer → Edit config** opens `claude_desktop_config.json`. Add the server there
(adjust path, address and token):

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

The token goes in `env`, not in `args`, so it does not show up in process lists. Then quit Claude Desktop
completely and start it again. Other MCP clients that start local servers over stdio are set up the same way.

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
| `seasons` | Form | seasons with their date range |
| `health` | Health | weight, body fat, muscle and bone mass, BMI |

Answers are compact JSON in metric units; the unit is part of the field name (`distance_km`, `duration_min`,
`time_s`). Times are in the service's time zone. The assistant writes the sentences itself. Messages from the
command are in German.

## Troubleshooting

Claude Desktop shows the command's messages in the server log (**Settings → Developer**).

| Message | Cause |
| :--- | :--- |
| `TRACKCRAFT_TOKEN ist nicht gesetzt` | `env` is missing from the config or empty |
| `Token ungültig oder Zugang widerrufen` | token copied wrongly, or the access was deleted |
| `… nicht erreichbar` | wrong address, service down, or the certificate is not trusted on this computer (CA missing) |
| `GET /access antwortet 403 host_not_allowed` | the address is not a name from the service's `allowed_origins` |
| `Der Dienst kennt GET /access nicht` | TrackCraft on the server is older than the command; update the service |
