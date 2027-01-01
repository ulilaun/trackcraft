# From Strava to TrackCraft

*Deutsche Fassung: [strava.md](strava.md)*

This guide describes how to move your activities from Strava to TrackCraft. It uses Strava's data export: Strava
sends you a ZIP with the original files of your activities, and you import them into TrackCraft. TrackCraft does not
connect to Strava, there is no automatic download.

## What is transferred

| From Strava | In TrackCraft |
| :--- | :--- |
| Activities with a recording (FIT, GPX) | yes, with track, times, elevation, heart rate, power and cadence, as far as the file contains them |
| Activities as TCX | no, TrackCraft does not read TCX; the import skips them. Workaround: export the activity from Strava as GPX (see below) |
| Manually entered activities without a recording | no, TrackCraft needs a file for every activity |
| Sport | yes, from `activities.csv` if the file names no sport or you changed it in Strava; otherwise the more precise information in the file wins (e.g. road bike instead of cycling) |
| Title and description | yes, from `activities.csv` |
| Gear, photos, kudos, comments | no |
| Strava segments and best times | no. In TrackCraft you create your own segments, they apply retroactively to all activities |

## 1. Request the export from Strava

The export is only available on the Strava website, not in the app.

1. Log in on strava.com.
2. Hover over your name in the upper right, choose **Settings** and the **My Account** tab on the left.
3. Under **Download your account** click **Get Started**, on the next page **Request download**.
   In the German interface: **Einstellungen** → **Mein Konto** → **Konto herunterladen** → **Start** → **Download anfordern**.
4. After a while, according to Strava "a few hours", Strava sends an email with a link to the ZIP. Depending on the
   number of activities it is a few hundred MB.

## 2. What the export contains

You don't need to unpack the ZIP, TrackCraft reads it directly. If you want to look inside (on Windows: right-click →
**Extract All**), you will find, among others:

- `activities/`: one file per activity, named by its Strava ID, e.g. `16726696527.fit.gz`. Most are `.fit.gz`, some
  `.gpx.gz` and `.tcx.gz`. The `.gz` extension means: compressed individually.
- `activities.csv`: one row per activity with name, date (in UTC), sport, description, gear and figures. The
  `Filename` column names the file in `activities/`. Rows without a file are manually entered activities.
- Many more files (profile, logins, contacts, messages, photos). TrackCraft only reads `activities.csv` and the
  `activities/` folder, everything else stays on your computer: the browser uploads only the activity files.

The export contains personal data, including your home location in every track. Keep it safe and delete it once the
import is done.

## 3. Order with Garmin Connect

If you also use the Garmin Connect download (Settings → Sources), the order matters:

- **Strava first, then Garmin** is the convenient way. The Garmin download recognises activities that already exist
  and links them without asking.
- **Garmin already downloaded:** Then most Strava files are duplicates. The import asks about every suspected duplicate
  individually. Choose **Don't import** there, the existing activity stays unchanged. With many activities it pays to
  import only the files that are missing in Garmin Connect, for example those from before your Garmin device: unpack
  the ZIP and select `activities.csv` together with the files you want from `activities/` (see below).

## 4. Import into TrackCraft

1. Open the **Data** page in TrackCraft (section **Download & import**).
2. Drag the ZIP from Strava as it is into the drop area or pick it with **Select files**. TrackCraft recognises the
   export by `activities.csv` and tells you up front how many activities will be imported and how many are skipped
   (TCX files and activities without a file).
3. TrackCraft uploads the activities one after another, each with sport, title and description from
   `activities.csv`. Each activity may be up to 50 MB (default), Strava files are usually much smaller; the ZIP as a
   whole may be larger. Activities without a conflict are saved right away. Suspected duplicates and files without
   time information wait for your decision.
4. Keep the page open while uploading. With several thousand activities this takes a few minutes. Open decisions
   expire after 24 hours; if you import the ZIP again afterwards, activities already saved count as "already imported".

**Importing only part of it:** unpack the ZIP and select `activities.csv` together with the files you want from
`activities/`. TrackCraft accepts the compressed `.fit.gz` and `.gpx.gz` files directly, you don't need to unpack
them. Without `activities.csv`, sport, title and description from Strava are missing.

Rejected files are listed with a reason, for example damaged files.

## 5. Afterwards

- **Sport:** The Strava types appear under Settings → Sports as entries of their own, such as `strava:ride` or
  `strava:nordic_ski`. There you define which sport class and sub-type they belong to; this applies to later imports.
  Change single activities on their detail page via **Edit**. Strava lacks some sub-types: a skating session is
  "Nordic Ski" in Strava and arrives as Nordic unless the file itself says more.
- **Title and description:** Change them on the detail page via **Edit**.
- **TCX activities:** Open the activity in Strava, choose **Export GPX** in the **…** (More) menu and import the GPX file.
- **Single activities** without a full export: **Export Original** in the same menu gives you the uploaded file,
  usually FIT.

## Good to know

- Strava returns the file as it was uploaded, but not always byte for byte: a FIT file from the device and the same
  ride from the Strava export are two different files for TrackCraft. The duplicate check (start ±60 s, total time and
  distance ±5 %) still recognises them.
- If you uploaded an activity to Strava twice, it is in the export twice. TrackCraft notices: a byte-identical file is
  skipped as "already imported", a similar one ends up as a suspected duplicate for your decision.
- TrackCraft calculates distance and time itself from the recorded points. They can differ from the values in Strava,
  especially if you cropped or edited the activity in Strava; the export contains the uploaded version.
- Activities that reached Strava through other services are often in the export as a FIT file generated by Strava. They
  usually contain only sport, time, position and sensor values, no device information and no sub-type.
