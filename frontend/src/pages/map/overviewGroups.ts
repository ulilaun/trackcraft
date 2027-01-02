// Übersicht der Seite Karte (RFC-0020 „Übersicht“): gleiche Strecken und nahe Bereiche zusammenfassen; reine Logik ohne Leaflet.
import type { SportClass } from "../../api/client";
import { SPORT_CLASSES } from "../../utils/sports";
import { inView, union, type Box, type Shape } from "./mapModel";

/** Gleiche Strecke: mindestens dieser Anteil liegt beidseits höchstens `SAME_M` Meter neben der anderen. */
const SAME_SHARE = 0.9;
const SAME_M = 60;
/** So viele gleichmäßig verteilte Punkte vergleicht die Erkennung je Strecke. */
const SAMPLES = 48;

/** Bis zu so vielen verschiedenen Strecken im Ausschnitt zeigt die Karte Linien, darüber Kreise. */
export const MAX_LINES = 20;
/** Die meisten Strecken müssen dabei mindestens so viele Pixel groß sein, sonst wären nur Punkte zu sehen. */
const MIN_LINE_PX = 40;
const CLEAR_SHARE = 0.75;
/** Liegt die Mitte von weniger als diesem Anteil der Strecken im Ausschnitt, sagen Kreise nichts mehr darüber aus. */
const CENTER_SHARE = 0.25;
/** Ab hier gibt es nur noch Linien; zugleich die größte Stufe, auf die ein Kreis zoomt. */
export const LINES_ZOOM = 14;
/** Kreise mit höchstens so vielen Strecken, die sich nicht weiter aufteilen, wählt ein Klick aus. */
const MAX_PICK = 5;
/** Abstand in Pixeln, bis zu dem Strecken in einen Kreis fallen; größer als der größte Kreis. */
const JOIN_PX = 84;

