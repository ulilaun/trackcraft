// Zwei Aktivitäten vergleichen (#107): Zeilen der Kennzahlentabelle, Zonen, gemeinsame Segmente und Zwischenzeiten;
// reine Logik ohne React. Der Unterschied steht immer aus Sicht von B gegenüber A, in Worten.
// Farbe nur, wo „besser“ klar ist (Uli 02.12.2026): Tempo immer, Zeit nur auf gleicher Strecke; Belastung, Distanz,
// Puls und Höhenmeter neutral.
import type { ActivityDetail, ActivityLoad, CompareSplit, Effort, SegmentKind } from "../../api/client";
import { t, type TextKey } from "../../i18n";
import { duration, km, num, speed } from "../../utils/format";

export type Tone = "better" | "worse" | "neutral";

export interface Row {
  key: string;
  label: string;
  a: string;
  b: string;
  diff: string;
  tone: Tone;
}

type Word = "longer" | "shorter" | "faster" | "slower" | "higher" | "lower" | "more" | "less";

function words(word: Word, value: string): string {
  return t(`compare.diff.${word}` as TextKey, { value });
}

const EQUAL = () => t("compare.diff.equal");
const NONE = "–";

/** Unterschied `b − a` in Worten; `null`-Werte ergeben „–“. `lowerIsBetter`: Farbe, sonst neutral. */
function diff(
  a: number | null | undefined,
  b: number | null | undefined,
  fmt: (abs: number) => string,
  up: Word,
  down: Word,
  epsilon: number,
  lowerIsBetter: boolean | null,
): { diff: string; tone: Tone } {
  if (a == null || b == null) return { diff: NONE, tone: "neutral" };
  const d = b - a;
  if (Math.abs(d) < epsilon) return { diff: EQUAL(), tone: "neutral" };
  const tone: Tone = lowerIsBetter == null ? "neutral" : d < 0 === lowerIsBetter ? "better" : "worse";
  return { diff: words(d > 0 ? up : down, fmt(Math.abs(d))), tone };
}

/** Sekunden je km aus km/h, null ohne Wert. */
function paceSeconds(kmh: number | null): number | null {
  return kmh != null && kmh > 0 ? Math.round(3600 / kmh) : null;
}

function loadOf(x: ActivityDetail): number | null {
  return x.training_load?.trimp ?? x.load;
}

/** Kennzahlen A | B | Unterschied. `sameRoute`: beide auf gemeinsamer Strecke, dann ist kürzere Dauer besser. */
export function metricRows(a: ActivityDetail, b: ActivityDetail, sameRoute: boolean): Row[] {
  // Tempo in der Einheit von A; Laufen als Pace
  const running = a.sport_class === "running";
  const rows: Row[] = [];
  const add = (key: string, label: TextKey, va: string, vb: string, d: { diff: string; tone: Tone }) =>
    rows.push({ key, label: t(label), a: va, b: vb, ...d });

  add(
    "time",
    "compare.row.time",
    duration(a.total_time_ms),
    duration(b.total_time_ms),
    diff(sec(a.total_time_ms), sec(b.total_time_ms), duration, "longer", "shorter", 1000, sameRoute ? true : null),
  );
  add(
    "distance",
    "compare.row.distance",
    unit(km(a.distance_m), "km"),
    unit(km(b.distance_m), "km"),
    diff(a.distance_m, b.distance_m, (m) => `${km(m)} km`, "longer", "shorter", 10, null),
  );
  const sa = speed(a.avg_speed_kmh, running);
  const sb = speed(b.avg_speed_kmh, running);
  add(
    "speed",
    running ? "compare.row.pace" : "compare.row.speed",
    unit(sa.value, sa.unit),
    unit(sb.value, sb.unit),
    running
      ? diff(paceSeconds(a.avg_speed_kmh), paceSeconds(b.avg_speed_kmh), (s) => `${duration(s * 1000)} /km`, "slower", "faster", 1, true)
      : diff(a.avg_speed_kmh, b.avg_speed_kmh, (v) => `${num(v, 1)} km/h`, "faster", "slower", 0.05, false),
  );
  add(
    "hr",
    "compare.row.hr",
    unit(a.avg_heart_rate_bpm == null ? NONE : String(a.avg_heart_rate_bpm), "bpm"),
    unit(b.avg_heart_rate_bpm == null ? NONE : String(b.avg_heart_rate_bpm), "bpm"),
    diff(a.avg_heart_rate_bpm, b.avg_heart_rate_bpm, (v) => `${num(v)} bpm`, "higher", "lower", 1, null),
  );
  add(
    "gain",
    "compare.row.gain",
    unit(a.elevation_gain_m == null ? NONE : num(a.elevation_gain_m), "m"),
    unit(b.elevation_gain_m == null ? NONE : num(b.elevation_gain_m), "m"),
    diff(a.elevation_gain_m, b.elevation_gain_m, (v) => `${num(v)} m`, "more", "less", 1, null),
  );
  const la = loadOf(a);
  const lb = loadOf(b);
  add(
    "load",
    "compare.row.load",
    la == null ? NONE : num(la),
    lb == null ? NONE : num(lb),
    diff(la, lb, (v) => num(v), "more", "less", 1, null),
  );
  return rows;
}

