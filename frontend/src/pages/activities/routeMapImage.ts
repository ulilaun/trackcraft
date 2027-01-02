// Kartenbild der 3D-Ansicht: ruhig in TrackCraft-Farben aus Vektorkacheln oder die volle OpenStreetMap-Karte aus Bildkacheln (#128, RFC-0020 „Karte und Relief“).
import { API_BASE, ApiError, OfflineError } from "../../api/client";
import { latOf, lonOf, xOf, yOf, type Box, type Frame } from "./routeMapModel";
import { decodeTile, type TileFeature, type TileLayer } from "./vectorTile";

const LAYERS = ["landcover", "landuse", "water", "waterway", "building", "transportation"] as const;
const MAX_ZOOM = 14;
/** Bis hierher gibt es die Bildkacheln von OpenStreetMap. */
export const MAX_RASTER_ZOOM = 19;
/** Zugleich angefragte Kacheln; mehr als vier lädt der Server ohnehin nicht nebeneinander. */
const PARALLEL = 6;

export interface TileRef {
  z: number;
  x: number;
  y: number;
}
export interface LoadedTile extends TileRef {
  layers: Map<string, TileLayer>;
}

/** Bildkachel der OpenStreetMap-Karte. */
export interface RasterTile extends TileRef {
  image: HTMLImageElement;
}
export type MapTiles = { vector: LoadedTile[] } | { raster: RasterTile[] };

const mercator = (lat: number) => (1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2;

const latitude = (v: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * v))) * 180) / Math.PI;

/** Kacheln für den Ausschnitt, so genau, dass auf die lange Seite höchstens etwa `across` kommen. */
export function tilesFor(f: Frame, b: Box, across: number, maxZoom = MAX_ZOOM): TileRef[] {
  const [west, east] = [(lonOf(f, b.x0) + 180) / 360, (lonOf(f, b.x1) + 180) / 360];
  const [north, south] = [mercator(latOf(f, b.y1)), mercator(latOf(f, b.y0))];
  const z = Math.min(maxZoom, Math.max(0, Math.floor(Math.log2(across / Math.max(east - west, south - north)))));
  const n = 2 ** z;
  const range = (a: number, c: number) => {
    const first = Math.max(0, Math.floor(a * n));
    return Array.from({ length: Math.min(n - 1, Math.floor(c * n)) - first + 1 }, (_, i) => first + i);
  };
  return range(west, east).flatMap((x) => range(north, south).map((y) => ({ z, x, y })));
}

