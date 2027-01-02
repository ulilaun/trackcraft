// Karte in der 3D-Ansicht (#128, RFC-0020 „Karte und Relief“): Strecke auf Relief, flacher Karte oder Raster, drehbar.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ApiError, apiGet, type MapReliefResponse } from "../../api/client";
import { secondaryButton } from "../../components/Dialog";
import { useIsDark } from "../../hooks/useTheme";
import { t } from "../../i18n";
import { SELECTION } from "../../utils/selection";
import { pan, positions, project, repeated, turn, zoomBy, type Camera, type Measure } from "./elevationBandModel";
import { gradeColor } from "./elevationProfileModel";
import { createMapGl, type MapGl, type Rgb } from "./routeMapGl";
import { MAX_RASTER_ZOOM, loadRasterTiles, loadVectorTiles, mapImage, tilesFor, type MapTiles } from "./routeMapImage";
import { around, degrees, fitScale, frameOf, ground, hidden, raster, startCamera, wider, type Box, type Ground, type MapSettings, type Place3 } from "./routeMapModel";
import { shorten } from "./ElevationProfileViews";
import { routeOf, sceneOf, type RouteData, type Scene } from "./routeMapScene";

/** Platz für die Namen über der Strecke und der Rand ringsum, in Bildpunkten. */
const HEADROOM = 84;
const MARGIN = 30;
/** So hoch ragen die Namen mindestens heraus; stoßen zwei zusammen, rückt der unwichtigere stufenweise höher. */
const LIFT = 46;
const LIFT_STEP = 20;
const LIFTS = 4;
/** So nah am Zeiger liegt eine Stelle der Strecke, damit sie gilt. */
const REACH_PX = 30;
/** Punkte der Höhenraster: genauer Ausschnitt und Umgebung. */
const CELLS = 160_000;
const OUTER_CELLS = 40_000;
/** Umgebung der flachen Karte, als Vielfaches der Größe des Ausschnitts je Seite. */
const OUTER = 1.5;

const NO_TILES: MapTiles = { vector: [] };

interface Props extends RouteData {
  width: number;
  height: number;
  settings: MapSettings;
  /** Adresse der OpenStreetMap-Bildkacheln. */
  tileUrl: string;
  exaggeration: number;
  /** Ausgewählte Stelle der Strecke, in allen Ansichten dieselbe. */
  cursor: number | null;
  onCursor: (i: number | null) => void;
  /** Ausgewähltes Segment, Indizes in den Profilpunkten. */
  segment: { name: string; from: number; to: number } | null;
  /** Knöpfe unten links und Quellen unten rechts. */
  controls: ReactNode;
  credits: ReactNode;
}

const reliefPath = (b: { west: number; south: number; east: number; north: number }, r: { columns: number; rows: number }, download: boolean) =>
  `/map/relief?${new URLSearchParams({ ...Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.toFixed(6)])), columns: String(r.columns), rows: String(r.rows), download: String(download) })}`;

