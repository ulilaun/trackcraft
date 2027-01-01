// Eigene Segmente im Höhenprofil-Fenster (#128, RFC-0020 „Segmente“): wo die Strecke ihnen folgt und welcher Anstieg nach einem heißt.
import type { MapSegment } from "../../api/client";
import { decodeLine, unproject } from "../map/mapModel";
import type { Climb, ProfilePoint } from "./elevationProfileModel";

/** Durchfahrt eines Segments. */
export interface SegmentHit {
  id: string;
  name: string;
  /** Indizes in den Profilpunkten. */
  from: number;
  to: number;
}

/** So weit darf die Strecke neben der Linie des Segments liegen. */
const REACH_M = 40;
/** So viel darf die gefahrene Länge abweichen, etwa durch einen Abstecher: Anteil am Segment und fester Spielraum. */
const LENGTH_SHARE = 0.1;
const LENGTH_M = 60;
const M_PER_DEG = 111_195;

/** Alle Durchfahrten in Richtung des Segments, nach Lage auf der Strecke. */
export function segmentHits(pts: readonly ProfilePoint[], segments: readonly MapSegment[]): SegmentHit[] {
  const idx = pts.flatMap((p, i) => (p.lat != null && p.lon != null ? [i] : []));
  if (idx.length < 2) return [];
  const lat0 = pts[idx[0]!]!.lat!;
  const lon0 = pts[idx[0]!]!.lon!;
  const cos = Math.cos((lat0 * Math.PI) / 180);
  const flat = (lat: number, lon: number): [number, number] => [(((lon - lon0 + 540) % 360) - 180) * M_PER_DEG * cos, (lat - lat0) * M_PER_DEG];
  const track = idx.map((i) => flat(pts[i]!.lat!, pts[i]!.lon!));
  const dist = idx.map((i) => pts[i]!.d);
  /** Abstand zum Streckenstück ab `k` und die Stelle darauf in Metern. */
  const near = ([x, y]: [number, number], k: number) => {
    const [ax, ay] = track[k]!;
    const [bx, by] = track[k + 1]!;
    const len2 = (bx - ax) ** 2 + (by - ay) ** 2;
    const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / len2)) : 0;
    return { off: Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y), d: dist[k]! + t * (dist[k + 1]! - dist[k]!), k };
  };
  type Near = ReturnType<typeof near>;

  const out: SegmentHit[] = [];
  for (const s of segments) {
    const line = s.lines.flatMap((l) => {
      const w = decodeLine(l);
      return Array.from({ length: w.length / 2 }, (_, i) => flat(...unproject(w[2 * i]!, w[2 * i + 1]!)));
    });
    if (line.length < 2) continue;
    const along = [0];
    for (let i = 1; i < line.length; i++) along.push(along[i - 1]! + Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]));

    /** Stellen ab Abschnitt `k` bis `hi` Meter, an denen die Strecke `p` jeweils am nächsten kommt. */
    const spots = (p: [number, number], k: number, hi: number, lo = 0): Near[] => {
      const found: Near[] = [];
      let before = Infinity;
      let here = near(p, k);
      for (; k < track.length - 1 && dist[k]! <= hi; k++) {
        const next = k + 1 < track.length - 1 ? near(p, k + 1) : null;
        if (here.off <= REACH_M && here.off < before && here.off <= (next?.off ?? Infinity) && here.d >= lo && here.d <= hi) found.push(here);
        before = here.off;
        if (!next) break;
        here = next;
      }
      return found;
    };

    const slack = along[along.length - 1]! * LENGTH_SHARE + LENGTH_M;
    /**
     * Folgt der Linie ab `start`. In Kehren liegen mehrere Straßenstücke im Umkreis, deshalb bleiben alle Stellen im Rennen;
     * es gewinnt der Weg mit der kleinsten Abweichung in Lage und Länge.
     */
    const follow = (start: Near): { end: Near; cost: number } | null => {
      let ways = [{ end: start, cost: start.off }];
      for (let v = 1; v < line.length; v++) {
        const leg = along[v]! - along[v - 1]!;
        const next: typeof ways = [];
        const from = Math.min(...ways.map((w) => w.end.k));
        for (const n of spots(line[v]!, from, start.d + along[v]! + slack, start.d + along[v]! - slack)) {
          let cost = Infinity;
          for (const w of ways) if (n.d >= w.end.d) cost = Math.min(cost, w.cost + n.off + Math.abs(n.d - w.end.d - leg));
          if (cost < Infinity) next.push({ end: n, cost });
        }
        if (next.length === 0) return null;
        ways = next;
      }
      return ways.reduce((x, y) => (y.cost < x.cost ? y : x));
    };

    for (let k = 0; k < track.length - 1; k++) {
      if (near(line[0]!, k).off > REACH_M) continue;
      // eine Vorbeifahrt am Startpunkt, auch mit Wende dort: der beste Beginn gilt
      const first = k;
      while (k < track.length - 2 && near(line[0]!, k + 1).off <= REACH_M) k++;
      let best: { start: Near; end: Near; cost: number } | null = null;
      for (const start of spots(line[0]!, first, dist[k + 1]!)) {
        const way = follow(start);
        if (way && (!best || way.cost < best.cost)) best = { start, ...way };
      }
      if (!best) continue;
      const { start, end } = best;
      const nearer = (n: Near) => idx[n.d - dist[n.k]! <= dist[n.k + 1]! - n.d ? n.k : n.k + 1]!;
      const [from, to] = [nearer(start), nearer(end)];
      if (to > from) out.push({ id: s.id, name: s.name, from, to });
      k = Math.max(k, end.k - 1);
    }
  }
  return out.sort((a, b) => a.from - b.from || b.to - a.to);
}

