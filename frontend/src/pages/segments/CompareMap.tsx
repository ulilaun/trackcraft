import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { addFullscreenControl } from "../activities/mapFullscreen";
import { splitByTolerance, type LatLon } from "./compareModel";

interface Props {
  /** Referenz des Segments bzw. der Strecke. */
  reference: LatLon[];
  /** Ausschnitt des Versuchs aus der Aktivität (leer, solange er lädt). */
  attempt: LatLon[];
  toleranceM: number;
  tileUrl: string;
  attribution: string;
}

const START = "#16a34a";
const END = "#dc2626";
const ATTEMPT = "#f59e0b";
const OFF = "#dc2626";

function accent(): string {
  return getComputedStyle(document.documentElement).getPropertyValue("--tc-accent").trim() || "#38bdf8";
}

/**
 * Referenz und Versuch übereinander (#90): Referenz in der Akzentfarbe, Versuch orange, Stücke des Versuchs außerhalb
 * der Toleranz rot, Stücke der Referenz, an denen der Versuch nicht vorbeikam, rot gestrichelt.
 */
export function CompareMap({ reference, attempt, toleranceM, tileUrl, attribution }: Props) {
  const el = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!el.current) return;
    const first = reference[0];
    const last = reference[reference.length - 1];
    if (!first || !last) return;
    const map = L.map(el.current, { zoomControl: true, attributionControl: true });
    addFullscreenControl(map);
    L.tileLayer(tileUrl, { maxZoom: 19, attribution }).addTo(map);
    const ll = (pts: LatLon[]) => pts.map((p) => L.latLng(p.lat, p.lon));
    const ref = L.polyline(ll(reference), { color: accent(), weight: 6, opacity: 0.75 }).addTo(map);
    const bounds = ref.getBounds();
    if (attempt.length > 0) {
      // Referenz, die der Versuch ausgelassen hat
      for (const r of splitByTolerance(reference, attempt, toleranceM)) {
        if (r.off) L.polyline(ll(r.points), { color: OFF, weight: 6, dashArray: "8 8" }).addTo(map);
      }
      for (const r of splitByTolerance(attempt, reference, toleranceM)) {
        L.polyline(ll(r.points), { color: r.off ? OFF : ATTEMPT, weight: 3 }).addTo(map);
      }
      bounds.extend(L.latLngBounds(ll(attempt)));
    }
    map.fitBounds(bounds, { padding: [16, 16] });
    const dot = { radius: 6, color: "#fff", weight: 2, fillOpacity: 1 };
    L.circleMarker([first.lat, first.lon], { ...dot, fillColor: START }).addTo(map);
    L.circleMarker([last.lat, last.lon], { ...dot, fillColor: END }).addTo(map);
    return () => {
      map.remove();
    };
  }, [reference, attempt, toleranceM, tileUrl, attribution]);

  return <div ref={el} className="h-full min-h-[380px] w-full overflow-hidden rounded-xl" data-testid="compare-map" />;
}