export function RouteMap({ pts, ele, places, climb, climbs, all, start, finish, width, height, settings, tileUrl, exaggeration, cursor, onCursor, segment, controls, credits }: Props) {
  const themeDark = useIsDark();
  // Die OpenStreetMap-Karte ist immer hell
  const osm = settings.style === "osm";
  const dark = themeDark && !osm;
  const pos = useMemo(() => positions(pts)!, [pts]);
  const frame = useMemo(() => frameOf(pts)!, [pts]);
  const repeats = useMemo(() => repeated(pts, pos), [pts, pos]);
  const route = useMemo(() => routeOf({ pts, ele, places, climb, climbs, all, start, finish }, pos, repeats), [pts, ele, places, climb, climbs, all, start, finish, pos, repeats]);
  const { from, to } = route;
  const box = useMemo(() => around(pos.slice(from, to + 1)), [pos, from, to]);

  // Höhen und Kartenbild; ohne Gelände fragt das Fenster nach nichts
  const area = settings.terrain === "none" ? null : degrees(frame, box);
  const mapped = area != null;
  const wanted = settings.terrain === "relief";
  const load = (path: string | null) => ({
    queryKey: ["map", "relief", path],
    queryFn: () => apiGet<MapReliefResponse>(path!),
    enabled: path != null,
    retry: false,
    staleTime: Infinity,
  });
  // Nur das Relief lädt fehlende Höhen nach; für die Schummerung der flachen Karte sind gut 40 MB je Kachel zu viel
  const heights = useQuery(load(area && reliefPath(area, raster(box, CELLS), wanted)));
  const innerHeights = heights.data?.data.heights;
  const inner = useMemo(() => (innerHeights && mapped ? ground(box, raster(box, CELLS), innerHeights) : null), [innerHeights, box, mapped]);
  const waiting = wanted && mapped && heights.isPending;
  const shape = wanted && inner ? "relief" : settings.track === "flat" ? "low" : "body";
  const outerBox = useMemo(() => wider(box, OUTER), [box]);
  const outerArea = shape === "relief" || waiting || !area ? null : degrees(frame, outerBox);
  const surrounded = outerArea != null;
  const outerHeights = useQuery(load(outerArea && reliefPath(outerArea, raster(outerBox, OUTER_CELLS), false)));
  const outerGrid = outerHeights.data?.data.heights;
  const outer = useMemo(() => (surrounded ? { box: outerBox, ground: outerGrid ? ground(outerBox, raster(outerBox, OUTER_CELLS), outerGrid) : null } : null), [surrounded, outerBox, outerGrid]);

  const tiles = (b: Box, across: number, on: boolean) => {
    const list = on ? tilesFor(frame, b, osm ? across + 2 : across, osm ? MAX_RASTER_ZOOM : undefined) : [];
    return {
      queryKey: ["map", "tiles", osm ? tileUrl : "vector", list.map((x) => `${x.z}/${x.x}/${x.y}`).join(" ")],
      queryFn: ({ signal }: { signal: AbortSignal }) => (osm ? loadRasterTiles(list, tileUrl, signal) : loadVectorTiles(list, signal)),
      enabled: on,
      retry: false,
      staleTime: Infinity,
      gcTime: 60_000,
    };
  };
  const innerTiles = useQuery(tiles(box, 7, mapped));
  const outerTiles = useQuery(tiles(outerBox, 5, surrounded));

  const scene = useMemo(() => (waiting ? null : sceneOf(route, ele, box, shape, mapped, inner, width)), [waiting, route, ele, box, shape, mapped, inner, width]);

  // Je Ausschnitt und Darstellung ein eigener Blickwinkel: wer umschaltet und zurückkehrt, findet ihn wieder
  const view = `${from}-${to}-${waiting ? "relief" : shape}`;
  const first = useMemo(() => {
    const single = climb != null || all;
    const [a, b] = ele[from]! <= ele[to]! ? [pos[from]!, pos[to]!] : [pos[to]!, pos[from]!];
    return startCamera(shape === "low", single ? { from: a, to: b } : null);
  }, [climb, all, ele, pos, from, to, shape]);
  const [cameras, setCameras] = useState<Record<string, Camera>>({});
  const camera = cameras[view] ?? first;
  const setCamera = (f: (c: Camera) => Camera) => setCameras((old) => ({ ...old, [view]: f(old[view] ?? first) }));
  const reset = () => setCameras((old) => Object.fromEntries(Object.entries(old).filter(([k]) => k !== view)));

  /** Fester Maßstab: beim Drehen wird nichts größer oder kleiner. */
  const scale = useMemo(() => {
    if (!scene) return 1;
    const mid = middle(height);
    const room = { side: width / 2 - MARGIN, up: mid - HEADROOM, down: height - mid - MARGIN };
    const at = (azimuth: number) => fitScale({ ...first, azimuth }, outline(scene), scene.center, exaggeration, room);
    const here = at(first.azimuth);
    // Passt in jede Richtung, solange das am Anfang nicht zu klein wirkt
    return scene.shape === "low" ? here : Math.max(0.9 * here, Math.min(here, ...[1, 2, 3].map((k) => at(first.azimuth + (k * Math.PI) / 4))));
  }, [scene, first, width, height, exaggeration]);

  /** Ausgewähltes Segment in Stützstellen. */
  const mark = useMemo(() => {
    if (!segment || segment.to <= from || segment.from >= to) return null;
    const at = (i: number) => Math.min(route.idx.length - 1, Math.max(0, Math.round((i - from) / route.step)));
    return { name: segment.name, from: at(segment.from), to: at(segment.to) };
  }, [segment, route, from, to]);

  const canvas = useRef<HTMLCanvasElement | null>(null);
  const overlay = useRef<HTMLCanvasElement>(null);
  /** `undefined`, solange das Canvas fehlt; `null` ohne WebGL 2. */
  const [gl, setGl] = useState<MapGl | null | undefined>(undefined);
  const attach = useCallback((el: HTMLCanvasElement | null) => {
    canvas.current = el;
    if (!el) return;
    setGl(createMapGl(el));
    el.addEventListener("webglcontextlost", (e) => e.preventDefault());
    el.addEventListener("webglcontextrestored", () => setGl(createMapGl(el)));
  }, []);

  useEffect(() => {
    if (!gl || !scene) return;
    gl.setScene(scene, outer, { top: rgb("--tc-profile-top"), bottom: rgb("--tc-profile-bottom"), rim: rgb("--tc-profile-rim"), line: rgb("--tc-muted"), selected: hexRgb(SELECTION.line), dark, road: roadColors(scene.route.grades) });
  }, [gl, scene, outer, dark, themeDark]);
  useEffect(() => {
    gl?.setMark(mark);
  }, [gl, scene, outer, dark, themeDark, mark]);
  // Bis die Kacheln da sind, steht dort die Farbe des Landes
  const side = width < 600 ? 2048 : 2560;
  useEffect(() => {
    gl?.setImage("ground", mapped ? mapImage(frame, box, innerTiles.data ?? NO_TILES, dark, innerTiles.data ? side : 4) : null);
  }, [gl, mapped, frame, box, innerTiles.data, dark, side]);
  useEffect(() => {
    gl?.setImage("outer", surrounded ? mapImage(frame, outerBox, outerTiles.data ?? NO_TILES, dark, outerTiles.data ? side : 4) : null);
  }, [gl, surrounded, frame, outerBox, outerTiles.data, dark, side]);
  const [turning, setTurning] = useState(false);
  const eye = useMemo(
    () => scene && { width, height, camera, scale: scale * camera.zoom, exaggeration, pivot: { x: scene.center.x + camera.x, y: scene.center.y + camera.y, z: scene.center.z + camera.z }, mid: middle(height) },
    [scene, width, height, camera, scale, exaggeration],
  );
  useEffect(() => {
    if (gl && eye) gl.draw(eye);
  }, [gl, eye, outer, dark, themeDark, mark, mapped, surrounded, innerTiles.data, outerTiles.data, frame, box, outerBox, side]);
  useEffect(() => {
    const c = overlay.current?.getContext("2d");
    if (c && scene && eye) annotate(c, scene, eye, cursor, turning, mark);
  }, [scene, eye, cursor, turning, mark, themeDark]);

  const measure: Measure = { scale, exaggeration, reach: scene?.reach ?? { x: 0, y: 0, z: 0 } };
  const latest = useRef({ measure, setCamera });
  useEffect(() => {
    latest.current = { measure, setCamera };
  });
  // Mausrad vergrößert, statt das Fenster zu scrollen; React meldet `wheel` passiv an, darum hier von Hand.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const at = { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - middle(r.height) };
      // Firefox meldet Zeilen statt Bildpunkte
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      const { measure: m, setCamera: set } = latest.current;
      set((c) => zoomBy(c, Math.exp(-dy * 0.0015), at, m));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  /** Nächste sichtbare Stelle der Strecke am Zeiger: Stützstelle, Abstand im Bild und Tiefe hinter dem Drehpunkt. */
  const near = (px: number, py: number): { j: number; away: number; depth: number } | null => {
    if (!scene || !eye) return null;
    const place = projector(eye);
    let best: { j: number; away: number; depth: number } | null = null;
    for (const j of scene.route.parts) {
      const [x, y, depth] = place(scene.road[j]!);
      let away = Math.hypot(px - x, py - y);
      if (scene.shape === "body" && py > y) {
        const foot = place({ ...scene.road[j]!, z: scene.base })[1];
        away = Math.hypot(px - x, Math.max(0, py - foot));
      }
      if (away > REACH_PX) continue;
      // bei gleichem Abstand zählt, was vorn steht
      const better = !best || away < best.away - 0.5 || (away < best.away + 0.5 && depth < best.depth);
      if (better && !(scene.shape === "relief" && hidden(scene.ground!, camera, exaggeration, scene.road[j]!))) best = { j, away, depth };
    }
    return best;
  };
  const point = (e: PointerEvent<HTMLCanvasElement>): [number, number] => {
    const r = e.currentTarget.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const pick = (e: PointerEvent<HTMLCanvasElement>) => {
    const hit = near(...point(e));
    onCursor(hit && scene ? scene.route.idx[hit.j]! : null);
  };
  /** Liegt die angefasste Stelle hinter dem Drehpunkt? Dann muss sich die Ansicht andersherum drehen, damit sie ihm folgt. */
  const behind = (px: number, py: number): boolean => {
    if (!scene || !eye) return false;
    const depth = near(px, py)?.depth ?? (eye.mid - py) / eye.scale / Math.sin(camera.tilt);
    return depth > 0.15 * Math.max(scene.reach.x, scene.reach.y);
  };

  // Ein Finger oder die linke Maustaste dreht; rechte Taste, Umschalttaste oder zwei Finger verschieben, zwei Finger vergrößern zugleich
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ move: boolean; sign: 1 | -1; far: number }>({ move: false, sign: 1, far: 0 });
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const move = e.button === 2 || e.shiftKey || touches.current.size > 1;
    drag.current = { move, sign: !move && behind(...point(e)) ? -1 : 1, far: touches.current.size > 1 ? Infinity : 0 };
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const before = touches.current.get(e.pointerId);
    if (!before) {
      if (e.pointerType !== "touch") pick(e);
      return;
    }
    const now = { x: e.clientX, y: e.clientY };
    const other = [...touches.current].find(([id]) => id !== e.pointerId)?.[1];
    touches.current.set(e.pointerId, now);
    const [dx, dy] = [now.x - before.x, now.y - before.y];
    drag.current.far += Math.hypot(dx, dy);
    if (other) {
      const r = e.currentTarget.getBoundingClientRect();
      const was = Math.hypot(before.x - other.x, before.y - other.y);
      const is = Math.hypot(now.x - other.x, now.y - other.y);
      const at = { x: (now.x + other.x) / 2 - r.left - r.width / 2, y: (now.y + other.y) / 2 - r.top - middle(r.height) };
      // die Mitte zwischen den Fingern bewegt sich halb so weit wie der eine Finger
      setCamera((c) => {
        const moved = pan(c, dx / 2, dy / 2, measure);
        return was > 0 && is > 0 ? zoomBy(moved, is / was, at, measure) : moved;
      });
    } else if (drag.current.move) setCamera((c) => pan(c, dx, dy, measure));
    else {
      const { sign } = drag.current;
      setTurning(true);
      setCamera((c) => turn(c, sign * dx, dy));
    }
  };
  const up = (e: PointerEvent<HTMLCanvasElement>) => {
    touches.current.delete(e.pointerId);
    // Antippen ohne zu ziehen wählt die Stelle, am Handy der einzige Weg
    if (e.type === "pointerup" && drag.current.far < 6) pick(e);
    // Nach zwei Fingern verschiebt der letzte weiter, statt plötzlich zu drehen
    if (touches.current.size === 0) setTurning(false);
  };
  const key = (e: KeyboardEvent) => {
    const step = (dx: number, dy: number) => (c: Camera) => (e.shiftKey ? pan(c, 3 * dx, 3 * dy, measure) : turn(c, dx, dy));
    const by: Record<string, (c: Camera) => Camera> = {
      ArrowLeft: step(-20, 0),
      ArrowRight: step(20, 0),
      ArrowUp: step(0, -20),
      ArrowDown: step(0, 20),
      "+": (c) => zoomBy(c, 1.2),
      "-": (c) => zoomBy(c, 1 / 1.2),
    };
    const f = by[e.key];
    if (!f && e.key !== "0") return;
    e.preventDefault();
    if (f) setCamera(f);
    else reset();
  };

  const note = gl === null ? t("elevationProfile.map.noWebgl") : status(settings, mapped, waiting, heights, innerTiles);
  return (
    <div className="relative overflow-hidden rounded-lg bg-card-2" style={{ width, height, ["--map-height" as string]: `${height}px` }}>
      <canvas
        ref={attach}
        style={{ width, height }}
        className="block cursor-grab touch-none select-none active:cursor-grabbing"
        role="img"
        aria-label={t("elevationProfile.map.aria")}
        tabIndex={0}
        data-testid="route-map"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onPointerLeave={(e) => e.pointerType !== "touch" && onCursor(null)}
        onContextMenu={(e) => e.preventDefault()}
        onDoubleClick={reset}
        onKeyDown={key}
      />
      <canvas ref={overlay} style={{ width, height }} className="pointer-events-none absolute inset-0" aria-hidden />
      {note && (
        <p role="status" className="absolute left-2 right-2 top-2 w-fit max-w-md rounded-lg border border-line bg-card px-2.5 py-1.5 text-xs shadow">
          {note}
        </p>
      )}
      <div className="absolute bottom-2 left-2 flex items-center gap-2">
        {controls}
        {view in cameras && (
          <button type="button" className={`${secondaryButton} min-h-11 text-sm shadow-md`} onClick={reset}>
            {t("elevationProfile.map.reset")}
          </button>
        )}
      </div>
      {credits}
    </div>
  );
}

