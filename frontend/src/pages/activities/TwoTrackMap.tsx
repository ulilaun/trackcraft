import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { addFullscreenControl } from "./mapFullscreen";
import type { LatLon } from "../segments/compareModel";

export const COLOR_A = "#38bdf8";
export const COLOR_B = "#f59e0b";

interface Props {
  a: LatLon[];
  b: LatLon[];
  tileUrl: string;
  attribution: string;
}

/** Beide Tracks des Vergleichs (#107) übereinander: A blau, B orange, Start und Ende als Punkte in der Linienfarbe. */
export function TwoTrackMap({ a, b, tileUrl, attribution }: Props) {
  const el = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!el.current || (a.length === 0 && b.length === 0)) return;
    const map = L.map(el.current, { zoomControl: true, attributionControl: true });
    addFullscreenControl(map);
    L.tileLayer(tileUrl, { maxZoom: 19, attribution }).addTo(map);
    const bounds = L.latLngBounds([]);
    const dot = { radius: 5, color: "#fff", weight: 2, fillOpacity: 1 };
    for (const [pts, color, weight] of [
      [a, COLOR_A, 6],
      [b, COLOR_B, 3],
    ] as const) {
      if (pts.length === 0) continue;
      const line = L.polyline(
        pts.map((p) => L.latLng(p.lat, p.lon)),
        { color, weight, opacity: 0.85 },
      ).addTo(map);
      bounds.extend(line.getBounds());
      const first = pts[0]!;
      const last = pts[pts.length - 1]!;
      L.circleMarker([first.lat, first.lon], { ...dot, fillColor: color }).addTo(map);
      L.circleMarker([last.lat, last.lon], { ...dot, radius: 4, fillColor: color }).addTo(map);
    }
    map.fitBounds(bounds, { padding: [16, 16] });
    return () => {
      map.remove();
    };
  }, [a, b, tileUrl, attribution]);

  return <div ref={el} className="h-full min-h-[380px] w-full overflow-hidden rounded-xl" data-testid="two-track-map" />;
}
