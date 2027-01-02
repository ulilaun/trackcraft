// Seite Karte (#113, RFC-0020 „Seite Karte“): Auswahl in der Adresse, Linien und Heatmap-Werte; reine Logik ohne React.
import type { Season, SportClass } from "../../api/client";
import { RANKED_CLASSES, SPORT_CLASSES } from "../../utils/sports";
import { periodDays, readPeriod, type ListPeriod } from "../activities/listModel";

export type MapContent = "activities" | "segments" | "routes";
export type MapView = "overview" | "heatmap";

export interface MapSelection {
  content: MapContent;
  view: MapView;
  period: ListPeriod;
  sport: SportClass | null;
  sub: string | null;
}

export const CONTENTS: MapContent[] = ["activities", "segments", "routes"];
const CONTENT_PARAM: Record<MapContent, string> = { activities: "aktivitaeten", segments: "segmente", routes: "strecken" };

/** Sportklassen zum Filtern: Segmente und Strecken gibt es nur in den Klassen mit Bestenlisten. */
export function sportsFor(content: MapContent): SportClass[] {
  return content === "activities" ? SPORT_CLASSES : RANKED_CLASSES;
}

/** Auswahl aus der Adresse; ohne Angabe Aktivitäten des laufenden Jahres als Übersicht. Der Ausschnitt steht nie darin. */
export function readMap(p: URLSearchParams, currentYear: number): MapSelection {
  const content = CONTENTS.find((c) => CONTENT_PARAM[c] === p.get("inhalt")) ?? "activities";
  const raw = p.get("sport") as SportClass;
  const sport = sportsFor(content).includes(raw) ? raw : null;
  let period = readPeriod(p);
  // `readPeriod` meldet ohne Angabe die Vorgabe der Aktivitätenliste (letzte zwölf Wochen)
  if (period.kind === "last12" && p.get("zeitraum") !== "12wochen") period = { kind: "year", year: currentYear };
  return {
    content,
    view: content === "activities" && p.get("ansicht") === "heatmap" ? "heatmap" : "overview",
    period,
    sport,
    sub: sport && content === "activities" ? p.get("sub") || null : null,
  };
}

export function writeMap(s: MapSelection, currentYear: number): URLSearchParams {
  const p = new URLSearchParams();
  if (s.content !== "activities") p.set("inhalt", CONTENT_PARAM[s.content]);
  if (s.content === "activities") {
    if (s.view === "heatmap") p.set("ansicht", "heatmap");
    const z = s.period;
    if (z.kind === "all") p.set("zeitraum", "alle");
    else if (z.kind === "last12") p.set("zeitraum", "12wochen");
    else if (z.kind === "season") p.set("saison", z.id);
    else if (z.kind === "range") {
      p.set("zeitraum", "frei");
      if (z.from) p.set("von", z.from);
      if (z.to) p.set("bis", z.to);
    } else if (z.year !== currentYear) p.set("jahr", String(z.year));
  }
  if (s.sport) p.set("sport", s.sport);
  if (s.sport && s.sub) p.set("sub", s.sub);
  return p;
}

/** Inhalt wechseln: Zeitraum bleibt gemerkt, eine dort unbekannte Sportklasse fällt weg. */
export function withContent(s: MapSelection, content: MapContent): MapSelection {
  const sport = s.sport && sportsFor(content).includes(s.sport) ? s.sport : null;
  return { ...s, content, sport, sub: content === "activities" && sport ? s.sub : null, view: content === "activities" ? s.view : "overview" };
}

/** Pfad der Anfrage; `null`, solange der Zeitraum der gewählten Saison unbekannt ist. */
export function mapPath(s: MapSelection, today: string, season: Pick<Season, "start_date" | "end_date"> | null): string | null {
  const p = new URLSearchParams();
  if (s.content !== "activities") p.set("kind", s.content === "routes" ? "route" : "segment");
  else {
    if (s.period.kind === "season" && !season) return null;
    const d = periodDays(s.period, today, season);
    if (d.from) p.set("from", d.from);
    if (d.to) p.set("to", d.to);
  }
  if (s.sport) p.set("sport_class", s.sport);
  if (s.sport && s.sub) p.set("sub_sport", s.sub);
  const query = p.toString();
  return `/map/${s.content === "activities" ? "activities" : "segments"}${query ? `?${query}` : ""}`;
}

// ---------------------------------------------------------------------------------------------------------
// Linien in Weltkoordinaten: Web-Mercator bei Zoom 0 (256 × 256), abwechselnd x und y. Mal 2^Zoom sind es Pixel.

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Shape {
  id: string;
  sport: SportClass;
  lines: Float64Array[];
  box: Box;
}

