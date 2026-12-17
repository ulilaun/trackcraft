// Seite Gesundheit (#9): Werte, Zeiträume, Trend und Kurvendaten. Gewichte kommen in Gramm und werden über format.ts in
// kg bzw. lb angezeigt (#110).
import type { BodyMeasurement } from "../../api/client";
import { t, type TextKey } from "../../i18n";
import { G_PER_LB, num, weightUnit } from "../../utils/format";
import { toLocalInput } from "../activities/editModel";

export type MetricKey = "weight" | "fat" | "muscle" | "water" | "bone" | "bmi";

export interface Metric {
  key: MetricKey;
  label: TextKey;
  /** Wert in Anzeigeeinheit oder `null`. */
  value: (m: BodyMeasurement) => number | null;
  unit: () => string;
  /** Weniger ist besser (Farbe der Änderung). */
  lowerIsBetter: boolean;
  color: string;
}

const mass = (g: number | null) => (g == null ? null : weightUnit() === "lb" ? g / G_PER_LB : g / 1000);

export const METRICS: Metric[] = [
  { key: "weight", label: "body.weight", value: (m) => mass(m.weight_g), unit: weightUnit, lowerIsBetter: true, color: "#0284c7" },
  { key: "fat", label: "body.fat", value: (m) => m.body_fat_pct, unit: () => "%", lowerIsBetter: true, color: "#e11d48" },
  { key: "muscle", label: "body.muscle", value: (m) => mass(m.muscle_mass_g), unit: weightUnit, lowerIsBetter: false, color: "#16a34a" },
  { key: "water", label: "body.water", value: (m) => m.body_water_pct, unit: () => "%", lowerIsBetter: false, color: "#0ea5e9" },
  { key: "bone", label: "body.bone", value: (m) => mass(m.bone_mass_g), unit: weightUnit, lowerIsBetter: false, color: "#a16207" },
  { key: "bmi", label: "body.bmi", value: (m) => m.bmi, unit: () => "", lowerIsBetter: true, color: "#7c3aed" },
];

export const metricOf = (k: MetricKey): Metric => METRICS.find((m) => m.key === k)!;

export type PeriodKey = "30d" | "90d" | "1y" | "5y" | "all";
export const PERIODS: { key: PeriodKey; label: TextKey; days: number | null }[] = [
  { key: "30d", label: "body.period.30d", days: 30 },
  { key: "90d", label: "body.period.90d", days: 90 },
  { key: "1y", label: "body.period.1y", days: 365 },
  { key: "5y", label: "body.period.5y", days: 1826 },
  { key: "all", label: "body.period.all", days: null },
];

/** Erste Seite der Liste und Nachladen mit „Mehr …“ (Uli 12.12.2026). */
export const LIST_FIRST = 10;
export const LIST_MORE = 20;
/** Trend: gleitendes Mittel über so viele Tage. */
export const TREND_DAYS = 7;
const DAY_MS = 86_400_000;

/** Beginn des Zeitraums in Millisekunden; `null` = alles. */
export function periodStart(p: PeriodKey, now: number): number | null {
  const days = PERIODS.find((x) => x.key === p)?.days ?? null;
  return days == null ? null : now - days * DAY_MS;
}

export function inPeriod(list: BodyMeasurement[], p: PeriodKey, now: number): BodyMeasurement[] {
  const from = periodStart(p, now);
  return from == null ? list : list.filter((m) => Date.parse(m.measured_at) >= from);
}

/**
 * Messungen für die Kurve: der Zeitraum plus die Woche davor (für den Trend) und mindestens die letzte Messung vor
 * dem Zeitraum, damit die Linie vom linken Rand kommt statt mitten im Bild zu beginnen (Uli 12.12.2026). Was vor dem
 * Zeitraum liegt, schneidet das Diagramm ab.
 */
export function chartSource(list: BodyMeasurement[], p: PeriodKey, now: number): BodyMeasurement[] {
  const from = periodStart(p, now);
  if (from == null) return list;
  const first = list.findIndex((m) => Date.parse(m.measured_at) >= from);
  const start = first < 0 ? list.length : first;
  let lead = start;
  while (lead > 0 && (lead === start || Date.parse(list[lead - 1]!.measured_at) >= from - TREND_DAYS * DAY_MS)) lead--;
  return list.slice(lead);
}

