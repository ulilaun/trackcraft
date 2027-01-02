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

type Point = { x: number; y: number };

export interface Ribbon {
  left: Point[];
  right: Point[];
  /** Helligkeit der Wand je Punkt nach der Richtung der Straße, 0,78 bis 1. */
  light: number[];
}

/**
 * Linke und rechte Kante der Straße, `width` Meter auseinander. Lage und Richtung sind über die Breite gemittelt, sonst
 * faltet sich das Band in Kehren, die enger sind als es selbst.
 */
export function ribbon(line: readonly Point[], dist: readonly number[], width: number): Ribbon {
  const n = line.length;
  const mean: Point[] = [];
  let lo = 0;
  let hi = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    // zu den Enden hin schmaler, damit Start und Ziel an ihrer Stelle bleiben
    const half = Math.min(width * 0.8, dist[i]! - dist[0]!, dist[n - 1]! - dist[i]!);
    while (hi < n && dist[hi]! <= dist[i]! + half) {
      sx += line[hi]!.x;
      sy += line[hi++]!.y;
    }
    while (hi - 1 > i && dist[hi - 1]! > dist[i]! + half) {
      sx -= line[--hi]!.x;
      sy -= line[hi]!.y;
    }
    while (lo < i && dist[lo]! < dist[i]! - half) {
      sx -= line[lo]!.x;
      sy -= line[lo++]!.y;
    }
    while (lo > 0 && dist[lo - 1]! >= dist[i]! - half) {
      sx += line[--lo]!.x;
      sy += line[lo]!.y;
    }
    mean.push({ x: sx / (hi - lo), y: sy / (hi - lo) });
  }
  const out: Ribbon = { left: [], right: [], light: [] };
  let dir: Point = { x: 1, y: 0 };
  for (let i = 0; i < n; i++) {
    let a = i;
    let b = i;
    while (a > 0 && dist[i]! - dist[a]! < width / 2) a--;
    while (b < n - 1 && dist[b]! - dist[i]! < width / 2) b++;
    const dx = mean[b]!.x - mean[a]!.x;
    const dy = mean[b]!.y - mean[a]!.y;
    const len = Math.hypot(dx, dy);
    if (len > 0) dir = { x: dx / len, y: dy / len }; // im Stand gilt die letzte Richtung
    const p = mean[i]!;
    out.left.push({ x: p.x - (dir.y * width) / 2, y: p.y + (dir.x * width) / 2 });
    out.right.push({ x: p.x + (dir.y * width) / 2, y: p.y - (dir.x * width) / 2 });
    out.light.push(0.78 + 0.22 * Math.min(1, Math.abs(dir.y * 0.45 + dir.x * 0.9)));
  }
  return out;
}

export interface Camera {
  /** Drehung um die Hochachse und Blickwinkel von oben (π/2 = senkrecht), im Bogenmaß. */
  azimuth: number;
  tilt: number;
  zoom: number;
  /** Drehpunkt in Metern neben der Mitte des Körpers; er steht immer in der Bildmitte. */
  x: number;
  y: number;
  z: number;
}

export const CAMERA_START: Camera = { azimuth: 0.35, tilt: 0.62, zoom: 1, x: 0, y: 0, z: 0 };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Dreht so, dass die vordere Seite dem Finger folgt; nach unten ziehen zeigt mehr von oben. */
export function turn(c: Camera, dx: number, dy: number): Camera {
  return { ...c, azimuth: c.azimuth + dx * 0.005, tilt: clamp(c.tilt + dy * 0.006, 0.08, 1.5) };
}

/** Maße, um Bildpunkte in Meter umzurechnen: Bildpunkte je Meter bei Zoom 1, Überhöhung und wie weit der Drehpunkt wandern darf. */
export interface Measure {
  scale: number;
  exaggeration: number;
  reach: { x: number; y: number; z: number };
}

/** Flacher gesehen läge eine Verschiebung nach oben oder unten auf dem Boden kilometerweit weg; dann wandert die Höhe. */
const FLAT_TILT = 0.35;

/** Verschiebt das Bild um Bildpunkte; der Drehpunkt bleibt in der Bildmitte und damit auf einer neuen Stelle der Strecke. */
export function pan(c: Camera, dx: number, dy: number, m: Measure): Camera {
  const px = 1 / (m.scale * c.zoom);
  const ca = Math.cos(c.azimuth);
  const sa = Math.sin(c.azimuth);
  const flat = c.tilt < FLAT_TILT;
  const depth = flat ? 0 : (dy * px) / Math.sin(c.tilt);
  const up = flat ? (dy * px) / (Math.cos(c.tilt) * m.exaggeration) : 0;
  return {
    ...c,
    x: clamp(c.x - dx * px * ca + depth * sa, -m.reach.x, m.reach.x),
    y: clamp(c.y + dx * px * sa + depth * ca, -m.reach.y, m.reach.y),
    z: clamp(c.z + up, -m.reach.z, m.reach.z),
  };
}

/** Vergrößert; die Stelle `at` (Bildpunkte neben der Bildmitte) bleibt, wo sie ist. */
export function zoomBy(c: Camera, factor: number, at?: { x: number; y: number }, m?: Measure): Camera {
  const zoom = clamp(c.zoom * factor, 0.6, 12);
  const f = zoom / c.zoom;
  const next = { ...c, zoom };
  return at && m ? pan(next, at.x * (1 - f), at.y * (1 - f), m) : next;
}

/** Parallelprojektion: [Bild-x, Bild-y nach unten, Tiefe]. `z` in Metern über dem Sockel, schon überhöht. */
export function project(c: Pick<Camera, "azimuth" | "tilt">, x: number, y: number, z: number): [number, number, number] {
  const ca = Math.cos(c.azimuth);
  const sa = Math.sin(c.azimuth);
  const depth = x * sa + y * ca;
  return [x * ca - y * sa, -depth * Math.sin(c.tilt) - z * Math.cos(c.tilt), depth];
}
