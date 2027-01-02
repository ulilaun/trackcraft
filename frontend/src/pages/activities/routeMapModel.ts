// Karte in der 3D-Ansicht (#128, RFC-0020 „Karte und Relief“): Ausschnitt, Gelände, Kamera und Verdeckung; reine Logik ohne Canvas.
import { CAMERA_START, project, type Camera } from "./elevationBandModel";
import type { ProfilePoint } from "./elevationProfileModel";

export type Terrain = "none" | "flat" | "relief";
export type TrackStyle = "flat" | "3d";
export type MapStyle = "calm" | "osm";
export interface MapSettings {
  terrain: Terrain;
  /** Gilt ohne Gelände und auf flacher Karte; auf dem Relief liegt die Strecke immer auf dem Boden. */
  track: TrackStyle;
  /** `calm`: ruhige Karte in TrackCraft-Farben, hell oder dunkel wie die App; `osm`: volle OpenStreetMap-Karte. */
  style: MapStyle;
}

export interface Views {
  profile: boolean;
  map: boolean;
}

const KEY = "trackcraft.elevationProfile.view";
const START: { views: Views; map: MapSettings } = { views: { profile: true, map: false }, map: { terrain: "relief", track: "3d", style: "calm" } };

/** Sichtbare Ansichten und Einstellungen der Karte, je Browser gemerkt; Vorgabe nur das Profil. */
export function loadView(): { views: Views; map: MapSettings } {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Record<"profile" | "map" | "terrain" | "track" | "style", unknown>>;
    const views = { profile: v.profile !== false, map: v.map === true };
    return {
      views: views.profile || views.map ? views : START.views,
      map: {
        terrain: (["none", "flat", "relief"] as const).find((x) => x === v.terrain) ?? START.map.terrain,
        track: (["flat", "3d"] as const).find((x) => x === v.track) ?? START.map.track,
        style: (["calm", "osm"] as const).find((x) => x === v.style) ?? START.map.style,
      },
    };
  } catch {
    return START;
  }
}

export function saveView(views: Views, map: MapSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...views, ...map }));
  } catch {
    // ohne Speicher gilt die Wahl nur, solange die Seite offen ist
  }
}

const M_PER_DEG = (6_371_000 * Math.PI) / 180;

/** Rechteck in Metern wie `positions`: x nach Osten, y nach Norden, Ursprung im ersten Punkt mit Position. */
export interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Umrechnung der Meter von `positions` zurück in Grad. */
export interface Frame {
  lat: number;
  lon: number;
  cos: number;
}

export function frameOf(pts: readonly ProfilePoint[]): Frame | null {
  const p = pts.find((q) => q.lat != null && q.lon != null);
  return p ? { lat: p.lat!, lon: p.lon!, cos: Math.cos((p.lat! * Math.PI) / 180) } : null;
}

export const lonOf = (f: Frame, x: number) => f.lon + x / (M_PER_DEG * f.cos);
export const latOf = (f: Frame, y: number) => f.lat + y / M_PER_DEG;
export const xOf = (f: Frame, lon: number) => (lon - f.lon) * M_PER_DEG * f.cos;
export const yOf = (f: Frame, lat: number) => (lat - f.lat) * M_PER_DEG;

/** Ausschnitt in Grad; `null` über den 180. Längengrad hinweg oder nahe den Polen, dort bleibt es beim Raster. */
export function degrees(f: Frame, b: Box): { west: number; south: number; east: number; north: number } | null {
  const d = { west: lonOf(f, b.x0), south: latOf(f, b.y0), east: lonOf(f, b.x1), north: latOf(f, b.y1) };
  return d.west >= -180 && d.east <= 180 && d.south >= -85 && d.north <= 85 ? d : null;
}

/** Rand um die Strecke, und so schmal darf der Ausschnitt im Verhältnis zu seiner Länge höchstens werden. */
const MARGIN = 0.1;
const MIN_MARGIN_M = 500;
const MIN_ASPECT = 0.55;

export function around(line: readonly { x: number; y: number }[]): Box {
  const b = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const p of line) {
    b.x0 = Math.min(b.x0, p.x);
    b.x1 = Math.max(b.x1, p.x);
    b.y0 = Math.min(b.y0, p.y);
    b.y1 = Math.max(b.y1, p.y);
  }
  const size = Math.max(b.x1 - b.x0, b.y1 - b.y0);
  const margin = Math.max(MIN_MARGIN_M, MARGIN * size);
  const wide = (a: number, c: number): [number, number] => {
    const half = Math.max((c - a) / 2 + margin, ((size + 2 * margin) * MIN_ASPECT) / 2);
    return [(a + c) / 2 - half, (a + c) / 2 + half];
  };
  const [x0, x1] = wide(b.x0, b.x1);
  const [y0, y1] = wide(b.y0, b.y1);
  return { x0, x1, y0, y1 };
}

/** Umgebung der flachen Karte, damit sie auch ein breites Fenster füllt. */
export function wider(b: Box, by: number): Box {
  const m = Math.max(b.x1 - b.x0, b.y1 - b.y0) * by;
  return { x0: b.x0 - m, x1: b.x1 + m, y0: b.y0 - m, y1: b.y1 + m };
}

/** Feiner als 20 m löst das Höhenmodell (30 m) nichts mehr auf. */
const MIN_CELL_M = 20;

export function raster(b: Box, cells: number): { columns: number; rows: number } {
  const [w, h] = [b.x1 - b.x0, b.y1 - b.y0];
  const cell = Math.max(MIN_CELL_M, Math.sqrt((w * h) / cells));
  return { columns: Math.max(2, Math.round(w / cell) + 1), rows: Math.max(2, Math.round(h / cell) + 1) };
}

