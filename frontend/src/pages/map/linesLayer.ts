// Canvas-Ebene der Seite Karte (#113): zeichnet nach jedem Verschieben oder Zoomen alle Linien als Übersicht oder Heatmap.
import L from "leaflet";
import type { SportClass } from "../../api/client";
import { SELECTION } from "../../utils/selection";
import { lifted, smallRegions } from "./heatmapModel";
import { countPixels, heat, overlaps, RAMPS, rampColor, thinForZoom, type Frame, type MapView, type Shape } from "./mapModel";

/** Rand um den Ausschnitt, damit beim Schieben nicht sofort eine leere Kante erscheint. */
const MARGIN = 0.15;
/** Dunkler Rand der Linien: Das Blau der Radfahrten gleicht sonst Flüssen und Bächen der Hintergrundkarte. */
const EDGE = "#0c2d4d";
const WIDTH = 2.5;

export interface LayerData {
  shapes: Shape[];
  /** Alles Auswählbare: Auch was in einem Kreis der Übersicht steckt, erscheint als ausgewählte Linie. */
  all: Shape[];
  view: MapView;
  dark: boolean;
}

export class LinesLayer extends L.Layer {
  private canvas = document.createElement("canvas");
  /** Eigenes Canvas: Eine neue Auswahl zeichnet die Heatmap darunter nicht neu. */
  private selection = document.createElement("canvas");
  private selected: ReadonlySet<string> = new Set();
  private picture = document.createElement("canvas");
  private map: L.Map | null = null;
  private data: LayerData = { shapes: [], all: [], view: "overview", dark: false };
  /** Ausgedünnte Linien des aktuellen Zooms */
  private thin: { zoom: number; shapes: Shape[]; lines: Float64Array[][] } | null = null;

  /** `onHeat`: höchste Zahl im Ausschnitt für die Legende, 0 ohne Heatmap oder ohne Linien. */
  constructor(private onHeat: (max: number) => void) {
    super();
  }

  onAdd(map: L.Map): this {
    this.map = map;
    for (const c of [this.canvas, this.selection]) {
      c.style.pointerEvents = "none";
      c.style.position = "absolute";
    }
    map.getPanes().overlayPane.prepend(this.canvas, this.selection);
    map.on("moveend zoomend resize", this.redraw, this);
    map.on("zoomstart", this.hide, this);
    this.redraw();
    return this;
  }

  onRemove(map: L.Map): this {
    map.off("moveend zoomend resize", this.redraw, this);
    map.off("zoomstart", this.hide, this);
    this.canvas.remove();
    this.selection.remove();
    this.map = null;
    return this;
  }

  setData(data: LayerData) {
    this.data = data;
    this.redraw();
  }

  /** Hebt die Linien hervor und blendet die übrigen ab. */
  setSelected(ids: ReadonlySet<string>) {
    this.selected = ids;
    this.drawSelection();
  }

  /** Beim Zoomen passt das alte Bild nicht zur neuen Karte. */
  private hide() {
    this.canvas.style.visibility = "hidden";
    this.selection.style.visibility = "hidden";
  }

  private lines(zoom: number): Float64Array[][] {
    if (this.thin?.zoom !== zoom || this.thin.shapes !== this.data.shapes) {
      const { shapes } = this.data;
      this.thin = { zoom, shapes, lines: shapes.map((s) => s.lines.map((l) => thinForZoom(l, zoom))) };
    }
    return this.thin.lines;
  }

  /** Legt das Canvas über den Ausschnitt samt Rand und leert es; `null`, solange die Karte keine Fläche hat. */
  private place(canvas: HTMLCanvasElement, fine: boolean) {
    const map = this.map;
    const size = map?.getSize();
    const ctx = canvas.getContext("2d");
    if (!map || !size || !ctx || size.x === 0 || size.y === 0) return null;
    const pad = L.point(Math.round(size.x * MARGIN), Math.round(size.y * MARGIN));
    const [w, h] = [size.x + 2 * pad.x, size.y + 2 * pad.y];
    const corner = map.containerPointToLayerPoint(L.point(-pad.x, -pad.y));
    const ratio = fine ? Math.min(2, window.devicePixelRatio || 1) : 1;
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    L.DomUtil.setPosition(canvas, corner);
    canvas.style.visibility = "visible";
    ctx.scale(ratio, ratio);

    const zoom = map.getZoom();
    const scale = 2 ** zoom;
    const origin = map.getPixelOrigin().add(corner);
    const world = { x0: origin.x / scale, y0: origin.y / scale, x1: (origin.x + w) / scale, y1: (origin.y + h) / scale };
    const trace = (ls: Float64Array[]) => {
      for (const l of ls) {
        ctx.moveTo(l[0]! * scale - origin.x, l[1]! * scale - origin.y);
        for (let i = 2; i < l.length; i += 2) ctx.lineTo(l[i]! * scale - origin.x, l[i + 1]! * scale - origin.y);
      }
    };
    return { ctx, pad, w, h, zoom, scale, origin, world, trace };
  }