/** Was gerade lädt oder fehlt; eine Meldung genügt, das Gelände geht vor. */
function status(
  s: MapSettings,
  mapped: boolean,
  waiting: boolean,
  heights: { data?: MapReliefResponse; error: Error | null },
  tiles: { isPending: boolean; error: Error | null },
): string | null {
  if (s.terrain === "none") return null;
  if (!mapped) return t("elevationProfile.map.noArea");
  if (waiting) return t("elevationProfile.map.loadingRelief");
  if (s.terrain === "relief") {
    const state = heights.error ? "unavailable" : heights.data?.data.status;
    if (state && state !== "ok") return t(`elevationProfile.map.relief.${state}`);
  }
  if (tiles.error) return t(tiles.error instanceof ApiError && tiles.error.status === 409 ? "elevationProfile.map.tiles.disabled" : "elevationProfile.map.tiles.unavailable");
  return tiles.isPending ? t("elevationProfile.map.loading") : null;
}

/** Höhe des Drehpunkts im Bild: etwas unter der Mitte, oben brauchen die Namen Platz. */
const middle = (height: number) => height / 2 + (HEADROOM - MARGIN) / 2;

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const hexRgb = (hex: string) => [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) || 0) / 255) as unknown as Rgb;
const rgb = (name: string) => hexRgb(css(name));
function roadColors(grades: readonly number[]): Rgb[] {
  const known = new Map<string, Rgb>();
  return grades.map((g) => {
    const color = gradeColor(g);
    if (!known.has(color)) known.set(color, rgb(color.slice(4, -1)));
    return known.get(color)!;
  });
}

