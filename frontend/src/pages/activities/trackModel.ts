// Trackdaten für Karte und Diagramm der Detailseite (RFC-0006 „Aktivitätsdetail“); reine Logik ohne React.
import type { TrackSection } from "../../api/client";
import { t } from "../../i18n";
import { elevationUnit, paceUnit, speedUnit, toDistance, toElevation, toSpeed } from "../../utils/format";

export interface TrackPoint {
  /** Sekunden seit dem ersten Messpunkt mit Zeit. */
  timeS: number | null;
  /** GPS-Distanz in Metern, über Abschnitte fortlaufend. */
  distM: number | null;
  lat: number | null;
  lon: number | null;
  ele: number | null;
  hr: number | null;
  /** Leistung in Watt */
  power: number | null;
  /** Trittfrequenz wie in der Datei (Laufen: Doppelschritte je Minute) */
  cadence: number | null;
  /** Geschwindigkeit in km/h über ein kurzes Zeitfenster. */
  kmh: number | null;
}

export type Channel = "ele" | "speed" | "hr" | "power" | "cadence";
export type XAxisKind = "distance" | "time";

/** Halbe Fensterbreite für die Geschwindigkeit; ausgedünnte Punkte liegen meist schon weiter auseinander. */
const SPEED_HALF_WINDOW_S = 5;

/** Abschnitte aneinanderhängen; die Distanz läuft über Abschnittsgrenzen weiter. */
export function mergeSections(sections: TrackSection[]): TrackPoint[] {
  const out: TrackPoint[] = [];
  let t0: number | null = null;
  let offset = 0;
  for (const s of sections) {
    let last = 0;
    for (let i = 0; i < s.t_ms.length; i++) {
      const t = s.t_ms[i] ?? null;
      if (t != null && t0 == null) t0 = t;
      const d = s.dist_m[i] ?? null;
      if (d != null) last = d;
      out.push({
        timeS: t != null && t0 != null ? (t - t0) / 1000 : null,
        distM: d != null ? d + offset : null,
        lat: s.lat[i] ?? null,
        lon: s.lon[i] ?? null,
        ele: s.ele_m[i] ?? null,
        hr: s.hr[i] ?? null,
        power: s.power_w?.[i] ?? null,
        cadence: s.cadence?.[i] ?? null,
        kmh: null,
      });
    }
    offset += last;
  }
  addSpeed(out);
  return out;
}

/** Geschwindigkeit je Punkt aus Distanz- und Zeitdifferenz der Nachbarn im Fenster ±5 s. */
function addSpeed(pts: TrackPoint[]) {
  const idx = pts.flatMap((p, i) => (p.timeS != null && p.distM != null ? [i] : []));
  let lo = 0;
  let hi = 0;
  for (let k = 0; k < idx.length; k++) {
    const p = pts[idx[k]!]!;
    const t = p.timeS!;
    while (lo < k && pts[idx[lo]!]!.timeS! < t - SPEED_HALF_WINDOW_S) lo++;
    if (hi < k) hi = k;
    while (hi < idx.length - 1 && pts[idx[hi]!]!.timeS! < t + SPEED_HALF_WINDOW_S) hi++;
    const a = pts[idx[lo === k && k > 0 ? k - 1 : lo]!]!;
    const b = pts[idx[hi]!]!;
    const dt = b.timeS! - a.timeS!;
    p.kmh = dt > 0 ? ((b.distM! - a.distM!) / dt) * 3.6 : null;
  }
}

export function hasPosition(pts: TrackPoint[]): boolean {
  return pts.some((p) => p.lat != null && p.lon != null);
}

/** Pace in Minuten je km bzw. Meile; unter 1 km/h (Stehen) ohne Wert, damit die Achse nicht explodiert. */
export function paceMin(kmh: number | null): number | null {
  return kmh != null && kmh >= 1 ? 60 / toSpeed(kmh) : null;
}

/** Wert eines Kanals in der Anzeigeeinheit: Höhe m/ft, Schnitt km/h/mph, Pace min je km/mi. */
export function channelValue(p: TrackPoint, c: Channel, running: boolean): number | null {
  if (c === "ele") return p.ele == null ? null : toElevation(p.ele);
  if (c === "hr") return p.hr;
  if (c === "power") return p.power;
  if (c === "cadence") return cadenceValue(p.cadence, running);
  if (running) return paceMin(p.kmh);
  return p.kmh == null ? null : toSpeed(p.kmh);
}

/** Trittfrequenz zur Anzeige: beim Laufen Schritte je Minute (FIT speichert Doppelschritte). */
export function cadenceValue(v: number | null, running: boolean): number | null {
  return v == null ? null : running ? v * 2 : v;
}

/** Einheit der Trittfrequenz: Umdrehungen bzw. beim Laufen Schritte je Minute. */
export function cadenceUnit(running: boolean): string {
  return t(running ? "detail.unit.steps" : "detail.unit.cadence");
}

/** Einheit eines Kanals für Achse und Tooltip. */
export function channelUnit(c: Channel, running: boolean): string {
  if (c === "power") return "W";
  if (c === "cadence") return cadenceUnit(running);
  return c === "ele" ? elevationUnit() : c === "hr" ? "bpm" : running ? paceUnit() : speedUnit();
}

export function available(pts: TrackPoint[], c: Channel): boolean {
  const v = (p: TrackPoint) =>
    c === "ele" ? p.ele : c === "hr" ? p.hr : c === "power" ? p.power : c === "cadence" ? p.cadence : p.kmh;
  return pts.some((p) => v(p) != null);
}

