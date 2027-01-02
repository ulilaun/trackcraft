// Übersicht der Seite Karte (RFC-0020 „Übersicht“): gleiche Strecken und nahe Bereiche zusammenfassen; reine Logik ohne Leaflet.
import type { SportClass } from "../../api/client";
import { SPORT_CLASSES } from "../../utils/sports";
import { union, type Box, type Shape } from "./mapModel";

/** Gleiche Strecke: mindestens dieser Anteil liegt beidseits höchstens `SAME_M` Meter neben der anderen. */
const SAME_SHARE = 0.9;
const SAME_M = 60;
/** So viele gleichmäßig verteilte Punkte vergleicht die Erkennung je Strecke. */
const SAMPLES = 48;

/** Bis zu so vielen verschiedenen Strecken erscheinen statt des Kreises die Linien. */
export const MAX_LINES = 5;
/** Kürzer als so viele Pixel ist eine Linie nicht zu erkennen und bleibt ein Kreis. */
const MIN_LINE_PX = 60;
/** Füllt eine Strecke diesen Anteil des Ausschnitts, zeigt weiteres Hineinzoomen nur noch Stücke davon: immer als Linie. */
const FILL = 0.75;
/** Ab hier gibt es keine Kreise mehr; zugleich die größte Stufe, auf die ein Kreis zoomt. */
export const LINES_ZOOM = 16;
/** Abstand in Pixeln, bis zu dem Strecken in einen Kreis fallen; größer als der größte Kreis. */
const JOIN_PX = 84;

/** Eine oder mehrere Aktivitäten auf derselben Strecke; gezeichnet wird die neueste. */
export interface Route {
  shape: Shape;
  count: number;
  sports: Partial<Record<SportClass, number>>;
}

/** Kreis der Übersicht, Mittelpunkt in Weltkoordinaten. */
export interface Ring {
  x: number;
  y: number;
  count: number;
  sports: Partial<Record<SportClass, number>>;
  routes: Route[];
  box: Box;
}

const width = (b: Box) => b.x1 - b.x0;
const height = (b: Box) => b.y1 - b.y0;
const center = (b: Box): [number, number] => [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];

/** Weltkoordinaten je Meter auf der Höhe `y`. */
function perMeter(y: number): number {
  return (256 / 40_075_017) * Math.cosh(Math.PI * (1 - (2 * y) / 256));
}

/** Gleichmäßig über die Länge verteilte Punkte, abwechselnd x und y. */
function samples(lines: Float64Array[]): number[] {
  const each = (visit: (x: number, y: number, dx: number, dy: number, length: number) => void) => {
    for (const l of lines)
      for (let i = 2; i < l.length; i += 2) {
        const dx = l[i]! - l[i - 2]!;
        const dy = l[i + 1]! - l[i - 1]!;
        visit(l[i - 2]!, l[i - 1]!, dx, dy, Math.hypot(dx, dy));
      }
  };
  let total = 0;
  each((_x, _y, _dx, _dy, length) => (total += length));
  const out: number[] = [];
  let done = 0;
  each((x, y, dx, dy, length) => {
    while (out.length < 2 * SAMPLES) {
      const rest = ((out.length / 2 + 0.5) / SAMPLES) * total - done;
      if (rest > length || length === 0) break;
      out.push(x + (dx * rest) / length, y + (dy * rest) / length);
    }
    done += length;
  });
  return out;
}

function near(x: number, y: number, lines: Float64Array[], max: number): boolean {
  for (const l of lines)
    for (let i = 2; i < l.length; i += 2) {
      const ax = l[i - 2]!;
      const ay = l[i - 1]!;
      const dx = l[i]! - ax;
      const dy = l[i + 1]! - ay;
      const sq = dx * dx + dy * dy;
      const t = sq === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / sq));
      if ((ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2 <= max * max) return true;
    }
  return false;
}

function covers(points: number[], lines: Float64Array[], max: number): boolean {
  let misses = (points.length / 2) * (1 - SAME_SHARE);
  for (let i = 0; i < points.length; i += 2) if (!near(points[i]!, points[i + 1]!, lines, max) && --misses < 0) return false;
  return true;
}

