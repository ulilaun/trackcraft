<p align="center"><img src="docs/assets/trackcraft-icon.svg" width="96" alt="TrackCraft"></p>

# TrackCraft

<p align="center"><b>Your own segments and leaderboards, like on Strava – matched retroactively across every activity you ever recorded, with Garmin import, no cloud and no subscription.</b></p>

<p align="center"><a href="README.md">Deutsch</a> · <a href="#try-it">Try it in two minutes</a> · <a href="#installation">Installation</a> · <a href="#faq">FAQ</a></p>

**Your training data on your own machine.** TrackCraft is a self-hosted training platform for FIT and GPX files: import activities, view them on a map, draw your own segments and routes, track personal bests across years and seasons, analyse heart rate and power in zones, follow training load, form and weight, and plan your training up to your next goal. No cloud, no account, inside your home network.

Status: version 1.5. **The user interface is available in English and German**, metric or imperial (Settings → Appearance, with date and number format chosen separately); the guides for Windows, Linux and Docker are in English and German, the specification in `docs` is German. TrackCraft is built for **one person** in their home network and deliberately has **no login** (see [Security](#security-home-network-only)).

**Try it without installing:** the [demo](#try-it) with made-up rides on Mallorca starts with a double-click on Windows or with a single `docker compose` command.

<p align="center"><img src="docs/screenshots/segment-erstellen.gif" width="720" alt="Animation: while creating a segment on a ride, the suggested climbs and descents are paged through, the climb to Lluc is picked and saved as a segment. TrackCraft matches it against all activities and shows the history of best times."></p>
<p align="center"><sub>Pick a suggested climb (or mark your own), save it, done: TrackCraft instantly finds the segment in every past ride (shown with the German UI).</sub></p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/aktivitaet-dunkel.png">
  <img src="docs/screenshots/aktivitaet-hell.png" alt="Activity detail of a road ride with key figures including power, map and a chart of elevation and power with power zones">
</picture>

| Segment with leaderboard | Statistics |
| :---: | :---: |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/segment-dunkel.png"><img src="docs/screenshots/segment-hell.png" alt="Segment Sa Calobra with map, elevation profile and best times"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/statistik-dunkel.png"><img src="docs/screenshots/statistik-hell.png" alt="Statistics with seasons, monthly distance and split by sport"></picture> |
| **Dashboard** | **Activity list** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/dashboard-dunkel.png"><img src="docs/screenshots/dashboard-hell.png" alt="Dashboard with recent activities, week, form, next goal, month and year"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/aktivitaeten-dunkel.png"><img src="docs/screenshots/aktivitaeten-hell.png" alt="Activity list with filters and totals"></picture> |
| **Form** | **Plan** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/form-dunkel.png"><img src="docs/screenshots/form-hell.png" alt="Fitness, fatigue and form over time with a forecast"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/plan-dunkel.png"><img src="docs/screenshots/plan-hell.png" alt="Training plan in the calendar with completed and planned sessions and a goal"></picture> |
| **MTB ride with heart rate zones** | **Health** |
| <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/aktivitaet-mtb-dunkel.png"><img src="docs/screenshots/aktivitaet-mtb-hell.png" alt="MTB ride: map coloured by heart rate zone, chart with zone bands and time per zone"></picture> | <picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/gesundheit-dunkel.png"><img src="docs/screenshots/gesundheit-hell.png" alt="Health page with tiles and weight curve with trend"></picture> |

All screenshots show made-up sample data on Mallorca ([scripts/demo](scripts/demo/README.md)) with the German UI; a tablet view is in [docs/screenshots](docs/screenshots).

## Features

**Import**
- FIT and GPX files by drag and drop, many at once; files without conflicts are saved without asking.
- Detects duplicates, fixes wrong device clocks and remembers rejected files.
- Filters GPS outliers, smooths elevation and detects rides in a car or train: such activities are imported flagged and only count in analyses once trimmed or confirmed as "no vehicle". The list can show just these.
- Reads heart rate, power (watts) and cadence from FIT and GPX; existing activities get power and cadence read once from the stored originals when you update.
- **Moving from Strava:** upload the Strava data export as one ZIP (compressed `.gz` files too); sport, title and description come along ([guide](docs/anleitungen/strava.en.md)).
- **Garmin Connect:** uses the personal Garmin API to fetch your whole history from a start date, then new activities periodically, and optionally weight and body composition; activities uploaded to Garmin as GPX or trimmed in Garmin come along too. Name and description from Garmin Connect are taken over; a title given in TrackCraft stays.

**Activities**
- List with filters (sport, period, season, route) and totals, sortable by every column (including title, speed, heart rate, average power and TSS); CSV export from the “⋯” menu.
- Detail page with key figures, OpenStreetMap map and a chart with two selectable curves (elevation, speed, heart rate, power, cadence), map and chart with a shared cursor; smoothing per value type (none, light, strong), in the comparison too; maps can go full screen on desktop and tablet.
- **Zones:** coloured heart rate or power zones behind the curve and the time per zone below it, also for a zoomed-in stretch; the map then draws the track in zone colours. The stretch is picked on a rail with handles below the chart, by touch too, and highlighted on the map.
- **Power:** tiles with average and max power, NP, work (kJ), IF and TSS plus average cadence (steps per minute for running).
- Edit title, sport, place, description and time; an empty place is suggested from your other activities or OpenStreetMap, and a title at the click of a button from the recognised route or very similar activities.
- Compare two similar activities: tiles with the difference, both tracks on one map with the shared segments beside it, a chart of both activities over distance in sync with the map, with heart rate zones and also for power and cadence.
- Trim the track: cut off the start or end (forgot to stop recording in the car) or cut out a stretch as a gap; only removes points, visibly marked, can always be undone. The profile shows elevation or speed over time or distance and zooms to the selection; a detected vehicle section is highlighted and can be selected with one click.
- **Moving time:** pauses are detected and do not count towards averages, totals and the plan; the total time is shown next to it.
- Merge activities: stopped and restarted by mistake? Append the activity directly after, as often as needed; the pause does not count, a segment across the stop is found, “Split again” undoes everything.
- Trimming, merging and correcting elevation start from the edit dialog; cancelling takes you back there.
- **Correct elevation:** on request, replace missing or inaccurate GPS elevation with the Copernicus GLO-30 elevation model, or keep a barometer's profile and only align its offset at the start, with a preview; the original file stays unchanged and the correction can be undone.
- Sports: cycling, e-bike, running, skiing, swimming and gym, with sub-types (road, MTB, trail …) managed in the UI.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/vergleich-dunkel.png"><img src="docs/screenshots/vergleich-hell.png" width="720" alt="Comparing two rides: tiles with the difference, both tracks on one map, shared segments beside it and a chart over distance"></picture></p>

**Segments and routes**
- Mark a section directly on an activity's map and save it as a segment or a whole route, also by touch on a tablet.
- **Suggestions:** when you create a segment, TrackCraft suggests the climbs of the activity (from 1 km, 50 m of climbing and 3 % grade), and for cycling, e-bike and skiing the descents too; page through them with ◀ ▶, existing segments are skipped.
- TrackCraft finds every segment in all past and future activities, even with GPS drift and gaps.
- Leaderboards overall, per year and per season, with a season-best badge, a history chart and training load per attempt.
- Segment list sortable by every column (category, grade, number of attempts, best time, last attempt …).
- Detects loops and warns when a new route matches an existing one.
- Unranked attempts (e.g. with a detour) stay off the leaderboard; **review mode** overlays them on the reference and shows where and how far they deviate. An attempt that deviates only slightly (at most 1 % of the length, at least 100 m, configurable) can be put on the leaderboard by hand with **Rank anyway** and taken off again.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/pruefen-dunkel.png"><img src="docs/screenshots/pruefen-hell.png" width="720" alt="Review mode: a ride with a detour overlaid on the reference of the Sa Calobra segment, deviation marked in red"></picture></p>

**Analysis, load and planning**
- Dashboard (recent activities, week, form, next goal, month and year), statistics over any period (weekly view by distance, time or load), and freely named **seasons** that drive leaderboards, filters and statistics.
- Heart rate zones, training load per activity (Banister TRIMP), and a **Form** page with fitness, fatigue and form plus a forecast.
- Power zones the same way: FTP and seven Coggan zones (limits adjustable), overall or per sport, giving IF, TSS and time in power zones; TSS is an extra figure, form keeps using TRIMP.
- **Health:** weight, body fat, body water, muscle and bone mass, entered by hand or fetched from Garmin Connect (e.g. an Index scale), BMI from your height; a **Health** page with tiles, up to two curves with a 7-day trend, periods from 30 days to everything, the list of measurements and CSV export.
- Calendar with planned sessions, series, templates and drag and drop; goals such as races, and a **planning assistant** that suggests sessions up to the goal.

**Operations**
- Runs as a Windows service, a Linux systemd service (e.g. in a Proxmox container) or with Docker.
- Own HTTPS with a home-network certificate authority created by the setup.
- **Access for other programs:** create a token under Settings → Access tokens and choose the areas a program may read. It cannot change anything except planned sessions, and those only with "May plan"; it never gets coordinates or track points; heart rate only if you allow it.
- **AI assistant:** `trackcraft mcp` connects an assistant such as Claude Desktop to your data through such an access and plans training sessions if you allow it ([guide](docs/anleitungen/ki-assistent.en.md)).
- **Home Assistant:** training volume, form, the training plan as a calendar and, if you like, health values, with a dedicated [integration](https://github.com/ulilaun/ha-trackcraft). Set up with a code from TrackCraft ([guide](docs/anleitungen/home-assistant.en.md)).
- Works on desktop, tablet and phone, light and dark theme.
- **Optional areas:** Health, Form and Plan can each be hidden in Settings; the data stays.
- One SQLite database plus your unchanged original files; every figure can be recomputed from the originals.
- **Backup:** daily to a target of your choice, time and number of backups adjustable; restore with preview and verification right in the UI (**Data** page).
- Stored secrets such as the Garmin key are kept encrypted in the database.
- Settings → **System** shows version, platform, disk space and warnings (e.g. failed backup, low disk space, expiring certificate).
- **Export:** all data as ZIP (originals, GPX per activity, data as JSON), original or GPX per activity, and the filtered activity list as CSV.

Ideas for later are described as [issues](../../issues) (in German).

## Security: home network only

TrackCraft v1 has **no login**. Whoever reaches the UI may read, change and delete everything. So TrackCraft belongs in your LAN or behind a VPN such as Tailscale or WireGuard, **never exposed to the internet through port forwarding**. The browser side is protected by HTTPS, host and origin checks and a strict Content Security Policy. Please report vulnerabilities as described in [SECURITY.md](SECURITY.md).

## Try it

A demo with the made-up Mallorca data runs on your own machine without installation. The data is shifted on start so that the last activity was yesterday; a banner marks it as a demo. An existing TrackCraft installation is not touched.

- **Windows:** unzip `trackcraft-<version>-windows-demo.zip` from the [latest release](https://github.com/ulilaun/trackcraft/releases/latest) and double-click `demo.cmd`. No administrator rights needed; the browser opens <https://localhost:8443>. Details in `DEMO.en.md`.
- **Docker:** take `compose.demo.yaml` from `trackcraft-<version>-docker.zip`, run `docker compose -f compose.demo.yaml up` and open <https://localhost:8443>. Remove everything with `docker compose -f compose.demo.yaml down -v`.

**Certificate warning:** the browser warns on first access. That is expected for the demo, which creates its own certificate on first start. Continue via **Advanced** and **Proceed to localhost**, for this demo address only. A real [installation](#installation) does not show this warning.

## Installation

Packages are available under [Releases](../../releases), each with `SHA256SUMS.txt`. Every package contains its guide in English (`BETRIEB.en.md`) and German (`BETRIEB.md`).

| Platform | Requirements | Package | Guide |
| :--- | :--- | :--- | :--- |
| Windows | Windows 11, x86-64, 2 GB free RAM | `trackcraft-<version>-windows-x86_64.zip`, run `setup.cmd` | [infrastructure/windows/BETRIEB.en.md](infrastructure/windows/BETRIEB.en.md) |
| Linux | x86-64 or arm64 with systemd and glibc ≥ 2.35 (e.g. Debian 12/13, Ubuntu 22.04+), 1 GB free RAM | `trackcraft-<version>-linux-x86_64.tar.gz` or `-linux-aarch64.tar.gz`, run `setup.sh` | [infrastructure/linux/BETRIEB.en.md](infrastructure/linux/BETRIEB.en.md) |
| Docker | x86-64 or arm64 host with Docker Engine and the Compose plugin, a reverse proxy for HTTPS in front | `trackcraft-<version>-docker.zip` with `compose.yaml`; images `ghcr.io/ulilaun/trackcraft-backend` and `-frontend`, public | [infrastructure/docker/BETRIEB.en.md](infrastructure/docker/BETRIEB.en.md) |

On Windows and Linux the setup asks for the machine's name in your home network (e.g. `trackcraft.home.arpa`), creates certificates and configuration and starts the service. An update is the same setup from the newer package; the database is migrated automatically.

**Map tiles:** by default the browser loads tiles from the OpenStreetMap Foundation (`tile.openstreetmap.org`), which is meant for occasional private use under their [tile usage policy](https://operations.osmfoundation.org/policies/tiles/). Heavy users configure their own tile provider in `[maps]`.

**Elevation model:** only when you choose "Correct elevation" on an activity does the server download the tiles of the Copernicus GLO-30 elevation model it needs (one tile per degree of latitude and longitude, a few tens of MB), once, into `database/dem` in the data folder; backups leave them out, they are downloaded again when needed. The download can be switched off under Settings → Places and elevation (then only tiles you put there yourself are used); `[elevation_model] url` points to your own mirror. The place suggestion (Nominatim) is switched off in the same place.

## FAQ

**Why is there no login?**
A deliberate choice for v1: TrackCraft is built for one person on their own network. Reach it on the go through a VPN like Tailscale or WireGuard, not through port forwarding. That keeps the attack surface small and there is no password to lose. Multiple users with login are described as a [possible extension](../../issues/39).

**Is this a Strava replacement?**
For your own analysis, yes: segments, leaderboards, statistics, heart rate and power zones, form, weight and planning. For the social part, no – there are no friends, kudos or public leaderboards. Your segments only apply to your own activities, but retroactively to all of them, including those from ten years ago.

**How do I get my old activities in?**
Via Garmin Connect (personal API key, fetches your whole history) or as FIT and GPX files by drag and drop, for example from another platform's data export (also compressed as `.gz`; TrackCraft takes the Strava export as a whole ZIP). TrackCraft detects duplicates itself. Moving from Strava is described in [docs/anleitungen/strava.en.md](docs/anleitungen/strava.en.md).

**How do I back up my data?**
Everything lives in one data folder: a SQLite database and your unchanged original files. TrackCraft backs up both daily to a backup target of your choice (USB drive, second disk or network share), only when something changed, and keeps the last five backups (time and number adjustable); additionally before every schema migration. Restore and the export of all data as ZIP are on the Data page. When moving to another machine, take the key file `secrets.key` along (see the guide), otherwise the Garmin key has to be entered again.

**What leaves my network?**
Only map tile requests (browser → OpenStreetMap or your provider), the optional place suggestion (server → Nominatim, rounded start coordinate, can be switched off), downloading an elevation model tile when you correct elevation (server → Copernicus, only the area, never the track, can be switched off) and, if configured, the Garmin Connect download (activities and optionally health data). If you connect an AI assistant, whatever it reads from the areas you allowed goes to its provider. No telemetry, no accounts, no cloud.

**Does it run on a Raspberry Pi or NAS?**
Yes, with a 64-bit OS (Raspberry Pi 4/5, arm64 NAS): there is a Linux package for arm64 (aarch64) and the Docker images are built for amd64 and arm64. It has not yet been walked through on real Pi hardware; feedback is welcome. Keep the data on an SSD rather than the SD card. A small Proxmox container with Debian is plenty as well.

## Questions, bugs and contributions

TrackCraft is a hobby project with one maintainer. Questions, bugs and ideas are welcome as [issues](../../issues), in English or German, ideally with the version (Settings → System) and platform. Please discuss code contributions in an issue first, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Development

Rust backend (Axum, SQLx/SQLite, rustls) and React frontend (React 19, TypeScript, Vite, Tailwind, Leaflet, Recharts). The specification in [docs](docs/README.md) (ADRs, RFCs, OpenAPI contract) is binding: behaviour changes go into the relevant RFC first. Backend tests check every API response against the [OpenAPI contract](docs/api/openapi.yaml), and CI lints the contract with Redocly. Build and test commands are listed in the [German README](README.md#entwicklung).

## License

TrackCraft is licensed under the [GNU Affero General Public License v3.0 or later](LICENSE). Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL). Copernicus GLO-30 elevation model: © DLR e.V. 2010–2014 and © Airbus Defence and Space GmbH 2014–2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.
