import { project, type Box, type Shape } from "./mapModel";
import { badgeSpot, groupRoutes, layoutRings, lineShape, MAX_LINES, ringTarget, showsLines, sportShares, type Route } from "./overviewGroups";
import type { SportClass } from "../../api/client";

const line = (points: [number, number][]) => Float64Array.from(points.flatMap(([lat, lon]) => project(lat, lon)));
function shape(id: string, points: [number, number][], sport: SportClass = "cycling"): Shape {
  const l = line(points);
  const xs = l.filter((_, i) => i % 2 === 0);
  const ys = l.filter((_, i) => i % 2 === 1);
  return { id, sport, lines: [l], box: { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) } };
}
/** Quadratische Runde, `size` in Grad (0,01° ≈ 1,1 km Breite) */
const loop = (lat: number, lon: number, size: number): [number, number][] => [
  [lat, lon],
  [lat, lon + size],
  [lat + size, lon + size],
  [lat + size, lon],
  [lat, lon],
];
function route(id: string, lat: number, lon: number, size: number, count = 1): Route {
  const s = shape(id, loop(lat, lon, size));
  return { shape: s, members: Array<Shape>(count).fill(s), sports: { cycling: count } };
}

describe("gleiche Strecke", () => {
  const home = loop(39.8, 3.1, 0.02);

  it("fasst Gegenrichtung, mehrere Runden, kleine Abweichungen und andere Sportarten zusammen", () => {
    const routes = groupRoutes([
      shape("a", home),
      shape("zurück", [...home].reverse()),
      shape("zwei Runden", [...home, ...home.slice(1)]),
      shape("20 m daneben", loop(39.8002, 3.1, 0.02)),
      shape("lauf", home, "running"),
    ]);
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({ sports: { cycling: 4, running: 1 }, shape: { id: "a" } });
    expect(routes[0]!.members.map((s) => s.id)).toEqual(["a", "zurück", "zwei Runden", "20 m daneben", "lauf"]);
  });

  it("trennt Strecken, die nur zum Teil übereinstimmen", () => {
    const half: [number, number][] = [home[0]!, home[1]!, home[2]!, home[0]!];
    expect(groupRoutes([shape("a", home), shape("halb", half), shape("150 m daneben", loop(39.8014, 3.1, 0.02))])).toHaveLength(3);
  });

  it("kommt mit Aktivitäten ohne Ausdehnung zurecht", () => {
    const spot: [number, number][] = [
      [39.8, 3.1],
      [39.8, 3.1],
    ];
    const routes = groupRoutes([shape("a", spot), shape("b", spot)]);
    expect(layoutRings(routes, 10)).toHaveLength(1);
  });
});

describe("Kreise", () => {
  // Sechs verschiedene Runden im selben Ort, eine davon zwanzigmal, und ein zweiter Ort weit weg
  const town = Array.from({ length: 6 }, (_, i) => route(`t${i}`, 39.8 + i * 0.001, 3.1, 0.02 + i * 0.001, i === 0 ? 20 : 1));
  const far = route("fern", 48, 11, 0.02);

  it("zählen jede Aktivität und halten entfernte Orte getrennt", () => {
    const rings = layoutRings([...town, far], 6);
    expect(rings.map((r) => [r.count, r.routes.length])).toEqual([
      [25, 6],
      [1, 1],
    ]);
    expect(rings[0]!.sports).toEqual({ cycling: 25 });
  });

  it("überlappen sich nicht und verlieren nichts", () => {
    const many = Array.from({ length: 200 }, (_, i) => route(`m${i}`, 39 + ((i * 37) % 100) / 60, 2.5 + ((i * 61) % 97) / 60, 0.005, 1 + (i % 4)));
    const rings = layoutRings(many, 9);
    expect(rings.length).toBeGreaterThan(3);
    expect(rings.reduce((sum, r) => sum + r.count, 0)).toBe(many.reduce((sum, r) => sum + r.members.length, 0));
    for (const a of rings) for (const b of rings) if (a !== b) expect(Math.hypot(a.x - b.x, a.y - b.y) * 2 ** 9).toBeGreaterThanOrEqual(72);
  });

  it("zeigen nach dem Klick alles, was sie zählen, auch wenige weit entfernte Aktivitäten", () => {
    const italy = route("italien", 45.6, 10.6, 0.3, 3);
    const home = Array.from({ length: 8 }, (_, i) => route(`h${i}`, 48.3 + i * 0.01, 8.5, 0.1 + i * 0.01, 100));
    const ring = layoutRings([...home, italy], 4)[0]!;
    expect(ring.count).toBe(803);
    const { zoom, x, y, pick } = ringTarget(ring, 4, 7);
    expect([zoom, pick]).toEqual([7, false]);
    for (const r of ring.routes) {
      expect(Math.abs((r.shape.box.x0 + r.shape.box.x1) / 2 - x) * 2 ** zoom).toBeLessThan(500);
      expect(Math.abs((r.shape.box.y0 + r.shape.box.y1) / 2 - y) * 2 ** zoom).toBeLessThan(335);
    }
  });

  it("überspringen beim Klick nur Stufen, in denen derselbe Kreis mit allem stehen bliebe", () => {
    const spread = Array.from({ length: 6 }, (_, i) => route(`s${i}`, 39.8 + i * 0.01, 3.1, 0.02));
    const { zoom } = ringTarget(layoutRings(spread, 6)[0]!, 6, 6);
    expect(layoutRings(spread, zoom - 1)).toHaveLength(1);
    expect(layoutRings(spread, zoom).length).toBeGreaterThan(1);
  });

  it("wählen wenige Strecken aus, die sich nicht trennen lassen, und passen sie ein", () => {
    expect(ringTarget(layoutRings([far], 6)[0]!, 6, 11)).toMatchObject({ zoom: 11, pick: true });
    expect(ringTarget(layoutRings(town.slice(0, 5), 6)[0]!, 6, 11)).toMatchObject({ zoom: 11, pick: true });
    expect(ringTarget(layoutRings(town, 6)[0]!, 6, 11)).toMatchObject({ zoom: 14, pick: false });
  });
});

