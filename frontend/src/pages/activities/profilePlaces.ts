// Namen in der 3D-Ansicht (#128, RFC-0020 „Orte und Pässe“): wo die Strecke an Orten, Pässen und Gipfeln vorbeikommt.
import type { PlaceAlong } from "../../api/client";
import type { ProfilePoint } from "./elevationProfileModel";

type PlaceClass = PlaceAlong["class"];

/** Vorbeifahrt an einem benannten Punkt. */
export interface PlaceHit {
  name: string;
  /** Nächster Profilpunkt. */
  index: number;
  /** Abstand zur Strecke in Metern. */
  offM: number;
  /** Pass oder Gipfel, sonst Ort oder Aussichtspunkt. */
  top: boolean;
  /** Rang bei Platzmangel, kleiner geht vor. */
  rank: number;
}

/** So nah führt die Strecke vorbei, damit ein Name unterwegs zählt; Ortsteile und Höfe zählen dort nie. */
const ALONG_M: Record<PlaceClass, number> = { saddle: 150, peak: 100, volcano: 100, viewpoint: 60, city: 500, town: 500, village: 500, hamlet: 300, locality: 0 };
const RANK: Record<PlaceClass, number> = { saddle: 0, peak: 1, volcano: 1, city: 2, town: 3, village: 4, hamlet: 5, viewpoint: 6, locality: 7 };
/** Erst wenn die Strecke sich so viele Umkreise entfernt hat, zählt eine Rückkehr als neue Vorbeifahrt. */
const LEAVE = 3;
/** Liegt ein „Pass“ so viel tiefer als die Strecke davor und danach, führt sie unter ihm durch oder quert ein Tal. */
const LOW_M = 15;
const LOW_REACH_M = 1000;
/** So weit darf ein Gipfel über der Straße liegen, sonst fährt sie nur an seinem Hang vorbei. */
const PEAK_ABOVE_M = 60;
/** Gleicher Name in dieser Nähe ist derselbe Punkt. */
const SAME_M = 500;
const M_PER_DEG = 111_195;

