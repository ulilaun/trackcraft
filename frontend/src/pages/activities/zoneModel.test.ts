import { describe, expect, it } from "vitest";
import type { HrZoneSet } from "../../api/client";
import type { TrackPoint } from "./trackModel";
import { zoneBands, zoneIndex, zoneRuns, zoneSeconds } from "./zoneModel";

const set: HrZoneSet = {
  id: "z",
  sport_class: null,
  valid_from: "2020-01-01",
  max_hr: 190,
  resting_hr: 50,
  threshold_hr: null,
  model: "max",
  bounds: [50, 60, 70, 80, 90],
  zones_bpm: [
    [95, 113],
    [114, 132],
    [133, 151],
    [152, 170],
    [171, null],
  ],
  anaerobic_from_bpm: 152,
};

const pt = (timeS: number | null, hr: number | null): TrackPoint => ({ timeS, distM: null, lat: null, lon: null, ele: null, hr, power: null, cadence: null, kmh: null });

describe("zoneModel", () => {
  it("baut fünf Bänder, die letzte nach oben offen", () => {
    const b = zoneBands(set);
    expect(b).toHaveLength(5);
    expect(b[0]).toEqual({ zone: 1, from: 95, to: 113 });
    expect(b[4]).toEqual({ zone: 5, from: 171, to: null });
  });

  it("ordnet HF wie der Server zu; unter Zone 2 ist Zone 1", () => {
    expect(zoneIndex(60, set)).toBe(0);
    expect(zoneIndex(113, set)).toBe(0);
    expect(zoneIndex(114, set)).toBe(1);
    expect(zoneIndex(200, set)).toBe(4);
  });

  it("zählt Zeit mit der HF des ersten Punkts und lässt Lücken über 60 s weg", () => {
    const pts = [pt(0, 100), pt(10, 140), pt(30, 175), pt(200, 175), pt(205, null), pt(210, 120)];
    expect(zoneSeconds(pts, set)).toEqual([10, 0, 20, 0, 5]);
  });

  it("rechnet nur im Ausschnitt", () => {
    const pts = [pt(0, 100), pt(10, 140), pt(30, 175), pt(40, 175)];
    expect(zoneSeconds(pts, set, 1, 2)).toEqual([0, 0, 20, 0, 0]);
  });

  it("liefert null ohne HF", () => {
    expect(zoneSeconds([pt(0, null), pt(10, null)], set)).toBeNull();
  });

  it("zerlegt den Track in lückenlose Abschnitte gleicher Zone", () => {
    const pts = [pt(0, 100), pt(1, 105), pt(2, 140), pt(3, null), pt(4, 141), pt(5, 141)];
    expect(zoneRuns(pts, set)).toEqual([
      { zone: 1, from: 0, to: 2 },
      { zone: 3, from: 2, to: 3 },
      { zone: null, from: 3, to: 4 },
      { zone: 3, from: 4, to: 5 },
    ]);
    expect(zoneRuns(pts, set, 1, 2)).toEqual([{ zone: 1, from: 1, to: 2 }]);
  });
});
