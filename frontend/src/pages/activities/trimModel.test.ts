import { describe, expect, it } from "vitest";
import type { TrackSection } from "../../api/client";
import type { SelPoint } from "./createModel";
import { cutInfo, cutsForSelection, initialSelection, normalizeCuts, removedRanges, removesEverything, sameCuts } from "./trimModel";

const cut = (section_index: number, start_index: number, end_index: number) => ({ section_index, start_index, end_index });

/** Punkte mit Position; Index 2 hat keine Position und fehlt deshalb. */
const pts: SelPoint[] = [0, 1, 3, 4, 5, 6].map((index, k) => ({ index, lat: 47 + k * 0.001, lon: 11, ele: null, t: index * 10, d: k * 100 }));

describe("trimModel", () => {
  it("fasst überlappende und anstoßende Schnitte zusammen", () => {
    expect(normalizeCuts([cut(0, 10, 20), cut(1, 0, 3), cut(0, 0, 4), cut(0, 5, 6), cut(0, 15, 30)])).toEqual([cut(0, 0, 6), cut(0, 10, 30), cut(1, 0, 3)]);
  });

  it("Zuschneiden entfernt alles außerhalb der Auswahl, auch Punkte ohne Position", () => {
    expect(cutsForSelection("trim", 0, pts, [2, 4], 8)).toEqual([cut(0, 0, 2), cut(0, 6, 7)]);
    expect(cutsForSelection("trim", 0, pts, [0, 5], 7)).toEqual([]);
  });

  it("Ausschneiden entfernt die Auswahl", () => {
    expect(cutsForSelection("cut", 1, pts, [1, 3], 7)).toEqual([cut(1, 1, 4)]);
  });

  it("findet entfernte Bereiche in den Auswahlpunkten", () => {
    expect(removedRanges([cut(0, 2, 4), cut(1, 0, 9), cut(0, 6, 6)], 0, pts)).toEqual([
      [2, 3],
      [5, 5],
    ]);
  });

  it("erkennt, wenn nichts übrig bliebe", () => {
    expect(removesEverything([cut(0, 0, 4), cut(0, 5, 9)], [10])).toBe(true);
    expect(removesEverything([cut(0, 0, 4)], [10, 3])).toBe(false);
  });

  it("vergleicht Listen unabhängig von Reihenfolge und Zerlegung", () => {
    expect(sameCuts([cut(0, 0, 3), cut(0, 4, 5)], [cut(0, 0, 5)])).toBe(true);
    expect(sameCuts([cut(0, 0, 3)], [cut(0, 0, 4)])).toBe(false);
  });

  it("beschreibt einen Schnitt mit Zeit und wegfallender Strecke", () => {
    const sec: TrackSection = {
      section_index: 0,
      point_count: 5,
      returned_point_count: 5,
      simplified: false,
      index: [0, 1, 2, 3, 4],
      t_ms: [0, 1000, null, 3000, 4000],
      lat: [47, 47, 47, 47, 47],
      lon: [11, 11, 11, 11, 11],
      ele_m: [null, null, null, null, null],
      hr: [null, null, null, null, null],
      dist_m: [0, 10, 20, 30, 40],
    };
    expect(cutInfo(sec, cut(0, 1, 2))).toEqual({ fromMs: 1000, toMs: 1000, distanceM: 30 });
    expect(cutInfo(sec, cut(0, 0, 1))).toEqual({ fromMs: 0, toMs: 1000, distanceM: 20 });
  });

  it("wählt anfangs alles bzw. ein Stück in der Mitte", () => {
    expect(initialSelection("trim", pts)).toEqual([0, 5]);
    expect(initialSelection("cut", pts)).toEqual([2, 3]);
  });
});
