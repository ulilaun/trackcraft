// Kreise der Übersicht (RFC-0020 „Übersicht“): Anzahl in der Mitte, Ring nach Sportarten, Klick zoomt hinein.
import L from "leaflet";
import { t, tn, type TextKey } from "../../i18n";
import { num } from "../../utils/format";
import { SELECTION } from "../../utils/selection";
import { shapesAt, unproject, type Box, type Shape } from "./mapModel";
import { badgeSpot, groupRoutes, layoutOverview, lineShape, LINES_ZOOM, sportShares, splitZoom, type Layout, type Ring, type Route } from "./overviewGroups";

const STROKE = 7;
const BADGE_GAP = 44;
const BADGE_CLEAR = 14;
const NONE: ReadonlySet<string> = new Set();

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
  private layout: Layout = { rings: [], lines: [], large: [] };
  private faint = false;
  private marked: ReadonlySet<string> = NONE;
  private rings = L.layerGroup();
  private badges = L.layerGroup();

  constructor(
    shapes: Shape[],
    private onLines: (shapes: Shape[], faint: ReadonlySet<string>) => void,
  ) {
    super();
    this.routes = groupRoutes(shapes);
  }

  onAdd(map: L.Map): this {
    this.map = map;
    this.rings.addTo(map);
    this.badges.addTo(map);
    map.on("zoomend resize", this.arrange, this);
    map.on("moveend", this.moved, this);
    this.arrange();
    return this;
  }

  onRemove(map: L.Map): this {
    map.off("zoomend resize", this.arrange, this);
    map.off("moveend", this.moved, this);
    this.rings.remove();
    this.badges.remove();
    this.map = null;
    return this;
  }

  /** Aktivitäten der sichtbaren Linien an einer Stelle. */
  activitiesAt(x: number, y: number, zoom: number, px: number): Shape[] {
    return this.lines().filter((r) => shapesAt([r.shape], x, y, zoom, px).length > 0).flatMap((r) => r.members);
  }

  /** Umrandet die Kreise, in denen ausgewählte oder überfahrene Aktivitäten stecken: Kurze Linien verdeckt der Kreis. */
  setMarked(ids: ReadonlySet<string>) {
    this.marked = ids;
    this.rings.getLayers().forEach((marker, i) => {
      const on = this.layout.rings[i]!.routes.some((r) => r.members.some((m) => ids.has(m.id)));
      (marker as L.Marker).getElement()!.style.boxShadow = on ? `0 0 0 2px ${SELECTION.edge}, 0 0 0 6px ${SELECTION.line}` : "";
    });
  }

  private lines(): Route[] {
    return [...this.layout.large, ...this.layout.lines];
  }

  private arrange() {
    const map = this.map;
    if (!map) return;
    const size = map.getSize();
    this.layout = layoutOverview(this.routes, map.getZoom(), size.x, size.y);
    // Mit der Tastatur geht es sonst nach jedem Kreis wieder am Seitenanfang los.
    if (document.activeElement?.classList.contains("tc-ring")) map.getContainer().focus({ preventScroll: true });
    this.rings.clearLayers();
    for (const ring of this.layout.rings) this.addRing(map, ring);
    this.setMarked(this.marked);
    this.draw(map);
  }

  private moved() {
    const map = this.map;
    if (!map) return;
    if (this.faint === this.ringInView(map)) this.placeBadges(map);
    else this.draw(map);
  }

  private ringInView(map: L.Map): boolean {
    return this.layout.rings.some((r) => map.getBounds().contains(unproject(r.x, r.y)));
  }

  /** Solange Kreise zu sehen sind, treten lange Strecken zurück, die den Ausschnitt nur durchqueren. */
  private draw(map: L.Map) {
    this.faint = this.ringInView(map);
    this.onLines(this.lines().map(lineShape), this.faint ? new Set(this.layout.large.map((r) => r.shape.id)) : NONE);
    this.placeBadges(map);
  }

  private addRing(map: L.Map, ring: Ring) {
    const d = diameter(ring.count);
    const html = document.createElement("div");
    html.append(ringPicture(ring));
    const label = ringLabel(ring);
    const icon = L.divIcon({ html, className: "tc-ring", iconSize: [d, d] });
    const marker = L.marker(unproject(ring.x, ring.y), { icon, title: label, riseOnHover: true }).addTo(this.rings);
    marker.getElement()?.setAttribute("aria-label", label);
    marker.on("click", () => this.zoomInto(map, ring));
    marker.on("keydown", ({ originalEvent: e }: L.LeafletKeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      this.zoomInto(map, ring);
    });
  }

  /** Anzahl an Strecken mit mehreren Aktivitäten; nach dem Verschieben wieder im Ausschnitt. */
  private placeBadges(map: L.Map) {
    this.badges.clearLayers();
    const scale = 2 ** map.getZoom();
    const b = map.getPixelBounds().pad(-0.05);
    const view: Box = { x0: b.min!.x / scale, y0: b.min!.y / scale, x1: b.max!.x / scale, y1: b.max!.y / scale };
    const taken: [number, number][] = [];
    const lines = this.lines();
    for (const r of [...(this.faint ? this.layout.lines : lines)].sort((a, c) => c.members.length - a.members.length)) {
      if (r.members.length < 2) break;
      const spot = badgeSpot(r, lines, view, taken, BADGE_GAP / scale, BADGE_CLEAR / scale);
      if (!spot) continue;
      taken.push(spot);
      const html = document.createElement("span");
      html.textContent = `${num(r.members.length)}×`;
      const icon = L.divIcon({ html, className: "tc-route-count", iconSize: [0, 0] });
      L.marker(unproject(...spot), { icon, interactive: false, keyboard: false }).addTo(this.badges);
    }
  }

  /** Zoomt auf den Bereich des Kreises, mindestens eine Stufe und so weit, dass er sich aufteilt. */
  private zoomInto(map: L.Map, ring: Ring) {
    const { box } = ring;
    const bounds = L.latLngBounds(unproject(box.x0, box.y1), unproject(box.x1, box.y0));
    const fit = Math.min(LINES_ZOOM, map.getBoundsZoom(bounds, false, L.point(48, 48)));
    const size = map.getSize();
    const { zoom, rest } = splitZoom(ring, Math.max(fit, map.getZoom() + 1), size.x, size.y);
    map.setView(zoom === fit ? bounds.getCenter() : unproject(rest.x, rest.y), zoom);
  }
}
