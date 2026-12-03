import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { expandFiles, extract, parseCsv, readActivitiesCsv, readZip, uploadFields } from "./strava";
import { zip } from "./zip.test-helper";

const CSV = [
  "Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,Elapsed Time,Distance,Filename,Distance",
  '1,"Oct 22, 2026, 7:20:37 AM",Langlauf,Nordic Ski,"Spur ""frisch""\nzweite Zeile",3600,10.5,activities/1.fit.gz,10500',
  '2,"Oct 23, 2026, 7:20:37 AM",Joggen,Run,,1800,5,activities/2.gpx.gz,5000',
  '3,"Oct 24, 2026, 7:20:37 AM",Kraft,Workout,,1800,0,,0',
  '4,"Oct 25, 2026, 7:20:37 AM",Alt,Ride,,1800,0,activities/4.tcx.gz,0',
].join("\r\n");

describe("parseCsv", () => {
  it("reads quotes, doubled quotes, line breaks and BOM", () => {
    expect(parseCsv('﻿a,"b,c","d ""e""\nf"\r\n1,,3\n')).toEqual([
      ["a", "b,c", 'd "e"\nf'],
      ["1", "", "3"],
    ]);
  });
});

describe("readActivitiesCsv", () => {
  it("maps file names and counts activities without file; first of duplicate columns wins", () => {
    const csv = readActivitiesCsv(CSV)!;
    expect(csv.withoutFile).toBe(1);
    expect(csv.byFile.get("1.fit.gz")).toEqual({ type: "Nordic Ski", name: "Langlauf", description: 'Spur "frisch"\nzweite Zeile' });
    expect(csv.byFile.get("2.gpx.gz")?.type).toBe("Run");
    expect(readActivitiesCsv("a,b\n1,2")).toBeNull();
  });

  it("builds upload fields within the backend limits", () => {
    expect(uploadFields(undefined)).toEqual({});
    expect(uploadFields({ type: "Run", name: "", description: "" })).toEqual({ source_sport: "strava:Run" });
    const long = uploadFields({ type: "Ride", name: "ä".repeat(300), description: "x".repeat(20_000) });
    expect(Array.from(long.title!).length).toBe(255);
    expect(long.description!.length).toBe(10_000);
  });
});

describe("readZip and extract", () => {
  it.each([true, false])("reads entries (deflate %s)", async (deflate) => {
    const blob = new Blob([zip({ "a.txt": "hallo", "ordner/b.bin": new Uint8Array([1, 2, 3]) }, deflate)]);
    const entries = (await readZip(blob))!;
    expect(entries.map((e) => [e.name, e.size])).toEqual([
      ["a.txt", 5],
      ["ordner/b.bin", 3],
    ]);
    expect(new TextDecoder().decode(await extract(blob, entries[0]!))).toBe("hallo");
    expect(Array.from(await extract(blob, entries[1]!))).toEqual([1, 2, 3]);
  });

  it("returns null for other files", async () => {
    expect(await readZip(new Blob(["kein zip"]))).toBeNull();
  });
});

describe("expandFiles", () => {
  const fit = new Uint8Array(gzipSync(Buffer.from("FIT-Inhalt")));

  it("splits a Strava export ZIP into activities with their fields", async () => {
    const exportZip = zip({
      "export_1/activities.csv": CSV,
      "export_1/activities/1.fit.gz": fit,
      "export_1/activities/2.gpx.gz": new Uint8Array([9, 9]),
      "export_1/activities/4.tcx.gz": new Uint8Array([7]),
      "export_1/activities/": new Uint8Array(),
      "export_1/profile.csv": "x",
    });
    const { items, strava } = await expandFiles([new File([exportZip], "export_2445361.zip")]);
    expect(strava).toEqual({ files: 2, tcx: 1, withoutFile: 1 });
    expect(items.map((i) => i.name)).toEqual(["1.fit.gz", "2.gpx.gz"]);
    expect(items[0]!.fields).toEqual({
      source_sport: "strava:Nordic Ski",
      title: "Langlauf",
      description: 'Spur "frisch"\nzweite Zeile',
    });
    expect(items[1]!.fields).toEqual({ source_sport: "strava:Run", title: "Joggen" });
    const file = await items[0]!.load();
    expect(file.name).toBe("1.fit.gz");
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(fit);
  });

  it("uses a loose activities.csv for the other dropped files", async () => {
    const files = [new File([CSV], "activities.csv"), new File([fit], "1.fit.gz"), new File(["x"], "4.tcx.gz"), new File(["y"], "eigene.gpx")];
    const { items, strava } = await expandFiles(files);
    expect(items.map((i) => i.name)).toEqual(["1.fit.gz", "eigene.gpx"]);
    expect(items[0]!.fields.source_sport).toBe("strava:Nordic Ski");
    expect(items[1]!.fields).toEqual({});
    expect(strava).toEqual({ files: 2, tcx: 1, withoutFile: 1 });
  });

  it("passes other files and other ZIPs on unchanged", async () => {
    const other = new File([zip({ "a.gpx": "x" })], "touren.zip");
    const { items, strava } = await expandFiles([other, new File(["g"], "a.gpx")]);
    expect(strava).toBeNull();
    expect(items.map((i) => [i.name, i.fields])).toEqual([
      ["touren.zip", {}],
      ["a.gpx", {}],
    ]);
    expect(await items[0]!.load()).toBe(other);
  });
});