/** Segment und Anstieg gelten als derselbe Berg, wenn beide so weit ineinander liegen. */
const SAME_SHARE = 0.7;

/** Name des Segments, das am besten zum Anstieg passt. */
export function segmentFor(pts: readonly ProfilePoint[], hits: readonly SegmentHit[], climb: Pick<Climb, "from" | "to">): string | null {
  const [a, b] = [pts[climb.from]!.d, pts[climb.to]!.d];
  let best: { share: number; name: string } | null = null;
  for (const h of hits) {
    const [c, d] = [pts[h.from]!.d, pts[h.to]!.d];
    const share = Math.max(0, Math.min(b, d) - Math.max(a, c)) / Math.max(b - a, d - c);
    if (share >= SAME_SHARE && (!best || share > best.share)) best = { share, name: h.name };
  }
  return best?.name ?? null;
}

/** Verteilt Durchfahrten auf Zeilen, in denen sich nichts überdeckt; `gapM` hält auch kurze Balken auseinander. */
export function lanes(pts: readonly ProfilePoint[], hits: readonly SegmentHit[], gapM: number): SegmentHit[][] {
  const out: SegmentHit[][] = [];
  for (const h of hits) {
    const lane = out.find((l) => Math.max(pts[l[l.length - 1]!.to]!.d, pts[l[l.length - 1]!.from]!.d + gapM) + gapM / 4 <= pts[h.from]!.d);
    if (lane) lane.push(h);
    else out.push([h]);
  }
  return out;
}

const SHOWN_KEY = "trackcraft.elevationProfile.segments";

/** „Segmente“ im Fenster, je Browser gemerkt; Vorgabe aus. */
export function loadSegmentsShown(): boolean {
  try {
    return localStorage.getItem(SHOWN_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveSegmentsShown(on: boolean): void {
  try {
    localStorage.setItem(SHOWN_KEY, on ? "1" : "0");
  } catch {
    // ohne Speicher gilt die Wahl nur, solange das Fenster offen ist
  }
}
