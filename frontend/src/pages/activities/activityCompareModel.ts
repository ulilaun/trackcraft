// Zwei Aktivitäten vergleichen (#107, überarbeitet in #118): Kennzahl-Kacheln, gemeinsame Segmente und die Reihen des
// Diagramms; reine Logik ohne React. Der Unterschied steht immer aus Sicht von B gegenüber A.
// Farben (Uli 06.12.2026): bei allen Werten kleiner = grün, größer = rot; Ausnahme Tempo: schneller = grün.
import type { ActivityDetail, Effort, SegmentKind } from "../../api/client";
import { t, type TextKey } from "../../i18n";
import { dist, distanceUnit, distWithUnit, duration, elev, elevationUnit, num, paceSeconds, paceUnit, shortLength, speed, speedUnit, toDistance, toSpeed } from "../../utils/format";
import { DEFAULT_SMOOTHING, smoothedSeries, smoothingOf, type Channel, type Smoothing, type SmoothingByChannel, type TrackPoint } from "./trackModel";

/** Höchstens so weit dürfen die Linien auseinanderliegen (Backend `compare::OVERLAP_TOLERANCE_M`). */
export const COMPARE_MAX_GAP_M = 50;

export type Tone = "better" | "worse" | "neutral";

export interface Tile {
  key: string;
  label: string;
  a: string;
  b: string;
  /** Unterschied B − A mit Vorzeichen, etwa „+25:31“ oder „−1,4 km/h“. */
  diff: string;
  tone: Tone;
}

const NONE = "–";
const MINUS = "−";

/** Auf ganze Sekunden, wie die Zeiten angezeigt werden; sonst passt der Unterschied nicht zu den Zahlen daneben. */
function sec(ms: number | null | undefined): number | null {
  return ms == null ? null : Math.round(ms / 1000) * 1000;
}

/**
 * Unterschied `b − a` mit Vorzeichen; `null`-Werte ergeben „–“. Unter `epsilon` gilt gleich („±“). `lowerIsBetter`
 * bestimmt die Farbe.
 */
function signed(
  a: number | null | undefined,
  b: number | null | undefined,
  fmt: (abs: number) => string,
  epsilon: number,
  lowerIsBetter: boolean,
): { diff: string; tone: Tone } {
  if (a == null || b == null) return { diff: NONE, tone: "neutral" };
  const d = b - a;
  if (Math.abs(d) < epsilon) return { diff: `±${fmt(0)}`, tone: "neutral" };
  const tone: Tone = d < 0 === lowerIsBetter ? "better" : "worse";
  return { diff: `${d > 0 ? "+" : MINUS}${fmt(Math.abs(d))}`, tone };
}

function loadOf(x: ActivityDetail): number | null {
  return x.training_load?.trimp ?? x.load;
}

function unit(value: string, u: string): string {
  return value === NONE ? NONE : `${value} ${u}`;
}

/** Kacheln wie bei SportTracks: Dauer, Distanz, Tempo, Ø Puls, Aufstieg, Belastung. Tempo in der Einheit von A. */
export function metricTiles(a: ActivityDetail, b: ActivityDetail): Tile[] {
  const running = a.sport_class === "running";
  const tiles: Tile[] = [];
  const add = (key: string, label: TextKey, va: string, vb: string, d: { diff: string; tone: Tone }) =>
    tiles.push({ key, label: t(label), a: va, b: vb, ...d });

  add("time", "compare.row.time", duration(a.moving_time_ms), duration(b.moving_time_ms), signed(sec(a.moving_time_ms), sec(b.moving_time_ms), duration, 1000, true));
  add(
    "distance",
    "compare.row.distance",
    unit(dist(a.distance_m), distanceUnit()),
    unit(dist(b.distance_m), distanceUnit()),
    signed(a.distance_m, b.distance_m, (m) => distWithUnit(m), 10, true),
  );
  const sa = speed(a.avg_speed_kmh, running);
  const sb = speed(b.avg_speed_kmh, running);
  add(
    "speed",
    running ? "compare.row.pace" : "compare.row.speed",
    unit(sa.value, sa.unit),
    unit(sb.value, sb.unit),
    running
      ? signed(paceSeconds(a.avg_speed_kmh), paceSeconds(b.avg_speed_kmh), (s) => `${duration(s * 1000)} ${paceUnit()}`, 1, true)
      : signed(a.avg_speed_kmh, b.avg_speed_kmh, (v) => `${num(toSpeed(v), 1)} ${speedUnit()}`, 0.05, false),
  );
  add(
    "hr",
    "compare.row.hr",
    unit(a.avg_heart_rate_bpm == null ? NONE : String(a.avg_heart_rate_bpm), "bpm"),
    unit(b.avg_heart_rate_bpm == null ? NONE : String(b.avg_heart_rate_bpm), "bpm"),
    signed(a.avg_heart_rate_bpm, b.avg_heart_rate_bpm, (v) => `${num(v)} bpm`, 1, true),
  );
  add(
    "gain",
    "compare.row.gain",
    unit(a.elevation_gain_m == null ? NONE : elev(a.elevation_gain_m), elevationUnit()),
    unit(b.elevation_gain_m == null ? NONE : elev(b.elevation_gain_m), elevationUnit()),
    signed(a.elevation_gain_m, b.elevation_gain_m, (v) => shortLength(v), 1, true),
  );
  const la = loadOf(a);
  const lb = loadOf(b);
  add("load", "compare.row.load", la == null ? NONE : num(la), lb == null ? NONE : num(lb), signed(la, lb, (v) => num(v), 1, true));
  return tiles;
}

