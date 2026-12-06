import { describe, expect, it } from "vitest";
import type { SelPoint } from "./createModel";
import { smoothedElevation, suggestions } from "./suggestModel";

/** Punkte alle 20 m mit Höhe aus `ele(m)`. */
function track(lengthM: number, ele: (m: number) => number | null): SelPoint[] {
  return Array.from({ length: Math.floor(lengthM / 20) + 1 }, (_, i) => ({ index: i, lat: 47 + i * 0.0002, lon: 9, ele: ele(i * 20), t: i * 5, d: i * 20 }));
}

describe("suggestModel", () => {
  it("findet einen Anstieg von 1,5 km mit 75 m", () => {
    const pts = track(3000, (m) => (m < 500 ? 400 : m < 2000 ? 400 + (m - 500) * 0.05 : 475));
    const s = suggestions(pts, "running");
    expect(s).toHaveLength(1);
    expect(s[0]!.kind).toBe("climb");
    expect(s[0]!.lengthM).toBeGreaterThanOrEqual(1400);
    expect(s[0]!.lengthM).toBeLessThanOrEqual(1700);
    expect(s[0]!.gradePct).toBeGreaterThan(4.4);
  });

  it("lässt kurze, flache oder niedrige Abschnitte weg", () => {
    // 800 m mit 8 %: zu kurz
    expect(suggestions(track(2000, (m) => (m < 800 ? 400 + m * 0.08 : 464)), "cycling")).toEqual([]);
    // 3 km mit 2 %: zu flach
    expect(suggestions(track(3000, (m) => 400 + m * 0.02), "cycling")).toEqual([]);
    // ohne Höhe nichts
    expect(suggestions(track(3000, () => null), "cycling")).toEqual([]);
  });

  it("verträgt kleine Gegenanstiege, trennt bei größeren", () => {
    // 2 km mit 6 %, nach 1 km 8 m bergab: ein Anstieg
    const dip = (h: number) => (m: number) => 400 + m * 0.06 - (m > 1000 && m < 1200 ? h * Math.sin(((m - 1000) / 200) * Math.PI) : 0);
    expect(suggestions(track(2000, dip(8)), "cycling")).toHaveLength(1);
    // 40 m bergab: zwei Anstiege
    expect(suggestions(track(2600, (m) => (m < 1100 ? 400 + m * 0.06 : m < 1200 ? 466 - (m - 1100) * 0.4 : 426 + (m - 1200) * 0.08)), "cycling").map((x) => x.kind)).toEqual(["climb", "climb"]);
  });

  it("Abfahrten nur für Rad, E-Bike und Ski, nach Lage im Track", () => {
    const hill = (m: number) => (m < 1500 ? 400 + m * 0.05 : 475 - (m - 1500) * 0.05);
    expect(suggestions(track(3000, hill), "cycling").map((x) => x.kind)).toEqual(["climb", "descent"]);
    expect(suggestions(track(3000, hill), "skiing").map((x) => x.kind)).toEqual(["climb", "descent"]);
    expect(suggestions(track(3000, hill), "running").map((x) => x.kind)).toEqual(["climb"]);
  });

  it("glättet die Höhe über ±50 m", () => {
    const pts = track(200, (m) => (m === 100 ? 410 : 400));
    const e = smoothedElevation(pts);
    // Punkte bei 60 bis 140 m
    expect(e[5]).toBeCloseTo(402, 5);
    expect(e[0]).toBe(400);
  });
});