/** „Encoded Polyline“ mit fünf Nachkommastellen (Breite, Länge) als Weltkoordinaten. */
export function decodeLine(text: string): Float64Array {
  const out: number[] = [];
  let i = 0;
  const next = () => {
    let value = 0;
    let shift = 0;
    let c: number;
    do {
      c = text.charCodeAt(i++) - 63;
      value |= (c & 31) << shift;
      shift += 5;
    } while (c >= 32);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  let lat = 0;
  let lon = 0;
  while (i < text.length) {
    lat += next();
    lon += next();
    out.push(...project(lat / 1e5, lon / 1e5));
  }
  return Float64Array.from(out);
}

export function project(lat: number, lon: number): [number, number] {
  const sin = Math.sin((lat * Math.PI) / 180);
  return [((lon + 180) / 360) * 256, (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 256];
}

export function unproject(x: number, y: number): [number, number] {
  return [(Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 256))) * 180) / Math.PI, (x / 256) * 360 - 180];
}

export function toShape(item: { id: string; sport_class: SportClass; lines: string[] }): Shape {
  const lines = item.lines.map(decodeLine);
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const l of lines) {
    for (let i = 0; i < l.length; i += 2) {
      box.x0 = Math.min(box.x0, l[i]!);
      box.x1 = Math.max(box.x1, l[i]!);
      box.y0 = Math.min(box.y0, l[i + 1]!);
      box.y1 = Math.max(box.y1, l[i + 1]!);
    }
  }
  return { id: item.id, sport: item.sport_class, lines, box };
}

export function union(shapes: Shape[]): Box | null {
  if (shapes.length === 0) return null;
  const b = { ...shapes[0]!.box };
  for (const { box } of shapes) {
    b.x0 = Math.min(b.x0, box.x0);
    b.y0 = Math.min(b.y0, box.y0);
    b.x1 = Math.max(b.x1, box.x1);
    b.y1 = Math.max(b.y1, box.y1);
  }
  return b;
}

export function overlaps(a: Box, b: Box): boolean {
  return a.x0 <= b.x1 && a.x1 >= b.x0 && a.y0 <= b.y1 && a.y1 >= b.y0;
}

/** Schneidet die Strecke das Rechteck? (Liang–Barsky) */
function crosses(x0: number, y0: number, x1: number, y1: number, b: Box): boolean {
  let from = 0;
  let to = 1;
  for (const [d, q] of [
    [x0 - x1, x0 - b.x0],
    [x1 - x0, b.x1 - x0],
    [y0 - y1, y0 - b.y0],
    [y1 - y0, b.y1 - y0],
  ] as const) {
    if (d === 0) {
      if (q < 0) return false;
    } else if (d < 0) from = Math.max(from, q / d);
    else to = Math.min(to, q / d);
  }
  return from <= to;
}

/** Liegt ein Stück der Linie im Ausschnitt? Das umschließende Rechteck allein reicht nicht: Eine Runde um den Ausschnitt zählt nicht. */
export function inView(s: Shape, view: Box): boolean {
  if (!overlaps(s.box, view)) return false;
  return s.lines.some((l) => {
    for (let i = 2; i < l.length; i += 2) {
      const ax = l[i - 2]!;
      const ay = l[i - 1]!;
      const bx = l[i]!;
      const by = l[i + 1]!;
      // Fast alle Stücke liegen ganz auf einer Seite; das schließt sie ohne genaue Rechnung aus.
      if ((ax < view.x0 && bx < view.x0) || (ax > view.x1 && bx > view.x1) || (ay < view.y0 && by < view.y0) || (ay > view.y1 && by > view.y1)) continue;
      if (crosses(ax, ay, bx, by, view)) return true;
    }
    return false;
  });
}

/** Alle Linien höchstens etwa `px` Pixel neben einer Stelle der Karte, in der Reihenfolge der Liste. */
export function shapesAt(shapes: Shape[], x: number, y: number, zoom: number, px: number): Shape[] {
  const r = px / 2 ** zoom;
  return shapes.filter((s) => inView(s, { x0: x - r, y0: y - r, x1: x + r, y1: y + r }));
}

/** Punkte weglassen, die beim Zoom weniger als `px` Pixel vom letzten entfernt sind; Anfang und Ende bleiben. */
export function thinForZoom(l: Float64Array, zoom: number, px = 3): Float64Array {
  const min = (px / 2 ** zoom) ** 2;
  const out = [l[0]!, l[1]!];
  let x = l[0]!;
  let y = l[1]!;
  for (let i = 2; i < l.length; i += 2) {
    const dx = l[i]! - x;
    const dy = l[i + 1]! - y;
    if (i < l.length - 2 && dx * dx + dy * dy < min) continue;
    x = l[i]!;
    y = l[i + 1]!;
    out.push(x, y);
  }
  return Float64Array.from(out);
}

