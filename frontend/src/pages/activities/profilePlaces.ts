// Namen im Höhenprofil-Fenster (#128, RFC-0020 „Orte und Pässe“): wo die Strecke an Orten, Pässen und Gipfeln vorbeikommt.
import type { PlaceAlong } from "../../api/client";
import type { ProfilePoint } from "./elevationProfileModel";

/** Vorbeifahrt an einem benannten Punkt. */
export interface PlaceHit {
  name: string;
  /** Nächster Profilpunkt. */
  index: number;
  /** Pass oder Gipfel, sonst Ort. */
  top: boolean;
  /** Rang bei Platzmangel, kleiner geht vor. */
  rank: number;
}

const RADIUS_M: Record<PlaceAlong["class"], number> = { saddle: 150, peak: 100, volcano: 100, city: 500, town: 500, village: 500, hamlet: 500 };
const RANK: Record<PlaceAlong["class"], number> = { saddle: 0, peak: 1, volcano: 1, city: 2, town: 3, village: 4, hamlet: 5 };
/** Erst wenn die Strecke sich so viele Umkreise entfernt hat, zählt eine Rückkehr als neue Vorbeifahrt. */
const LEAVE = 3;
/** Liegt ein „Pass“ so viel tiefer als die Strecke davor und danach, führt sie unter ihm durch oder quert ein Tal. */
const LOW_M = 15;
const LOW_REACH_M = 1000;
/** Gleicher Name in dieser Nähe ist derselbe Punkt. */
const SAME_M = 500;
const M_PER_DEG = 111_195;

/** Vorbeifahrten nach Lage auf der Strecke. */
export function placeHits(pts: readonly ProfilePoint[], ele: readonly number[], places: readonly PlaceAlong[]): PlaceHit[] {
  const out: PlaceHit[] = [];
  for (const p of places) {
    const r = RADIUS_M[p.class];
    const cos = Math.cos((p.lat * Math.PI) / 180);
    let best: { d: number; i: number } | null = null;
    const done = () => {
      if (best && !(p.class === "saddle" && atLowPoint(pts, ele, best.i))) out.push({ name: p.name, index: best.i, top: RANK[p.class] < 2, rank: RANK[p.class] });
      best = null;
    };
    for (let i = 0; i < pts.length; i++) {
      const { lat, lon } = pts[i]!;
      if (lat == null || lon == null) continue;
      const dy = (lat - p.lat) * M_PER_DEG;
      const dx = (((lon - p.lon + 540) % 360) - 180) * M_PER_DEG * cos;
      const d = Math.hypot(dx, dy);
      if (d <= r) {
        if (!best || d < best.d) best = { d, i };
      } else if (best && d > r * LEAVE) done();
    }
    done();
  }
  out.sort((a, b) => a.rank - b.rank || a.index - b.index);
  // Manche Gipfel stehen zweimal in den Daten, etwa als Gipfel und als Vulkan
  return out
    .filter((h, k) => !out.slice(0, k).some((o) => o.name === h.name && Math.abs(pts[o.index]!.d - pts[h.index]!.d) < SAME_M))
    .sort((a, b) => a.index - b.index);
}

function atLowPoint(pts: readonly ProfilePoint[], ele: readonly number[], i: number): boolean {
  const highest = (dir: 1 | -1) => {
    let hi = ele[i]!;
    for (let k = i + dir; k >= 0 && k < pts.length && Math.abs(pts[k]!.d - pts[i]!.d) <= LOW_REACH_M; k += dir) hi = Math.max(hi, ele[k]!);
    return hi - ele[i]!;
  };
  return highest(1) > LOW_M && highest(-1) > LOW_M;
}

/** Name an einer Stelle: ein Pass vor einem Gipfel, beide vor dem nächsten Ort. */
export function nameNear(pts: readonly ProfilePoint[], hits: readonly PlaceHit[], index: number, reachM: number): string | null {
  const away = (h: PlaceHit) => Math.abs(pts[h.index]!.d - pts[index]!.d);
  const near = hits.filter((h) => away(h) <= reachM).sort((a, b) => (a.top || b.top ? a.rank - b.rank : 0) || away(a) - away(b));
  return near[0]?.name ?? null;
}

/** Name eines Anstiegs: Pass oder Gipfel, sonst ein eigenes Segment (`segment`), sonst der nächste Ort. */
export function climbName(pts: readonly ProfilePoint[], hits: readonly PlaceHit[], summit: number, segment: string | null): string | null {
  const top = nameNear(pts, hits.filter((h) => h.top), summit, CLIMB_REACH_M);
  return top ?? segment ?? nameNear(pts, hits, summit, CLIMB_REACH_M);
}

/** Name für Fuß und Gipfel eines Anstiegs. */
export const CLIMB_REACH_M = 600;
/** Name für Start und Ziel: ein Ort, sonst ein Pass oder Gipfel genau dort. */
const END_REACH_M = 1500;
const END_TOP_REACH_M = 300;

export function endName(pts: readonly ProfilePoint[], hits: readonly PlaceHit[], index: number): string | null {
  return nameNear(
    pts,
    hits.filter((h) => !h.top),
    index,
    END_REACH_M,
  ) ?? nameNear(pts, hits, index, END_TOP_REACH_M);
}

const SHOWN_KEY = "trackcraft.elevationProfile.places";

/** „Orte und Pässe“ im Fenster, je Browser gemerkt; Vorgabe an. */
export function loadPlacesShown(): boolean {
  try {
    return localStorage.getItem(SHOWN_KEY) !== "0";
  } catch {
    return true;
  }
}

export function savePlacesShown(on: boolean): void {
  try {
    localStorage.setItem(SHOWN_KEY, on ? "1" : "0");
  } catch {
    // ohne Speicher gilt die Wahl nur, solange das Fenster offen ist
  }
}