/** Was anfangs ins Bild passen muss: die Strecke, beim Körper bis zum Boden. */
function* outline(s: Scene): Generator<Place3> {
  if (!s.edges) return yield* s.road;
  for (const edge of [s.edges.left, s.edges.right])
    for (let j = 0; j < edge.length; j++) {
      yield { ...edge[j]!, z: s.road[j]!.z };
      yield { ...edge[j]!, z: s.base };
    }
}

interface View {
  width: number;
  height: number;
  camera: Camera;
  scale: number;
  exaggeration: number;
  pivot: Place3;
  mid: number;
}

/** Bildpunkt und Tiefe hinter dem Drehpunkt (Meter) zu einer Stelle. */
function projector(v: View): (p: Place3) => [number, number, number] {
  const o = project(v.camera, v.pivot.x, v.pivot.y, v.pivot.z * v.exaggeration);
  return (p) => {
    const q = project(v.camera, p.x, p.y, p.z * v.exaggeration);
    return [v.width / 2 + (q[0] - o[0]) * v.scale, v.mid + (q[1] - o[1]) * v.scale, q[2] - o[2]];
  };
}

/** Namen, ausgewähltes Segment, ausgewählte Stelle, Drehpunkt und Norden über der Karte. */
function annotate(c: CanvasRenderingContext2D, s: Scene, v: View, cursor: number | null, turning: boolean, mark: { name: string; from: number; to: number } | null) {
  const { width: w, height: h, mid } = v;
  const ratio = window.devicePixelRatio || 1;
  c.canvas.width = Math.round(w * ratio);
  c.canvas.height = Math.round(h * ratio);
  c.setTransform(ratio, 0, 0, ratio, 0, 0);
  const place = projector(v);
  const relief: Ground | null = s.shape === "relief" ? s.ground : null;
  const covered = (p: Place3) => relief != null && hidden(relief, v.camera, v.exaggeration, p);
  const ink = css("--tc-text");
  const halo = css("--tc-card");
  c.lineCap = "round";
  c.lineJoin = "round";
  c.textAlign = "center";
  c.textBaseline = "alphabetic";
  const both = (path: () => void, thin: number, wide: number) => {
    for (const [style, width] of [[halo, wide], [ink, thin]] as const) {
      c.strokeStyle = style;
      c.lineWidth = width;
      c.beginPath();
      path();
      c.stroke();
    }
  };
  const label = (text: string, x: number, y: number) => {
    c.strokeStyle = halo;
    c.fillStyle = ink;
    c.lineWidth = 4;
    c.strokeText(text, x, y);
    c.fillText(text, x, y);
  };

  const boxes: [x: number, half: number, y: number][] = [];
  // Erst alle Linien, dann die Namen, damit keine Linie durch einen Namen läuft
  const texts: (() => void)[] = [];
  const segment = mark && { name: shorten(mark.name, 30), j: Math.round((mark.from + mark.to) / 2), bold: true, selected: true };
  for (const n of segment ? [segment, ...s.route.names] : s.route.names) {
    const p = { ...s.road[n.j]! };
    const [x, y] = place(p);
    if (x < 0 || x > w || y < 0 || y > h) continue;
    // Hinter einem Berg beginnt die Linie erst dort, wo sie über ihn ragt
    const behind = covered(p);
    if (behind) for (let k = 0; k < 60 && covered(p); k++) p.z += (relief!.hi - relief!.lo) / 50 + 1;
    const foot = behind ? place(p)[1] : y;
    c.font = `${n.bold ? 700 : 500} 13px system-ui, sans-serif`;
    const half = c.measureText(n.name).width / 2;
    const at = Math.min(Math.max(x, half + 6), w - half - 6);
    const free = (u: number) => u > 14 && !boxes.some(([b, r, o]) => Math.abs(b - at) < r + half + 8 && Math.abs(o - u) < 18);
    const from = Math.min(y - LIFT, foot - LIFT_STEP);
    // Nah am oberen Rand darf der Name auch tiefer stehen
    const text = [...Array.from({ length: LIFTS }, (_, k) => from - k * LIFT_STEP), from + LIFT_STEP].find(free);
    if (text == null) continue;
    boxes.push([at, half, text]);
    both(() => {
      c.moveTo(x, foot);
      c.lineTo(x, text + 5);
    }, 1.4, 3.5);
    if (!behind) {
      c.fillStyle = ink;
      c.beginPath();
      c.arc(x, y, 2.6, 0, 2 * Math.PI);
      c.fill();
    }
    const { font } = c;
    texts.push(() => {
      c.font = font;
      if ("selected" in n) {
        c.fillStyle = SELECTION.line;
        c.beginPath();
        c.roundRect(at - half - 7, text - 15, 2 * half + 14, 21, 5);
        c.fill();
        c.fillStyle = "#fff";
        c.fillText(n.name, at, text);
        return;
      }
      label(n.name, at, text);
    });
  }
  texts.forEach((draw) => draw());

  if (cursor != null && cursor >= s.route.from && cursor <= s.route.to) {
    const p = s.road[Math.min(s.road.length - 1, Math.round((cursor - s.route.from) / s.route.step))]!;
    const [x, y] = place(p);
    // Hinter einem Berg nur ein gestrichelter Ring
    const ring = covered(p);
    c.beginPath();
    c.arc(x, y, 7.5, 0, 2 * Math.PI);
    c.fillStyle = SELECTION.line;
    if (!ring) c.fill();
    c.setLineDash(ring ? [4, 3] : []);
    c.lineWidth = 2.5;
    c.strokeStyle = ring ? SELECTION.line : halo;
    c.stroke();
    c.setLineDash([]);
  }

  if (turning)
    both(() => {
      c.arc(w / 2, mid, 7, 0, 2 * Math.PI);
      c.moveTo(w / 2 - 12, mid);
      c.lineTo(w / 2 + 12, mid);
      c.moveTo(w / 2, mid - 12);
      c.lineTo(w / 2, mid + 12);
    }, 1.6, 4);

  const [dx, dy] = project(v.camera, 0, 1, 0);
  const n = Math.hypot(dx, dy) || 1;
  // Über dem „i“ mit den Quellen
  const [x, y] = [w - 40, h - 82];
  both(() => {
    c.moveTo(x, y);
    c.lineTo(x + (dx / n) * 18, y + (dy / n) * 18);
  }, 2, 5);
  c.font = "600 13px system-ui, sans-serif";
  c.textBaseline = "middle";
  label(t("elevationProfile.north"), x + (dx / n) * 28, y + (dy / n) * 28);
}