/** Höhenraster über einem Ausschnitt, zeilenweise von Nordwest. */
export interface Ground {
  box: Box;
  columns: number;
  rows: number;
  heights: readonly number[];
  lo: number;
  hi: number;
}

export function ground(box: Box, { columns, rows }: { columns: number; rows: number }, heights: readonly number[]): Ground {
  let [lo, hi] = [Infinity, -Infinity];
  for (const h of heights) {
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  return { box, columns, rows, heights, lo, hi };
}

/** Höhe auf den Dreiecken, aus denen das Relief gezeichnet wird; die Straße läge sonst mal darüber, mal darunter. */
export function heightAt(g: Ground, x: number, y: number): number {
  const u = Math.min(g.columns - 1.000001, Math.max(0, ((x - g.box.x0) / (g.box.x1 - g.box.x0)) * (g.columns - 1)));
  const v = Math.min(g.rows - 1.000001, Math.max(0, ((g.box.y1 - y) / (g.box.y1 - g.box.y0)) * (g.rows - 1)));
  const i = Math.floor(u);
  const j = Math.floor(v);
  const [f, k] = [u - i, v - j];
  const h = (a: number, b: number) => g.heights[b * g.columns + a]!;
  const [east, south] = [h(i + 1, j), h(i, j + 1)];
  if (f + k <= 1) {
    const corner = h(i, j);
    return corner + f * (east - corner) + k * (south - corner);
  }
  const corner = h(i + 1, j + 1);
  return corner + (1 - f) * (south - corner) + (1 - k) * (east - corner);
}

/** Licht aus Nordwest; 1 ist eben. Leicht geglättet, sonst wirkt das Oberflächenmodell rau. */
const LIGHT = [-0.55, 0.55, 0.63] as const;
const LIGHT_STEEPER = 1.5;

export function hillshade(g: Ground): Float32Array {
  const { columns: n, rows: m } = g;
  const at = (a: ArrayLike<number>, i: number, j: number) => a[Math.min(m - 1, Math.max(0, j)) * n + Math.min(n - 1, Math.max(0, i))]!;
  const soft = new Float32Array(n * m);
  for (let j = 0; j < m; j++)
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) s += at(g.heights, i + u, j + v);
      soft[j * n + i] = s / 9;
    }
  const dx = (2 * (g.box.x1 - g.box.x0)) / (n - 1);
  const dy = (2 * (g.box.y1 - g.box.y0)) / (m - 1);
  const out = new Float32Array(n * m);
  for (let j = 0; j < m; j++)
    for (let i = 0; i < n; i++) {
      const east = ((at(soft, i + 1, j) - at(soft, i - 1, j)) / dx) * LIGHT_STEEPER;
      const north = ((at(soft, i, j - 1) - at(soft, i, j + 1)) / dy) * LIGHT_STEEPER;
      const lit = (LIGHT[2] - LIGHT[0] * east - LIGHT[1] * north) / Math.hypot(1, east, north) / LIGHT[2];
      out[j * n + i] = Math.min(1.5, Math.max(0.25, lit));
    }
  return out;
}

export interface Place3 {
  x: number;
  y: number;
  z: number;
}

/** So viel muss ein Berg über die Sichtlinie ragen, damit er verdeckt; gleicht die Rundung des Rasters aus. */
const COVER_M = 8;

/** Liegt die Stelle hinter einem Berg? Geht vom Punkt aus zum Betrachter über das Gelände. */
export function hidden(g: Ground, camera: Pick<Camera, "azimuth" | "tilt">, exaggeration: number, p: Place3): boolean {
  const { box } = g;
  const step = Math.max(box.x1 - box.x0, box.y1 - box.y0) / 400;
  const up = (Math.tan(camera.tilt) / exaggeration) * step;
  const [dx, dy] = [Math.sin(camera.azimuth) * step, Math.cos(camera.azimuth) * step];
  for (let i = 1; i < 800; i++) {
    const [x, y, z] = [p.x - dx * i, p.y - dy * i, p.z + up * i];
    if (x < box.x0 || x > box.x1 || y < box.y0 || y > box.y1 || z > g.hi) return false;
    if (i > 2 && heightAt(g, x, y) > z + COVER_M) return true;
  }
  return false;
}

/** Ein Anstieg beginnt mit Blick bergauf, die ganze Strecke von Süden, die flache Karte von oben mit Norden oben. */
export function startCamera(low: boolean, uphill: { from: { x: number; y: number }; to: { x: number; y: number } } | null): Camera {
  if (low) return { ...CAMERA_START, azimuth: 0, tilt: 1.5 };
  if (!uphill) return CAMERA_START;
  const { from, to } = uphill;
  return { ...CAMERA_START, azimuth: Math.atan2(to.x - from.x, to.y - from.y) + CAMERA_START.azimuth };
}

/** Bildpunkte je Meter, damit `points` um `center` in den Rahmen passen. */
export function fitScale(camera: Camera, points: Iterable<Place3>, center: Place3, exaggeration: number, room: { side: number; up: number; down: number }): number {
  const [ox, oy] = project(camera, center.x, center.y, center.z * exaggeration);
  let [side, up, down] = [1, 1, 1];
  for (const p of points) {
    const [x, y] = project(camera, p.x, p.y, p.z * exaggeration);
    side = Math.max(side, Math.abs(x - ox));
    up = Math.max(up, oy - y);
    down = Math.max(down, y - oy);
  }
  return Math.min(room.side / side, room.up / up, room.down / down);
}
