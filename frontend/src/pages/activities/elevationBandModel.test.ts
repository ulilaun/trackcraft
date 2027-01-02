import { describe, expect, it } from "vitest";
import { CAMERA_START, pan, positions, project, repeated, ribbon, turn, zoomBy, type Camera } from "./elevationBandModel";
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
  const m = { scale: 0.1, exaggeration: 5, reach: { x: 1e5, y: 1e5, z: 1e5 } };
  /** Ort im Bild, in Bildpunkten neben dem Drehpunkt. */
  const seen = (c: Camera, x: number, y: number, z = 0) => {
    const o = project(c, c.x, c.y, c.z * m.exaggeration);
    const p = project(c, x, y, z * m.exaggeration);
    return [(p[0] - o[0]) * m.scale * c.zoom, (p[1] - o[1]) * m.scale * c.zoom] as const;
  };
  it("dreht die vordere Seite mit dem Finger, der Drehpunkt bleibt stehen", () => {
    // vorn: entgegen der Blickrichtung, also im Bild unten
    const front = [-1000 * Math.sin(CAMERA_START.azimuth), -1000 * Math.cos(CAMERA_START.azimuth)] as const;
    const right = turn(CAMERA_START, 20, 0);
    expect(seen(right, ...front)[0]).toBeGreaterThan(seen(CAMERA_START, ...front)[0] + 5);
    const down = turn(CAMERA_START, 0, 20);
    expect(seen(down, ...front)[1]).toBeGreaterThan(seen(CAMERA_START, ...front)[1]);
    expect(seen(right, 0, 0).map(Math.abs)).toEqual([0, 0]);
  });
  it.each([0.1, 0.62, 1.5])("verschiebt genau um die Bildpunkte, auch bei Neigung %f", (tilt) => {
    const c = { ...CAMERA_START, tilt, zoom: 2 };
    const before = seen(c, 300, 700, 50);
    const after = seen(pan(c, 30, -20, m), 300, 700, 50);
    expect(after[0] - before[0]).toBeCloseTo(30);
    expect(after[1] - before[1]).toBeCloseTo(-20);
  });
  it("verliert die Strecke beim Verschieben nicht", () => {
    const c = pan(CAMERA_START, 9999, 9999, { ...m, reach: { x: 500, y: 200, z: 10 } });
    expect(Math.abs(c.x)).toBeLessThanOrEqual(500);
    expect(Math.abs(c.y)).toBeLessThanOrEqual(200);
  });
  it("vergrößert zur Stelle unter dem Zeiger", () => {
    const at = seen(CAMERA_START, 400, 900);
    const after = seen(zoomBy(CAMERA_START, 2, { x: at[0], y: at[1] }, m), 400, 900);
    expect(after[0]).toBeCloseTo(at[0]);
    expect(after[1]).toBeCloseTo(at[1]);
  });
  it("begrenzt Neigung und Zoom", () => {
    expect(turn(CAMERA_START, 0, 9999).tilt).toBe(1.5);
    expect(turn(CAMERA_START, 0, -9999).tilt).toBe(0.08);
    expect(zoomBy(CAMERA_START, 99).zoom).toBe(12);
    expect(zoomBy(CAMERA_START, 0.01).zoom).toBe(0.6);
  });
});

it("Sockel: Meereshöhe oder knapp unter dem tiefsten Punkt", () => {
  expect(profileBase(40, 720)).toBe(0);
  expect(profileBase(1500, 1900)).toBe(1400);
  expect(profileBase(-5, 95)).toBe(-30);
});
