import type { TrackSection } from "../../api/client";
import type { TrackPoint } from "./trackModel";
import { available, channelSeries, channelUnit, channelValue, chartData, mergeSections, nearest, paceMin, pointRange, smoothByTime, trackStartMs, zoomed } from "./trackModel";

/** Gerade Fahrt nach Norden: je Sekunde 10 m (36 km/h). */
function section(n: number, t0: number, index = 0, d0 = 0): TrackSection {
  const r = Array.from({ length: n }, (_, i) => i);
  return {
    section_index: index,
    point_count: n,
    returned_point_count: n,
    simplified: false,
    index: r,
    t_ms: r.map((i) => t0 + i * 1000),
    lat: r.map((i) => 50 + (i * 10) / 111_195),
    lon: r.map(() => 8),
    ele_m: r.map((i) => 100 + i),
    hr: r.map(() => 130),
    dist_m: r.map((i) => d0 + i * 10),
  };
}

describe("Leistung und Trittfrequenz", () => {
  it("liest die Spalten nur, wenn es sie gibt; Laufen zeigt Schritte je Minute", () => {
    const plain = mergeSections([section(3, 0)]);
    expect(available(plain, "power")).toBe(false);
    expect(available(plain, "cadence")).toBe(false);
    const s = { ...section(3, 0), power_w: [200, null, 0], cadence: [88, 89, null] };
    const pts = mergeSections([s]);
    expect(available(pts, "power")).toBe(true);
    expect(pts.map((p) => p.power)).toEqual([200, null, 0]);
    expect(channelValue(pts[0]!, "cadence", false)).toBe(88);
    expect(channelValue(pts[0]!, "cadence", true)).toBe(176);
    expect(channelUnit("cadence", true)).toBe("Schritte/min");
    expect(channelUnit("power", false)).toBe("W");
  });

  it("glättet Leistung im Diagramm über ±5 s, andere Kurven nicht", () => {
    const s = { ...section(21, 0), power_w: Array.from({ length: 21 }, (_, i) => (i === 10 ? 1100 : 100)) };
    const pts = mergeSections([s]);
    const smooth = smoothByTime(pts, pts.map((p) => p.power));
    expect(smooth[10]).toBeCloseTo(100 + 1000 / 11, 5);
    expect(smooth[0]).toBe(100);
    const d = chartData(pts, "time", "power", "hr", false);
    expect(d[10]!.a).toBeCloseTo(smooth[10]!, 5);
    expect(d[10]!.b).toBe(130);
  });
});

describe("Trackdaten für Karte und Diagramm", () => {
  it("Zeit ab Start und Geschwindigkeit im Fenster", () => {
    const pts = mergeSections([section(30, 1_700_000_000_000)]);
    expect(pts[0]!.timeS).toBe(0);
    expect(pts[29]!.timeS).toBe(29);
    for (const p of pts) expect(p.kmh).toBeCloseTo(36, 5);
  });

  it("Distanz läuft über Abschnitte weiter", () => {
    const pts = mergeSections([section(11, 0), section(11, 20_000, 1)]);
    expect(pts[10]!.distM).toBe(100);
    expect(pts[11]!.distM).toBe(100);
    expect(pts[21]!.distM).toBe(200);
    expect(pts[11]!.timeS).toBe(20);
  });

  it("Punkte ohne Position oder Zeit", () => {
    const s = section(3, 0);
    s.lat[1] = null;
    s.lon[1] = null;
    s.dist_m[1] = null;
    s.t_ms[2] = null;
    const pts = mergeSections([s]);
    expect(pts[1]!.distM).toBeNull();
    expect(pts[2]!.timeS).toBeNull();
    expect(chartData(pts, "distance", "ele", null, false).map((d) => d.i)).toEqual([0, 2]);
    expect(chartData(pts, "time", "ele", null, false).map((d) => d.i)).toEqual([0, 1]);
  });

  it("Pace in min/km, Stehen ohne Wert", () => {
    expect(paceMin(12)).toBe(5);
    expect(paceMin(0.5)).toBeNull();
    const pts = mergeSections([section(10, 0)]);
    const d = chartData(pts, "distance", "speed", "hr", true);
    expect(d[3]!.a).toBeCloseTo(60 / 36, 5);
    expect(d[3]!.b).toBe(130);
  });

  it("nächster Punkt und Zoom", () => {
    const d = chartData(mergeSections([section(11, 0)]), "distance", "ele", null, false);
    expect(nearest(d, 0.034)?.i).toBe(3);
    expect(nearest(d, 0.036)?.i).toBe(4);
    expect(nearest(d, 5)?.i).toBe(10);
    expect(nearest([], 1)).toBeUndefined();
    expect(zoomed(d, [0.02, 0.05]).map((x) => x.i)).toEqual([2, 3, 4, 5]);
    expect(zoomed(d, null)).toBe(d);
  });
});

describe("Segmentversuch auf Karte und Diagramm", () => {
  it("findet die Punkte zwischen Start und Ende des Versuchs", () => {
    const sections = [
      {
        section_index: 0,
        point_count: 5,
        returned_point_count: 5,
        simplified: false,
        index: [0, 1, 2, 3, 4],
        t_ms: [Date.parse("2026-11-01T09:00:00Z"), null, Date.parse("2026-11-01T09:00:20Z"), Date.parse("2026-11-01T09:00:30Z"), Date.parse("2026-11-01T09:00:40Z")],
        lat: [50, 50, 50, 50, 50],
        lon: [8, 8, 8, 8, 8],
        ele_m: [1, 1, 1, 1, 1],
        hr: [null, null, null, null, null],
        dist_m: [0, 10, 20, 30, 40],
      },
    ];
    const pts = mergeSections(sections);
    const t0 = trackStartMs(sections);
    expect(pointRange(pts, t0, "2026-11-01T09:00:15Z", "2026-11-01T09:00:35Z")).toEqual([2, 3]);
    expect(pointRange(pts, t0, "2026-11-01T09:00:15Z", "2026-11-01T09:00:22Z")).toBeNull();
    expect(pointRange(pts, t0, null, "2026-11-01T09:00:22Z")).toBeNull();
  });
});

describe("Messlücken im Diagramm (Sensor-Aussetzer)", () => {
  const pt = (timeS: number | null, hr: number | null): TrackPoint => ({ timeS, distM: null, lat: null, lon: null, ele: null, hr, power: null, cadence: null, kmh: null });

  it("ergänzt kurze Lücken linear über die Zeit", () => {
    const pts = [pt(0, 100), pt(10, null), pt(30, null), pt(40, 140)];
    expect(channelSeries(pts, "hr", false)).toEqual([100, 110, 130, 140]);
  });

  it("lässt lange Lücken, Anfang und Ende offen", () => {
    const pts = [pt(0, null), pt(10, 100), pt(100, null), pt(200, 140), pt(210, null)];
    expect(channelSeries(pts, "hr", false)).toEqual([null, 100, null, 140, null]);
  });

  it("ändert die Punkte selbst nicht", () => {
    const pts = [pt(0, 100), pt(10, null), pt(20, 120)];
    expect(chartData(pts, "time", "hr", null, false).map((d) => d.a)).toEqual([100, 110, 120]);
    expect(pts[1]!.hr).toBeNull();
  });
});
