// 3D-Ansicht (#128, RFC-0020 „3D-Ansicht“): Höhenlinie, Steigung, Anstiege und Achsen; reine Logik ohne React.
import { fromDistance, toDistance } from "../../utils/format";
import type { SelPoint } from "./createModel";
import { smoothedElevation, suggestions } from "./suggestModel";

/** Punkt mit Höhe; `d` in Metern ab dem ersten Punkt. */
export interface ProfilePoint {
  d: number;
  ele: number;
  /** Position für die 3D-Ansicht. */
  lat?: number | null;
  lon?: number | null;
}

export type ClimbCategory = "HC" | "1" | "2" | "3" | "4";

export interface Climb {
  /** Indizes in den Profilpunkten. */
  from: number;
  to: number;
  lengthM: number;
  heightM: number;
  gradePct: number;
  /** Steilste 100 m in Prozent; `null`, wenn die Punkte dafür zu weit auseinander liegen. */
  steepestPct: number | null;
  category: ClimbCategory | null;
  /** Name aus Pass, Segment oder Ort, falls bekannt. */
  name?: string | null;
  /** Name am Fuß, falls bekannt. */
  foot?: string | null;
}

/** Feste, leichte Glättung gegen Messrauschen; einen Regler gibt es nicht (RFC-0020). */
export const SMOOTHING_M = 100;
/** Kürzeste Strecke, über die eine Steigung gilt und für die die Straße eine eigene Farbe bekommt. */
export const GRADE_CELL_M = 100;

/**
 * Klassen der Steigung, von hell nach dunkel (Uli, 28.12.2026): Obergrenze in Prozent und Farbe (Token in `index.css`). Einzige Stelle, an der Grenzen und
 * Farben stehen.
 */
export const GRADE_CLASSES = [
  { below: 3, color: "var(--tc-grade-1)" },
  { below: 5, color: "var(--tc-grade-2)" },
  { below: 7, color: "var(--tc-grade-3)" },
  { below: 9, color: "var(--tc-grade-4)" },
  { below: 12, color: "var(--tc-grade-5)" },
  { below: Infinity, color: "var(--tc-grade-6)" },
] as const;

/** Gefälle in denselben Stufen, ab 3 %; flacheres zählt zur flachsten Klasse. Gelbgrün, damit es sich auch bei Rot-Grün-Schwäche vom Blau abhebt. */
export const DESCENT_CLASSES = GRADE_CLASSES.slice(1).map((c, i) => ({ below: c.below, color: `var(--tc-descent-${i + 1})` }));

export function gradeColor(pct: number): string {
  const classes = pct <= -GRADE_CLASSES[0].below ? DESCENT_CLASSES : GRADE_CLASSES;
  return classes.find((c) => Math.abs(pct) < c.below)!.color;
}

/** Farben der Straße zwischen zwei Punkten, für die Legende: fließend wie auf der Karte oder in Stücken wie im Profil. */
export function shownColors(pts: readonly ProfilePoint[], ele: readonly number[], from: number, to: number, sliding: boolean): string[] {
  if (!sliding) return gradeRuns(pts, ele, from, to, GRADE_CELL_M).map((r) => r.color);
  const half = slidingHalfM(pts, from, to);
  const out = new Set<string>();
  for (let i = from; i <= to; i++) out.add(gradeColor(gradeAt(pts, ele, i, half)));
  return [...out];
}

/** Halbe Länge, über die die Karte die Steigung eines Punkts mittelt. */
export const slidingHalfM = (pts: readonly ProfilePoint[], from: number, to: number) => Math.max(GRADE_CELL_M / 2, (pts[to]!.d - pts[from]!.d) / 600);

/** Punkte mit Distanz und Höhe, ab 0 m; rückläufige Distanzen (Abschnittsgrenzen) entfallen. */
export function profilePoints(points: readonly { distM: number | null; ele: number | null; lat?: number | null; lon?: number | null }[]): ProfilePoint[] {
  const out: ProfilePoint[] = [];
  let start: number | null = null;
  for (const p of points) {
    if (p.distM == null || p.ele == null) continue;
    start ??= p.distM;
    const d = p.distM - start;
    if (out.length && d < out[out.length - 1]!.d) continue;
    out.push({ d, ele: p.ele, lat: p.lat, lon: p.lon });
  }
  return out;
}