/** Wertebereich einer Kurve nur aus den Punkten im Zeitraum, mit etwas Luft; `undefined` ohne Werte. */
export function yDomain(rows: ChartRow[], key: "a" | "b", from: number): [number, number] | undefined {
  const vals = rows.filter((r) => r.t >= from).flatMap((r) => [r[key], r[`${key}Trend`]].filter((v): v is number => v != null));
  if (!vals.length) return undefined;
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const pad = Math.max((hi - lo) * 0.08, 0.5);
  return [Math.floor((lo - pad) * 10) / 10, Math.ceil((hi + pad) * 10) / 10];
}

/** Zwei Kurven höchstens: Klick schaltet; eine dritte ersetzt die zweite, die letzte bleibt (Uli 12.12.2026). */
/**
 * Teilstriche der Zeitachse auf Monats- bzw. Jahresanfängen, sonst setzt Recharts sie auf beliebige Zeitpunkte und
 * dieselbe Monats- oder Jahresbeschriftung steht zweimal da. Mittags UTC am Ersten, das ist in jeder Zeitzone noch
 * der Erste. Bis 100 Tage (Tagesdatum) `undefined`: dann wählt Recharts selbst.
 */
export function timeTicks(from: number, to: number, spanDays: number): number[] | undefined {
  if (spanDays <= 100) return undefined;
  const years = spanDays > 400;
  const start = new Date(from);
  let y = start.getUTCFullYear();
  let m = years ? 0 : start.getUTCMonth();
  const ticks: number[] = [];
  for (;;) {
    const tick = Date.UTC(y, m, 1, 12);
    if (tick > to) break;
    if (tick >= from) ticks.push(tick);
    if (years) y += 1;
    else if (++m === 12) [y, m] = [y + 1, 0];
  }
  // Viele Jahre bzw. Monate: nur jeden zweiten (dritten …) beschriften, die Lücke bleibt gleichmäßig
  const step = Math.max(1, Math.ceil(ticks.length / 14));
  return ticks.filter((_, i) => i % step === 0);
}

export function toggleMetric(selected: MetricKey[], k: MetricKey): MetricKey[] {
  if (selected.includes(k)) return selected.length > 1 ? selected.filter((x) => x !== k) : selected;
  if (selected.length < 2) return [...selected, k];
  return [selected[0]!, k];
}

export interface Tile {
  metric: Metric;
  last: number | null;
  lastAt: string | null;
  /** Änderung im Zeitraum (letzter minus erster Wert im Zeitraum), `null` ohne zwei Werte. */
  change: number | null;
}

/** Kacheln: letzter Wert überhaupt, Änderung im Zeitraum. `list` ist nach Zeit aufsteigend. */
export function tiles(list: BodyMeasurement[], period: BodyMeasurement[]): Tile[] {
  return METRICS.map((metric) => {
    const lastM = [...list].reverse().find((m) => metric.value(m) != null);
    const firstInPeriod = period.find((m) => metric.value(m) != null);
    const last = lastM ? metric.value(lastM) : null;
    const change = lastM && firstInPeriod && firstInPeriod !== lastM && last != null ? last - metric.value(firstInPeriod)! : null;
    return { metric, last, lastAt: lastM?.measured_at ?? null, change };
  });
}

/** Gleitendes Mittel der letzten `TREND_DAYS` Tage je Messung. `points` aufsteigend. */
export function trend(points: { t: number; v: number }[]): number[] {
  const out: number[] = [];
  let start = 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    sum += points[i]!.v;
    while (points[i]!.t - points[start]!.t >= TREND_DAYS * DAY_MS) {
      sum -= points[start]!.v;
      start++;
    }
    out.push(sum / (i - start + 1));
  }
  return out;
}

export interface ChartRow {
  t: number;
  id: string;
  a?: number;
  aTrend?: number;
  b?: number;
  bTrend?: number;
}

/** Datenzeilen fürs Diagramm: je Messung die Werte der gewählten Kurven `a` (links) und `b` (rechts). */
export function chartRows(period: BodyMeasurement[], selected: MetricKey[]): ChartRow[] {
  const rows: ChartRow[] = period.map((m) => ({ t: Date.parse(m.measured_at), id: m.id }));
  selected.forEach((k, i) => {
    const metric = metricOf(k);
    const idx: number[] = [];
    const pts: { t: number; v: number }[] = [];
    period.forEach((m, j) => {
      const v = metric.value(m);
      if (v != null) {
        idx.push(j);
        pts.push({ t: rows[j]!.t, v });
      }
    });
    const tr = trend(pts);
    idx.forEach((j, n) => {
      const r = rows[j]!;
      if (i === 0) {
        r.a = pts[n]!.v;
        r.aTrend = tr[n];
      } else {
        r.b = pts[n]!.v;
        r.bTrend = tr[n];
      }
    });
  });
  return rows;
}

