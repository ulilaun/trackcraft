import { beforeEach, describe, expect, it } from "vitest";
import { tilesFor } from "./routeMapImage";
import { around, degrees, fitScale, frameOf, ground, heightAt, hidden, hillshade, latOf, loadView, lonOf, raster, saveView, startCamera, xOf, yOf, type Box } from "./routeMapModel";

const box: Box = { x0: 0, x1: 1000, y0: 0, y1: 1000 };
/** 11 × 11 Punkte, alle 100 m; `h` aus Ost und Nord. */
const land = (h: (x: number, y: number) => number) => ground(box, { columns: 11, rows: 11 }, Array.from({ length: 121 }, (_, i) => h((i % 11) * 100, 1000 - Math.floor(i / 11) * 100)));

describe("Wahl der Ansichten", () => {
  beforeEach(() => localStorage.clear());
  it("beginnt mit dem Profil und merkt sich die letzte Wahl", () => {
    expect(loadView()).toEqual({ views: { profile: true, map: false }, map: { terrain: "relief", track: "3d", style: "calm" } });
    saveView({ profile: false, map: true }, { terrain: "none", track: "flat", style: "osm" });
    expect(loadView()).toEqual({ views: { profile: false, map: true }, map: { terrain: "none", track: "flat", style: "osm" } });
  });
  it("verkraftet unbekannte Werte und lässt immer eine Ansicht übrig", () => {
    localStorage.setItem("trackcraft.elevationProfile.view", '{"profile":false,"map":false,"terrain":"Mond"}');
    expect(loadView()).toEqual({ views: { profile: true, map: false }, map: { terrain: "relief", track: "3d", style: "calm" } });
    localStorage.setItem("trackcraft.elevationProfile.view", "{");
    expect(loadView().views.profile).toBe(true);
  });
});

describe("Ausschnitt", () => {
  const frame = frameOf([{ d: 0, ele: 0, lat: null, lon: null }, { d: 1, ele: 0, lat: 40, lon: 3 }])!;
  it("rechnet Meter und Grad ineinander um", () => {
    expect(xOf(frame, lonOf(frame, 1234))).toBeCloseTo(1234, 6);
    expect(yOf(frame, latOf(frame, -987))).toBeCloseTo(-987, 6);
  });
  it("lässt Rand um die Strecke und wird nie zu schmal", () => {
    const b = around([{ x: 0, y: 0 }, { x: 0, y: 10_000 }]);
    expect(b.y1 - b.y0).toBe(12_000);
    expect(b.x1 - b.x0).toBeCloseTo(6600);
    expect((b.x0 + b.x1) / 2).toBe(0);
  });
  it("kennt keine Karte über den 180. Längengrad", () => {
    expect(degrees(frame, box)).not.toBeNull();
    expect(degrees({ lat: 0, lon: 179.999, cos: 1 }, box)).toBeNull();
  });
  it("begrenzt Raster und Kacheln", () => {
    expect(raster(box, 1e6)).toEqual({ columns: 51, rows: 51 });
    const big = raster({ x0: 0, x1: 200_000, y0: 0, y1: 100_000 }, 160_000);
    expect(big.columns * big.rows).toBeLessThan(165_000);
    for (const size of [2_000, 30_000, 400_000]) {
      const tiles = tilesFor(frame, { x0: 0, x1: size, y0: 0, y1: size }, 7);
      expect(tiles.length).toBeGreaterThan(0);
      expect(tiles.length).toBeLessThanOrEqual(64);
      expect(tiles[0]!.z).toBeLessThanOrEqual(14);
    }
    expect(tilesFor(frame, { x0: 0, x1: 1, y0: 0, y1: 1 }, 7)).toEqual([{ z: 14, x: 8328, y: 6202 }]);
  });
});

describe("Gelände", () => {
  it("trifft Rasterpunkte und die Dreiecke dazwischen", () => {
    const g = land((x, y) => x + 2 * y);
    expect(heightAt(g, 300, 700)).toBeCloseTo(1700);
    expect(heightAt(g, 333, 777)).toBeCloseTo(333 + 2 * 777, 2);
    expect(heightAt(g, -50, 5000)).toBeCloseTo(2000, 1);
  });
  it("beleuchtet Hänge nach Nordwest heller als nach Südost", () => {
    const lit = (g: ReturnType<typeof land>) => hillshade(g)[60]!;
    expect(lit(land(() => 5))).toBeCloseTo(1);
    expect(lit(land((x, y) => (x - y) / 3))).toBeGreaterThan(1.1);
    expect(lit(land((x, y) => (y - x) / 3))).toBeLessThan(0.9);
  });
  it("verdeckt, was vom Betrachter aus hinter dem Berg liegt", () => {
    // Grat von West nach Ost in der Mitte, der Betrachter steht im Süden (Azimut 0) und schaut nach Norden
    const g = land((_, y) => (y === 500 ? 300 : 0));
    const camera = { azimuth: 0, tilt: 0.5 };
    expect(hidden(g, camera, 1, { x: 500, y: 700, z: 4 })).toBe(true);
    expect(hidden(g, camera, 1, { x: 500, y: 200, z: 4 })).toBe(false);
    expect(hidden(g, camera, 1, { x: 500, y: 700, z: 400 })).toBe(false);
    expect(hidden(g, { azimuth: Math.PI, tilt: 0.5 }, 1, { x: 500, y: 700, z: 4 })).toBe(false);
    expect(hidden(g, { azimuth: 0, tilt: 1.5 }, 1, { x: 500, y: 700, z: 4 })).toBe(false);
  });
});

describe("Blickwinkel", () => {
  it("zeigt die flache Karte von oben und einen Anstieg bergauf", () => {
    expect(startCamera(true, null)).toMatchObject({ azimuth: 0, tilt: 1.5 });
    const east = startCamera(false, { from: { x: 0, y: 0 }, to: { x: 100, y: 0 } });
    expect(east.azimuth).toBeCloseTo(Math.PI / 2 + 0.35);
  });
  it("passt die Strecke in den Rahmen", () => {
    const line = [{ x: -100, y: 0, z: 0 }, { x: 100, y: 0, z: 0 }];
    expect(fitScale(startCamera(true, null), line, { x: 0, y: 0, z: 0 }, 1, { side: 500, up: 200, down: 200 })).toBeCloseTo(5);
  });
});