describe("Kreise oder Linien", () => {
  /** Ausschnitt von 800 × 600 Pixeln */
  const around = (lat: number, lon: number, zoom: number): Box => {
    const [x, y] = project(lat, lon);
    const s = 2 ** zoom;
    return { x0: x - 400 / s, x1: x + 400 / s, y0: y - 300 / s, y1: y + 300 / s };
  };
  const rounds = (n: number, count = 1) => Array.from({ length: n }, (_, i) => route(`r${i}`, 39.8 + (i % 10) * 0.002, 3.1 + i * 0.001, 0.05, count));

  it("entscheidet für den ganzen Ausschnitt nach der Zahl verschiedener Strecken, nicht der Aktivitäten", () => {
    const view = around(39.83, 3.13, 11);
    expect(showsLines(rounds(MAX_LINES, 50), 11, view)).toBe(true);
    expect(showsLines(rounds(MAX_LINES + 1), 11, view)).toBe(false);
    // Was außerhalb liegt, zählt nicht mit
    expect(showsLines([...rounds(MAX_LINES), route("fern", 48, 11, 0.05)], 11, view)).toBe(true);
  });

  it("bleibt bei Kreisen, solange die meisten Strecken nur Punkte wären", () => {
    expect(showsLines(rounds(4), 7, around(39.83, 3.13, 7))).toBe(false);
    expect(showsLines([...rounds(4), route("kurz", 39.83, 3.13, 0.001)], 11, around(39.83, 3.13, 11))).toBe(true);
  });

  it("zeigt Linien ganz nah und dort, wo fast alle Strecken nur durchführen", () => {
    expect(showsLines(rounds(60), 14, around(39.83, 3.13, 14))).toBe(true);
    expect(showsLines(rounds(60), 13, around(39.8, 3.16, 13))).toBe(false);
    // Rand der Runden: Linien im Ausschnitt, Mitten außerhalb
    const edge = Array.from({ length: 60 }, (_, i) => route(`e${i}`, 39.4, 2.5, 0.4 + i * 0.0001));
    expect(showsLines(edge, 12, around(39.4, 2.5, 12))).toBe(true);
  });
});

it("ordnet Sportarten nach Anzahl und färbt die Linie nach der häufigsten", () => {
  const r: Route = { ...route("a", 39.8, 3.1, 0.02, 5), sports: { cycling: 2, running: 3 } };
  expect(sportShares(r.sports)).toEqual([
    ["running", 3],
    ["cycling", 2],
  ]);
  expect(lineShape(r).sport).toBe("running");
});

it("setzt die Anzahl auf die Linie, in den Ausschnitt und neben belegte Stellen und andere Linien", () => {
  const r = route("a", 39.8, 3.1, 0.02);
  const view = r.shape.box;
  const first = badgeSpot(r, [r], view, [], 1e-4, 1e-5)!;
  const second = badgeSpot(r, [r], view, [first], 1e-4, 1e-5)!;
  expect(Math.hypot(first[0] - second[0], first[1] - second[1])).toBeGreaterThanOrEqual(1e-4);
  expect(badgeSpot(r, [r], { x0: 0, y0: 0, x1: 1, y1: 1 }, [], 1e-4, 1e-5)).toBeNull();
  // Auf einer gemeinsamen Straße wäre unklar, zu welcher Strecke die Zahl gehört
  expect(badgeSpot(r, [r, route("b", 39.8, 3.1, 0.02)], view, [], 1e-4, 1e-5)).toBeNull();
});
