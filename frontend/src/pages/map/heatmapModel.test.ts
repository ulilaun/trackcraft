import { lifted, readClick, smallRegions } from "./heatmapModel";
import { project, type Shape } from "./mapModel";

describe("kleine Regionen", () => {
  const [w, h] = [200, 100];
  const grid = (...rects: [x: number, y: number, w: number, h: number, n: number][]) => {
    const counts = new Uint16Array(w * h);
    for (const [x0, y0, rw, rh, n] of rects) for (let y = y0; y < y0 + rh; y++) for (let x = x0; x < x0 + rw; x++) counts[y * w + x] = n;
    return smallRegions(counts, w, h);
  };

  it("macht aus einer einzeln liegenden kleinen Region einen Punkt", () => {
    const { spots, lift } = grid([150, 50, 6, 4, 2], [10, 10, 80, 40, 9]);
    expect(spots).toEqual([{ x: 153, y: 52, r: 6, count: 2 }]);
    expect(lift(152, 51)).toBeCloseTo(0.6);
    expect(lift(20, 20)).toBe(0);
  });

  it("lässt kleine Spuren neben einer großen Region, wie sie sind", () => {
    const { spots, lift } = grid([10, 10, 80, 40, 9], [97, 30, 4, 4, 1]);
    expect(spots).toEqual([]);
    expect(lift(98, 31)).toBe(0);
  });

  it("hebt dazwischen allmählich weniger an, und häufiger bleibt kräftiger", () => {
    const { spots, lift } = grid([100, 40, 32, 10, 1]);
    expect(spots).toEqual([]);
    expect(lift(110, 45)).toBeCloseTo(0.3);
    expect(lifted(0, 0.6)).toBeLessThan(lifted(0.5, 0.6));
    expect(lifted(1, 0.6)).toBe(1);
  });
});

describe("Klick auf die Heatmap", () => {
  /** Linie aus Punkten in km östlich und nördlich von 47° N, 11° O */
  const shape = (id: string, ...km: [number, number][]): Shape => {
    const line = Float64Array.from(km.flatMap(([e, n]) => project(47 + n / 111.2, 11 + e / 75.8)));
    const xs = [...line].filter((_, i) => i % 2 === 0);
    const ys = [...line].filter((_, i) => i % 2 === 1);
    return { id, sport: "cycling", lines: [line], box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } };
  };
  const at = (e: number, n: number) => project(47 + n / 111.2, 11 + e / 75.8);
  const a = shape("a", [0, 0], [10, 0], [10, 10]);
  const again = shape("a2", [0, 0.01], [10, 0.01], [10, 10]);
  // Bis km 10 dieselbe Straße wie a, dann geradeaus
  const b = shape("b", [0, 0.02], [10, 0.02], [20, 0]);
  const near = shape("c", [0, 1], [10, 1], [10, -9]);

  it("wählt aus, wenn alles dieselbe Strecke ist, und passt einen Punkt dazu ein", () => {
    expect(readClick([a, again, b], [a, again], ...at(5, 0), 11)).toEqual({ pick: true, zoom: false });
    expect(readClick([a, again, b], [a, again], ...at(5, 0), 5)).toEqual({ pick: true, zoom: true });
  });

  it("wählt verschiedene Strecken auf derselben Straße aus", () => {
    expect(readClick([a, b], [a, b], ...at(5, 0.1), 11)).toEqual({ pick: true, zoom: false });
  });

  it("zoomt, wenn unklar ist, welche gemeint ist, aber nicht ohne Ende", () => {
    expect(readClick([a, near], [a, near], ...at(5, 0.5), 9)).toEqual({ pick: false, zoom: true });
    expect(readClick([a, b], [a, b], ...at(5, 0), 4)).toEqual({ pick: false, zoom: true });
    expect(readClick([a, near], [a, near], ...at(5, 0.5), 14)).toEqual({ pick: true, zoom: false });
  });

  it("hebt neben allen Linien die Auswahl auf", () => {
    expect(readClick([a], [], ...at(50, 50), 9)).toEqual({ pick: true, zoom: false });
  });
});