/** Halbe Fensterbreite der Leistungsglättung im Diagramm (Sekunden); Leistung schwankt von Sekunde zu Sekunde stark. */
export const POWER_SMOOTH_HALF_S = 5;

/** Gleitendes Mittel über ±`POWER_SMOOTH_HALF_S` Sekunden, nur für die Darstellung. */
export function smoothByTime(pts: TrackPoint[], v: (number | null)[]): (number | null)[] {
  return v.map((x, i) => {
    const t0 = pts[i]?.timeS;
    if (x == null || t0 == null) return x;
    let sum = 0;
    let n = 0;
    for (let k = i; k >= 0 && (pts[k]!.timeS ?? -Infinity) >= t0 - POWER_SMOOTH_HALF_S; k--) {
      const y = v[k];
      if (y != null) {
        sum += y;
        n++;
      }
    }
    for (let k = i + 1; k < v.length && (pts[k]!.timeS ?? Infinity) <= t0 + POWER_SMOOTH_HALF_S; k++) {
      const y = v[k];
      if (y != null) {
        sum += y;
        n++;
      }
    }
    return n > 0 ? sum / n : x;
  });
}

export interface ChartDatum {
  /** Index in der Punktliste, für Karte und Hover. */
  i: number;
  /** km bzw. Meilen oder Sekunden */
  x: number;
  a: number | null;
  b: number | null;
}

/** Längste Messlücke (Sensor-Aussetzer), die das Diagramm überbrückt; längere bleiben als Lücke sichtbar. */
export const GAP_FILL_S = 120;

/**
 * Werte eines Kanals je Punkt; fehlende Werte zwischen zwei Messwerten, die höchstens `GAP_FILL_S` auseinanderliegen,
 * werden über die Zeit linear ergänzt. Sonst reißt jeder einzelne Aussetzer (z. B. HF-Gurt) Fläche und Linie auf.
 * Nur für die Darstellung; Zonenzeiten und Kennzahlen rechnen mit den echten Werten.
 */
export function channelSeries(pts: TrackPoint[], c: Channel, running: boolean): (number | null)[] {
  const v = pts.map((p) => channelValue(p, c, running));
  let prev = -1;
  for (let i = 0; i < v.length; i++) {
    if (v[i] == null) continue;
    if (prev >= 0 && i - prev > 1) {
      const t0 = pts[prev]!.timeS;
      const t1 = pts[i]!.timeS;
      if (t0 != null && t1 != null && t1 > t0 && t1 - t0 <= GAP_FILL_S) {
        const a = v[prev]!;
        const b = v[i]!;
        for (let k = prev + 1; k < i; k++) {
          const t = pts[k]!.timeS;
          const f = t == null ? (k - prev) / (i - prev) : Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
          v[k] = a + (b - a) * f;
        }
      }
    }
    prev = i;
  }
  return v;
}

/** Datenreihe für das Diagramm; Punkte ohne x-Wert entfallen, kurze Messlücken sind überbrückt. */
export function chartData(pts: TrackPoint[], xAxis: XAxisKind, c1: Channel, c2: Channel | null, running: boolean): ChartDatum[] {
  const series = (c: Channel) => (c === "power" ? smoothByTime(pts, channelSeries(pts, c, running)) : channelSeries(pts, c, running));
  const va = series(c1);
  const vb = c2 ? series(c2) : null;
  const out: ChartDatum[] = [];
  pts.forEach((p, i) => {
    const x = xAxis === "distance" ? (p.distM != null ? toDistance(p.distM) : null) : p.timeS;
    if (x == null) return;
    out.push({ i, x, a: va[i] ?? null, b: vb ? (vb[i] ?? null) : null });
  });
  return out;
}

/** Nächster Datenpunkt zu einem x-Wert (Daten nach x sortiert). */
export function nearest(data: ChartDatum[], x: number): ChartDatum | undefined {
  let lo = 0;
  let hi = data.length - 1;
  if (hi < 0) return undefined;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (data[mid]!.x < x) lo = mid + 1;
    else hi = mid;
  }
  const a = data[lo];
  const b = data[lo - 1];
  if (a && b && Math.abs(b.x - x) < Math.abs(a.x - x)) return b;
  return a;
}

/** Ausschnitt nach Zoom; ohne Zoom alle Daten. */
export function zoomed(data: ChartDatum[], range: [number, number] | null): ChartDatum[] {
  if (!range) return data;
  const [from, to] = range;
  return data.filter((d) => d.x >= from && d.x <= to);
}

/** Zeit des ersten Messpunkts mit Zeit (ms), Bezug für `TrackPoint.timeS`. */
export function trackStartMs(sections: TrackSection[]): number | null {
  for (const s of sections) for (const t of s.t_ms) if (t != null) return t;
  return null;
}

/** Punkte zwischen zwei Zeitpunkten (ISO), etwa ein Segmentversuch; `null`, wenn nichts darin liegt. */
export function pointRange(pts: TrackPoint[], t0Ms: number | null, startIso: string | null, endIso: string | null): [number, number] | null {
  if (t0Ms == null || !startIso || !endIso) return null;
  const a = (Date.parse(startIso) - t0Ms) / 1000;
  const b = (Date.parse(endIso) - t0Ms) / 1000;
  let first = -1;
  let last = -1;
  pts.forEach((p, i) => {
    if (p.timeS == null || p.timeS < a || p.timeS > b) return;
    if (first < 0) first = i;
    last = i;
  });
  return first >= 0 && last > first ? [first, last] : null;
}
