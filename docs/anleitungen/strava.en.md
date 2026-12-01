# From Strava to TrackCraft

*Deutsche Fassung: [strava.md](strava.md)*

This guide describes how to move your activities from Strava to TrackCraft. It uses Strava's data export: Strava
sends you a ZIP with the original files of your activities, and you import them into TrackCraft. TrackCraft does not
connect to Strava, there is no automatic download.

## What is transferred

| From Strava | In TrackCraft |
| :--- | :--- |
| Activities with a recording (FIT, GPX) | yes, with track, times, elevation, heart rate, power and cadence, as far as the file contains them |
| Activities as TCX | no, TrackCraft does not read TCX. Workaround: export the activity from Strava as GPX (see below) |
| Manually entered activities without a recording | no, TrackCraft needs a file for every activity |
| Title | for GPX yes; FIT files have no title field, TrackCraft then generates one like `Rennrad 02.07.2023 10:02` (generated titles are currently German) |
| Description, gear, photos, kudos, comments | no (the values are in `activities.csv` in the export, TrackCraft does not read it) |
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

After unpacking the ZIP (on Windows: right-click → **Extract All**) you will find, among others:

- `activities/`: one file per activity, named by its Strava ID, e.g. `16726696527.fit.gz`. Most are `.fit.gz`, some
  `.gpx.gz` and `.tcx.gz`. The `.gz` extension means: compressed individually.
- `activities.csv`: one row per activity with name, date (in UTC), sport, description, gear and figures. The
  `Filename` column names the file in `activities/`. Rows without a file are manually entered activities.
- Many more files (profile, logins, contacts, messages, photos). For TrackCraft you only need the `activities/` folder.

The export contains personal data, including your home location in every track. Keep it safe and delete it once the
import is done.

## 3. Unpack the files

TrackCraft does not accept compressed files. Unpack all `.gz` files in `activities/` first.

**Windows** (open PowerShell in the unpacked export folder, where `activities.csv` is):

```powershell
Get-ChildItem .\activities -Filter *.gz | ForEach-Object {
    $target = Join-Path $_.DirectoryName $_.BaseName
    $in     = $_.OpenRead()
    $gz     = New-Object System.IO.Compression.GZipStream($in, [System.IO.Compression.CompressionMode]::Decompress)
    $out    = [System.IO.File]::Create($target)
    $gz.CopyTo($out)
    $out.Close(); $gz.Close(); $in.Close()
}
```

Alternatively [7-Zip](https://www.7-zip.org/) unpacks all selected `.gz` files at once (right-click → 7-Zip → **Extract Here**).

**Linux and macOS** (terminal in the export folder):

```sh
gunzip activities/*.gz
```

Afterwards `activities/` contains files ending in `.fit`, `.gpx` and `.tcx`. For the import you need the `.fit` and
`.gpx` files.

## 4. Order with Garmin Connect

If you also use the Garmin Connect download (Settings → Garmin Connect), the order matters:

- **Strava first, then Garmin** is the convenient way. The Garmin download recognises activities that already exist
  and links them without asking.
- **Garmin already downloaded:** Then most Strava files are duplicates. The import asks about every suspected duplicate
  individually. Choose **Don't import** there, the existing activity stays unchanged. With many activities it pays to
  import only the files from `activities/` that are missing in Garmin Connect, for example those from before your
  Garmin device.

## 5. Import into TrackCraft

1. Open the **Import** page in TrackCraft.
2. Drag the `.fit` and `.gpx` files from `activities/` into the drop area or pick them with **Select files**. You can
   select many files at once; each file may be up to 50 MB (default), Strava files are usually much smaller.
3. TrackCraft uploads the files one after another. Files without a conflict are saved right away. Suspected duplicates
   and files without time information wait for your decision.
4. Keep the page open while uploading. With several thousand files this takes a while; you can also import the files
   in portions of a few hundred. Open decisions expire after 24 hours, just import the affected files again.

Rejected files are listed with a reason, for example `.tcx` files ("Neither FIT nor GPX") or damaged files.

## 6. Afterwards

- **Sport:** Strava often delivers its files without a sub-type. A mountain bike ride then arrives as "Cycling",
  activities with a generic sport type as "Unknown". Change it on the activity's detail page via **Edit**. Under
  Settings → Sports you define which sport type from the file belongs to which sport class; this applies to all later
  imports. If you changed the sport in Strava afterwards, for example a run the device recorded as a ride, that change
  is not in the file. The sport according to Strava is in `activities.csv` (column `Activity Type`).
- **Title:** Change it on the detail page via **Edit**. The Strava name is in `activities.csv` (column `Activity Name`).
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
