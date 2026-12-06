// Vorschläge beim Segment-Erstellen (#114): Anstiege und Abfahrten im gewählten Abschnitt; reine Logik ohne React.
// Regeln (Uli 06.12.2026): mindestens 1 km, 50 Höhenmeter und Ø 3 %; zwischendurch bis 10 m gegenläufig. Abfahrten nur
// für Rad, E-Bike und Ski. Reihenfolge nach Lage im Track.
import type { RankedSportClass } from "../../api/client";
import type { Range, SelPoint } from "./createModel";

export const SUGGEST_MIN_LENGTH_M = 1000;
export const SUGGEST_MIN_HEIGHT_M = 50;
export const SUGGEST_MIN_GRADE_PCT = 3;
/** So viel darf es innerhalb eines Anstiegs bergab (einer Abfahrt bergauf) gehen. */
export const SUGGEST_COUNTER_M = 10;
/** Flache Ränder: Start und Ziel liegen höchstens so viel über dem Tief- bzw. unter dem Hochpunkt. */
const EDGE_M = 1;
/** Halbe Fensterbreite der Glättung: GPS- und Barometer-Rauschen soll keinen Anstieg zerreißen. */
const SMOOTH_HALF_M = 50;

const WITH_DESCENTS: RankedSportClass[] = ["cycling", "ebike", "skiing"];

export type SuggestionKind = "climb" | "descent";

export interface Suggestion {
  kind: SuggestionKind;
  /** Indizes in den Auswahlpunkten. */
  range: Range;
  lengthM: number;
  /** Höhenunterschied Start–Ziel, positiv. */
  heightM: number;
  /** Ø Steigung bzw. Gefälle in Prozent, positiv. */
  gradePct: number;
}

/** Gleitender Mittelwert der Höhe über ±`SMOOTH_HALF_M`; Punkte ohne Höhe bleiben leer. */
export function smoothedElevation(pts: SelPoint[]): (number | null)[] {
  const idx = pts.flatMap((p, i) => (p.ele != null ? [i] : []));
  const out: (number | null)[] = pts.map(() => null);
  let lo = 0;
  let hi = 0;
  let sum = 0;
  for (let k = 0; k < idx.length; k++) {
    const d = pts[idx[k]!]!.d;
    while (hi < idx.length && pts[idx[hi]!]!.d <= d + SMOOTH_HALF_M) sum += pts[idx[hi++]!]!.ele!;
    while (pts[idx[lo]!]!.d < d - SMOOTH_HALF_M) sum -= pts[idx[lo++]!]!.ele!;
    out[idx[k]!] = sum / (hi - lo);
  }
  return out;
}

/**
 * Zusammenhängende Anstiege (`dir` 1) bzw. Abfahrten (`dir` −1): vom tiefsten Punkt bis zum höchsten danach, solange es
 * zwischendurch höchstens `SUGGEST_COUNTER_M` gegenläufig geht. Liefert alle Läufe, ungeprüft.
 */
function runs(pts: SelPoint[], ele: (number | null)[], dir: 1 | -1): Range[] {
  const out: Range[] = [];
  let lo = -1;
  let hi = -1;
  const e = (i: number) => dir * ele[i]!;
  for (let i = 0; i < pts.length; i++) {
    if (ele[i] == null) continue;
    if (lo < 0) {
      lo = hi = i;
      continue;
    }
    if (e(hi) - e(i) > SUGGEST_COUNTER_M) {
      if (hi > lo) out.push(trim(ele, dir, lo, hi));
      lo = hi = i;
    } else if (e(i) < e(lo) || (hi === lo && e(i) === e(lo))) {
      // neuer Tiefpunkt; auf flachem Stück vor dem Anstieg wandert der Start mit
      lo = hi = i;
    } else if (e(i) > e(hi)) {
      hi = i;
    }
  }
  if (lo >= 0 && hi > lo) out.push(trim(ele, dir, lo, hi));
  return out;
}

/** Flache Ränder abschneiden: Start am letzten Punkt nahe dem Tiefpunkt, Ziel am ersten nahe dem Hochpunkt. */
function trim(ele: (number | null)[], dir: 1 | -1, lo: number, hi: number): Range {
  const e = (i: number) => dir * ele[i]!;
  let s = lo;
  let t = hi;
  for (let i = lo; i <= hi; i++) if (ele[i] != null && e(i) <= e(lo) + EDGE_M) s = i;
  for (let i = hi; i >= s; i--) if (ele[i] != null && e(i) >= e(hi) - EDGE_M) t = i;
  return [s, t];
}

function measure(pts: SelPoint[], ele: (number | null)[], kind: SuggestionKind, [s, e]: Range): Suggestion | null {
  const lengthM = pts[e]!.d - pts[s]!.d;
  const heightM = Math.abs(ele[e]! - ele[s]!);
  if (lengthM < SUGGEST_MIN_LENGTH_M || heightM < SUGGEST_MIN_HEIGHT_M) return null;
  const gradePct = (heightM / lengthM) * 100;
  if (gradePct < SUGGEST_MIN_GRADE_PCT) return null;
  return { kind, range: [s, e], lengthM, heightM, gradePct };
}

/** Anstiege und bei passender Sportart Abfahrten, nach Lage im Track. Leer ohne Höhen. */
export function suggestions(pts: SelPoint[], sport: RankedSportClass | ""): Suggestion[] {
  const ele = smoothedElevation(pts);
  const out: Suggestion[] = [];
  for (const r of runs(pts, ele, 1)) {
    const s = measure(pts, ele, "climb", r);
    if (s) out.push(s);
  }
  if (sport && WITH_DESCENTS.includes(sport)) {
    for (const r of runs(pts, ele, -1)) {
      const s = measure(pts, ele, "descent", r);
      if (s) out.push(s);
    }
  }
  return out.sort((a, b) => a.range[0] - b.range[0] || a.range[1] - b.range[1]);
}