/** Wert mit einer Nachkommastelle, `–` ohne Wert. */
export function fmt(v: number | null | undefined): string {
  return v == null ? "–" : num(v, 1);
}

/** Änderung mit Vorzeichen (− statt -), z. B. „−2,7“. */
export function signedFmt(v: number): string {
  const s = num(Math.abs(v), 1);
  if (s === num(0, 1)) return `±${s}`;
  return `${v > 0 ? "+" : "−"}${s}`;
}

/** Lokale Eingabe `YYYY-MM-DDTHH:MM` in der Zeitzone als ISO-Zeitpunkt (UTC). */
export function fromLocalInput(local: string, timeZone?: string): string {
  const [d, time = "00:00"] = local.split("T");
  const [y, mo, da] = d!.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  const wall = Date.UTC(y!, mo! - 1, da!, h!, mi!);
  // Versatz der Zone zu diesem Zeitpunkt; zweimal, damit Sommerzeitwechsel stimmen
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const shown = Date.parse(`${toLocalInput(new Date(guess).toISOString(), timeZone)}Z`);
    guess = guess - (shown - wall);
  }
  return new Date(guess).toISOString();
}

/** Formular des Dialogs: Zahlen als Text in Anzeigeeinheit. */
export interface MeasurementForm {
  local: string;
  weight: string;
  fat: string;
  water: string;
  muscle: string;
  bone: string;
  note: string;
}

function parse(text: string): number | null {
  const v = text.trim().replace(",", ".");
  if (v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

const toGrams = (v: number) => Math.round(v * (weightUnit() === "lb" ? G_PER_LB : 1000));
const massText = (g: number | null) => (g == null ? "" : String(Math.round(mass(g)! * 10) / 10));

export function formOf(m: BodyMeasurement | undefined, timeZone: string | undefined, now: Date): MeasurementForm {
  return {
    local: toLocalInput(m?.measured_at ?? now.toISOString(), timeZone).slice(0, 16),
    weight: m ? massText(m.weight_g) : "",
    fat: m?.body_fat_pct == null ? "" : String(m.body_fat_pct),
    water: m?.body_water_pct == null ? "" : String(m.body_water_pct),
    muscle: massText(m?.muscle_mass_g ?? null),
    bone: massText(m?.bone_mass_g ?? null),
    note: m?.note ?? "",
  };
}

/** Fehlertext für das Formular oder `null`. */
export function formProblem(f: MeasurementForm): TextKey | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(f.local)) return "body.form.timeMissing";
  const w = parse(f.weight);
  if (w == null) return "body.form.weightMissing";
  if (Number.isNaN(w) || toGrams(w) < 1000 || toGrams(w) > 500_000) return "body.form.weightInvalid";
  for (const p of [f.fat, f.water].map(parse)) if (p != null && (Number.isNaN(p) || p < 0 || p > 100)) return "body.form.pctInvalid";
  for (const g of [f.muscle, f.bone].map(parse)) if (g != null && (Number.isNaN(g) || g < 0 || toGrams(g) > 500_000)) return "body.form.massInvalid";
  return null;
}

/** Körper für POST bzw. PATCH (bei PATCH alle Felder, `null` leert). */
export function bodyOf(f: MeasurementForm, timeZone?: string) {
  const g = (t: string) => {
    const v = parse(t);
    return v == null ? null : toGrams(v);
  };
  return {
    measured_at: fromLocalInput(f.local, timeZone),
    weight_g: g(f.weight)!,
    body_fat_pct: parse(f.fat),
    body_water_pct: parse(f.water),
    muscle_mass_g: g(f.muscle),
    bone_mass_g: g(f.bone),
    note: f.note.trim() || null,
  };
}

/** BMI aus Gewicht (Gramm) und Größe (cm), eine Nachkommastelle wie im Backend. */
export function bmiOf(weightG: number, heightCm: number): number {
  const m = heightCm / 100;
  return Math.round((weightG / 1000 / (m * m)) * 10) / 10;
}

export function weightGramsOf(f: MeasurementForm): number | null {
  const v = parse(f.weight);
  return v == null || Number.isNaN(v) ? null : toGrams(v);
}

/** Herkunft für Liste und CSV. */
export function sourceText(m: BodyMeasurement): string {
  if (m.source === "manual") return t("body.source.manual");
  if (m.garmin_source_type === "INDEX_SCALE") return t("body.source.index");
  if (m.garmin_source_type === "USER_SETTING") return t("body.source.connect");
  return t("body.source.garmin");
}