/** Eine oder mehrere Aktivitäten auf derselben Strecke; gezeichnet wird die neueste. */
export interface Route {
  shape: Shape;
  /** Alle Aktivitäten, auch die gezeichnete */
  members: Shape[];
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
export function perMeter(y: number): number {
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

/** Alle Linienstücke hintereinander, je vier Zahlen: Anfang und Ende. */
function pieces(lines: Float64Array[]): Float64Array {
  const out: number[] = [];
  for (const l of lines) for (let i = 2; i < l.length; i += 2) out.push(l[i - 2]!, l[i - 1]!, l[i]!, l[i + 1]!);
  return Float64Array.from(out);
}

function covers(points: number[], line: Float64Array, max: number): boolean {
  const n = line.length / 4;
  const near = (x: number, y: number, k: number) => {
    const ax = line[k * 4]!;
    const ay = line[k * 4 + 1]!;
    const dx = line[k * 4 + 2]! - ax;
    const dy = line[k * 4 + 3]! - ay;
    const sq = dx * dx + dy * dy;
    const t = sq === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / sq));
    return (ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2 <= max * max;
  };
  let misses = (points.length / 2) * (1 - SAME_SHARE);
  // Der nächste Punkt liegt meist gleich neben dem letzten Treffer, je nach Richtung davor oder dahinter.
  let last = 0;
  for (let i = 0; i < points.length; i += 2) {
    let hit = -1;
    for (let d = 0; d < n && hit < 0; d++) {
      if (last + d < n && near(points[i]!, points[i + 1]!, last + d)) hit = last + d;
      else if (last - d >= 0 && near(points[i]!, points[i + 1]!, last - d)) hit = last - d;
    }
    if (hit >= 0) last = hit;
    else if (--misses < 0) return false;
  }
  return true;
}

/** Je Antwort des Backends nur einmal rechnen, nicht bei jedem Wechsel von Darstellung oder Design. */
const known = new WeakMap<Shape[], Route[]>();

/** Fasst Aktivitäten auf derselben Strecke zusammen, gleich in welcher Richtung, mit wie vielen Runden und in welcher Sportart. */
export function groupRoutes(shapes: Shape[]): Route[] {
  const before = known.get(shapes);
  if (before) return before;
  const routes: (Route & { points: number[]; line: Float64Array })[] = [];
  for (const shape of shapes) {
    const points = samples(shape.lines);
    const line = pieces(shape.lines);
    const max = SAME_M * perMeter(center(shape.box)[1]);
    const same = routes.find(({ shape: { box }, points: other, line: path }) => {
      // Rechtecke zuerst: Das schließt fast alle Paare ohne Rechnen aus.
      const slack = 2 * max + 0.1 * Math.max(width(box), height(box));
      const b = shape.box;
      if (Math.abs(b.x0 - box.x0) > slack || Math.abs(b.x1 - box.x1) > slack || Math.abs(b.y0 - box.y0) > slack || Math.abs(b.y1 - box.y1) > slack) return false;
      return covers(points, path, max) && covers(other, line, max);
    });
    if (same) {
      same.members.push(shape);
      same.sports[shape.sport] = (same.sports[shape.sport] ?? 0) + 1;
    } else routes.push({ shape, members: [shape], sports: { [shape.sport]: 1 }, points, line });
  }
  const result = routes.map(({ shape, members, sports }) => ({ shape, members, sports }));
  known.set(shapes, result);
  return result;
}

function makeRing(routes: Route[]): Ring {
  const ring: Ring = { x: 0, y: 0, count: 0, sports: {}, routes, box: union(routes.map((r) => r.shape))! };
  for (const r of routes) {
    const [x, y] = center(r.shape.box);
    ring.x += x * r.members.length;
    ring.y += y * r.members.length;
    ring.count += r.members.length;
    for (const s of SPORT_CLASSES) if (r.sports[s]) ring.sports[s] = (ring.sports[s] ?? 0) + r.sports[s];
  }
  ring.x /= ring.count;
  ring.y /= ring.count;
  return ring;
}

/** Kreise einer Zoomstufe. Verschieben ändert nichts. */
export function layoutRings(routes: Route[], zoom: number): Ring[] {
  let rings = routes.map((r) => makeRing([r]));
  // Große Kreise ziehen nahe kleine an sich, bis sich keine zwei mehr überdecken.
  const join = JOIN_PX / 2 ** zoom;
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
  return rings;
}

/** Zeigt der ganze Ausschnitt Linien statt Kreise? Nie beides zugleich (Uli, 02.01.2027). */
export function showsLines(routes: Route[], zoom: number, view: Box): boolean {
  if (zoom >= LINES_ZOOM) return true;
  const visible = routes.filter((r) => inView(r.shape, view)).map((r) => r.shape.box);
  if (visible.length === 0) return true;
  const centered = visible.filter((b) => {
    const [x, y] = center(b);
    return x >= view.x0 && x <= view.x1 && y >= view.y0 && y <= view.y1;
  });
  if (centered.length < CENTER_SHARE * visible.length) return true;
  if (visible.length > MAX_LINES) return false;
  const clear = visible.filter((b) => Math.max(width(b), height(b)) * 2 ** zoom >= MIN_LINE_PX);
  return clear.length >= CLEAR_SHARE * visible.length;
}

/**
 * Ziel für den Klick auf einen Kreis: alles, was er zählt. `fit` ist die Stufe, in der seine Strecken ganz in den Ausschnitt
 * passen. Weiter hinein geht es nur, solange alle in einem einzigen Kreis bleiben, sonst fehlten entfernte Aktivitäten.
 * `pick`: Wenige Strecken, die sich auch dann nicht trennen, werden eingepasst und ausgewählt, damit ihre Linien zu sehen sind.
 */
export function ringTarget(ring: Ring, current: number, fit: number): { zoom: number; x: number; y: number; pick: boolean } {
  const together = (zoom: number) => layoutRings(ring.routes, zoom).length === 1;
  const fitted = Math.min(LINES_ZOOM, fit);
  const pick = ring.routes.length <= MAX_PICK && together(fitted);
  let zoom = pick ? fitted : Math.max(current + 1, fitted);
  while (!pick && zoom < LINES_ZOOM && together(zoom)) zoom++;
  if (zoom <= fit) {
    const [x, y] = center(ring.box);
    return { zoom, x, y, pick };
  }
  // Nicht alle Strecken passen ganz hinein: auf ihre Mitten ausrichten, dort stehen die nächsten Kreise.
  const spots = ring.routes.map((r) => center(r.shape.box));
  const middle = (values: number[]) => (values.reduce((a, b) => Math.min(a, b)) + values.reduce((a, b) => Math.max(a, b))) / 2;
  return { zoom, x: middle(spots.map((c) => c[0])), y: middle(spots.map((c) => c[1])), pick };
}

/** Sportart mit den meisten Aktivitäten zuerst, bei Gleichstand in der üblichen Reihenfolge. */
export function sportShares(sports: Ring["sports"]): [SportClass, number][] {
  return SPORT_CLASSES.flatMap((s): [SportClass, number][] => (sports[s] ? [[s, sports[s]]] : [])).sort((a, b) => b[1] - a[1]);
}

/** Linie einer Strecke in der Farbe ihrer häufigsten Sportart. */
export function lineShape(r: Route): Shape {
  return { ...r.shape, sport: sportShares(r.sports)[0]![0] };
}

/**
 * Stelle auf der Linie für die Anzahl: nahe der Mitte, im Ausschnitt, mit `gap` Abstand zu den schon belegten und `clear`
 * zu allen anderen Linien. Wo mehrere Strecken dieselbe Straße nutzen, wäre unklar, zu welcher die Zahl gehört.
 */
export function badgeSpot(r: Route, others: Route[], view: Box, taken: [number, number][], gap: number, clear: number): [number, number] | null {
  const points = samples(r.shape.lines);
  const mid = points.length / 4;
  const order = Array.from({ length: points.length / 2 }, (_, i) => i).sort((a, b) => Math.abs(a - mid) - Math.abs(b - mid));
  for (const i of order) {
    const [x, y] = [points[i * 2]!, points[i * 2 + 1]!];
    if (x < view.x0 || x > view.x1 || y < view.y0 || y > view.y1) continue;
    if (taken.some(([a, b]) => Math.hypot(a - x, b - y) < gap)) continue;
    const around = { x0: x - clear, y0: y - clear, x1: x + clear, y1: y + clear };
    if (others.every((o) => o === r || !inView(o.shape, around))) return [x, y];
  }
  return null;
}
