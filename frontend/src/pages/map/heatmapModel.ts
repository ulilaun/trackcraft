// Heatmap der Seite Karte (RFC-0020): kleine Regionen kräftiger zeichnen und Klicks deuten; reine Logik ohne Leaflet.
import { shapesAt, union, type Shape } from "./mapModel";
import { groupRoutes, LINES_ZOOM, perMeter } from "./overviewGroups";

/** Spuren mit weniger Abstand gehören zur selben Region: Kästchen dieser Größe, die sich berühren. */
const CELL = 10;
/** Bis zu dieser Größe ist von einer Region nur ein Punkt zu sehen, ab `REGION_PX` bleibt ihre Farbe, wie sie ist. */
const SPOT_PX = 16;
const REGION_PX = 48;
/** So weit oben im Farbverlauf beginnt ein Punkt mindestens. */
const SPOT_HEAT = 0.6;
const SPOT_RADIUS = 6;

/** Region, von der nur ein Punkt übrig ist, in Bildpunkten. */
export interface Spot {
  x: number;
  y: number;
  r: number;
  /** Höchste Zahl in der Region */
  count: number;
}

export interface Regions {
  spots: Spot[];
  /** Mindestplatz im Farbverlauf (0 bis `SPOT_HEAT`) an einem Bildpunkt */
  lift(x: number, y: number): number;
}

/** Sucht einzeln liegende, kleine Regionen: Sie gingen weit herausgezoomt neben viel befahrenen unter. */
export function smallRegions(counts: Uint16Array, w: number, h: number): Regions {
  const cols = Math.ceil(w / CELL);
  const rows = Math.ceil(h / CELL);
  const cells = new Map<number, { x0: number; y0: number; x1: number; y1: number; count: number }>();
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      const n = counts[i]!;
      if (n === 0) continue;
      const k = Math.floor(y / CELL) * cols + Math.floor(x / CELL);
      const c = cells.get(k);
      if (!c) cells.set(k, { x0: x, y0: y, x1: x, y1: y, count: n });
      else {
        c.x0 = Math.min(c.x0, x);
        c.x1 = Math.max(c.x1, x);
        c.y1 = y;
        c.count = Math.max(c.count, n);
      }
    }
  const spots: Spot[] = [];
  const lifts = new Float32Array(cols * rows);
  const done = new Set<number>();
  for (const [start, first] of cells) {
    if (done.has(start)) continue;
    done.add(start);
    const region = [start];
    const b = { ...first };
    for (const k of region) {
      const c = cells.get(k)!;
      b.x0 = Math.min(b.x0, c.x0);
      b.y0 = Math.min(b.y0, c.y0);
      b.x1 = Math.max(b.x1, c.x1);
      b.y1 = Math.max(b.y1, c.y1);
      b.count = Math.max(b.count, c.count);
      const col = k % cols;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const next = k + dy * cols + dx;
          if (col + dx < 0 || col + dx >= cols || done.has(next) || !cells.has(next)) continue;
          done.add(next);
          region.push(next);
        }
    }
    const size = Math.max(b.x1 - b.x0, b.y1 - b.y0) + 1;
    const lift = SPOT_HEAT * Math.min(1, Math.max(0, (REGION_PX - size) / (REGION_PX - SPOT_PX)));
    for (const k of region) lifts[k] = lift;
    if (size <= SPOT_PX) spots.push({ x: (b.x0 + b.x1 + 1) / 2, y: (b.y0 + b.y1 + 1) / 2, r: Math.max(SPOT_RADIUS, size / 2), count: b.count });
  }
  return { spots, lift: (x, y) => lifts[Math.floor(y / CELL) * cols + Math.floor(x / CELL)]! };
}

/** Verschiebt einen Platz im Farbverlauf nach oben; häufiger bleibt kräftiger. */
export function lifted(at: number, lift: number): number {
  return lift + (1 - lift) * at;
}

/** Kleiner ist eine Linie nur als Punkt zu sehen. */
const LINE_PX = 40;
/** So nah beieinander laufen Linien auf derselben Straße. */
const ROAD_M = 60;

/** Nächste Stelle auf einer der Linien. */
function nearest(shapes: Shape[], x: number, y: number): [number, number] {
  let best: [number, number] = [x, y];
  let min = Infinity;
  for (const { lines } of shapes)
    for (const l of lines)
      for (let i = 2; i < l.length; i += 2) {
        const [ax, ay] = [l[i - 2]!, l[i - 1]!];
        const [dx, dy] = [l[i]! - ax, l[i + 1]! - ay];
        const sq = dx * dx + dy * dy;
        const t = sq === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / sq));
        const d = (ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2;
        if (d < min) {
          min = d;
          best = [ax + t * dx, ay + t * dy];
        }
      }
  return best;
}

/**
 * Was ein Klick auf die Heatmap meint; `hits` sind die Aktivitäten mit Spielraum um den Klick. Eindeutig ist er, wenn alle
 * dieselbe Strecke sind oder dort auf derselben Straße laufen. Sonst zoomt er hinein, spätestens ab `LINES_ZOOM` wählt er aus.
 */
export function readClick(all: Shape[], hits: Shape[], x: number, y: number, zoom: number): { pick: boolean; zoom: boolean } {
  if (hits.length === 0) return { pick: true, zoom: false };
  const ids = new Set(hits.map((s) => s.id));
  const oneRoute = hits.length === 1 || groupRoutes(all).filter((r) => r.members.some((m) => ids.has(m.id))).length === 1;
  const b = union(hits)!;
  const dot = Math.max(b.x1 - b.x0, b.y1 - b.y0) * 2 ** zoom < LINE_PX;
  // Als Punkt wäre von der Auswahl nichts zu sehen, darum zusätzlich einpassen.
  if (oneRoute) return { pick: true, zoom: dot };
  if (zoom >= LINES_ZOOM) return { pick: true, zoom: false };
  if (dot) return { pick: false, zoom: true };
  const [nx, ny] = nearest(hits, x, y);
  const sameRoad = shapesAt(hits, nx, ny, 0, ROAD_M * perMeter(ny)).length === hits.length;
  return { pick: sameRoad, zoom: !sameRoad };
}
