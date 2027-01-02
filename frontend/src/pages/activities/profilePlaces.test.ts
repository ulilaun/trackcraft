import { describe, expect, it } from "vitest";
import type { PlaceAlong } from "../../api/client";
import { climbName, endName, placeHits, pointName, stations, titleEnds } from "./profilePlaces";

/** 5 km nach Norden und zurück, alle 20 m; Höhe aus `h`. */
const pts = (h: (m: number) => number) =>
  Array.from({ length: 501 }, (_, i) => {
    const m = i <= 250 ? i * 20 : (500 - i) * 20;
    return { d: i * 20, ele: h(m), lat: 47 + m / 111_195, lon: 11 };
  });
const at = (name: string, cls: PlaceAlong["class"], m: number, east = 0): PlaceAlong => ({ name, class: cls, lat: 47 + m / 111_195, lon: 11 + east / (111_195 * Math.cos((47 * Math.PI) / 180)) });
const hits = (h: (m: number) => number, ...places: PlaceAlong[]) => {
  const p = pts(h);
  return placeHits(p, p.map((x) => x.ele), places);
};

describe("placeHits", () => {
  it("nennt jede Vorbeifahrt, nach Lage sortiert", () => {
    const r = hits((m) => m / 20, at("Dorf", "village", 2000, 300), at("Pass", "saddle", 5000));
    expect(r.map((h) => [h.name, h.index, h.top])).toEqual([["Dorf", 100, false], ["Pass", 250, true], ["Dorf", 400, false]]);
  });
  it("hält je Art den Umkreis ein", () => {
    const h = (m: number) => -Math.abs(m - 1000) / 10;
    expect(hits(h, at("a", "peak", 1000, 120), at("b", "saddle", 1000, 180), at("c", "town", 1000, 520))).toEqual([]);
    expect(hits(h, at("a", "peak", 1000, 90), at("b", "saddle", 1000, 140), at("c", "town", 1000, 480))).toHaveLength(6);
  });
  it("nennt Gipfel nur, wenn die Strecke oben ankommt, und Ortsteile nie", () => {
    const h = (m: number) => m / 20;
    expect(hits(h, { ...at("Berg", "peak", 2000, 50), ele: 400 }, at("Kuppe", "peak", 2000, 50), at("Hof", "locality", 2000))).toEqual([]);
    expect(hits(h, { ...at("Berg", "peak", 2000, 50), ele: 130 })).toHaveLength(2);
  });
  it("lässt einen Sattel im Tal der Strecke weg", () => {
    expect(hits((m) => Math.abs(m - 2500) / 10, at("Talsattel", "saddle", 2500))).toEqual([]);
    expect(hits((m) => -Math.abs(m - 2500) / 10, at("Pass", "saddle", 2500))).toHaveLength(2);
  });
});

/** Hin 5 km bergauf, der Punkt 250 liegt oben. */
const up = pts((m) => 500 + m / 20);
const upEle = up.map((p) => p.ele);

describe("pointName", () => {
  const name = (i: number, ...p: PlaceAlong[]) => pointName(up, upEle, i, p);
  it("nennt oben den Berg, auch wenn die Strecke kurz davor endet", () => {
    const berg = { ...at("Hornisgrinde", "peak" as const, 5000, 600), ele: 770 };
    expect(name(250, berg, at("Turm", "viewpoint", 5000, 150))).toBe("Hornisgrinde");
    expect(name(250, { ...berg, ele: 1100 })).toBeNull(); // die Strecke bleibt weit darunter
    expect(name(0, { ...at("Berg", "peak", 0, 50), ele: 510 })).toBeNull(); // unten benennt ihn nichts
  });
  it("nimmt den Aussichtspunkt, wenn sonst nichts nah ist", () => expect(name(250, at("Mirador", "viewpoint", 5000, 20))).toBe("Mirador"));
  it("misst Orte an ihrer Größe, Ortsteile nur ohne Ort in der Nähe", () => {
    expect(name(0, at("Stadt", "town", 0, 900), at("Weiler", "hamlet", 0, 340))).toBe("Stadt");
    expect(name(0, at("Dorf", "village", 0, 600), at("Hof", "locality", 0, 20))).toBe("Dorf");
    expect(name(0, at("Hof", "locality", 0, 20))).toBe("Hof");
  });
});

it("climbName nimmt den Pass, über den es geht, dann das Segment, dann den Ort", () => {
  const places = [at("Pass", "saddle", 4600), at("Dorf", "village", 5000, 300)];
  const h = placeHits(up, upEle, places);
  expect(climbName(up, upEle, places, h, 250, "Hausberg")).toBe("Pass");
  expect(climbName(up, upEle, places.slice(1), [], 250, "Hausberg")).toBe("Hausberg");
  expect(climbName(up, upEle, places.slice(1), [], 250, null)).toBe("Dorf");
});

describe("Enden aus dem Namen des Segments", () => {
  it("liest ersten und letzten Teil", () => {
    expect(titleEnds("Zwickgabel - Hornisgrinde")).toEqual(["Zwickgabel", "Hornisgrinde"]);
    expect(titleEnds("Playa - Fataga – Pico de las Nieves")).toEqual(["Playa", "Pico de las Nieves"]);
    expect(titleEnds("Ober-Unterdorf")).toBeNull();
  });
  it("gehen vor, außer der Ort liegt nachweislich woanders", () => {
    const places = [at("Schönmünzach", "village", 0, 800), at("Zwickgabel", "hamlet", 4000, 60)];
    expect(endName(up, upEle, 0, places, "Zwickgabel")).toBe("Schönmünzach");
    expect(endName(up, upEle, 250, places, "Hornisgrinde")).toBe("Hornisgrinde");
    expect(endName(up, upEle, 250, [], null)).toBeNull();
  });
});

it("stations: Pässe und Orte immer, Weiler mit Abstand und nicht doppelt", () => {
  const places = [at("Dorf", "village", 2000, 100), at("Weiler neben Dorf", "hamlet", 2200, 20), at("Weiler", "hamlet", 3500, 20), at("Ziel", "village", 4900)];
  const h = placeHits(up, upEle, places);
  expect(stations(up, upEle, h, 0, 250, ["Ziel"]).map((x) => x.name)).toEqual(["Dorf", "Weiler"]);
});
