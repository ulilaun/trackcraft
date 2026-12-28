// 3D-Band im Höhenprofil-Fenster (#128, RFC-0020): Lage in Metern, wiederholte Straßen und Projektion; reine Logik ohne Canvas.
import type { ProfilePoint } from "./elevationProfileModel";

const EARTH_M = 6_371_000;
const RAD = Math.PI / 180;

/** Lage je Punkt in Metern, x nach Osten, y nach Norden; fehlende Positionen erben die vorige. `null` ganz ohne Position. */
export function positions(pts: readonly ProfilePoint[]): { x: number; y: number }[] | null {
  const first = pts.find((p) => p.lat != null && p.lon != null);
  if (!first) return null;
  const scale = EARTH_M * RAD;
  const cos = Math.cos(first.lat! * RAD);
  let last = { x: 0, y: 0 };
  return pts.map((p) => {
    if (p.lat != null && p.lon != null) {
      // kürzester Weg über den 180. Längengrad
      const dLon = ((p.lon - first.lon! + 540) % 360) - 180;
      last = { x: dLon * scale * cos, y: (p.lat - first.lat!) * scale };
    }
    return last;
  });
}

const CELL_M = 50;
const REPEAT_AFTER_M = 800;
const REPEAT_HEIGHT_M = 25;

/**
 * Punkte, an denen die Strecke eine schon befahrene Straße wiederholt (Rückweg, Runden): gezeichnet wird nur die erste
 * Durchfahrt, sonst überdecken sich die Farben von Hin- und Rückweg. Brücken und Kehren trennt der Höhenunterschied.
 */
export function repeated(pts: readonly ProfilePoint[], pos: readonly { x: number; y: number }[]): boolean[] {
  const seen = new Map<string, number[]>();
  return pts.map((p, i) => {
    const cx = Math.round(pos[i]!.x / CELL_M);
    const cy = Math.round(pos[i]!.y / CELL_M);
    let hit = false;
    for (let u = -1; u <= 1 && !hit; u++)
      for (let v = -1; v <= 1 && !hit; v++)
        hit = (seen.get(`${cx + u},${cy + v}`) ?? []).some((j) => p.d - pts[j]!.d > REPEAT_AFTER_M && Math.abs(p.ele - pts[j]!.ele) < REPEAT_HEIGHT_M);
    const key = `${cx},${cy}`;
    const cell = seen.get(key);
    // je Durchfahrt genügt ein Punkt pro 10 m, sonst wächst eine Zelle bei langen Pausen ins Uferlose
    if (!cell) seen.set(key, [i]);
    else if (p.d - pts[cell[cell.length - 1]!]!.d > 10) cell.push(i);
    return hit;
  });
}

export interface Camera {
  /** Drehung um die Hochachse und Blickwinkel von oben (π/2 = senkrecht), im Bogenmaß. */
  azimuth: number;
  tilt: number;
  zoom: number;
}

export const CAMERA_START: Camera = { azimuth: 0.35, tilt: 0.62, zoom: 1 };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function turn(c: Camera, dx: number, dy: number): Camera {
  return { ...c, azimuth: c.azimuth - dx * 0.008, tilt: clamp(c.tilt + dy * 0.006, 0.08, 1.5) };
}

export function zoomBy(c: Camera, factor: number): Camera {
  return { ...c, zoom: clamp(c.zoom * factor, 0.6, 6) };
}

/** Parallelprojektion: [Bild-x, Bild-y nach unten, Tiefe]. `z` in Metern über dem Sockel, schon überhöht. */
export function project(c: Camera, x: number, y: number, z: number): [number, number, number] {
  const ca = Math.cos(c.azimuth);
  const sa = Math.sin(c.azimuth);
  const depth = x * sa + y * ca;
  return [x * ca - y * sa, -depth * Math.sin(c.tilt) - z * Math.cos(c.tilt), depth];
}
