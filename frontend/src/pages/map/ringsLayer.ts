// Kreise der Übersicht (RFC-0020 „Übersicht“): Anzahl in der Mitte, Ring nach Sportarten, Klick zoomt hinein.
import L from "leaflet";
import { t, tn, type TextKey } from "../../i18n";
import { num } from "../../utils/format";
import { unproject, type Box, type Shape } from "./mapModel";
import { badgeSpot, groupRoutes, layoutOverview, lineShape, LINES_ZOOM, sportShares, type Ring, type Route } from "./overviewGroups";

const STROKE = 7;
const BADGE_GAP = 44;

/** Durchmesser in Pixeln: wächst mit der Anzahl, aber nur langsam. */
function diameter(count: number): number {
  return Math.round(Math.min(72, 42 + 10 * Math.log10(count)));
}

const SVG = "http://www.w3.org/2000/svg";
function svg(name: string, attributes: Record<string, string | number>): SVGElement {
  const el = document.createElementNS(SVG, name);
  for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, String(v));
  return el;
}

function ringPicture(ring: Ring): SVGElement {
  const d = diameter(ring.count);
  const r = (d - STROKE) / 2;
  const round = 2 * Math.PI * r;
  const shares = sportShares(ring.sports);
  const gap = shares.length > 1 ? 2 : 0;
  const root = svg("svg", { width: d, height: d, viewBox: `0 0 ${d} ${d}`, "aria-hidden": "true" });
  root.append(svg("circle", { cx: d / 2, cy: d / 2, r: d / 2, class: "tc-ring-bg" }));
  let from = 0;
  for (const [sport, n] of shares) {
    const part = (n / ring.count) * round;
    const arc = svg("circle", {
      cx: d / 2,
      cy: d / 2,
      r,
      fill: "none",
      "stroke-width": STROKE,
      // Auch ein sehr kleiner Anteil bleibt zu sehen.
      "stroke-dasharray": `${Math.max(1.5, part - gap)} ${round}`,
      "stroke-dashoffset": -from,
      transform: `rotate(-90 ${d / 2} ${d / 2})`,
    });
    arc.style.stroke = `var(--color-${sport})`;
    root.append(arc);
    from += part;
  }
  const text = svg("text", { x: d / 2, y: d / 2, "text-anchor": "middle", "dominant-baseline": "central", class: "tc-ring-text" });
  text.textContent = num(ring.count);
  root.append(text);
  return root;
}

function ringLabel(ring: Ring): string {
  const sports = sportShares(ring.sports).map(([s, n]) => `${t(`sport.${s}` as TextKey)} ${num(n)}`);
  return t("map.ring", { activities: tn("map.legendMax", ring.count), sports: sports.join(", ") });
}

/** Ordnet die Übersicht nach jedem Zoomen neu: Kreise zeichnet sie selbst, die übrigen Linien gehen an `onLines`. */
export class RingsLayer extends L.Layer {
  private map: L.Map | null = null;
  private routes: Route[];
  private lines: Route[] = [];
  private rings = L.layerGroup();
  private badges = L.layerGroup();

  constructor(
    shapes: Shape[],
    private onLines: (shapes: Shape[]) => void,
  ) {
    super();
    this.routes = groupRoutes(shapes);
  }

  onAdd(map: L.Map): this {
    this.map = map;
    this.rings.addTo(map);
    this.badges.addTo(map);
    map.on("zoomend resize", this.arrange, this);
    map.on("moveend", this.placeBadges, this);
    this.arrange();
    return this;
  }

  onRemove(map: L.Map): this {
    map.off("zoomend resize", this.arrange, this);
    map.off("moveend", this.placeBadges, this);
    this.rings.remove();
    this.badges.remove();
    this.map = null;
    return this;
  }

  private arrange() {
    const map = this.map;
    if (!map) return;
    const size = map.getSize();
    const { rings, lines } = layoutOverview(this.routes, map.getZoom(), size.x, size.y);
    this.lines = lines;
    this.rings.clearLayers();
    for (const ring of rings) this.addRing(map, ring);
    this.onLines(lines.map(lineShape));
    this.placeBadges();
  }

  private addRing(map: L.Map, ring: Ring) {
    const d = diameter(ring.count);
    const html = document.createElement("div");
    html.append(ringPicture(ring));
    const label = ringLabel(ring);
    const icon = L.divIcon({ html, className: "tc-ring", iconSize: [d, d] });
    const marker = L.marker(unproject(ring.x, ring.y), { icon, title: label, riseOnHover: true }).addTo(this.rings);
    marker.getElement()?.setAttribute("aria-label", label);
    marker.on("click", () => zoomInto(map, ring));
  }

  /** Anzahl an Strecken mit mehreren Aktivitäten; nach dem Verschieben wieder im Ausschnitt. */
  private placeBadges() {
    const map = this.map;
    if (!map) return;
    this.badges.clearLayers();
    const scale = 2 ** map.getZoom();
    const b = map.getPixelBounds().pad(-0.05);
    const view: Box = { x0: b.min!.x / scale, y0: b.min!.y / scale, x1: b.max!.x / scale, y1: b.max!.y / scale };
    const taken: [number, number][] = [];
    for (const r of [...this.lines].sort((a, c) => c.count - a.count)) {
      if (r.count < 2) break;
      const spot = badgeSpot(r, view, taken, BADGE_GAP / scale);
      if (!spot) continue;
      taken.push(spot);
      const html = document.createElement("span");
      html.textContent = `${num(r.count)}×`;
      const icon = L.divIcon({ html, className: "tc-route-count", iconSize: [0, 0] });
      L.marker(unproject(...spot), { icon, interactive: false, keyboard: false }).addTo(this.badges);
    }
  }
}

/** Zoomt auf den Bereich des Kreises, mindestens eine Stufe weiter hinein. */
function zoomInto(map: L.Map, { x, y, box }: Ring) {
  const bounds = L.latLngBounds(unproject(box.x0, box.y1), unproject(box.x1, box.y0));
  const fit = Math.min(LINES_ZOOM, map.getBoundsZoom(bounds, false, L.point(48, 48)));
  if (fit > map.getZoom()) map.setView(unproject((box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2), fit);
  else map.setView(unproject(x, y), map.getZoom() + 1);
}