function distanceM(p: ProfilePoint, q: { lat: number; lon: number }): number | null {
  if (p.lat == null || p.lon == null) return null;
  const dy = (p.lat - q.lat) * M_PER_DEG;
  const dx = (((p.lon - q.lon + 540) % 360) - 180) * M_PER_DEG * Math.cos((q.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
}

/** Vorbeifahrten nach Lage auf der Strecke. */
export function placeHits(pts: readonly ProfilePoint[], ele: readonly number[], places: readonly PlaceAlong[]): PlaceHit[] {
  const out: PlaceHit[] = [];
  for (const p of places) {
    const r = ALONG_M[p.class];
    if (r === 0) continue;
    const top = RANK[p.class] < 2;
    const reached = (i: number) => {
      if (p.class === "saddle") return isPass(pts, ele, i);
      return !top || (p.ele == null ? isHigh(pts, ele, i) : p.ele - ele[i]! <= PEAK_ABOVE_M);
    };
    let best: { d: number; i: number } | null = null;
    const done = () => {
      if (best && reached(best.i)) out.push({ name: p.name, index: best.i, offM: best.d, top, rank: RANK[p.class] });
      best = null;
    };
    for (let i = 0; i < pts.length; i++) {
      const d = distanceM(pts[i]!, p);
      if (d == null) continue;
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

/** Höchster (`sign` 1) oder tiefster (-1) Unterschied zur Stelle `i` binnen `reachM` in einer Richtung, nie negativ. */
function beyond(pts: readonly ProfilePoint[], ele: readonly number[], i: number, dir: 1 | -1, reachM: number, sign: 1 | -1): number {
  let most = 0;
  for (let k = i + dir; k >= 0 && k < pts.length && Math.abs(pts[k]!.d - pts[i]!.d) <= reachM; k += dir) most = Math.max(most, sign * (ele[k]! - ele[i]!));
  return most;
}

/** Über einen Pass geht es wenigstens auf einer Seite hinab und nicht beidseits weiter hinauf. */
function isPass(pts: readonly ProfilePoint[], ele: readonly number[], i: number): boolean {
  const low = beyond(pts, ele, i, 1, LOW_REACH_M, 1) > LOW_M && beyond(pts, ele, i, -1, LOW_REACH_M, 1) > LOW_M;
  return !low && Math.max(beyond(pts, ele, i, 1, LOW_REACH_M, -1), beyond(pts, ele, i, -1, LOW_REACH_M, -1)) > LOW_M;
}

/** Oben: im Umkreis von 1 km nicht nennenswert überragt, und binnen 3 km ging es mindestens 50 m hinauf oder hinab. */
function isHigh(pts: readonly ProfilePoint[], ele: readonly number[], i: number): boolean {
  const over = Math.max(beyond(pts, ele, i, 1, 1000, 1), beyond(pts, ele, i, -1, 1000, 1));
  return over <= LOW_M && Math.max(beyond(pts, ele, i, 1, 3000, -1), beyond(pts, ele, i, -1, 3000, -1)) >= 50;
}

/** Übliche Ausdehnung: So weit vom Punkt auf der Karte gehört eine Stelle noch dazu. Der Kartenpunkt einer Stadt liegt in ihrer Mitte. */
const SPREAD_M: Record<PlaceClass, number> = { saddle: 300, peak: 1000, volcano: 1000, viewpoint: 200, city: 2000, town: 1200, village: 700, hamlet: 350, locality: 250 };
/** Start und Ziel heißen ohne näheren Namen auch nach einem Ort in so vielen Ausdehnungen Entfernung, Fuß und Gipfel eines Anstiegs nicht. */
const FAR = 2.5;
/** Ein Aussichtspunkt tritt so weit hinter Pass, Gipfel und Ort zurück. */
const VIEWPOINT_BEHIND = 0.6;

/** Wie gut ein Name zu einer Stelle passt: Entfernung geteilt durch die Ausdehnung, kleiner ist besser; `null`: gar nicht. */
function fit(pts: readonly ProfilePoint[], ele: readonly number[], i: number, p: PlaceAlong, high: boolean, far: number): number | null {
  const d = distanceM(pts[i]!, p);
  if (d == null) return null;
  const v = d / SPREAD_M[p.class];
  if (RANK[p.class] < 2) {
    // Ein Pass oder Gipfel benennt nur eine Stelle oben; ohne bekannte Höhe muss der Gipfel nah sein
    if (!high || v > 1) return null;
    if (p.class === "saddle") return v;
    return (p.ele == null ? d <= 150 : Math.abs(p.ele - ele[i]!) <= PEAK_ABOVE_M) ? v : null;
  }
  if (p.class === "viewpoint") return v <= 1 ? v + VIEWPOINT_BEHIND : null;
  return v <= (p.class === "locality" ? 1 : far) ? v : null;
}

/** Name für Start, Ziel, Fuß oder Gipfel: was die Stelle am besten trifft; Ortsteil oder Hof nur, wenn kein richtiger Ort nah ist. */
export function pointName(pts: readonly ProfilePoint[], ele: readonly number[], i: number, places: readonly PlaceAlong[], far = 1, only?: "top"): string | null {
  const high = isHigh(pts, ele, i);
  const found = places.flatMap((p) => {
    if (only && RANK[p.class] >= 2) return [];
    const v = fit(pts, ele, i, p, high, far);
    return v == null ? [] : [{ name: p.name, v, minor: p.class === "locality" }];
  });
  const best = (minor: boolean) => found.filter((f) => f.minor === minor).sort((a, b) => a.v - b.v)[0];
  const [main, part] = [best(false), best(true)];
  return (main && (main.v <= 1.5 || !part) ? main : (part ?? main))?.name ?? null;
}

/** So weit vor oder hinter dem Ende eines Anstiegs darf der Pass liegen, über den die Strecke führt. */
const SUMMIT_REACH_M = 600;

/**
 * Name eines Anstiegs: der Pass oder Gipfel, über den die Strecke am Ende führt, sonst einer daneben, sonst ein eigenes
 * Segment (`segment`), sonst was sonst oben liegt.
 */
export function climbName(pts: readonly ProfilePoint[], ele: readonly number[], places: readonly PlaceAlong[], hits: readonly PlaceHit[], summit: number, segment: string | null): string | null {
  const away = (h: PlaceHit) => Math.abs(pts[h.index]!.d - pts[summit]!.d);
  const over = hits.filter((h) => h.top && away(h) <= SUMMIT_REACH_M).sort((a, b) => a.rank - b.rank || away(a) - away(b))[0];
  return over?.name ?? pointName(pts, ele, summit, places, 1, "top") ?? segment ?? pointName(pts, ele, summit, places);
}

/** Name am Fuß eines Anstiegs; der Ort darf ein Stück vor der Steigung liegen. */
export const footName = (pts: readonly ProfilePoint[], ele: readonly number[], places: readonly PlaceAlong[], foot: number) => pointName(pts, ele, foot, places, 1.5);

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().trim();

/** „Zwickgabel - Hornisgrinde“: erster und letzter Teil im Namen eines Segments. */
export function titleEnds(title: string): [string, string] | null {
  const parts = title.split(/\s+[-–—→>]+\s+/).map((p) => p.trim()).filter(Boolean);
  return parts.length >= 2 ? [parts[0]!, parts[parts.length - 1]!] : null;
}

/**
 * Name für Start oder Ziel. `own` ist der Teil aus dem Namen des Segments; er geht vor, außer die Karte kennt diesen Ort
 * und er liegt woanders, etwa wenn das Segment schon vor dem genannten Ort beginnt.
 */
export function endName(pts: readonly ProfilePoint[], ele: readonly number[], i: number, places: readonly PlaceAlong[], own: string | null): string | null {
  if (own) {
    const known = places.filter((p) => plain(p.name) === plain(own));
    const here = known.some((p) => (distanceM(pts[i]!, p) ?? Infinity) <= SPREAD_M[p.class] * FAR);
    if (!known.length || here) return own;
  }
  return pointName(pts, ele, i, places, FAR);
}

/** Weiler und Aussichtspunkte stehen höchstens so dicht: Anteil am gezeigten Stück. */
const SMALL_GAP = 1 / 14;

/**
 * Namen unterwegs zwischen zwei Punkten, die wichtigsten zuerst: Pässe, Gipfel und Orte; Weiler und Aussichtspunkte nur,
 * wo daneben nichts Wichtigeres steht. Was schon an Start, Ziel oder Gipfel steht (`taken`), fehlt.
 */
export function stations(pts: readonly ProfilePoint[], ele: readonly number[], hits: readonly PlaceHit[], from: number, to: number, taken: readonly (string | null | undefined)[]): PlaceHit[] {
  const gap = (pts[to]!.d - pts[from]!.d) * SMALL_GAP;
  const out: PlaceHit[] = [];
  const sorted = hits.filter((h) => h.index > from && h.index < to && !taken.includes(h.name));
  sorted.sort((a, b) => a.rank - b.rank || (a.top ? ele[b.index]! - ele[a.index]! : a.offM - b.offM));
  for (const h of sorted) {
    const d = pts[h.index]!.d;
    const near = (u: number) => Math.abs(pts[u]!.d - d) < gap;
    if (h.rank >= RANK.hamlet && (near(from) || near(to) || out.some((o) => near(o.index)))) continue;
    out.push(h);
  }
  return out;
}

const SHOWN_KEY = "trackcraft.elevationProfile.places";

/** „Orte und Pässe“ in der 3D-Ansicht, je Browser gemerkt; Vorgabe an. */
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
