import { describe, expect, it } from "vitest";
import type { ActivityDetail, Effort } from "../../api/client";
import { commonSegments, leadText, metricRows, splitRows, zoneRows } from "./activityCompareModel";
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
    ...activity({ id: "b", total_time_ms: 3_480_000, distance_m: 25_500, avg_speed_kmh: 26.4, avg_heart_rate_bpm: 135, elevation_gain_m: 312 }),
    training_load: load(95.4, [30, 900]),
  };

  it("beschreibt den Unterschied aus Sicht von B in Worten", () => {
    const rows = Object.fromEntries(metricRows(a, b, false).map((r) => [r.key, r]));
    expect(rows.time).toMatchObject({ a: "1:00:00", b: "58:00", diff: "2:00 kürzer", tone: "neutral" });
    expect(rows.distance).toMatchObject({ diff: "0,50 km länger", tone: "neutral" });
    expect(rows.speed).toMatchObject({ a: "25,0 km/h", diff: "1,4 km/h schneller", tone: "better" });
    expect(rows.hr).toMatchObject({ diff: "7 bpm höher", tone: "neutral" });
    expect(rows.gain).toMatchObject({ diff: "gleich", tone: "neutral" });
    expect(rows.load).toMatchObject({ a: "80", b: "95", diff: "15 mehr", tone: "neutral" });
  });

  it("färbt die Dauer nur auf gleicher Strecke", () => {
    expect(metricRows(a, b, true).find((r) => r.key === "time")?.tone).toBe("better");
    expect(metricRows(b, a, true).find((r) => r.key === "time")?.tone).toBe("worse");
  });

  it("vergleicht beim Laufen die Pace", () => {
    const ra = activity({ sport_class: "running", avg_speed_kmh: 12 });
    const rb = activity({ sport_class: "running", avg_speed_kmh: 10 });
    const row = metricRows(ra, rb, false).find((r) => r.key === "speed")!;
    expect(row).toMatchObject({ label: "Ø Tempo", a: "5:00 /km", b: "6:00 /km", diff: "1:00 /km langsamer", tone: "worse" });
  });

  it("zeigt fehlende Werte als Strich", () => {
    const row = metricRows(activity({ avg_heart_rate_bpm: null }), b, false).find((r) => r.key === "hr")!;
    expect(row).toMatchObject({ a: "–", diff: "–", tone: "neutral" });
  });

  it("vergleicht Zonen nur, wenn beide welche haben", () => {
    expect(zoneRows(a.training_load, b.training_load).map((r) => r.diff)).toEqual(["0:30 weniger", "5:00 mehr"]);
    expect(zoneRows(a.training_load, null)).toEqual([]);
  });

  it("findet gemeinsame Segmente mit dem schnellsten gültigen Versuch", () => {
    const list = commonSegments(
      [effort("s1", "a", 100_000), effort("s1", "a", 90_000), effort("s2", "a", 50_000), effort("s3", "a", null, { status: "not_ranked" })],
      [effort("s1", "b", 95_000, { activity_edited: true }), effort("s3", "b", 10_000)],
    );
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ segmentId: "s1", aMs: 90_000, bMs: 95_000, edited: true, diff: "0:05 langsamer", tone: "worse" });
  });

  it("Zwischenzeiten und Vorsprung", () => {
    expect(splitRows([{ from_m: 0, to_m: 1000, a_ms: 240_000, b_ms: 230_000 }])[0]).toMatchObject({
      label: "0,00–1,00",
      diff: "0:10 schneller",
      tone: "better",
    });
    expect(leadText(12_400)).toBe("A 0:12 vorn");
    expect(leadText(-61_000)).toBe("B 1:01 vorn");
    expect(leadText(300)).toBe("gleichauf");
  });
});