/** Fasst Aktivitäten auf derselben Strecke zusammen, gleich in welcher Richtung, mit wie vielen Runden und in welcher Sportart. */
export function groupRoutes(shapes: Shape[]): Route[] {
  const routes: (Route & { points: number[] })[] = [];
  for (const shape of shapes) {
    const points = samples(shape.lines);
    const max = SAME_M * perMeter(center(shape.box)[1]);
    const same = routes.find(({ shape: { box, lines }, points: other }) => {
      // Rechtecke zuerst: Das schließt fast alle Paare ohne Rechnen aus.
      const slack = 2 * max + 0.1 * Math.max(width(box), height(box));
      const b = shape.box;
      if (Math.abs(b.x0 - box.x0) > slack || Math.abs(b.x1 - box.x1) > slack || Math.abs(b.y0 - box.y0) > slack || Math.abs(b.y1 - box.y1) > slack) return false;
      return covers(points, lines, max) && covers(other, shape.lines, max);
    });
    if (same) {
      same.count++;
      same.sports[shape.sport] = (same.sports[shape.sport] ?? 0) + 1;
    } else routes.push({ shape, count: 1, sports: { [shape.sport]: 1 }, points });
  }
  return routes.map(({ shape, count, sports }) => ({ shape, count, sports }));
}

function makeRing(routes: Route[]): Ring {
  const ring: Ring = { x: 0, y: 0, count: 0, sports: {}, routes, box: union(routes.map((r) => r.shape))! };
  for (const r of routes) {
    const [x, y] = center(r.shape.box);
    ring.x += x * r.count;
    ring.y += y * r.count;
    ring.count += r.count;
    for (const s of SPORT_CLASSES) if (r.sports[s]) ring.sports[s] = (ring.sports[s] ?? 0) + r.sports[s];
  }
  ring.x /= ring.count;
  ring.y /= ring.count;
  return ring;
}

/** Kreise und Linien einer Zoomstufe; `w` und `h` sind die Größe der Karte in Pixeln. Verschieben ändert nichts. */
export function layoutOverview(routes: Route[], zoom: number, w: number, h: number): { rings: Ring[]; lines: Route[] } {
  const scale = 2 ** zoom;
  const lines: Route[] = [];
  let rings: Ring[] = [];
  for (const r of routes) {
    const b = r.shape.box;
    if (zoom >= LINES_ZOOM || width(b) * scale >= FILL * w || height(b) * scale >= FILL * h) lines.push(r);
    else rings.push(makeRing([r]));
  }
  // Große Kreise ziehen nahe kleine an sich, bis sich keine zwei mehr überdecken.
  const join = JOIN_PX / scale;
  for (let before = Infinity; rings.length < before; ) {
    before = rings.length;
    const free = new Set(rings.sort((a, b) => b.count - a.count));
    const next: Ring[] = [];
    for (const ring of free) {
      free.delete(ring);
      const close = [...free].filter((o) => Math.hypot(o.x - ring.x, o.y - ring.y) < join);
      close.forEach((o) => free.delete(o));
      next.push(close.length === 0 ? ring : makeRing([ring, ...close].flatMap((o) => o.routes)));
    }
    rings = next;
  }
  return {
    rings: rings.filter((ring) => {
      const clear = ring.routes.length <= MAX_LINES && ring.routes.every(({ shape: { box } }) => Math.max(width(box), height(box)) * scale >= MIN_LINE_PX);
      if (clear) lines.push(...ring.routes);
      return !clear;
    }),
    lines,
  };
}

/** Sportart mit den meisten Aktivitäten zuerst, bei Gleichstand in der üblichen Reihenfolge. */
export function sportShares(sports: Ring["sports"]): [SportClass, number][] {
  return SPORT_CLASSES.flatMap((s): [SportClass, number][] => (sports[s] ? [[s, sports[s]]] : [])).sort((a, b) => b[1] - a[1]);
}

/** Linie einer Strecke in der Farbe ihrer häufigsten Sportart. */
export function lineShape(r: Route): Shape {
  return { ...r.shape, sport: sportShares(r.sports)[0]![0] };
}

/** Stelle auf der Linie für die Anzahl: nahe der Mitte, im Ausschnitt und mit `gap` Abstand zu den schon belegten. */
export function badgeSpot(r: Route, view: Box, taken: [number, number][], gap: number): [number, number] | null {
  const points = samples(r.shape.lines);
  const mid = points.length / 4;
  const order = Array.from({ length: points.length / 2 }, (_, i) => i).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
  for (const i of order) {
    const [x, y] = [points[i * 2]!, points[i * 2 + 1]!];
    if (x < view.x0 || x > view.x1 || y < view.y0 || y > view.y1) continue;
    if (taken.every(([a, b]) => Math.hypot(a - x, b - y) >= gap)) return [x, y];
  }
  return null;
}