// ---------------------------------------------------------------------------------------------------------
// Heatmap

type Stop = [at: number, r: number, g: number, b: number, a: number];

/** Farbverlauf (Uli, 02.01.2027): hell von Hell- bis Dunkelblau, dunkel von Dunkelblau bis fast Weiß. */
export const RAMPS: Record<"light" | "dark", Stop[]> = {
  light: [
    [0, 125, 190, 240, 0.6],
    [0.35, 45, 130, 220, 0.8],
    [0.7, 20, 70, 170, 0.94],
    [1, 10, 20, 85, 1],
  ],
  dark: [
    [0, 25, 70, 150, 0.6],
    [0.35, 30, 115, 230, 0.82],
    [0.7, 85, 190, 255, 0.94],
    [1, 232, 249, 255, 1],
  ],
};

/** Ausschnitt in Bildpunkten: Pixel = Weltkoordinate · `scale` − (`ox`, `oy`). */
export interface Frame {
  w: number;
  h: number;
  scale: number;
  ox: number;
  oy: number;
}

/**
 * Zahl der Aktivitäten je Bildpunkt, Linien vier Pixel breit. Jede Aktivität zählt je Punkt höchstens einmal, auch bei
 * mehreren Runden. Bewusst selbst gezählt: Addierte Canvas-Farben runden halb bedeckte Pixel und zählen dort doppelt.
 */
export function countPixels(activities: Float64Array[][], { w, h, scale, ox, oy }: Frame): Uint16Array {
  const counts = new Uint16Array(w * h);
  const seen = new Uint32Array(w * h);
  let id = 0;
  const mark = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = y * w + x;
    if (seen[i] === id) return;
    seen[i] = id;
    counts[i]!++;
  };
  for (const lines of activities) {
    id++;
    for (const l of lines) {
      let x0 = l[0]! * scale - ox;
      let y0 = l[1]! * scale - oy;
      for (let i = 2; i < l.length; i += 2) {
        const x1 = l[i]! * scale - ox;
        const y1 = l[i + 1]! * scale - oy;
        // Runder Anschluss am Knick: 4 × 4 Pixel ohne Ecken
        const cx = Math.round(x1);
        const cy = Math.round(y1);
        for (let k = -2; k < 2; k++) for (let j = -2; j < 2; j++) if ((k + 0.5) ** 2 + (j + 0.5) ** 2 < 4) mark(cx + k, cy + j);
        // Entlang der längeren Achse je Pixel ein Querstrich, schräg entsprechend länger
        const flat = Math.abs(x1 - x0) >= Math.abs(y1 - y0);
        const [a0, b0, a1, b1] = flat ? [x0, y0, x1, y1] : [y0, x0, y1, x1];
        const slope = a1 === a0 ? 0 : (b1 - b0) / (a1 - a0);
        const half = 2 * Math.sqrt(1 + slope * slope);
        const from = Math.max(0, Math.round(Math.min(a0, a1)));
        const to = Math.min((flat ? w : h) - 1, Math.round(Math.max(a0, a1)));
        for (let a = from; a <= to; a++) {
          const b = b0 + (a + 0.5 - a0) * slope;
          const end = Math.round(b + half);
          for (let c = Math.round(b - half); c < end; c++) if (flat) mark(a, c);
            else mark(c, a);
        }
        x0 = x1;
        y0 = y1;
      }
    }
  }
  return counts;
}

/** Platz im Verlauf (0 bis 1): logarithmisch, damit 1 und 5 Aktivitäten sich deutlicher unterscheiden als 100 und 105. */
export function heat(count: number, max: number): number {
  return max <= 1 ? 1 : Math.log(count) / Math.log(max);
}

export function rampColor(ramp: Stop[], at: number): [number, number, number, number] {
  const i = Math.max(1, ramp.findIndex((s) => s[0] >= at));
  const a = ramp[i - 1]!;
  const b = ramp[i]!;
  const t = Math.min(1, Math.max(0, (at - a[0]) / (b[0] - a[0])));
  const mix = (k: 1 | 2 | 3 | 4) => a[k] + (b[k] - a[k]) * t;
  return [mix(1), mix(2), mix(3), mix(4)];
}

/** CSS-Verlauf der Legende. */
export function rampCss(ramp: Stop[]): string {
  return `linear-gradient(to right, ${ramp.map(([at, r, g, b, a]) => `rgb(${r} ${g} ${b} / ${a}) ${at * 100}%`).join(", ")})`;
}
