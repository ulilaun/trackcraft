import { describe, expect, it } from "vitest";
import type { ActivityDetail, Effort } from "../../api/client";
import { commonSegments, compareChartData, metricTiles, nearestDatum } from "./activityCompareModel";
import type { TrackPoint } from "./trackModel";
import { activity } from "./testData";

const load = (trimp: number, zones: number[] | null) => ({ trimp, aerobic: trimp, anaerobic: 0, method: "samples" as const, zone_seconds: zones, zone_set: null });

function effort(segment_id: string, activity_id: string, duration_ms: number | null, over: Partial<Effort> = {}): Effort {
  return {
    id: `${segment_id}-${activity_id}-${duration_ms}`,
    segment_id,
    segment_name: `Seg ${segment_id}`,
    activity_id,
    activity_title: "",
    attempt_position: 0,
    status: "valid",
    not_ranked_reason: null,
    start_time: "2026-11-01T09:00:00.000Z",
    end_time: null,
    duration_ms,
    rank: null,
    record_kind: null,
    improvement_ms: null,
    coverage_ratio: 1,
    deviation_m: null,
    manually_ranked: false,
    activity_edited: false,
    avg_heart_rate_bpm: null,
    max_heart_rate_bpm: null,
    load: null,
    ...over,
  };
}

describe("activityCompareModel", () => {
  const a: ActivityDetail = { ...activity({ id: "a" }), training_load: load(80, [60, 600]) };
  const b: ActivityDetail = {
    ...activity({ id: "b", total_time_ms: 3_480_000, moving_time_ms: 3_480_000, distance_m: 25_500, avg_speed_kmh: 26.4, avg_heart_rate_bpm: 135, elevation_gain_m: 312 }),
    training_load: load(95.4, [30, 900]),
  };
  const tiles = (x: ActivityDetail, y: ActivityDetail) => Object.fromEntries(metricTiles(x, y).map((r) => [r.key, r]));

  it("zeigt den Unterschied B − A mit Vorzeichen", () => {
    const r = tiles(a, b);
    expect(Object.keys(r)).toEqual(["time", "distance", "speed", "hr", "gain", "load"]);
    expect(r.time).toMatchObject({ a: "1:00:00", b: "58:00", diff: "−2:00", label: "Bewegungszeit" });
    expect(r.distance).toMatchObject({ diff: "+0,50 km" });
    expect(r.speed).toMatchObject({ a: "25,0 km/h", diff: "+1,4 km/h" });
    expect(r.hr).toMatchObject({ diff: "+7 bpm" });
    expect(r.gain).toMatchObject({ diff: "±0 m", tone: "neutral" });
    expect(r.load).toMatchObject({ a: "80", b: "95", diff: "+15" });
  });

  it("färbt kleiner grün und größer rot, beim Tempo schneller grün", () => {
    const r = tiles(a, b);
    expect([r.time!.tone, r.distance!.tone, r.speed!.tone, r.hr!.tone, r.load!.tone]).toEqual(["better", "worse", "better", "worse", "worse"]);
    const back = tiles(b, a);
    expect([back.time!.tone, back.speed!.tone]).toEqual(["worse", "worse"]);
  });

  it("vergleicht beim Laufen die Pace", () => {
    const r = tiles(activity({ sport_class: "running", avg_speed_kmh: 12 }), activity({ sport_class: "running", avg_speed_kmh: 10 }));
    expect(r.speed).toMatchObject({ label: "Ø Tempo", a: "5:00 /km", b: "6:00 /km", diff: "+1:00 /km", tone: "worse" });
  });

  it("zeigt fehlende Werte als Strich", () => {
    expect(tiles(activity({ avg_heart_rate_bpm: null }), b).hr).toMatchObject({ a: "–", diff: "–", tone: "neutral" });
  });

  it("findet gemeinsame Segmente mit dem schnellsten gültigen Versuch", () => {
    const list = commonSegments(
      [effort("s1", "a", 100_000), effort("s1", "a", 90_000, { end_time: "2026-11-01T09:01:30.000Z" }), effort("s2", "a", 50_000), effort("s3", "a", null, { status: "not_ranked" })],
      [effort("s1", "b", 95_000, { activity_edited: true }), effort("s3", "b", 10_000)],
    );
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ segmentId: "s1", aMs: 90_000, bMs: 95_000, edited: true, diff: "0:05 langsamer", tone: "worse" });
    expect(list[0]!.a).toEqual({ start: "2026-11-01T09:00:00.000Z", end: "2026-11-01T09:01:30.000Z" });
  });

  it("legt beide Aktivitäten auf gemeinsame Stützstellen über der Distanz", () => {
    const pt = (distM: number, kmh: number): TrackPoint => ({ timeS: 0, distM, lat: 47, lon: 9, ele: null, hr: null, power: null, cadence: null, kmh });
    const pa = [pt(0, 20), pt(500, 22), pt(1000, 24)];
    const pb = [pt(0, 30), pt(1000, 31), pt(2000, 32)];
    const data = compareChartData(pa, pb, "speed", false, "off");
    expect(data).toHaveLength(601);
    expect(data[0]).toMatchObject({ x: 0, a: 20, b: 30, ia: 0, ib: 0 });
    expect(data[300]).toMatchObject({ x: 1, a: 24, b: 31, ia: 2, ib: 1 });
    // A endet nach 1 km
    expect(data[600]).toMatchObject({ x: 2, a: null, b: 32, ia: null, ib: 2 });
    expect(nearestDatum(data, 1.001)?.x).toBe(1);
  });

  it("vergleicht Leistung geglättet und Trittfrequenz, beim Laufen in Schritten", () => {
    const pt = (i: number, power: number | null, cadence: number | null): TrackPoint => ({
      timeS: i,
      distM: i * 10,
      lat: 47,
      lon: 9,
      ele: null,
      hr: null,
      power,
      cadence,
      kmh: 36,
    });
    // A: ein Ausreißer von 1100 W in 100 W, B: konstant 200 W
    const pa = Array.from({ length: 21 }, (_, i) => pt(i, i === 10 ? 1100 : 100, 85));
    const pb = Array.from({ length: 21 }, (_, i) => pt(i, 200, null));
    const power = compareChartData(pa, pb, "power", false);
    const mid = power.find((d) => d.ia === 10)!;
    // Vorgabe leicht ±30 s erfasst alle 21 Punkte
    expect(mid.a).toBeCloseTo(100 + 1000 / 21, 5);
    expect(mid.b).toBe(200);
    const cad = compareChartData(pa, pb, "cadence", true);
    expect(cad[0]).toMatchObject({ a: 170, b: null });
  });

  it("glättet beide Seiten nach der gewählten Stufe (#136)", () => {
    const pt = (i: number, hr: number): TrackPoint => ({ timeS: i, distM: i * 10, lat: 47, lon: 9, ele: null, hr, power: null, cadence: null, kmh: 36 });
    const pa = Array.from({ length: 301 }, (_, i) => pt(i, i === 150 ? 160 : 130));
    const at = (s: "off" | "light" | "strong") => compareChartData(pa, pa, "hr", false, s).find((d) => d.ia === 150)!;
    expect(at("off")).toMatchObject({ a: 160, b: 160 });
    expect(at("light").a).toBeCloseTo(130 + 30 / 61, 5);
    expect(at("strong").b).toBeCloseTo(130 + 30 / 241, 5);
  });
});
