// Track zuschneiden (#106): Schnitte aus der Auswahl ableiten, zusammenfassen und beschreiben; reine Logik ohne React.
import type { ActivityVehicle, TrackCut, TrackSection } from "../../api/client";
import type { Range, SelPoint } from "./createModel";
import { mergeSections } from "./trackModel";

/** `trim`: Bereich wählen, der bleibt (Start/Ende abschneiden); `cut`: Bereich wählen, der zur Lücke wird. */
export type CutMode = "trim" | "cut";

/** Sortiert und fasst überlappende oder aneinanderstoßende Schnitte eines Abschnitts zusammen (wie das Backend). */
export function normalizeCuts(cuts: TrackCut[]): TrackCut[] {
  const sorted = [...cuts].sort((a, b) => a.section_index - b.section_index || a.start_index - b.start_index || a.end_index - b.end_index);
  const out: TrackCut[] = [];
  for (const c of sorted) {
    const last = out[out.length - 1];
    if (last && last.section_index === c.section_index && c.start_index <= last.end_index + 1) last.end_index = Math.max(last.end_index, c.end_index);
    else out.push({ ...c });
  }
  return out;
}

/** Schnitte, die die Auswahl ergäbe. Die Auswahl läuft über Punkte mit Position, geschnitten wird nach gespeichertem Index. */
export function cutsForSelection(mode: CutMode, section: number, pts: SelPoint[], [s, e]: Range, pointCount: number): TrackCut[] {
  const a = pts[s]?.index;
  const b = pts[e]?.index;
  if (a == null || b == null) return [];
  if (mode === "cut") return [{ section_index: section, start_index: a, end_index: b }];
  const out: TrackCut[] = [];
  if (a > 0) out.push({ section_index: section, start_index: 0, end_index: a - 1 });
  if (b < pointCount - 1) out.push({ section_index: section, start_index: b + 1, end_index: pointCount - 1 });
  return out;
}

/** Bereiche der Auswahlpunkte (Index in `pts`), die ein Schnitt im Abschnitt entfernt. */
export function removedRanges(cuts: TrackCut[], section: number, pts: SelPoint[]): Range[] {
  const out: Range[] = [];
  for (const c of cuts) {
    if (c.section_index !== section) continue;
    let s = -1;
    let e = -1;
    pts.forEach((p, i) => {
      if (p.index >= c.start_index && p.index <= c.end_index) {
        if (s < 0) s = i;
        e = i;
      }
    });
    if (s >= 0) out.push([s, e]);
  }
  return out;
}

export function removedCount(cuts: TrackCut[]): number {
  return normalizeCuts(cuts).reduce((n, c) => n + c.end_index - c.start_index + 1, 0);
}

/** Bliebe kein Punkt übrig? */
export function removesEverything(cuts: TrackCut[], pointCounts: number[]): boolean {
  return removedCount(cuts) >= pointCounts.reduce((a, b) => a + b, 0);
}

export function sameCuts(a: TrackCut[], b: TrackCut[]): boolean {
  const x = normalizeCuts(a);
  const y = normalizeCuts(b);
  return x.length === y.length && x.every((c, i) => c.section_index === y[i]!.section_index && c.start_index === y[i]!.start_index && c.end_index === y[i]!.end_index);
}

function near<T>(arr: (T | null)[], i: number, dir: 1 | -1, lo: number, hi: number): T | null {
  for (let k = i; k >= lo && k <= hi; k += dir) {
    const v = arr[k];
    if (v != null) return v;
  }
  return null;
}

export interface CutInfo {
  /** Zeit des ersten und letzten entfernten Punkts (ms seit 1970), null ohne Zeit. */
  fromMs: number | null;
  toMs: number | null;
  /** Strecke der entfernten Punkte, null ohne Position. */
  distanceM: number | null;
}

/** Beschreibung eines Schnitts aus dem vollständig geladenen, gespeicherten Abschnitt (Index = Position im Array). */
export function cutInfo(sec: TrackSection, c: TrackCut): CutInfo {
  const [a, b] = [c.start_index, c.end_index];
  // Strecke bis zum nächsten verbliebenen Punkt dahinter bzw. ab dem letzten davor, wie sie wegfällt
  const d0 = near(sec.dist_m, Math.max(0, a - 1), -1, 0, b);
  const d1 = near(sec.dist_m, Math.min(sec.dist_m.length - 1, b + 1), 1, a, sec.dist_m.length - 1);
  return {
    fromMs: near(sec.t_ms, a, 1, a, b),
    toMs: near(sec.t_ms, b, -1, a, b),
    distanceM: d0 != null && d1 != null ? Math.max(0, d1 - d0) : null,
  };
}

/** Anfangsauswahl: Zuschneiden ganz (noch nichts ab), Ausschneiden ein Stück in der Mitte. */
export function initialSelection(mode: CutMode, pts: SelPoint[]): Range {
  const last = Math.max(1, pts.length - 1);
  if (mode === "trim") return [0, last];
  const s = Math.floor(last * 0.4);
  return [s, Math.max(s + 1, Math.floor(last * 0.48))];
}

/** Kurve im Diagramm des Zuschneide-Dialogs (#165). */
export type Curve = "ele" | "speed";

const CURVE_KEY = "trackcraft.trim.curve";

/** Zuletzt gewählte Kurve, je Browser gemerkt; Vorgabe Höhe. */
export function loadCurve(): Curve {
  try {
    return localStorage.getItem(CURVE_KEY) === "speed" ? "speed" : "ele";
  } catch {
    return "ele";
  }
}

export function saveCurve(c: Curve): void {
  try {
    localStorage.setItem(CURVE_KEY, c);
  } catch {
    // ohne Speicher gilt die Wahl nur, solange der Dialog offen ist
  }
}

/** Geschwindigkeit in km/h je Auswahlpunkt, wie im Verlauf über ±5 s; null ohne Zeit. */
export function speedCurve(sec: TrackSection, pts: SelPoint[]): (number | null)[] {
  const track = mergeSections([sec]);
  return pts.map((p) => track[p.index]?.kmh ?? null);
}

/**
 * Erkannter Fahrzeugabschnitt in den Auswahlpunkten, null ohne offenen Vermerk oder außerhalb des Abschnitts. Reicht vom
 * letzten Punkt davor bis zum ersten danach: Der Outlier-Filter kann die Punkte der Fahrt schon entfernt haben, dann
 * bleiben nur diese beiden, und erst ihr Schnitt trennt die Aufzeichnung an der Fahrt.
 */
export function vehicleRange(vehicle: ActivityVehicle | null, sec: TrackSection, pts: SelPoint[]): Range | null {
  if (vehicle?.status !== "flagged" || !vehicle.from || !vehicle.to) return null;
  const from = Date.parse(vehicle.from);
  const to = Date.parse(vehicle.to);
  const timed = pts.flatMap((p, i) => {
    const ms = sec.t_ms[p.index];
    return ms == null ? [] : [{ i, ms }];
  });
  const first = timed[0];
  const last = timed[timed.length - 1];
  if (!first || !last || last.ms < from || first.ms > to) return null;
  let s = first.i;
  for (const p of timed) {
    if (p.ms > from) break;
    s = p.i;
  }
  const e = timed.find((p) => p.ms >= to)?.i ?? last.i;
  return e > s ? [s, e] : null;
}
