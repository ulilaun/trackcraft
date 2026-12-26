import { useEffect, useLayoutEffect, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { t } from "../../i18n";
import type { SegmentKind } from "../../api/client";
import { follow, ZOOM_TARGET_MAX, zoomTargets, type Range, type SelPoint } from "./createModel";
import { addFullscreenControl } from "./mapFullscreen";
import { attachPointerDrag } from "./pointerDrag";

interface Props {
  kind: SegmentKind;
  points: SelPoint[];
  range: Range;
  onChange: (r: Range) => void;
  /** Punkt unter dem Profil-Cursor. */
  hoverIndex: number | null;
  tileUrl: string;
  attribution: string;
  /** Bereiche, die schon herausgeschnitten sind (#106), rot gestrichelt. */
  removed?: Range[];
  /** Erkannter Fahrzeugabschnitt (#165), breit in Warnfarbe unter der Linie. */
  vehicle?: Range | null;
  /** `remove`: die Auswahl wird entfernt (rot), sonst bleibt sie (#106). */
  tone?: "keep" | "remove";
  /** Zoomknöpfe unter der Karte; das Profil zoomt mit (#119). */
  onFit?: (what: "sel" | "all") => void;
  /** Nach „Auf Auswahl zoomen“: Ausschnitt wächst mit, wenn die Auswahl ihn verlässt, wie das Profil (#119); von Hand näher herangezoomt bleibt die Zoomstufe (#172). */
  grow?: boolean;
  /** Auswahl von Hand verschoben (Regler, Marker, Band); `false`: als Ganzes ersetzt, z. B. durch einen Vorschlag (#172). */
  moved?: boolean;
}

/** Farbe für Entferntes (#106), wie `--color-danger`. */
const DANGER = "#f43f5e";
/** Farbe des Fahrzeugabschnitts (#165), wie `--color-warn`. */
const WARN = "#f59e0b";

function token(name: string, fallback: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

/**
 * Marker nur über CSS-Klassen (CSP style-src 'self'), Stil in index.css. Trefferfläche 40 px für den Finger,
 * sichtbar bleibt der kleine Punkt.
 */
const icon = (cls: string) => L.divIcon({ className: `tc-mk ${cls}`, iconSize: [40, 40], iconAnchor: [20, 20] });

/**
 * Karte des Erstellen-Dialogs (RFC-0016): ganze Aufzeichnung abgeblendet, Auswahl hervorgehoben, Start und Ziel
 * als ziehbare Marker, die auf der Linie einrasten.
 */
export function SelectionMap({ kind, points, range, onChange, hoverIndex, tileUrl, attribution, removed, vehicle, tone = "keep", onFit, grow = false, moved = true }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const layers = useRef<{
    map: L.Map;
    full: L.Polyline;
    car: L.Polyline;
    sel: L.Polyline;
    gone: L.LayerGroup;
    s: L.Marker;
    e: L.Marker;
    cursor: L.CircleMarker;
  } | null>(null);
  const current = useRef({ range, onChange });
  const [hint, setHint] = useState(false);
  useLayoutEffect(() => {
    current.current = { range, onChange };
  });

  useEffect(() => {
    if (!el.current || points.length < 2) return;
    const ll = points.map((p) => L.latLng(p.lat, p.lon));
    const map = L.map(el.current, { zoomControl: true, attributionControl: true });
    // Ausschnitt zuerst: Ohne Ansicht fügt Leaflet Ebenen erst später ein, dann hätten die Marker unten noch kein
    // Element, das eigene Ziehen hinge nirgends und die Maus verschöbe die Karte (#21).
    map.fitBounds(L.latLngBounds(ll), { padding: [16, 16] });
    // Vollbild umfasst Karte und Zwei-Finger-Hinweis (#89)
    addFullscreenControl(map, frame.current ?? undefined);
    L.tileLayer(tileUrl, { maxZoom: 19, attribution }).addTo(map);
    // Weißer Saum unter der Linie, damit sie auf jeder Kachel sichtbar bleibt (Uli 06.12.2026: Grau war zu unscheinbar)
    L.polyline(ll, { color: "#fff", weight: 8, opacity: 0.85, interactive: false }).addTo(map);
    const car = L.polyline([], { color: WARN, weight: 18, opacity: 0.8, interactive: false }).addTo(map);
    const full = L.polyline(ll, { color: "#334155", weight: 5, opacity: 0.95 }).addTo(map);
    const gone = L.layerGroup().addTo(map);
    const sel = L.polyline([], { color: tone === "remove" ? DANGER : token("--tc-accent", "#38bdf8"), weight: 6 }).addTo(map);
    const s = L.marker(ll[0]!, { icon: icon("tc-mk-start"), keyboard: false, zIndexOffset: 1000, bubblingMouseEvents: false }).addTo(map);
    const e = L.marker(ll[ll.length - 1]!, { icon: icon("tc-mk-end"), keyboard: false, zIndexOffset: 1000, bubblingMouseEvents: false }).addTo(map);
    const cursor = L.circleMarker(ll[0]!, { radius: 6, color: "#fff", weight: 2, fillColor: "#111", opacity: 0, fillOpacity: 0 }).addTo(map);
    // Eigenes Ziehen statt Leaflet-`draggable`: Leaflet setzt den Marker sonst an die Maus und die Auswahl ihn an den
    // Linienpunkt zurück, er zappelt. So steht er immer auf der Linie und folgt ihr (`follow`, ohne Sprung).
    // Pointer-Ereignisse statt Leaflets Mausereignissen, damit auch der Finger zieht.
    let dragging: "s" | "e" | null = null;
    const moveTo = (ev: PointerEvent) => {
      if (!dragging) return;
      const ll = map.mouseEventToLatLng(ev);
      const q = { lat: ll.lat, lon: ll.lng };
      const [rs, re] = current.current.range;
      const i = dragging === "s" ? follow(points, q, 0, re - 1, rs) : follow(points, q, rs + 1, points.length - 1, re);
      if (i === (dragging === "s" ? rs : re)) return;
      const next: Range = dragging === "s" ? [i, re] : [rs, i];
      // Bis zum nächsten Zeichnen gilt schon die neue Lage, damit schnelle Bewegungen davon aus weiter folgen.
      current.current.range = next;
      current.current.onChange(next);
    };
    // Finger: Karte nur mit zwei Fingern verschieben/zoomen (Leaflets touchZoom), ein Finger zieht nur die Marker
    // (Uli 16.11.2026). Maus und Stift verschieben wie gewohnt. Entschieden wird je Druck, vor Leaflets
    // eigenem `mousedown`/`touchstart`, darum in der Capture-Phase am Container.
    const box = map.getContainer();
    box.classList.add("tc-two-fingers");
    let touch = false;
    const decide = (ev: PointerEvent) => {
      touch = ev.pointerType === "touch";
      if (touch) map.dragging.disable();
      else if (!dragging) map.dragging.enable();
    };
    box.addEventListener("pointerdown", decide, true);
    // Ein Finger bewegt sich auf der Karte (nicht am Marker): kurz den Hinweis auf zwei Finger zeigen
    let hintTimer: ReturnType<typeof setTimeout> | undefined;
    const oneFinger = (ev: TouchEvent) => {
      if (dragging || ev.touches.length !== 1) return;
      setHint(true);
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => setHint(false), 1500);
    };
    const twoFingers = (ev: TouchEvent) => {
      if (ev.touches.length < 2) return;
      clearTimeout(hintTimer);
      setHint(false);
    };
    box.addEventListener("touchmove", oneFinger, { passive: true });
    box.addEventListener("touchstart", twoFingers, { passive: true });
    const drag = (which: "s" | "e") => ({
      onStart: () => {
        dragging = which;
        map.dragging.disable();
        box.classList.add("tc-dragging");
      },
      onMove: moveTo,
      onEnd: () => {
        dragging = null;
        if (!touch) map.dragging.enable();
        box.classList.remove("tc-dragging");
      },
    });
    const detach = [s, e].map((m, k) => {
      const node = m.getElement();
      return node ? attachPointerDrag(node, drag(k === 0 ? "s" : "e")) : () => {};
    });
    layers.current = { map, full, car, sel, gone, s, e, cursor };
    return () => {
      clearTimeout(hintTimer);
      box.removeEventListener("pointerdown", decide, true);
      box.removeEventListener("touchmove", oneFinger);
      box.removeEventListener("touchstart", twoFingers);
      detach.forEach((f) => f());
      layers.current = null;
      map.remove();
    };
  }, [points, tileUrl, attribution, tone]);

  useEffect(() => {
    const l = layers.current;
    if (!l) return;
    l.gone.clearLayers();
    for (const [s, e] of removed ?? []) {
      L.polyline(
        points.slice(s, e + 1).map((p) => L.latLng(p.lat, p.lon)),
        { color: DANGER, weight: 5, opacity: 0.85, dashArray: "6 6" },
      ).addTo(l.gone);
    }
  }, [removed, points, tone]);

  useEffect(() => {
    layers.current?.car.setLatLngs(vehicle ? points.slice(vehicle[0], vehicle[1] + 1).map((p) => L.latLng(p.lat, p.lon)) : []);
  }, [vehicle, points, tone, tileUrl, attribution]);

  useEffect(() => {
    const l = layers.current;
    if (!l) return;
    const [s, e] = range;
    l.sel.setLatLngs(points.slice(s, e + 1).map((p) => L.latLng(p.lat, p.lon)));
    const ps = points[s];
    const pe = points[e];
    if (ps) l.s.setLatLng([ps.lat, ps.lon]);
    if (pe) l.e.setLatLng([pe.lat, pe.lon]);
  }, [range, points]);

  const lastRange = useRef(range);
  useEffect(() => {
    const [s0, e0] = lastRange.current;
    lastRange.current = range;
    const l = layers.current;
    const [s, e] = range;
    if (!l || !grow || (s === s0 && e === e0)) return;
    const boundsOf = (r: Range) => L.latLngBounds(zoomTargets(kind, points, r).map((p) => L.latLng(p.lat, p.lon)));
    const sel = boundsOf(range);
    const view = l.map.getBounds();
    // Etwas Rand: erst erweitern, wenn die Auswahl in den äußeren 5 % liegt; verkleinert wird nie
    if (!sel.isValid() || view.pad(-0.05).contains(sel)) return;
    // Von Hand näher herangezoomt (die Auswahl ragte schon vorher hinaus): Zoomstufe behalten. Verlässt ein bewegtes
    // Ende dabei das Bild, wandert die Karte mit; der Start zuletzt, er hat Vorrang (#172).
    const before = boundsOf([s0, e0]);
    if (moved && before.isValid() && !view.contains(before)) {
      for (const [i0, i] of [
        [e0, e],
        [s0, s],
      ] as const) {
        const from = points[i0];
        const to = points[i];
        if (i !== i0 && from && to && view.contains([from.lat, from.lon])) l.map.panInside([to.lat, to.lon], { padding: [24, 24], animate: false });
      }
      return;
    }
    l.map.fitBounds(L.latLngBounds([view.getSouthWest(), view.getNorthEast()]).extend(sel), { padding: [24, 24], animate: false });
  }, [grow, moved, kind, range, points]);

  useEffect(() => {
    const l = layers.current;
    if (!l) return;
    const p = hoverIndex == null ? undefined : points[hoverIndex];
    if (p) {
      l.cursor.setLatLng([p.lat, p.lon]);
      l.cursor.setStyle({ opacity: 1, fillOpacity: 1 });
    } else l.cursor.setStyle({ opacity: 0, fillOpacity: 0 });
  }, [hoverIndex, points]);

  const fit = (what: "sel" | "all") => {
    onFit?.(what);
    const l = layers.current;
    if (!l) return;
    if (what === "all") {
      const b = l.full.getBounds();
      if (b.isValid()) l.map.fitBounds(b, { padding: [24, 24] });
      return;
    }
    const b = L.latLngBounds(zoomTargets(kind, points, range).map((p) => L.latLng(p.lat, p.lon)));
    if (b.isValid()) l.map.fitBounds(b, { padding: [48, 48], maxZoom: ZOOM_TARGET_MAX });
  };
  const small = "min-h-9 rounded-lg border border-line bg-card-2 px-3 py-1.5 text-xs hover:border-accent";

  return (
    <div className="grid gap-1.5">
      <div ref={frame} className="tc-map-frame relative">
        <div ref={el} className="h-[clamp(180px,38dvh,360px)] w-full overflow-hidden rounded-xl border border-line" data-testid="selection-map" />
        {hint && (
          <div className="pointer-events-none absolute inset-0 z-[1000] grid place-items-center rounded-xl bg-black/45 text-sm font-semibold text-white" role="status">
            {t("create.twoFingers")}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={small} onClick={() => fit("sel")}>
          {t(kind === "route" ? "create.zoomEnds" : "create.zoomSelection")}
        </button>
        <button type="button" className={small} onClick={() => fit("all")}>
          {t("create.zoomAll")}
        </button>
        <span className="text-xs text-muted">{t("create.mapHint")}</span>
      </div>
    </div>
  );
}
