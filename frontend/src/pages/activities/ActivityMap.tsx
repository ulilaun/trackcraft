import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import type { HrZoneSet } from "../../api/client";
import { addSelectionLine, type SelectionLine } from "../../utils/selection";
import { addFullscreenControl } from "./mapFullscreen";
import type { TrackPoint } from "./trackModel";
import { zoneRuns } from "./zoneModel";

interface Props {
  points: TrackPoint[];
  tileUrl: string;
  attribution: string;
  /** Index des Punkts unter dem Diagramm-Cursor. */
  hoverIndex: number | null;
  /** Hervorgehobener Abschnitt (Segmentversuch unter dem Mauszeiger), Indizes in `points`. */
  highlight?: [number, number] | null;
  /** Linie in den HF-Zonenfarben (#122); `null`: einfarbig. */
  zones?: HrZoneSet | null;
  /** Im Diagramm gezoomter Ausschnitt (#122): kräftig, der Rest blass. */
  focus?: [number, number] | null;
}

const START = "#16a34a";
const END = "#dc2626";
const CURSOR = "#f43f5e";
/** Deckkraft der Linie außerhalb des gezoomten Ausschnitts. */
const FADED = 0.3;

function cssVar(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function latLngs(pts: TrackPoint[], from: number, to: number): L.LatLng[] {
  const out: L.LatLng[] = [];
  for (let i = from; i <= to; i++) {
    const p = pts[i];
    if (p && p.lat != null && p.lon != null) out.push(L.latLng(p.lat, p.lon));
  }
  return out;
}

/** Spur von `from` bis `to` zeichnen: einfarbig oder je Zone, mit weißem Saum unter Zonenfarben. */
function drawRoute(group: L.LayerGroup, pts: TrackPoint[], zones: HrZoneSet | null, from: number, to: number, opacity: number) {
  const accent = cssVar("--tc-accent", "#38bdf8");
  if (!zones) {
    L.polyline(latLngs(pts, from, to), { color: accent, weight: 4, opacity }).addTo(group);
    return;
  }
  L.polyline(latLngs(pts, from, to), { color: "#ffffff", weight: 7, opacity: opacity * 0.9 }).addTo(group);
  for (const r of zoneRuns(pts, zones, from, to)) {
    const color = r.zone == null ? accent : cssVar(`--color-zone-${r.zone}`, accent);
    L.polyline(latLngs(pts, r.from, r.to), { color, weight: 4, opacity }).addTo(group);
  }
}

/**
 * Leaflet-Karte mit Spur, Start (grün), Ziel (rot) und einem Punkt, der dem Diagramm-Cursor folgt
 * (RFC-0006, RFC-0020). Nur Kreis-Marker, Leaflet setzt deren Stil per SVG ohne Inline-Styles (CSP).
 */
export function ActivityMap({ points, tileUrl, attribution, hoverIndex, highlight = null, zones = null, focus = null }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const cursor = useRef<L.CircleMarker | null>(null);
  const marked = useRef<SelectionLine | null>(null);
  const route = useRef<L.LayerGroup | null>(null);
  const ends = useRef<L.CircleMarker[]>([]);

  useEffect(() => {
    if (!el.current) return;
    const ll = latLngs(points, 0, points.length - 1);
    const first = ll[0];
    const last = ll[ll.length - 1];
    if (!first || !last) return;
    const map = L.map(el.current, { zoomControl: true, attributionControl: true });
    addFullscreenControl(map);
    L.tileLayer(tileUrl, { maxZoom: 19, attribution }).addTo(map);
    map.fitBounds(L.latLngBounds(ll), { padding: [16, 16] });
    route.current = L.layerGroup().addTo(map);
    marked.current = addSelectionLine(map);
    const dot = { radius: 6, color: "#fff", weight: 2, fillOpacity: 1 };
    ends.current = [L.circleMarker(first, { ...dot, fillColor: START }).addTo(map), L.circleMarker(last, { ...dot, fillColor: END }).addTo(map)];
    cursor.current = L.circleMarker(first, { ...dot, radius: 7, fillColor: CURSOR, opacity: 0, fillOpacity: 0 }).addTo(map);
    return () => {
      cursor.current = null;
      marked.current = null;
      route.current = null;
      ends.current = [];
      map.remove();
    };
  }, [points, tileUrl, attribution]);

  const focusFrom = focus?.[0];
  const focusTo = focus?.[1];
  useEffect(() => {
    const g = route.current;
    if (!g) return;
    g.clearLayers();
    const last = points.length - 1;
    const focused = focusFrom != null && focusTo != null;
    drawRoute(g, points, zones, 0, last, focused ? FADED : 1);
    if (focused) drawRoute(g, points, zones, focusFrom, focusTo, 1);
    marked.current?.bringToFront();
    ends.current.forEach((m) => m.bringToFront());
    cursor.current?.bringToFront();
  }, [points, zones, focusFrom, focusTo, tileUrl, attribution]);

  useEffect(() => {
    const c = cursor.current;
    if (!c) return;
    const p = hoverIndex == null ? undefined : points[hoverIndex];
    if (p && p.lat != null && p.lon != null) {
      c.setLatLng([p.lat, p.lon]);
      c.setStyle({ opacity: 1, fillOpacity: 1 });
    } else {
      c.setStyle({ opacity: 0, fillOpacity: 0 });
    }
  }, [hoverIndex, points]);

  useEffect(() => {
    const m = marked.current;
    if (!m) return;
    m.set(highlight ? latLngs(points, highlight[0], highlight[1]) : []);
    if (highlight) m.bringToFront();
  }, [highlight, points]);

  return <div ref={el} className="h-full min-h-[380px] w-full overflow-hidden rounded-xl" data-testid="activity-map" />;
}
