// Canvas-Ebene der Seite Karte (#113): zeichnet nach jedem Verschieben oder Zoomen alle Linien als Übersicht oder Heatmap.
import L from "leaflet";
import type { SportClass } from "../../api/client";
import { countPixels, heat, overlaps, RAMPS, rampColor, thinForZoom, type Frame, type MapView, type Shape } from "./mapModel";

/** Rand um den Ausschnitt, damit beim Schieben nicht sofort eine leere Kante erscheint. */
const MARGIN = 0.15;

export interface LayerData {
  shapes: Shape[];
  view: MapView;
  dark: boolean;
}

export class LinesLayer extends L.Layer {
  private canvas = document.createElement("canvas");
  private picture = document.createElement("canvas");
  private map: L.Map | null = null;
  private data: LayerData = { shapes: [], view: "overview", dark: false };
  /** Ausgedünnte Linien des aktuellen Zooms */
  private thin: { zoom: number; shapes: Shape[]; lines: Float64Array[][] } | null = null;

  /** `onHeat`: höchste Zahl im Ausschnitt für die Legende, 0 ohne Heatmap oder ohne Linien. */
  constructor(private onHeat: (max: number) => void) {
    super();
  }

  onAdd(map: L.Map): this {
    this.map = map;
    this.canvas.style.pointerEvents = "none";
    this.canvas.style.position = "absolute";
    map.getPanes().overlayPane.prepend(this.canvas);
    map.on("moveend zoomend resize", this.redraw, this);
    map.on("zoomstart", this.hide, this);
    this.redraw();
    return this;
  }

  onRemove(map: L.Map): this {
    map.off("moveend zoomend resize", this.redraw, this);
    map.off("zoomstart", this.hide, this);
    this.canvas.remove();
    this.map = null;
    return this;
  }

  setData(data: LayerData) {
    this.data = data;
    this.redraw();
  }

  /** Beim Zoomen passt das alte Bild nicht zur neuen Karte. */
  private hide() {
    this.canvas.style.visibility = "hidden";
  }

  private lines(zoom: number): Float64Array[][] {
    if (this.thin?.zoom !== zoom || this.thin.shapes !== this.data.shapes) {
      const { shapes } = this.data;
      this.thin = { zoom, shapes, lines: shapes.map((s) => s.lines.map((l) => thinForZoom(l, zoom))) };
    }
    return this.thin.lines;
  }

  private redraw() {
    const map = this.map;
    if (!map) return;
    const size = map.getSize();
    const ctx = this.canvas.getContext("2d");
    if (!ctx || size.x === 0 || size.y === 0) return;
    const pad = L.point(Math.round(size.x * MARGIN), Math.round(size.y * MARGIN));
    const [w, h] = [size.x + 2 * pad.x, size.y + 2 * pad.y];
    const corner = map.containerPointToLayerPoint(L.point(-pad.x, -pad.y));
    // Die Heatmap ist weich gezeichnet und braucht keine höhere Auflösung.
    const ratio = this.data.view === "heatmap" ? 1 : Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.round(w * ratio);
    this.canvas.height = Math.round(h * ratio);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    L.DomUtil.setPosition(this.canvas, corner);
    this.canvas.style.visibility = "visible";

    const zoom = map.getZoom();
    const scale = 2 ** zoom;
    const origin = map.getPixelOrigin().add(corner);
    const world = { x0: origin.x / scale, y0: origin.y / scale, x1: (origin.x + w) / scale, y1: (origin.y + h) / scale };
    const lines = this.lines(zoom);
    const visible = this.data.shapes.flatMap((s, i) => (overlaps(s.box, world) ? [{ sport: s.sport, lines: lines[i]! }] : []));
    if (this.data.view === "heatmap") {
      const frame = { w, h, scale, ox: origin.x, oy: origin.y };
      this.onHeat(this.drawHeat(ctx, frame, pad, visible.map((s) => s.lines)));
      return;
    }
    const stroke = (ls: Float64Array[]) => {
      ctx.beginPath();
      for (const l of ls) {
        ctx.moveTo(l[0]! * scale - origin.x, l[1]! * scale - origin.y);
        for (let i = 2; i < l.length; i += 2) ctx.lineTo(l[i]! * scale - origin.x, l[i + 1]! * scale - origin.y);
      }
      ctx.stroke();
    };
    ctx.scale(ratio, ratio);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.lineWidth = 2.5;
    ctx.globalAlpha = 0.7;
    const style = getComputedStyle(document.documentElement);
    const colors = new Map<SportClass, string>();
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
    const table = Array.from({ length: max + 1 }, (_, n) => (n === 0 ? null : rampColor(ramp, heat(n, max))));
    this.picture.width = w;
    this.picture.height = h;
    const c = this.picture.getContext("2d");
    if (!c) return 0;
    const image = c.createImageData(w, h);
    for (let i = 0; i < counts.length; i++) {
      const color = table[Math.min(max, counts[i]!)];
      if (!color) continue;
      image.data[i * 4] = color[0];
      image.data[i * 4 + 1] = color[1];
      image.data[i * 4 + 2] = color[2];
      image.data[i * 4 + 3] = color[3] * 255;
    }
    c.putImageData(image, 0, 0);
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
