import { afterEach, describe, expect, it } from "vitest";
import { resetLocaleForTests, setLocale } from "../../i18n";
import {
  GRADE_CLASSES, climbCategory, climbs, gradeAt, gradeBins, gradeColor, hasProfile, indexAt, niceStep, parseProfileSmoothing, profilePoints, smooth,
  type ProfilePoint,
} from "./elevationProfileModel";

/** Profil aus Stücken [Länge m, Steigung %], alle 10 m ein Punkt. */
function track(...parts: [number, number][]): ProfilePoint[] {
  const out: ProfilePoint[] = [{ d: 0, ele: 100 }];
  for (const [len, pct] of parts)
    for (let k = 0; k < len / 10; k++) {
      const p = out[out.length - 1]!;
      out.push({ d: p.d + 10, ele: p.ele + pct / 10 });
    }
  return out;
}

afterEach(() => {
  localStorage.clear();
  resetLocaleForTests();
});

describe("profilePoints", () => {
  it("lässt Punkte ohne Höhe oder Distanz weg und beginnt bei 0", () => {
    const p = [{ distM: null, ele: 5 }, { distM: 50, ele: 10 }, { distM: 60, ele: null }, { distM: 55, ele: 12 }, { distM: 54, ele: 12 }, { distM: 80, ele: 11 }];
    expect(profilePoints(p)).toEqual([{ d: 0, ele: 10 }, { d: 5, ele: 12 }, { d: 30, ele: 11 }]);
  });
  it("hasProfile braucht Höhen und eine Strecke", () => {
    expect(hasProfile([])).toBe(false);
    expect(hasProfile([{ distM: 0, ele: 1 }, { distM: 0, ele: 2 }])).toBe(false);
    expect(hasProfile([{ distM: 0, ele: null }, { distM: 9, ele: null }])).toBe(false);
    expect(hasProfile([{ distM: 0, ele: 1 }, { distM: 9, ele: 2 }])).toBe(true);
  });
});

describe("Glättung und Steigung", () => {
  it("0 ändert nichts, ein Fenster mittelt über die Distanz", () => {
    const p = [0, 10, 20].map((d, i) => ({ d, ele: i === 1 ? 30 : 0 }));
    expect(smooth(p, 0)).toEqual([0, 30, 0]);
    expect(smooth(p, 20)).toEqual([15, 10, 15]);
  });
  it("misst die Steigung über das Fenster", () => {
    const p = track([1000, 7]);
    expect(gradeAt(p, smooth(p, 0), 50, 50)).toBeCloseTo(7);
    expect(gradeAt([{ d: 0, ele: 1 }], [1], 0, 50)).toBe(0);
  });
  it("ordnet Steigungen Farben zu, Gefälle zählt zur flachsten Klasse", () => {
    expect(gradeColor(-4)).toBe(GRADE_CLASSES[0].color);
    expect(gradeColor(2.9)).toBe(GRADE_CLASSES[0].color);
    expect(gradeColor(3)).toBe(GRADE_CLASSES[1].color);
    expect(gradeColor(25)).toBe(GRADE_CLASSES[5].color);
  });
});

describe("Anstiege", () => {
  it("findet den Anstieg ohne die flache Zufahrt", () => {
    const p = track([2000, 0], [2000, 1], [4000, 8], [3000, -6]);
    const [c, ...rest] = climbs(p);
    expect(rest).toEqual([]);
    expect(p[c!.from]!.d).toBeGreaterThan(3900);
    expect(p[c!.from]!.d).toBeLessThan(4100);
    expect(c!.lengthM).toBeGreaterThan(3850);
    expect(c!.gradePct).toBeGreaterThan(7.7);
    expect(c!.steepestPct).toBeCloseTo(8, 1);
    expect(c!.category).toBe("3");
  });
  it("findet auf flacher Strecke nichts", () => expect(climbs(track([5000, 1]))).toEqual([]));
  it("stuft nach Länge mal Steigung ein", () => {
    expect([7999, 8000, 16000, 32000, 64000, 80000].map((v) => climbCategory(v, 1))).toEqual([null, "4", "3", "2", "1", "HC"]);
  });
});

describe("Abschnitte und Achse", () => {
  const bins = (len: number) => {
    const p = track([len, 5]);
    return gradeBins(p, smooth(p, 0), 0, p.length - 1);
  };
  it("teilt je Kilometer, kurze Anstiege je 500 m, kurzer Rest geht in den letzten", () => {
    expect(bins(5200).map((b) => b.endM)).toEqual([1000, 2000, 3000, 4000, 5200]);
    expect(bins(5400).map((b) => b.endM)).toEqual([1000, 2000, 3000, 4000, 5000, 5400]);
    expect(bins(1500).map((b) => b.endM)).toEqual([500, 1000, 1500]);
    for (const b of bins(5400)) expect(b.gradePct).toBeCloseTo(5);
  });
  it("teilt bei Meilen je Meile", () => {
    setLocale({ units: "imperial" });
    expect(bins(8000)[0]!.endM).toBeCloseTo(1609.344);
  });
  it("übersteht Lücken in der Aufzeichnung", () => {
    const p = [{ d: 0, ele: 0 }, { d: 100, ele: 5 }, { d: 4200, ele: 200 }, { d: 5000, ele: 260 }];
    const b = gradeBins(p, smooth(p, 0), 0, 3);
    expect(b[b.length - 1]!.to).toBe(3);
    expect(b.every((x) => x.to > x.from && Number.isFinite(x.gradePct))).toBe(true);
  });
  it("indexAt und niceStep", () => {
    expect(indexAt(track([100, 0]), 35)).toBe(4);
    expect(indexAt(track([100, 0]), 999)).toBe(10);
    expect([niceStep(82, 15), niceStep(3, 10), niceStep(0, 5)]).toEqual([10, 0.5, 1]);
  });
});

it("gespeicherte Glättung: Unsinn fällt auf die Vorgabe", () => {
  expect(["0", "250", null, "", "x", "900", "-1"].map(parseProfileSmoothing)).toEqual([0, 250, 100, 100, 100, 100, 100]);
});
