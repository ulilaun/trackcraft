import { describe, expect, it } from "vitest";
import { CAMERA_START, positions, project, repeated, ribbon, turn, zoomBy } from "./elevationBandModel";
import { profileBase, type ProfilePoint } from "./elevationProfileModel";

/** 2 km nach Norden und zurück, alle 20 m; `back` hebt den Rückweg an. */
function outAndBack(back = 0): ProfilePoint[] {
  return Array.from({ length: 201 }, (_, i) => {
    const m = i <= 100 ? i * 20 : (200 - i) * 20;
    return { d: i * 20, ele: 100 + (i > 100 ? back : 0), lat: 47 + m / 111_195, lon: 8 };
  });
}

describe("positions", () => {
  it("rechnet in Meter um und füllt Lücken mit der vorigen Lage", () => {
    const p = positions([{ d: 0, ele: 0, lat: 60, lon: 10 }, { d: 1, ele: 0, lat: null, lon: null }, { d: 2, ele: 0, lat: 60.01, lon: 10.02 }])!;
    expect(p[1]).toEqual({ x: 0, y: 0 });
    expect(p[2]!.x).toBeCloseTo(1112, 0);
    expect(p[2]!.y).toBeCloseTo(1112, 0);
  });
  it("kennt den 180. Längengrad und Strecken ohne Position", () => {
    expect(positions([{ d: 0, ele: 0, lat: 0, lon: 179.99 }, { d: 1, ele: 0, lat: 0, lon: -179.99 }])![1]!.x).toBeCloseTo(2224, 0);
    expect(positions([{ d: 0, ele: 0 }])).toBeNull();
  });
});

describe("repeated", () => {
  it("lässt den Rückweg auf derselben Straße weg, nicht die Wende", () => {
    const p = outAndBack();
    const r = repeated(p, positions(p)!);
    expect(r.slice(0, 101).some(Boolean)).toBe(false);
    expect(r[110]).toBe(false);
    expect(r[180]).toBe(true);
  });
  it("behält Straßen übereinander, etwa in Kehren", () => {
    const p = outAndBack(40);
    expect(repeated(p, positions(p)!).some(Boolean)).toBe(false);
  });
});

describe("ribbon", () => {
  it("legt die Kanten beidseits der Straße, Start und Ziel bleiben an ihrer Stelle", () => {
    const line = Array.from({ length: 21 }, (_, i) => ({ x: i * 10, y: 0 }));
    const r = ribbon(line, line.map((p) => p.x), 40);
    line.forEach((p, i) => {
      expect(r.left[i]!.x).toBeCloseTo(p.x);
      expect(r.left[i]!.y).toBeCloseTo(20);
      expect(r.right[i]!.y).toBeCloseTo(-20);
    });
  });
  it("bleibt in Kehren und im Stand überall gleich breit", () => {
    const line = [...Array.from({ length: 50 }, (_, i) => ({ x: i * 10, y: 0 })), { x: 490, y: 0 }, ...Array.from({ length: 50 }, (_, i) => ({ x: 490 - i * 10, y: 5 }))];
    const r = ribbon(line, line.map((_, i) => i * 10), 60);
    r.left.forEach((l, i) => expect(Math.hypot(l.x - r.right[i]!.x, l.y - r.right[i]!.y)).toBeCloseTo(60));
  });
});

describe("Kamera", () => {
  it("von oben liegt Norden oben, Höhe zählt nur schräg", () => {
    const top = { azimuth: 0, tilt: Math.PI / 2, zoom: 1 };
    const [x, y] = project(top, 0, 10, 50);
    expect(x).toBeCloseTo(0);
    expect(y).toBeCloseTo(-10);
    expect(project({ ...top, tilt: 0 }, 0, 10, 50)[1]).toBeCloseTo(-50);
  });
  it("begrenzt Neigung und Zoom", () => {
    expect(turn(CAMERA_START, 0, 9999).tilt).toBe(1.5);
    expect(turn(CAMERA_START, 0, -9999).tilt).toBe(0.08);
    expect(zoomBy(CAMERA_START, 99).zoom).toBe(6);
    expect(zoomBy(CAMERA_START, 0.01).zoom).toBe(0.6);
  });
});

it("Sockel: Meereshöhe oder knapp unter dem tiefsten Punkt", () => {
  expect(profileBase(40, 720)).toBe(0);
  expect(profileBase(1500, 1900)).toBe(1400);
  expect(profileBase(-5, 95)).toBe(-30);
});
