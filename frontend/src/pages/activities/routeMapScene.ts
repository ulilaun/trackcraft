// Was die Karte im Höhenprofil-Fenster zeigt, unabhängig vom Blickwinkel (#128, RFC-0020 „Karte und Relief“).
import { fromDistance } from "../../utils/format";
import { ribbon, type Ribbon } from "./elevationBandModel";
import { GRADE_CELL_M, extent, gradeAt, profileBase, type Climb, type ProfilePoint } from "./elevationProfileModel";
import { shorten } from "./ElevationProfileViews";
import { stations, type PlaceHit } from "./profilePlaces";
import { heightAt, type Box, type Ground, type Place3 } from "./routeMapModel";

/** Mehr Stücke sieht man nicht. */
const MAX_PARTS = 4000;

export interface RouteData {
  pts: ProfilePoint[];
  ele: number[];
  places: PlaceHit[];
  /** Nur dieser Anstieg, sonst die ganze Strecke. */
  climb: Climb | null;
  climbs: Climb[];
  /** Jede Durchfahrt zeichnen, auch wenn die Strecke eine Straße wiederholt oder dicht an ihr vorbeiführt. */
  all: boolean;
  start: string | null;
  finish: string | null;
}

/** Strecke im Ausschnitt: `line` je Stützstelle, `parts` die gezeichneten Stücke zwischen zweien. */
export interface Route {
  from: number;
  to: number;
  step: number;
  idx: number[];
  line: { x: number; y: number }[];
  /** Streckenmeter je Stützstelle. */
  dist: number[];
  parts: number[];
  grades: number[];
  names: { name: string; j: number; bold: boolean }[];
}

export function routeOf(d: RouteData, pos: readonly { x: number; y: number }[], repeats: readonly boolean[]): Route {
  const { pts, ele, climb, climbs, all } = d;
  // Der einzelne Anstieg ohne Straße davor und danach: nach einer Wende läge sie auf ihm und mischte die Farben
  const from = climb?.from ?? 0;
  const to = climb?.to ?? pts.length - 1;
  const step = Math.max(1, Math.ceil((to - from) / MAX_PARTS));
  const idx: number[] = [];
  for (let i = from; i < to; i += step) idx.push(i);
  idx.push(to);
  const half = Math.max(GRADE_CELL_M / 2, (pts[to]!.d - pts[from]!.d) / 600);
  const parts = idx.slice(1).flatMap((_, j) => (climb || all || (!repeats[idx[j]!] && !repeats[idx[j + 1]!]) ? [j] : []));
  // Namen am nächsten gezeichneten Punkt: Start, Ziel und Gipfel vor allem unterwegs, jeder Name nur einmal
  const names = new Map<string, { j: number; bold: boolean }>();
  const drawn = new Set(parts);
  const add = (name: string | null | undefined, index: number, bold: boolean) => {
    if (!name || index < from || index > to || names.has(shorten(name, 30))) return;
    const j = Math.min(idx.length - 1, Math.round((index - from) / step));
    if (drawn.has(j) || drawn.has(j - 1)) names.set(shorten(name, 30), { j, bold });
  };
  if (climb) {
    add(climb.name, climb.to, true);
    add(climb.foot, climb.from, true);
  } else {
    add(d.start, from, true);
    add(d.finish, to, true);
    for (const c of [...climbs].sort((x, y) => y.heightM - x.heightM)) add(c.name, c.to, true);
  }
  for (const p of stations(pts, ele, d.places, from, to, [])) add(p.name, p.index, p.top);
  return { from, to, step, idx, line: idx.map((i) => pos[i]!), dist: idx.map((i) => pts[i]!.d), parts, grades: idx.map((i) => gradeAt(pts, ele, i, half)), names: [...names].map(([name, n]) => ({ name, ...n })) };
}

/** `relief`: Straße auf dem Gelände; `low`: flach auf Karte oder Raster; `body`: blauer Körper in der Höhe der Strecke. */
export type Shape = "relief" | "low" | "body";

export interface Scene {
  shape: Shape;
  route: Route;
  box: Box;
  /** Boden des Körpers oder Geländeblocks, zugleich die Ebene der flachen Karte. */
  base: number;
  /** Höhen für Relief oder Schummerung, falls geladen. */
  ground: Ground | null;
  /** Mit Kartenbild, sonst Raster. */
  map: boolean;
  /** Mitte der Straße je Stützstelle. */
  road: Place3[];
  /** Kanten des Körpers, nur bei `body`. */
  edges: Ribbon | null;
  /** Darum dreht sich die Ansicht, und so weit darf der Drehpunkt davon weg. */
  center: Place3;
  reach: Place3;
}

/** Über dem Gelände, damit die Straße nicht darin versinkt. */
const ROAD_ABOVE_M = 4;

export function sceneOf(route: Route, ele: readonly number[], box: Box, shape: Shape, map: boolean, ground: Ground | null, width: number): Scene {
  const { line, idx, from, to } = route;
  const [lo, hi] = extent(ele as number[], from, to);
  const relief = shape === "relief" && ground ? ground : null;
  const base = relief ? relief.lo - Math.max(20, (relief.hi - relief.lo) * 0.12) : to - from < ele.length - 1 ? lo - 20 : profileBase(lo, hi);
  const [x0, x1] = extent(line.map((p) => p.x), 0, line.length - 1);
  const [y0, y1] = extent(line.map((p) => p.y), 0, line.length - 1);
  let edges: Ribbon | null = null;
  let road: Place3[];
  if (shape === "body") {
    // Der Körper ist so breit wie die Straße: gut sichtbar statt maßstäblich, fest gegenüber Drehung
    const pixels = width < 600 ? 9 : to - from < ele.length - 1 ? 18 : 13;
    edges = ribbon(line, route.dist, (pixels * Math.max(x1 - x0, y1 - y0, 1)) / Math.max(width, 200));
    road = edges.left.map((p, j) => ({ x: (p.x + edges!.right[j]!.x) / 2, y: (p.y + edges!.right[j]!.y) / 2, z: ele[idx[j]!]! }));
  } else road = line.map((p) => ({ ...p, z: relief ? heightAt(relief, p.x, p.y) + ROAD_ABOVE_M : base + 2 }));
  const [z0, z1] = shape === "body" ? [base, hi] : extent(road.map((p) => p.z), 0, road.length - 1);
  return {
    shape,
    route,
    box,
    base,
    ground,
    map,
    road,
    edges,
    center: { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (z0 + z1) / 2 },
    reach: { x: (x1 - x0) / 2, y: (y1 - y0) / 2, z: (z1 - z0) / 2 },
  };
}

/** Kantenlänge eines Felds im Raster: ein Kilometer (eine Meile), ab 8 km Größe fünf, bei sehr großen Strecken gröber. */
export function gridCell(box: Box): number {
  const size = Math.max(box.x1 - box.x0, box.y1 - box.y0);
  let cell = fromDistance(size < 10_000 ? 1 : 5);
  while (size / cell > 30) cell *= 2;
  return cell;
}