function unit(value: string, u: string): string {
  return value === NONE ? NONE : `${value} ${u}`;
}

/** Zeit je Pulszone, neutral; leer, wenn eine Seite keine Zonen hat. */
export function zoneRows(a: ActivityLoad | null | undefined, b: ActivityLoad | null | undefined): Row[] {
  const za = a?.zone_seconds;
  const zb = b?.zone_seconds;
  if (!za || !zb) return [];
  const n = Math.max(za.length, zb.length);
  return Array.from({ length: n }, (_, i) => {
    const sa = za[i] ?? 0;
    const sb = zb[i] ?? 0;
    return {
      key: `z${i + 1}`,
      label: `Z${i + 1} ${t(`zones.name.${i + 1}` as TextKey)}`,
      a: duration(sa * 1000),
      b: duration(sb * 1000),
      ...diff(sa, sb, (s) => duration(s * 1000), "more", "less", 1, null),
    };
  });
}

export interface CommonSegment {
  segmentId: string;
  name: string;
  kind: SegmentKind | null;
  aMs: number;
  bMs: number;
  /** Ein Track der beiden Versuche ist bearbeitet (#106). */
  edited: boolean;
  diff: string;
  tone: Tone;
}

/** Auf ganze Sekunden, wie die Zeiten angezeigt werden; sonst passt der Unterschied nicht zu den Zahlen daneben. */
function sec(ms: number | null | undefined): number | null {
  return ms == null ? null : Math.round(ms / 1000) * 1000;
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
        edited: ea.activity_edited || eb.activity_edited,
        ...diff(sec(ea.duration_ms), sec(eb.duration_ms), duration, "slower", "faster", 1000, true),
      };
    });
}

export interface SplitRow {
  label: string;
  a: string;
  b: string;
  diff: string;
  tone: Tone;
}

/** Zwischenzeiten je Kilometer mit Unterschied. */
export function splitRows(splits: CompareSplit[]): SplitRow[] {
  return splits.map((s) => ({
    label: `${km(s.from_m)}–${km(s.to_m)}`,
    a: duration(s.a_ms),
    b: duration(s.b_ms),
    ...diff(sec(s.a_ms), sec(s.b_ms), duration, "slower", "faster", 1000, true),
  }));
}

/** Vorsprung als Text: positiv heißt A vorn. */
export function leadText(deltaMs: number): string {
  const s = Math.round(deltaMs / 1000);
  if (s === 0) return t("compare.delta.level");
  return t(s > 0 ? "compare.delta.aAhead" : "compare.delta.bAhead", { value: duration(Math.abs(s) * 1000) });
}
