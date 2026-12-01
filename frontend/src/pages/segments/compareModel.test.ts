import { distancesToLine, maxDeviation, positioned, splitByTolerance } from "./compareModel";

// Ost-West-Linie bei 50° N; 0,001° Länge sind dort etwa 71,5 m, 0,0001° Breite etwa 11,1 m
const line = [
  { lat: 50, lon: 8 },
  { lat: 50, lon: 8.01 },
];

describe("compareModel", () => {
  it("misst den Abstand zur Linie, nicht nur zu ihren Punkten", () => {
    const d = distancesToLine([{ lat: 50.0001, lon: 8.005 }, { lat: 50, lon: 8.011 }], line);
    expect(d[0]).toBeCloseTo(11.1, 0);
    expect(d[1]).toBeCloseTo(71.5, 0);
  });

  it("teilt in Stücke innerhalb und außerhalb der Toleranz, Grenzpunkte gemeinsam", () => {
    const pts = [
      { lat: 50, lon: 8 },
      { lat: 50, lon: 8.002 },
      { lat: 50.001, lon: 8.004 }, // gut 110 m daneben
      { lat: 50.001, lon: 8.005 },
      { lat: 50, lon: 8.006 },
      { lat: 50, lon: 8.008 },
    ];
    const runs = splitByTolerance(pts, line, 35);
    expect(runs.map((r) => [r.off, r.points.length])).toEqual([
      [false, 2],
      [true, 3],
      [false, 3],
    ]);
    expect(runs[1]!.points[0]).toBe(pts[1]);
    expect(runs[2]!.points[0]).toBe(pts[3]);
  });

  it("größte Abweichung; ohne Punkte null", () => {
    expect(maxDeviation([{ lat: 50.001, lon: 8.005 }], line)).toBeCloseTo(111.2, 0);
    expect(maxDeviation([], line)).toBeNull();
    expect(maxDeviation(line, [])).toBeNull();
  });

  it("lässt Punkte ohne Position weg", () => {
    expect(positioned([{ lat: 50, lon: null }, { lat: 50, lon: 8 }])).toEqual([{ lat: 50, lon: 8 }]);
  });
});