/** Für ein Profil braucht es Höhen und eine Strecke. */
export function hasProfile(points: readonly { distM: number | null; ele: number | null }[]): boolean {
  const p = profilePoints(points);
  return p.length >= 2 && p[p.length - 1]!.d > 0;
}

/**
 * Gleitender Mittelwert der Höhe über `windowM` Strecke; 0 lässt die Werte, wie sie sind. Gemittelt wird die Linie, nicht die
 * Punkte, sonst zählten Halte und dichte Aufzeichnung mehr. Zu den Enden hin wird das Fenster schmaler, Start und Ziel behalten ihre Höhe.
 */
export function smooth(pts: readonly ProfilePoint[], windowM: number): number[] {
  const n = pts.length;
  if (windowM <= 0 || n < 2) return pts.map((p) => p.ele);
  // Fläche unter der Linie bis zu jedem Punkt
  const area = [0];
  for (let i = 1; i < n; i++) area.push(area[i - 1]! + ((pts[i]!.ele + pts[i - 1]!.ele) / 2) * (pts[i]!.d - pts[i - 1]!.d));
  const until = (d: number, k: number) => {
    const [p, q] = [pts[k]!, pts[k + 1]!];
    const x = d - p.d;
    const len = q.d - p.d;
    return area[k]! + (len > 0 ? p.ele * x + (((q.ele - p.ele) / len) * x * x) / 2 : 0);
  };
  const last = pts[n - 1]!.d;
  let a = 0;
  let b = 0;
  return pts.map((p) => {
    const half = Math.min(windowM / 2, p.d - pts[0]!.d, last - p.d);
    if (half <= 0) return p.ele;
    const [lo, hi] = [p.d - half, p.d + half];
    while (a < n - 2 && pts[a + 1]!.d <= lo) a++;
    while (b < n - 2 && pts[b + 1]!.d < hi) b++;
    while (a > 0 && pts[a]!.d > lo) a--;
    while (b > 0 && pts[b]!.d > hi) b--;
    return (until(hi, b) - until(lo, a)) / (2 * half);
  });
}

/** Index des ersten Punktes ab der Distanz `d`, höchstens der letzte. */
export function indexAt(pts: readonly ProfilePoint[], d: number): number {
  let lo = 0;
  let hi = pts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]!.d < d) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Steigung in Prozent an der Stelle `i`, aus dem Höhenunterschied über ±`halfM`. */
export function gradeAt(pts: readonly ProfilePoint[], ele: readonly number[], i: number, halfM: number): number {
  let a = i;
  let b = i;
  while (a > 0 && pts[i]!.d - pts[a]!.d < halfM) a--;
  while (b < pts.length - 1 && pts[b]!.d - pts[i]!.d < halfM) b++;
  const len = pts[b]!.d - pts[a]!.d;
  return len > 0 ? ((ele[b]! - ele[a]!) / len) * 100 : 0;
}

/** Länge in Metern mal Ø Steigung in Prozent; eigene Berechnung, keine offizielle Einstufung. */
export function climbCategory(lengthM: number, gradePct: number): ClimbCategory | null {
  const v = lengthM * gradePct;
  return v >= 80_000 ? "HC" : v >= 64_000 ? "1" : v >= 32_000 ? "2" : v >= 16_000 ? "3" : v >= 8_000 ? "4" : null;
}

/** Flache Zufahrt zählt nicht zum Anstieg: Start und Ziel, wo Höhe minus 2 % der Distanz am kleinsten bzw. größten ist. */
const APPROACH_GRADE = 0.02;
const STEEPEST_M = 100;

