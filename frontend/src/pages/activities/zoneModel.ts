// HF-Zonen in Diagrammen (#122): Bänder hinter der HF-Kurve und Zeit je Zone für einen Ausschnitt; reine Logik ohne React.
import type { HrZoneSet, PowerZoneSet } from "../../api/client";
import type { TrackPoint } from "./trackModel";

export const ZONE_COUNT = 5;
/** Wie im Server (load::model::MAX_GAP_MS): längere Lücken zählen nicht. */
const MAX_GAP_S = 60;

export interface ZoneBand {
  /** 1–5 */
  zone: number;
  from: number;
  /** `null`: nach oben offen */
  to: number | null;
}

/** Bänder aus dem Zonensatz; die letzte Zone ist nach oben offen. */
export function zoneBands(set: HrZoneSet): ZoneBand[] {
  return set.zones_bpm.slice(0, ZONE_COUNT).map(([from, to], i) => ({ zone: i + 1, from, to }));
}

/** Zone (0-basiert) einer HF; alles unter Zone 2 zählt zu Zone 1, wie im Server. */
export function zoneIndex(hr: number, set: HrZoneSet): number {
  for (let i = Math.min(set.zones_bpm.length, ZONE_COUNT) - 1; i > 0; i--) {
    if (hr >= set.zones_bpm[i]![0]) return i;
  }
  return 0;
}

/**
 * Sekunden je Zone zwischen den Punktindizes `from` und `to` (einschließlich), gerechnet wie im Server:
 * jede Strecke zwischen zwei Punkten zählt mit der HF des ersten Punkts, Lücken über 60 s entfallen.
 * `null`, wenn kein Abschnitt HF und Zeit hat.
 */
export function zoneSeconds(pts: TrackPoint[], set: HrZoneSet, from = 0, to = pts.length - 1): number[] | null {
  const out = new Array<number>(ZONE_COUNT).fill(0);
  let counted = false;
  for (let i = Math.max(0, from); i < Math.min(to, pts.length - 1); i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    if (a.timeS == null || b.timeS == null || a.hr == null) continue;
    const dt = b.timeS - a.timeS;
    if (dt <= 0 || dt > MAX_GAP_S) continue;
    out[zoneIndex(a.hr, set)]! += dt;
    counted = true;
  }
  return counted ? out : null;
}

/** Abschnitt gleicher Zone; `to` ist der erste Punkt des nächsten Abschnitts, damit die Linie ohne Lücke weiterläuft. */
export interface ZoneRun {
  /** 1–5, `null` ohne HF */
  zone: number | null;
  from: number;
  to: number;
}

/** Track in Abschnitte gleicher Zone zerlegen (Kartenlinie in Zonenfarben, #122). */
export function zoneRuns(pts: TrackPoint[], set: HrZoneSet, from = 0, to = pts.length - 1): ZoneRun[] {
  const out: ZoneRun[] = [];
  for (let i = Math.max(0, from); i <= Math.min(to, pts.length - 1); i++) {
    const hr = pts[i]!.hr;
    const zone = hr == null ? null : zoneIndex(hr, set) + 1;
    const last = out[out.length - 1];
    if (last && last.zone === zone) last.to = i;
    else {
      if (last) last.to = i;
      out.push({ zone, from: i, to: i });
    }
  }
  return out.filter((r) => r.to > r.from);
}

/** Leistungszonen nach Coggan (#141) */
export const POWER_ZONE_COUNT = 7;

export function powerZoneBands(set: PowerZoneSet): ZoneBand[] {
  return set.zones_w.slice(0, POWER_ZONE_COUNT).map(([from, to], i) => ({ zone: i + 1, from, to }));
}

/** Zone (0-basiert) einer Leistung, wie im Server (`power::PowerZoneSet::zone_of`). */
export function powerZoneIndex(w: number, set: PowerZoneSet): number {
  for (let i = Math.min(set.zones_w.length, POWER_ZONE_COUNT) - 1; i > 0; i--) {
    if (w >= set.zones_w[i]![0]) return i;
  }
  return 0;
}

/**
 * Sekunden je Leistungszone zwischen `from` und `to`, wie im Server: jeder Wert gilt bis zum nächsten Punkt,
 * Lücken über 60 s entfallen. `null`, wenn der Ausschnitt keine Leistung hat.
 */
export function powerZoneSeconds(pts: TrackPoint[], set: PowerZoneSet, from = 0, to = pts.length - 1): number[] | null {
  const out = new Array<number>(POWER_ZONE_COUNT).fill(0);
  let counted = false;
  for (let i = Math.max(0, from); i < Math.min(to, pts.length - 1); i++) {
    const a = pts[i]!;
    const b = pts[i + 1]!;
    if (a.timeS == null || b.timeS == null || a.power == null) continue;
    const dt = b.timeS - a.timeS;
    if (dt <= 0 || dt > MAX_GAP_S) continue;
    out[powerZoneIndex(a.power, set)]! += dt;
    counted = true;
  }
  return counted ? out : null;
}

const STORAGE_KEY = "trackcraft.chart.zones";
const listeners = new Set<() => void>();

/** Zonen in Diagramm und Karte an/aus, je Browser gemerkt; Vorgabe an. */
export function loadZonesShown(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function saveZonesShown(on: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, on ? "1" : "0");
  } catch {
    // ohne Speicher gilt die Wahl nur bis zum Neuladen
  }
  listeners.forEach((l) => l());
}

/** Für useSyncExternalStore: Diagramm und Karte teilen den Schalter. */
export function subscribeZonesShown(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}
