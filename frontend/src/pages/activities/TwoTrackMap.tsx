import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { addFullscreenControl } from "./mapFullscreen";
import type { TrackPoint } from "./trackModel";

export const COLOR_A = "#38bdf8";
export const COLOR_B = "#f59e0b";
const HIGHLIGHT = "#f43f5e";

interface Props {
  a: TrackPoint[];
  b: TrackPoint[];
  tileUrl: string;
  attribution: string;
  /** Punkte unter dem Diagramm-Cursor, Indizes in `a` bzw. `b`. */
  hover?: { a: number | null; b: number | null } | null;
  /** Hervorgehobener Abschnitt (gewähltes Segment) in beiden Linien, Indizes in `a` bzw. `b`. */
  highlight?: { a: [number, number] | null; b: [number, number] | null } | null;
}

function latLngs(pts: TrackPoint[]): L.LatLng[] {
  return pts.flatMap((p) => (p.lat != null && p.lon != null ? [L.latLng(p.lat, p.lon)] : []));
}

/**
 * Beide Tracks des Vergleichs (#107, #118) übereinander: A blau, B orange, Start und Ende als Punkte in der Linienfarbe.
 * Folgt dem Diagramm mit je einem Punkt für A und B und hebt ein gewähltes Segment in beiden Linien hervor.
 */
export function TwoTrackMap({ a, b, tileUrl, attribution, hover = null, highlight = null }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const cursors = useRef<{ a: L.CircleMarker; b: L.CircleMarker } | null>(null);
  const marked = useRef<{ a: L.Polyline; b: L.Polyline } | null>(null);
  const map = useRef<L.Map | null>(null);

  useEffect(() => {
    const la = latLngs(a);
    const lb = latLngs(b);
    if (!el.current || (la.length === 0 && lb.length === 0)) return;
    const m = L.map(el.current, { zoomControl: true, attributionControl: true });
    map.current = m;
    addFullscreenControl(m);
    L.tileLayer(tileUrl, { maxZoom: 19, attribution }).addTo(m);
    const bounds = L.latLngBounds([]);
    const dot = { radius: 5, color: "#fff", weight: 2, fillOpacity: 1 };
    for (const [ll, color, weight] of [
      [la, COLOR_A, 6],
      [lb, COLOR_B, 3],
    ] as const) {
      if (ll.length === 0) continue;
      const line = L.polyline(ll, { color, weight, opacity: 0.85 }).addTo(m);
      bounds.extend(line.getBounds());
      L.circleMarker(ll[0]!, { ...dot, fillColor: color }).addTo(m);
      L.circleMarker(ll[ll.length - 1]!, { ...dot, radius: 4, fillColor: color }).addTo(m);
    }
    m.fitBounds(bounds, { padding: [16, 16] });
    marked.current = {
      a: L.polyline([], { color: HIGHLIGHT, weight: 8, opacity: 0.9 }).addTo(m),
      b: L.polyline([], { color: HIGHLIGHT, weight: 5, opacity: 0.9, dashArray: "6 6" }).addTo(m),
    };
    const first = la[0] ?? lb[0]!;
    const cursor = (color: string) => L.circleMarker(first, { ...dot, radius: 7, fillColor: color, opacity: 0, fillOpacity: 0 }).addTo(m);
    cursors.current = { a: cursor(COLOR_A), b: cursor(COLOR_B) };
    return () => {
      cursors.current = null;
      marked.current = null;
      map.current = null;
      m.remove();
    };
  }, [a, b, tileUrl, attribution]);

  useEffect(() => {
    const c = cursors.current;
    if (!c) return;
    for (const [marker, pts, i] of [
      [c.a, a, hover?.a ?? null],
      [c.b, b, hover?.b ?? null],
    ] as const) {
      const p = i == null ? undefined : pts[i];
      if (p && p.lat != null && p.lon != null) {
        marker.setLatLng([p.lat, p.lon]);
        marker.setStyle({ opacity: 1, fillOpacity: 1 });
        marker.bringToFront();
      } else {
        marker.setStyle({ opacity: 0, fillOpacity: 0 });
      }
    }
  }, [hover, a, b]);

  useEffect(() => {
    const mk = marked.current;
    if (!mk) return;
    const bounds = L.latLngBounds([]);
    for (const [line, pts, range] of [
      [mk.a, a, highlight?.a ?? null],
      [mk.b, b, highlight?.b ?? null],
    ] as const) {
      const ll = range ? latLngs(pts.slice(range[0], range[1] + 1)) : [];
      line.setLatLngs(ll);
      if (ll.length > 0) {
        line.bringToFront();
        bounds.extend(L.latLngBounds(ll));
      }
    }
    // Auf das gewählte Segment zoomen
    if (bounds.isValid() && map.current) map.current.fitBounds(bounds, { padding: [32, 32], maxZoom: 16 });
  }, [highlight, a, b]);

  return <div ref={el} className="h-full min-h-[380px] w-full overflow-hidden rounded-xl" data-testid="two-track-map" />;
}
