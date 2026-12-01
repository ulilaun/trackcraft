/** Kartenvergleich eines nicht gewerteten Versuchs mit der Referenz (#90). */

export interface LatLon {
  lat: number;
  lon: number;
}

/** Zusammenhängendes Stück einer Linie, entweder innerhalb (`off: false`) oder außerhalb der Toleranz. */
export interface Run {
  off: boolean;
  points: LatLon[];
}

const R = 6_371_000;

/** Ebene Näherung um einen Bezugspunkt (Meter), genau genug für Abstände von einigen Dutzend Metern. */
function projector(origin: LatLon) {
  const k = Math.cos((origin.lat * Math.PI) / 180);
  return (p: LatLon): [number, number] => [(((p.lon - origin.lon) * Math.PI) / 180) * R * k, (((p.lat - origin.lat) * Math.PI) / 180) * R];
}

function segDist(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const u = len === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len));
  return Math.hypot(p[0] - a[0] - u * dx, p[1] - a[1] - u * dy);
}

/** Kleinster Abstand jedes Punkts von `pts` zur Linie `line` in Metern (Linie aus einem Punkt: Abstand zu ihm). */
export function distancesToLine(pts: LatLon[], line: LatLon[]): number[] {
  const first = line[0];
  if (!first) return pts.map(() => Infinity);
  const proj = projector(first);
  const l = line.map(proj);
  return pts.map((p) => {
    const q = proj(p);
    if (l.length === 1) return Math.hypot(q[0] - l[0]![0], q[1] - l[0]![1]);
    let best = Infinity;
    for (let i = 1; i < l.length; i++) best = Math.min(best, segDist(q, l[i - 1]!, l[i]!));
    return best;
  });
}

/**
 * Teilt `pts` in Stücke innerhalb und außerhalb von `toleranceM` um `line`. Benachbarte Stücke teilen ihren
 * Grenzpunkt, damit die Linie auf der Karte nicht abreißt.
 */
export function splitByTolerance(pts: LatLon[], line: LatLon[], toleranceM: number): Run[] {
  const d = distancesToLine(pts, line);
  const runs: Run[] = [];
  pts.forEach((p, i) => {
    const off = d[i]! > toleranceM;
    const cur = runs[runs.length - 1];
    if (cur && cur.off === off) {
      cur.points.push(p);
      return;
    }
    const prev = cur?.points[cur.points.length - 1];
    runs.push({ off, points: prev ? [prev, p] : [p] });
  });
  return runs;
}

/** Größte Abweichung des Versuchs von der Referenz in Metern (null ohne Punkte). */
export function maxDeviation(pts: LatLon[], line: LatLon[]): number | null {
  if (pts.length === 0 || line.length === 0) return null;
  return Math.max(...distancesToLine(pts, line));
}

/** Nur Punkte mit Position. */
export function positioned(pts: { lat: number | null; lon: number | null }[]): LatLon[] {
  return pts.flatMap((p) => (p.lat != null && p.lon != null ? [{ lat: p.lat, lon: p.lon }] : []));
}
