import { countPixels, decodeLine, heat, inView, mapPath, project, RAMPS, rampColor, readMap, shapesAt, thinForZoom, toShape, unproject, withContent, writeMap } from "./mapModel";

const read = (q: string) => readMap(new URLSearchParams(q), 2026);
/** Beispiel aus der Beschreibung des Formats: (38,5 −120,2), (40,7 −120,95), (43,252 −126,453) */
const SAMPLE = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";

describe("Auswahl in der Adresse", () => {
  it("beginnt mit Aktivitäten des laufenden Jahres als Übersicht", () => {
    expect(read("")).toEqual({ content: "activities", view: "overview", period: { kind: "year", year: 2026 }, sport: null, sub: null });
    expect(writeMap(read(""), 2026).toString()).toBe("");
  });

  it.each(["ansicht=heatmap&zeitraum=alle&sport=cycling&sub=mtb", "zeitraum=12wochen", "jahr=2024", "saison=s1", "zeitraum=frei&von=2026-01-01", "inhalt=strecken&sport=running"])(
    "%s bleibt erhalten",
    (q) => expect(writeMap(read(q), 2026).toString()).toBe(q),
  );

  it("kennt bei Segmenten weder Heatmap noch Klassen ohne Segmente", () => {
    expect(read("inhalt=segmente&ansicht=heatmap&sport=swimming")).toMatchObject({ view: "overview", sport: null });
    expect(withContent(read("ansicht=heatmap&sport=cycling&sub=mtb"), "routes")).toMatchObject({ view: "overview", sport: "cycling", sub: null });
  });

  it("baut die Anfrage", () => {
    expect(mapPath(read("sport=cycling&sub=mtb"), "2026-12-27", null)).toBe("/map/activities?from=2026-01-01&to=2026-12-31&sport_class=cycling&sub_sport=mtb");
    expect(mapPath(read("zeitraum=alle"), "2026-12-27", null)).toBe("/map/activities");
    expect(mapPath(read("inhalt=strecken"), "2026-12-27", null)).toBe("/map/segments?kind=route");
    // Zeitraum der Saison noch unbekannt
    expect(mapPath(read("saison=s1"), "2026-12-27", null)).toBeNull();
  });
});

describe("Linien", () => {
  it("entschlüsselt die Punkte", () => {
    const l = decodeLine(SAMPLE);
    expect(l).toHaveLength(6);
    const [lat, lon] = unproject(l[4]!, l[5]!);
    expect(lat).toBeCloseTo(43.252, 6);
    expect(lon).toBeCloseTo(-126.453, 6);
  });

  it("zählt nur Linien, die durch den Ausschnitt gehen", () => {
    const line = { id: "a", sport: "cycling" as const, lines: [Float64Array.from([0, 0, 10, 0, 10, 10, 0, 10])], box: { x0: 0, y0: 0, x1: 10, y1: 10 } };
    // Runde um den Ausschnitt
    expect(inView(line, { x0: 4, y0: 4, x1: 6, y1: 6 })).toBe(false);
    // Linie quert den Ausschnitt ohne eigenen Punkt darin
    expect(inView(line, { x0: 9, y0: 4, x1: 11, y1: 6 })).toBe(true);
    expect(inView(line, { x0: 20, y0: 0, x1: 30, y1: 10 })).toBe(false);
  });

  it("dünnt je Zoomstufe aus und behält Anfang und Ende", () => {
    const l = Float64Array.from([0, 0, 1, 0, 2, 0, 3, 0, 4, 0]);
    expect([...thinForZoom(l, 0)]).toEqual([0, 0, 3, 0, 4, 0]);
    expect(thinForZoom(l, 2)).toHaveLength(10);
  });

  it("umschließt alle Abschnitte", () => {
    const s = toShape({ id: "a", sport_class: "cycling", lines: [SAMPLE] });
    const [x, y] = project(38.5, -120.2);
    expect(s.box.x1).toBeCloseTo(x, 9);
    expect(s.box.y1).toBeCloseTo(y, 9);
  });
});

it("findet alle Linien unter einem Klick, mit Spielraum in Pixeln", () => {
  const at = (id: string, y: number) => ({ id, sport: "cycling" as const, lines: [Float64Array.from([0, y, 10, y])], box: { x0: 0, y0: y, x1: 10, y1: y } });
  const shapes = [at("a", 1), at("b", 1.5), at("c", 3)];
  const ids = (zoom: number) => shapesAt(shapes, 5, 1, zoom, 4).map((s) => s.id);
  expect(ids(0)).toEqual(["a", "b", "c"]);
  expect(ids(2)).toEqual(["a", "b"]);
  expect(ids(5)).toEqual(["a"]);
  expect(shapesAt(shapes, 50, 1, 5, 4)).toEqual([]);
});

describe("Farbverlauf", () => {
  it("steigt logarithmisch bis zum meistgefahrenen Weg", () => {
    expect(heat(1, 100)).toBe(0);
    expect(heat(10, 100)).toBeCloseTo(0.5);
    expect(heat(100, 100)).toBe(1);
    expect(heat(1, 1)).toBe(1);
  });

  it("wird hell dunkler und dunkel heller", () => {
    const sum = (c: number[]) => c[0]! + c[1]! + c[2]!;
    const steps = [0, 0.25, 0.5, 0.75, 1];
    const light = steps.map((s) => sum(rampColor(RAMPS.light, s)));
    const dark = steps.map((s) => sum(rampColor(RAMPS.dark, s)));
    expect(light).toEqual([...light].sort((a, b) => b - a));
    expect(dark).toEqual([...dark].sort((a, b) => a - b));
    expect(rampColor(RAMPS.dark, 1)).toEqual([232, 249, 255, 1]);
  });
});

describe("Heatmap-Zählung", () => {
  const frame = { w: 40, h: 40, scale: 1, ox: 0, oy: 0 };
  const line = (...p: number[]) => [Float64Array.from(p)];
  const at = (c: Uint16Array, x: number, y: number) => c[y * 40 + x];

  it("zählt mehrere Runden derselben Aktivität einmal", () => {
    const laps = line(5, 5, 30, 5, 30, 30, 5, 5, 30, 5, 30, 30, 5, 5);
    const c = countPixels([laps, [...laps, ...laps], laps], frame);
    expect(new Set(c)).toEqual(new Set([0, 3]));
  });

  it("zählt an der Kreuzung beide Aktivitäten, daneben eine", () => {
    const c = countPixels([line(0, 20, 39, 20), line(20, 0, 20, 39)], frame);
    expect(at(c, 20, 20)).toBe(2);
    expect(at(c, 5, 20)).toBe(1);
    expect(at(c, 5, 10)).toBe(0);
  });

  it("bleibt bei Linien weit über den Rand im Bild und rund vier Pixel breit", () => {
    const c = countPixels([line(-1e6, 20, 1e6, 20)], frame);
    expect(c.reduce((a, b) => a + b, 0)).toBe(4 * 40);
    const steep = countPixels([line(-1e6, -1e6, 1e6, 1e6)], frame);
    // Quer zur Diagonale √2-mal so viele Pixel je Spalte: 5,7, gerundet 5 oder 6
    const column = [...steep].filter((v, i) => v > 0 && i % 40 === 20).length;
    expect([5, 6]).toContain(column);
  });
});
