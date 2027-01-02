import { useEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useIsDark } from "../../hooks/useTheme";
import { t, tn } from "../../i18n";
import { num } from "../../utils/format";
import { SELECTION } from "../../utils/selection";
import { addFullscreenControl } from "../activities/mapFullscreen";
import { readClick } from "./heatmapModel";
import { LinesLayer } from "./linesLayer";
import { RingsLayer } from "./ringsLayer";
import { LINES_ZOOM } from "./overviewGroups";
import { project, RAMPS, rampCss, shapesAt, union, unproject, type Box, type MapView, type Shape } from "./mapModel";

/** Spielraum um den Klick in Pixeln; ein Finger trifft ungenauer als die Maus. */
const REACH = { mouse: 6, touch: 14 };

function fit(map: L.Map, shapes: Shape[]) {
  const b = union(shapes);
  if (b) map.fitBounds([unproject(b.x0, b.y1), unproject(b.x1, b.y0)], { padding: [24, 24], maxZoom: 16, animate: false });
}

/** Zoomt an einer unklaren Stelle auf alles, was dort liegt, mindestens aber zwei Stufen hinein. */
function zoomInto(map: L.Map, at: L.LatLng, shapes: Shape[]) {
  const b = union(shapes)!;
  const bounds = L.latLngBounds(unproject(b.x0, b.y1), unproject(b.x1, b.y0));
  const zoom = Math.min(LINES_ZOOM, map.getBoundsZoom(bounds, false, L.point(48, 48)));
  if (zoom > map.getZoom()) map.setView(unproject((b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2), zoom);
  else map.setZoomAround(at, Math.min(LINES_ZOOM, map.getZoom() + 2));
}

/** So lange nach dem Hineinzoomen gehört ein weiterer Klick noch zum selben Doppelklick, in Millisekunden. */
const DOUBLE_MS = 400;

/** Letzter Ausschnitt je Auswahl, nur im Speicher (die Adresse soll keine Orte verraten): nach „Zurück“ aus einer Aktivität steht die Karte wie vorher. */
let last: { key: string; center: L.LatLng; zoom: number } | null = null;

interface Props {
  shapes: Shape[];
  view: MapView;
  /** In der Übersicht Kreise statt vieler Linien (RFC-0020 „Übersicht“). */
  grouped: boolean;
  /** Auswahl als Text; dieselbe Auswahl stellt den letzten Ausschnitt wieder her. */
  viewKey: string;
  /** Ändert sich der Wert, passt die Karte alles ein. */
  fitKey: number;
  /** Überfahrener Eintrag der Liste */
  highlight: Shape | null;
  selected: ReadonlySet<string>;
  /** Jede neue Liste passt die Karte auf ihre Linien ein. */
  zoomTo: Shape[] | null;
  tileUrl: string;
  attribution: string;
  /** Sichtbarer Ausschnitt in Weltkoordinaten, nach jedem Verschieben oder Zoomen. */
  onView: (box: Box) => void;
  /** Linien unter einem Klick auf die Karte, leer neben allen Linien. */
  onPick: (ids: string[]) => void;
}

/** Große Karte der Seite Karte (#113) mit allen Linien, Heatmap-Legende und Vollbild. */
export function OverviewMap({ shapes, view, grouped, viewKey, fitKey, highlight, selected, zoomTo, tileUrl, attribution, onView, onPick }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const el = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const layer = useRef<LinesLayer | null>(null);
  const rings = useRef<RingsLayer | null>(null);
  const key = useRef(viewKey);
  const fitted = useRef<{ fitKey: number; content: Shape[] | null }>({ fitKey, content: null });
  const [max, setMax] = useState(0);
  const dark = useIsDark();

  useEffect(() => {
    key.current = viewKey;
  }, [viewKey]);

  useEffect(() => {
    if (!el.current || !frame.current) return;
    const m = L.map(el.current, { zoomControl: true, attributionControl: true, doubleClickZoom: false });
    if (last?.key === key.current) m.setView(last.center, last.zoom);
    else m.setView([47, 11], 5);
    addFullscreenControl(m, frame.current);
    L.tileLayer(tileUrl, { maxZoom: 19, attribution }).addTo(m);
    layer.current = new LinesLayer(setMax);
    layer.current.addTo(m);
    setMap(m);
    return () => {
      if (fitted.current.content) last = { key: key.current, center: m.getCenter(), zoom: m.getZoom() };
      layer.current = null;
      setMap(null);
      m.remove();
    };
  }, [tileUrl, attribution]);

  useEffect(() => {
    if (!map) return;
    const report = () => {
      const scale = 2 ** map.getZoom();
      const b = map.getPixelBounds();
      onView({ x0: b.min!.x / scale, y0: b.min!.y / scale, x1: b.max!.x / scale, y1: b.max!.y / scale });
    };
    map.on("moveend resize", report);
    report();
    return () => {
      map.off("moveend resize", report);
    };
  }, [map, onView]);

  useEffect(() => {
    if (!map || !grouped || view !== "overview") {
      layer.current?.setData({ shapes, all: shapes, view, dark });
      return;
    }
    const added = new RingsLayer(shapes, (lines) => layer.current?.setData({ shapes: lines, all: shapes, view, dark }), onPick).addTo(map);
    rings.current = added;
    return () => {
      rings.current = null;
      added.remove();
    };
  }, [map, shapes, view, grouped, dark, onPick]);

  useEffect(() => {
    layer.current?.setSelected(selected);
  }, [map, selected]);

  useEffect(() => {
    rings.current?.setMarked(highlight ? new Set([...selected, highlight.id]) : selected);
  }, [map, shapes, view, grouped, dark, selected, highlight]);

  useEffect(() => {
    if (!map) return;
    const reach = (e: L.LeafletMouseEvent) => ((e.originalEvent as PointerEvent).pointerType === "mouse" ? REACH.mouse : REACH.touch);
    const hits = (e: L.LeafletMouseEvent, px = reach(e)) => {
      const at = [...project(e.latlng.lat, e.latlng.lng), map.getZoom(), px] as const;
      // Mit Kreisen zählt nur, was als Linie zu sehen ist, dafür jede Aktivität auf dieser Strecke.
      return rings.current ? rings.current.activitiesAt(...at) : shapesAt(shapes, ...at);
    };
    let zoomed = -Infinity;
    const again = () => performance.now() - zoomed < DOUBLE_MS;
    const click = (e: L.LeafletMouseEvent) => {
      if (again()) return;
      const found = hits(e);
      const { pick, zoom } = view === "heatmap" ? readClick(shapes, found, ...project(e.latlng.lat, e.latlng.lng), map.getZoom()) : { pick: true, zoom: false };
      if (pick) onPick(found.map((s) => s.id));
      if (!zoom) return;
      zoomed = performance.now();
      if (pick) fit(map, found);
      else zoomInto(map, e.latlng, found);
    };
    // Doppelklick auf Linien zeigt sie ganz; daneben, oder wenn sie schon eingepasst sind, zoomt er wie gewohnt hinein.
    const double = (e: L.LeafletMouseEvent) => {
      if (again()) return;
      const found = hits(e);
      const before = { zoom: map.getZoom(), center: map.getCenter() };
      fit(map, found);
      const moved = map.getZoom() !== before.zoom || map.latLngToContainerPoint(before.center).distanceTo(map.getSize().divideBy(2)) > 2;
      if (!moved) map.setZoomAround(e.latlng, before.zoom + 1);
    };
    // Der Mauszeiger zeigt, wo ein Klick eine Linie trifft; gesucht wird höchstens einmal je Bild und nicht beim Schieben.
    const pointer = (on: boolean) => map.getContainer().classList.toggle("tc-over-line", on);
    let frame = 0;
    const move = (e: L.LeafletMouseEvent) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!(map.dragging as L.Handler & { moving(): boolean }).moving()) pointer(hits(e, REACH.mouse).length > 0);
      });
    };
    map.on("click", click);
    map.on("mousemove", move);
    map.on("dblclick", double);
    return () => {
      cancelAnimationFrame(frame);
      pointer(false);
      map.off("click", click);
      map.off("mousemove", move);
      map.off("dblclick", double);
    };
  }, [map, shapes, view, onPick]);

  useEffect(() => {
    if (map && zoomTo) fit(map, zoomTo);
  }, [map, zoomTo]);

  // Einpassen beim ersten Laden (außer der Ausschnitt ist gemerkt) und auf Wunsch. Ein geänderter Filter behält den Ausschnitt.
  useEffect(() => {
    if (!map || shapes.length === 0) return;
    const first = fitted.current.content === null;
    const asked = fitted.current.fitKey !== fitKey;
    if (first && last?.key === viewKey) {
      fitted.current = { fitKey, content: shapes };
      return;
    }
    if (!first && !asked) return;
    fitted.current = { fitKey, content: shapes };
    fit(map, shapes);
  }, [map, shapes, fitKey, viewKey]);

  useEffect(() => {
    if (!map || !highlight) return;
    const lines = highlight.lines.map((l) => Array.from({ length: l.length / 2 }, (_, i) => unproject(l[i * 2]!, l[i * 2 + 1]!)));
    const style = { interactive: false, opacity: 1 };
    const line = L.layerGroup([L.polyline(lines, { ...style, color: SELECTION.edge, weight: 9 }), L.polyline(lines, { ...style, color: SELECTION.line, weight: 5 })]).addTo(map);
    return () => {
      line.remove();
    };
  }, [map, highlight]);

  return (
    // Die Klasse der Heatmap gehört an den Rahmen: Leaflet setzt eigene Klassen auf die Karte, und ändert React dort
    // `className`, gehen sie verloren und die Kacheln verschwinden.
    <div ref={frame} className={`tc-map-frame relative h-full ${view === "heatmap" ? "tc-heat-tiles" : ""}`}>
      <div ref={el} className="h-full w-full overflow-hidden rounded-xl" data-testid="overview-map" />
      {view === "heatmap" && max > 0 && (
        <div className="pointer-events-none absolute bottom-6 left-3 z-10 rounded-lg border border-line bg-card/90 px-3 py-2 text-xs shadow-sm" data-testid="heat-legend">
          <div className="mb-1 text-muted">{t("map.legend")}</div>
          <div className="h-2 w-40 rounded-full" style={{ background: rampCss(RAMPS[dark ? "dark" : "light"]) }} />
          <div className="num mt-1 flex justify-between">
            <span>{max > 1 ? num(1) : ""}</span>
            <span>{tn("map.legendMax", max)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