  private drawSelection() {
    const chosen = this.data.all.filter((s) => this.selected.has(s.id));
    this.canvas.style.opacity = chosen.length > 0 ? "0.45" : "1";
    const placed = this.place(this.selection, true);
    if (!placed || chosen.length === 0) return;
    const { ctx, zoom, world, trace } = placed;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    // Ein gemeinsamer Zug, damit der Rand der einen Linie nicht über der nächsten liegt.
    ctx.beginPath();
    for (const s of chosen) if (overlaps(s.box, world)) trace(s.lines.map((l) => thinForZoom(l, zoom)));
    for (const [color, width] of [[SELECTION.edge, 7], [SELECTION.line, 4]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }

  private redraw() {
    this.drawSelection();
    // Die Heatmap ist weich gezeichnet und braucht keine höhere Auflösung.
    const placed = this.place(this.canvas, this.data.view !== "heatmap");
    if (!placed) return;
    const { ctx, pad, w, h, zoom, scale, origin, world, trace } = placed;
    const lines = this.lines(zoom);
    const visible = this.data.shapes.flatMap((s, i) => (overlaps(s.box, world) ? [{ sport: s.sport, lines: lines[i]! }] : []));
    if (this.data.view === "heatmap") {
      const frame = { w, h, scale, ox: origin.x, oy: origin.y };
      this.onHeat(this.drawHeat(ctx, frame, pad, visible.map((s) => s.lines)));
      return;
    }
    const stroke = (ls: Float64Array[]) => {
      ctx.beginPath();
      trace(ls);
      ctx.stroke();
    };
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    // Erst alle Ränder, damit auf gemeinsamen Straßen keiner über der Linie daneben liegt.
    ctx.strokeStyle = EDGE;
    ctx.lineWidth = WIDTH + 2.5;
    for (const s of visible) stroke(s.lines);
    const style = getComputedStyle(document.documentElement);
    const colors = new Map<SportClass, string>();
    ctx.lineWidth = WIDTH;
    // Die Liste beginnt mit den neuesten, sie sollen oben liegen.
    for (const s of visible.reverse()) {
      if (!colors.has(s.sport)) colors.set(s.sport, style.getPropertyValue(`--color-${s.sport}`).trim() || "#64748b");
      ctx.strokeStyle = colors.get(s.sport)!;
      stroke(s.lines);
    }
    this.onHeat(0);
  }

  private drawHeat(ctx: CanvasRenderingContext2D, frame: Frame, pad: L.Point, activities: Float64Array[][]): number {
    const { w, h } = frame;
    const counts = countPixels(activities, frame);
    // Bezug ist der sichtbare Ausschnitt, nicht der Rand darum.
    let max = 0;
    for (let y = pad.y; y < h - pad.y; y++) for (let x = pad.x; x < w - pad.x; x++) max = Math.max(max, counts[y * w + x]!);
    if (max === 0) return 0;

    const ramp = RAMPS[this.data.dark ? "dark" : "light"];
    const regions = smallRegions(counts, w, h);
    const known = new Map<number, [number, number, number, number]>();
    const colorAt = (n: number, lift: number) => {
      // `n` ganzzahlig, `lift` unter 1: zusammen ein eindeutiger Schlüssel
      const key = n + lift;
      let color = known.get(key);
      if (!color) known.set(key, (color = rampColor(ramp, lifted(heat(n, max), lift))));
      return color;
    };
    this.picture.width = w;
    this.picture.height = h;
    const c = this.picture.getContext("2d");
    if (!c) return 0;
    const image = c.createImageData(w, h);
    const paint = (x: number, y: number, n: number) => {
      const color = colorAt(Math.min(max, n), regions.lift(x, y));
      const i = (y * w + x) * 4;
      image.data[i] = color[0];
      image.data[i + 1] = color[1];
      image.data[i + 2] = color[2];
      image.data[i + 3] = color[3] * 255;
    };
    for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) if (counts[i]! > 0) paint(x, y, counts[i]!);
    c.putImageData(image, 0, 0);
    for (const s of regions.spots) {
      const [r, g, b, a] = colorAt(Math.min(max, s.count), regions.lift(Math.floor(s.x), Math.floor(s.y)));
      c.fillStyle = `rgb(${r} ${g} ${b} / ${a})`;
      c.beginPath();
      c.arc(s.x, s.y, s.r, 0, 2 * Math.PI);
      c.fill();
    }
    // Weicher Rand; ohne `filter` (ältere Safari-Versionen) bleiben die Linien scharf.
    if ("filter" in ctx) {
      ctx.filter = "blur(5px)";
      ctx.globalAlpha = 0.55;
      ctx.drawImage(this.picture, 0, 0);
      ctx.filter = "blur(0.6px)";
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(this.picture, 0, 0);
    return max;
  }
}