async function loadTile(t: TileRef, signal?: AbortSignal): Promise<LoadedTile> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/map/tiles/${t.z}/${t.x}/${t.y}`, { cache: "no-store", signal });
  } catch (e) {
    throw new OfflineError(String(e));
  }
  if (res.status === 204) return { ...t, layers: new Map() };
  if (!res.ok) throw new ApiError(res.status, res.status === 409 ? "map_tiles_missing" : "map_tiles_unavailable", res.statusText);
  return { ...t, layers: decodeTile(new Uint8Array(await res.arrayBuffer()), LAYERS) };
}

/** Bildkachel direkt vom Kartendienst wie in den übrigen Karten (`[maps] tile_url`); ohne CORS nähme WebGL sie nicht an. */
function loadImage(t: TileRef, url: string): Promise<RasterTile> {
  return new Promise((done, fail) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => done({ ...t, image });
    image.onerror = () => fail(new OfflineError("tile"));
    image.src = url.replace("{z}", String(t.z)).replace("{x}", String(t.x)).replace("{y}", String(t.y)).replace("{s}", "a").replace("{r}", "");
  });
}

export const loadVectorTiles = async (tiles: readonly TileRef[], signal?: AbortSignal): Promise<MapTiles> => ({ vector: await loadAll(tiles, (t) => loadTile(t, signal)) });
export const loadRasterTiles = async (tiles: readonly TileRef[], url: string, signal?: AbortSignal): Promise<MapTiles> => ({
  raster: await loadAll(tiles, (t) => {
    signal?.throwIfAborted();
    return loadImage(t, url);
  }),
});

/** Lädt alle Kacheln; der erste Fehler bricht ab. */
async function loadAll<T>(tiles: readonly TileRef[], load: (t: TileRef) => Promise<T>): Promise<T[]> {
  const out: T[] = [];
  let next = 0;
  const worker = async () => {
    while (next < tiles.length) {
      const i = next++;
      try {
        out[i] = await load(tiles[i]!);
      } catch (e) {
        next = tiles.length;
        throw e;
      }
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return out;
}

const COLORS = {
  light: { land: "#f1f3ec", wood: "#cfe0cb", grass: "#e2ebd5", rock: "#e6e4de", farm: "#f0ecd9", town: "#e3e2e4", sand: "#f2e7c4", water: "#9fcbe6", building: "#cfccd0", casing: "#b9b6ad", road: "#ffffff", path: "#b8ae9c" },
  // etwas heller als der Hintergrund des Fensters, sonst säuft das Relief darin ab
  dark: { land: "#2f4156", wood: "#274c50", grass: "#324d5a", rock: "#414e62", farm: "#394958", town: "#414f66", sand: "#545a63", water: "#122b47", building: "#53647e", casing: "#1d2b3c", road: "#8b9dba", path: "#5c6e89" },
};
type Palette = (typeof COLORS)["light"];
const AREA: Record<string, keyof Palette> = { wood: "wood", grass: "grass", farmland: "farm", rock: "rock", ice: "rock", sand: "sand", residential: "town" };
/** Strichbreiten bei 9 m je Bildpunkt. */
const ROAD: Record<string, number> = { motorway: 9, trunk: 9, primary: 8, secondary: 7, tertiary: 6, minor: 3.2, service: 2, track: 1.3, path: 1.1 };
/** Ab hier (Meter je Bildpunkt) lohnen sich Häuser, Zufahrten und Pfade. */
const DETAIL_MPP = 5;

/** Zeichnet den Ausschnitt auf die ganze Fläche von `c`, Norden oben. */
export function paintMap(c: CanvasRenderingContext2D, f: Frame, b: Box, tiles: readonly LoadedTile[], dark: boolean): void {
  const { width: w, height: h } = c.canvas;
  const colors = dark ? COLORS.dark : COLORS.light;
  const mpp = (b.x1 - b.x0) / w;
  const detail = mpp < DETAIL_MPP;
  const grow = Math.min(2, Math.max(0.35, (9 / mpp) ** 0.43));
  c.fillStyle = colors.land;
  c.fillRect(0, 0, w, h);
  c.lineJoin = c.lineCap = "round";

  const X = (u: number) => ((xOf(f, u * 360 - 180) - b.x0) / (b.x1 - b.x0)) * w;
  const Y = (v: number) => ((b.y1 - yOf(f, latitude(v))) / (b.y1 - b.y0)) * h;
  let trace: (g: TileFeature) => void = () => {};
  const each = (names: readonly string[], draw: (g: TileFeature) => void) => {
    for (const t of tiles) {
      const n = 2 ** t.z;
      const [x0, x1, y0, y1] = [X(t.x / n), X((t.x + 1) / n), Y(t.y / n), Y((t.y + 1) / n)];
      c.save();
      // Kacheln überlappen am Rand; zugeschnitten stoßen sie aneinander
      c.beginPath();
      c.rect(x0 - 0.5, y0 - 0.5, x1 - x0 + 1, y1 - y0 + 1);
      c.clip();
      for (const name of names) {
        const layer = t.layers.get(name);
        if (!layer) continue;
        trace = (g) => {
          c.beginPath();
          for (const p of g.paths) {
            for (let i = 0; i < p.length; i += 2) {
              const x = X((t.x + p[i]! / layer.extent) / n);
              const y = Y((t.y + p[i + 1]! / layer.extent) / n);
              if (i) c.lineTo(x, y);
              else c.moveTo(x, y);
            }
            if (g.type === 3) c.closePath();
          }
        };
        layer.features.forEach(draw);
      }
      c.restore();
    }
  };
  const fill = (g: TileFeature, color: string) => {
    if (g.type !== 3) return;
    c.fillStyle = color;
    trace(g);
    c.fill("evenodd");
  };

  each(["landcover", "landuse"], (g) => {
    const color = AREA[g.kind];
    if (color) fill(g, colors[color]);
  });
  each(["water"], (g) => fill(g, colors.water));
  each(["waterway"], (g) => {
    c.strokeStyle = colors.water;
    c.lineWidth = grow;
    trace(g);
    c.stroke();
  });
  if (detail) each(["building"], (g) => fill(g, colors.building));
  // Erst alle Ränder, dann die Fahrbahnen: so verbinden sich Kreuzungen
  for (const casing of [true, false])
    each(["transportation"], (g) => {
      const width = ROAD[g.kind];
      const thin = g.kind === "path" || g.kind === "track";
      if (!width || g.type !== 2 || (casing && thin) || (!detail && (g.kind === "path" || g.kind === "service"))) return;
      c.setLineDash(thin ? [5, 4] : []);
      c.strokeStyle = casing ? colors.casing : thin ? colors.path : colors.road;
      c.lineWidth = width * grow + (casing ? 2 * Math.min(1, grow) : 0);
      trace(g);
      c.stroke();
    });
  c.setLineDash([]);
}

/** Setzt die Bildkacheln zusammen; innerhalb einer Kachel ist die Verzerrung der Mercator-Karte unsichtbar klein. */
function paintRaster(c: CanvasRenderingContext2D, f: Frame, b: Box, tiles: readonly RasterTile[]): void {
  const { width: w, height: h } = c.canvas;
  c.fillStyle = COLORS.light.land;
  c.fillRect(0, 0, w, h);
  c.imageSmoothingQuality = "high";
  const X = (u: number) => ((xOf(f, u * 360 - 180) - b.x0) / (b.x1 - b.x0)) * w;
  const Y = (v: number) => ((b.y1 - yOf(f, latitude(v))) / (b.y1 - b.y0)) * h;
  for (const t of tiles) {
    const n = 2 ** t.z;
    // Auf ganze Bildpunkte, damit zwischen den Kacheln keine Fugen bleiben
    const [x0, x1, y0, y1] = [X(t.x / n), X((t.x + 1) / n), Y(t.y / n), Y((t.y + 1) / n)].map(Math.round) as [number, number, number, number];
    c.drawImage(t.image, x0, y0, x1 - x0, y1 - y0);
  }
}

/** Kartenbild als Canvas mit höchstens `side` Bildpunkten Kantenlänge; `null`, wo der Browser kein Canvas hat. */
export function mapImage(f: Frame, b: Box, tiles: MapTiles, dark: boolean, side: number): HTMLCanvasElement | null {
  const canvas = document.createElement("canvas");
  const [w, h] = [b.x1 - b.x0, b.y1 - b.y0];
  canvas.width = Math.round((side * w) / Math.max(w, h));
  canvas.height = Math.round((side * h) / Math.max(w, h));
  const c = canvas.getContext("2d");
  if (!c) return null;
  if ("raster" in tiles) paintRaster(c, f, b, tiles.raster);
  else paintMap(c, f, b, tiles.vector, dark);
  return canvas;
}
