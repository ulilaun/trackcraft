import { describe, expect, it } from "vitest";
import type { MapSegment } from "../../api/client";
import { climbName } from "./profilePlaces";
import { lanes, segmentFor, segmentHits } from "./profileSegmentModel";

const DEG = 111_195;
const encode = (pts: [number, number][]) => {
  let last = [0, 0];
  return pts
    .map((p) => {
      const at = p.map((v) => Math.round(v * 1e5));
      const text = at.map((v, i) => {
        const d = v - last[i]!;
        let n = d < 0 ? ~(d << 1) : d << 1;
        let s = "";
        for (; n >= 32; n >>= 5) s += String.fromCharCode((32 | (n & 31)) + 63);
        return s + String.fromCharCode(n + 63);
      });
      last = at;
      return text.join("");
    })
    .join("");
};
/** Segment auf dem Längengrad, `m` in Metern nach Norden, `east` daneben. */
const seg = (name: string, ms: number[], east = 0): MapSegment => ({
  id: name,
  name,
  kind: "segment",
  sport_class: "cycling",
  length_m: Math.abs(ms[ms.length - 1]! - ms[0]!),
  lines: [encode(ms.map((m) => [47 + m / DEG, 11 + east / (DEG * Math.cos((47 * Math.PI) / 180))]))],
});
/** 5 km nach Norden und zurück, Punkte alle `step` Meter. */
const track = (step: number) =>
  Array.from({ length: 10_000 / step + 1 }, (_, i) => {
    const d = i * step;
    return { d, ele: 0, lat: 47 + Math.min(d, 10_000 - d) / DEG, lon: 11 };
  });
const ranges = (step: number, ...s: MapSegment[]) => {
  const p = track(step);
  return segmentHits(p, s).map((h) => [h.name, p[h.from]!.d, p[h.to]!.d]);
};

describe("segmentHits", () => {
  it("findet Segmente nur in ihrer Richtung", () => {
    expect(ranges(20, seg("hin", [1000, 2000, 3000]), seg("zurück", [3000, 1000]))).toEqual([["hin", 1000, 3000], ["zurück", 7000, 9000]]);
  });
  it("kommt mit weit auseinander liegenden Punkten aus", () => {
    expect(ranges(500, seg("hin", [1100, 2000, 3100]))).toEqual([["hin", 1000, 3000]]);
  });
  it("bleibt in engen Kehren auf der richtigen Straße", () => {
    // Zickzack mit 25 m Abstand zwischen den Kehren, davor dieselbe Straße bergab
    const cos = Math.cos((47 * Math.PI) / 180);
    const corners = Array.from({ length: 21 }, (_, i): [number, number] => [47 + (i * 25) / DEG, 11 + (i % 2 ? 200 : 0) / (DEG * cos)]);
    const up = corners.slice(1).flatMap(([la, lo], i) => {
      const [a, o] = corners[i]!;
      return Array.from({ length: 10 }, (_, k) => [a + ((la - a) * k) / 10, o + ((lo - o) * k) / 10]);
    });
    const way = [...[...up].reverse(), ...up.slice(1)];
    const p = way.map(([lat, lon], i) => ({ d: i * 20.16, ele: 0, lat, lon }));
    const h = segmentHits(p, [{ ...seg("Kehren", [0, 1]), lines: [encode(corners.slice(0, 20))] }]);
    expect(h).toHaveLength(1);
    expect(Math.abs(h[0]!.from - 199)).toBeLessThanOrEqual(1);
    expect(Math.abs(h[0]!.to - 389)).toBeLessThanOrEqual(1);
  });
  it("lässt weg, was daneben liegt oder nur zum Teil befahren ist", () => {
    expect(ranges(20, seg("daneben", [1000, 3000], 60), seg("weiter", [4000, 6000]))).toEqual([]);
    expect(ranges(20, seg("Rand", [1000, 3000], 30))).toHaveLength(1);
  });
  it("zählt mehrere Runden einzeln", () => {
    const one = track(20);
    const twice = [...one, ...one.slice(1).map((p) => ({ ...p, d: p.d + 10_000 }))];
    expect(segmentHits(twice, [seg("hin", [1000, 3000])])).toHaveLength(2);
  });
});

it("ein Anstieg heißt nach dem Segment, das weitgehend übereinstimmt", () => {
  const p = track(20);
  const hits = segmentHits(p, [seg("Teil", [1000, 2000]), seg("Mein Berg", [900, 3000]), seg("Fast", [1000, 4000])]);
  expect(segmentFor(p, hits, { from: 50, to: 150 })).toBe("Mein Berg");
  expect(segmentFor(p, hits, { from: 300, to: 400 })).toBeNull();
});

it("climbName: Pass vor Segment vor Ort", () => {
  const p = track(20);
  const village = { name: "Dorf", index: 150, top: false, rank: 4 };
  const pass = { name: "Pass", index: 160, top: true, rank: 0 };
  expect(climbName(p, [village, pass], 150, "Mein Berg")).toBe("Pass");
  expect(climbName(p, [village], 150, "Mein Berg")).toBe("Mein Berg");
  expect(climbName(p, [village], 150, null)).toBe("Dorf");
});

it("lanes legt sich überdeckende Segmente untereinander", () => {
  const p = track(20);
  const hit = (name: string, from: number, to: number) => ({ id: name, name, from, to });
  expect(lanes(p, [hit("a", 0, 100), hit("b", 50, 80), hit("c", 120, 200)], 100).map((l) => l.map((h) => h.name))).toEqual([["a", "c"], ["b"]]);
});