type Word = "faster" | "slower";

export interface CommonSegment {
  segmentId: string;
  name: string;
  kind: SegmentKind | null;
  aMs: number;
  bMs: number;
  /** Zeitfenster der beiden Versuche, für die Hervorhebung auf der Karte. */
  a: { start: string | null; end: string | null };
  b: { start: string | null; end: string | null };
  /** Ein Track der beiden Versuche ist bearbeitet (#106). */
  edited: boolean;
  diff: string;
  tone: Tone;
}

function best(list: Effort[]): Map<string, Effort> {
  const out = new Map<string, Effort>();
  for (const e of list) {
    if (e.status !== "valid" || e.duration_ms == null) continue;
    const cur = out.get(e.segment_id);
    if (!cur || e.duration_ms < cur.duration_ms!) out.set(e.segment_id, e);
  }
  return out;
}

/** Unterschied einer Segmentzeit in Worten („0:05 langsamer“), kürzer ist grün. */
function segmentDiff(a: number, b: number): { diff: string; tone: Tone } {
  const d = (sec(b) ?? 0) - (sec(a) ?? 0);
  if (Math.abs(d) < 1000) return { diff: t("compare.diff.equal"), tone: "neutral" };
  const word: Word = d > 0 ? "slower" : "faster";
  return { diff: t(`compare.diff.${word}` as TextKey, { value: duration(Math.abs(d)) }), tone: d < 0 ? "better" : "worse" };
}

/** Segmente und Strecken mit gültigem Versuch in beiden Aktivitäten, je der schnellste, in der Reihenfolge von A. */
export function commonSegments(a: Effort[], b: Effort[]): CommonSegment[] {
  const ba = best(a);
  const bb = best(b);
  return [...ba.values()]
    .filter((e) => bb.has(e.segment_id))
    .sort((x, y) => (x.start_time ?? "").localeCompare(y.start_time ?? ""))
    .map((ea) => {
      const eb = bb.get(ea.segment_id)!;
      return {
        segmentId: ea.segment_id,
        name: ea.segment_name,
        kind: ea.segment?.kind ?? null,
        aMs: ea.duration_ms!,
        bMs: eb.duration_ms!,
        a: { start: ea.start_time, end: ea.end_time },
        b: { start: eb.start_time, end: eb.end_time },
        edited: ea.activity_edited || eb.activity_edited,
        ...segmentDiff(ea.duration_ms!, eb.duration_ms!),
      };
    });
}

export interface CompareDatum {
  /** km ab Start */
  x: number;
  a: number | null;
  b: number | null;
  /** Nächster Punkt in A bzw. B, für die Karte; null jenseits des Endes. */
  ia: number | null;
  ib: number | null;
}

/** Stützstellen des Diagramms. */
const SAMPLES = 600;

/** Indizes der Punkte mit Distanz, nach Distanz aufsteigend (die Distanz läuft nur vorwärts). */
function byDistance(pts: TrackPoint[]): { d: number[]; i: number[] } {
  const d: number[] = [];
  const i: number[] = [];
  pts.forEach((p, k) => {
    if (p.distM == null) return;
    d.push(p.distM);
    i.push(k);
  });
  return { d, i };
}

function nearestIndex(idx: { d: number[]; i: number[] }, m: number): number | null {
  const n = idx.d.length;
  if (n === 0 || m > idx.d[n - 1]! + 1) return null;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (idx.d[mid]! < m) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(idx.d[lo - 1]! - m) < Math.abs(idx.d[lo]! - m)) lo--;
  return idx.i[lo]!;
}

/**
 * Beide Aktivitäten über der Distanz ab ihrem Start, auf gemeinsamen Stützstellen bis zum Ende der längeren; jenseits
 * des Endes einer Seite ist ihr Wert leer. Je Stützstelle der nächste Punkt beider Seiten.
 */
export function compareChartData(
  pa: TrackPoint[],
  pb: TrackPoint[],
  c: Channel,
  running: boolean,
  smoothing: Smoothing | Partial<SmoothingByChannel> = DEFAULT_SMOOTHING,
): CompareDatum[] {
  const ia = byDistance(pa);
  const ib = byDistance(pb);
  const end = Math.max(ia.d[ia.d.length - 1] ?? 0, ib.d[ib.d.length - 1] ?? 0);
  if (end <= 0) return [];
  const step = end / SAMPLES;
  // Glättung wie im Verlauf (#136), je Seite über ihre eigene Zeit
  const series = (p: TrackPoint[]) => smoothedSeries(p, c, running, smoothingOf(smoothing, c));
  const va = series(pa);
  const vb = series(pb);
  const out: CompareDatum[] = [];
  for (let k = 0; k <= SAMPLES; k++) {
    const m = k * step;
    const na = nearestIndex(ia, m);
    const nb = nearestIndex(ib, m);
    out.push({
      x: toDistance(m),
      a: na == null ? null : (va[na] ?? null),
      b: nb == null ? null : (vb[nb] ?? null),
      ia: na,
      ib: nb,
    });
  }
  return out;
}

/** Nächste Stützstelle zu einem x-Wert (km bzw. Meilen). */
export function nearestDatum(data: CompareDatum[], x: number): CompareDatum | undefined {
  if (data.length === 0) return undefined;
  const step = data.length > 1 ? data[1]!.x - data[0]!.x : 1;
  return data[Math.max(0, Math.min(data.length - 1, Math.round((x - data[0]!.x) / step)))];
}
