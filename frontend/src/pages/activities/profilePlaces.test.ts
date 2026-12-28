import { describe, expect, it } from "vitest";
import type { PlaceAlong } from "../../api/client";
import { endName, nameNear, placeHits } from "./profilePlaces";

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
    expect(hits(() => 0, at("a", "peak", 1000, 120), at("b", "saddle", 1000, 180), at("c", "town", 1000, 520))).toEqual([]);
    expect(hits(() => 0, at("a", "peak", 1000, 90), at("b", "saddle", 1000, 140), at("c", "town", 1000, 480))).toHaveLength(6);
  });
  it("lässt einen Sattel im Tal der Strecke weg", () => {
    expect(hits((m) => Math.abs(m - 2500) / 10, at("Talsattel", "saddle", 2500))).toEqual([]);
    expect(hits((m) => -Math.abs(m - 2500) / 10, at("Pass", "saddle", 2500))).toHaveLength(2);
  });
});

it("nameNear nimmt Pass vor Ort, endName nur Orte", () => {
  const p = pts(() => 0);
  const h = [{ name: "Dorf", index: 10, top: false, rank: 4 }, { name: "Pass", index: 20, top: true, rank: 0 }];
  expect(nameNear(p, h, 10, 600)).toBe("Pass");
  expect(nameNear(p, h, 10, 100)).toBe("Dorf");
  expect(nameNear(p, h, 200, 600)).toBeNull();
  expect(endName(p, h, 20)).toBe("Dorf");
});