/** Anstiege nach der Regel der Segment-Vorschläge, ohne flache Zufahrt; unabhängig vom Glättungsregler. */
export function climbs(pts: readonly ProfilePoint[]): Climb[] {
  const sel: SelPoint[] = pts.map((p, index) => ({ index, lat: 0, lon: 0, ele: p.ele, t: null, d: p.d }));
  const ele = smoothedElevation(sel) as number[];
  return suggestions(sel, "").flatMap(({ range: [a, b] }) => {
    const v = (i: number) => ele[i]! - APPROACH_GRADE * pts[i]!.d;
    let from = a;
    for (let i = a; i <= b; i++) if (v(i) < v(from)) from = i;
    let to = from;
    for (let i = from; i <= b; i++) if (v(i) > v(to)) to = i;
    const lengthM = pts[to]!.d - pts[from]!.d;
    if (lengthM <= 0) return [];
    const heightM = ele[to]! - ele[from]!;
    const gradePct = (heightM / lengthM) * 100;
    let steepestPct: number | null = null;
    for (let i = from, s = from; i <= to; i++) {
      while (pts[i]!.d - pts[s]!.d > STEEPEST_M) s++;
      const len = pts[i]!.d - pts[s]!.d;
      if (len >= STEEPEST_M * 0.8) steepestPct = Math.max(steepestPct ?? -Infinity, ((ele[i]! - ele[s]!) / len) * 100);
    }
    return [{ from, to, lengthM, heightM, gradePct, steepestPct, category: climbCategory(lengthM, gradePct) }];
  });
}

export interface GradeBin {
  from: number;
  to: number;
  /** Ende ab dem Fuß des Anstiegs, in Metern. */
  endM: number;
  gradePct: number;
}

/** Abschnitte je Kilometer (Meile) für die Prozentwerte, unter 3,5 halbe, bei mehr als `max` gröber; ein kurzer Rest zählt zum letzten. */
export function gradeBins(pts: readonly ProfilePoint[], ele: readonly number[], from: number, to: number, max = Infinity): GradeBin[] {
  const shown = toDistance(pts[to]!.d - pts[from]!.d);
  const step = shown < 3.5 ? 0.5 : ([1, 2, 5, 10].find((v) => shown / v <= max) ?? 20);
  return cut(pts, ele, from, to, fromDistance(step));
}

/** Stücke gleicher Farbe für die Straße: Steigung über je `cellM`, gleiche Nachbarn zusammengefasst. */
export function gradeRuns(pts: readonly ProfilePoint[], ele: readonly number[], from: number, to: number, cellM: number): { from: number; to: number; color: string }[] {
  const out: { from: number; to: number; color: string }[] = [];
  for (const b of cut(pts, ele, from, to, cellM)) {
    const color = gradeColor(b.gradePct);
    const last = out[out.length - 1];
    if (last?.color === color) last.to = b.to;
    else out.push({ from: b.from, to: b.to, color });
  }
  return out;
}

function cut(pts: readonly ProfilePoint[], ele: readonly number[], from: number, to: number, step: number): GradeBin[] {
  const start = pts[from]!.d;
  const len = pts[to]!.d - start;
  const ends: number[] = [];
  for (let d = step; d < len - step * 0.3; d += step) ends.push(d);
  ends.push(len);
  const out: GradeBin[] = [];
  let a = from;
  for (const endM of ends) {
    const b = endM === len ? to : Math.min(to, indexAt(pts, start + endM));
    if (b <= a) continue; // Lücke in der Aufzeichnung: kein eigener Abschnitt
    const l = pts[b]!.d - pts[a]!.d;
    if (l > 0) out.push({ from: a, to: b, endM, gradePct: ((ele[b]! - ele[a]!) / l) * 100 });
    a = b;
  }
  return out;
}

/** Tiefste und höchste Höhe zwischen zwei Punkten. */
export function extent(ele: readonly number[], from: number, to: number): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = from; i <= to; i++) {
    lo = Math.min(lo, ele[i]!);
    hi = Math.max(hi, ele[i]!);
  }
  return [lo, hi];
}

/** Kleinster gezeigter Höhenunterschied, sonst wird aus einer flachen Runde ein Gebirge. */
export const MIN_SPAN_M = 60;

/** Sockel des Körpers: Meereshöhe, bei hoch gelegenen Strecken knapp unter dem tiefsten Punkt. */
export function profileBase(lo: number, hi: number): number {
  const span = Math.max(hi - lo, MIN_SPAN_M);
  return lo >= 0 && lo < span * 0.35 ? 0 : lo - span * 0.25;
}

/** Runder Teilungsschritt (1, 2, 5 mal Zehnerpotenz), so dass höchstens `max` Schritte in `span` passen. */
export function niceStep(span: number, max: number): number {
  if (!(span > 0)) return 1;
  const raw = span / Math.max(max, 1);
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((f) => f * p).find((s) => s >= raw * (1 - 1e-9))!;
}
