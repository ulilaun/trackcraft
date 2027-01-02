// 3D-Ansicht des Höhenprofil-Fensters (#128): blauer Körper entlang der Strecke, obenauf die Straße in der Farbe der Steigung.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { secondaryButton } from "../../components/Dialog";
import { useIsDark } from "../../hooks/useTheme";
import { t } from "../../i18n";
import { fromDistance } from "../../utils/format";
import { CAMERA_START, pan, positions, project, repeated, ribbon, turn, zoomBy, type Camera, type Measure, type Ribbon } from "./elevationBandModel";
import { DOWNHILL_COLOR, GRADE_CELL_M, GRADE_CLASSES, extent, gradeAt, gradeColor, profileBase, type Climb, type ProfilePoint } from "./elevationProfileModel";
import { stations, type PlaceHit } from "./profilePlaces";
import { shorten } from "./ElevationProfileViews";

/** Mehr Stücke sieht man nicht, sie machen nur das Drehen zäh. */
const MAX_PARTS = 1200;
/** Platz für die Namen über dem Körper und der Rand ringsum, in Bildpunkten. */
const HEADROOM = 84;
const MARGIN = 30;
/** So hoch ragen die Namen mindestens heraus; stoßen zwei zusammen, rückt der unwichtigere stufenweise höher. */
const LIFT = 46;
const LIFT_STEP = 20;
const LIFTS = 4;

interface Props {
  pts: ProfilePoint[];
  ele: number[];
  places: PlaceHit[];
  width: number;
  height: number;
  /** Nur dieser Anstieg, sonst die ganze Strecke. */
  climb: Climb | null;
  climbs: Climb[];
  /** Jede Durchfahrt zeichnen, auch wenn die Strecke eine Straße wiederholt oder dicht an ihr vorbeiführt. */
  all: boolean;
  start: string | null;
  finish: string | null;
  exaggeration: number;
}

export function ElevationBand({ pts, ele, places, width, height, climb, climbs, all, start, finish, exaggeration }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [camera, setCamera] = useState<Camera>(CAMERA_START);
  /** Der Drehpunkt ist nur beim Drehen zu sehen. */
  const [turning, setTurning] = useState(false);
  const dark = useIsDark();
  const pos = useMemo(() => positions(pts), [pts]);
  const repeats = useMemo(() => (pos ? repeated(pts, pos) : []), [pts, pos]);

  /** Alles, was nicht vom Blickwinkel abhängt. */
  const scene = useMemo(() => {
    if (!pos) return null;
    // Der einzelne Anstieg ohne Straße davor und danach: nach einer Wende läge sie auf ihm und mischte die Farben
    const a = climb?.from ?? 0;
    const b = climb?.to ?? pts.length - 1;
    const step = Math.max(1, Math.ceil((b - a) / MAX_PARTS));
    const idx: number[] = [];
    for (let i = a; i < b; i += step) idx.push(i);
    idx.push(b);
    const [lo, hi] = extent(ele, a, b);
    const base = climb ? lo - 20 : profileBase(lo, hi);
    const half = Math.max(GRADE_CELL_M / 2, (pts[b]!.d - pts[a]!.d) / 600);
    const parts = idx.slice(1).flatMap((_, j) => (climb || all || (!repeats[idx[j]!] && !repeats[idx[j + 1]!]) ? [j] : []));
    const grades = idx.map((i) => gradeAt(pts, ele, i, half));
    // Der Körper ist so breit wie die Straße: gut sichtbar statt maßstäblich, fest gegenüber Drehung
    const line = idx.map((i) => pos[i]!);
    const [x0, x1] = extent(line.map((p) => p.x), 0, line.length - 1);
    const [y0, y1] = extent(line.map((p) => p.y), 0, line.length - 1);
    const size = Math.max(x1 - x0, y1 - y0, 1);
    const pixels = width < 600 ? 9 : climb ? 18 : 13;
    const road = ribbon(line, idx.map((i) => pts[i]!.d), (pixels * size) / Math.max(width, 200));
    // Namen am nächsten gezeichneten Punkt: Start, Ziel und Gipfel vor allem unterwegs, jeder Name nur einmal
    const names = new Map<string, { j: number; bold: boolean }>();
    const drawn = new Set(parts);
    const add = (name: string | null | undefined, index: number, bold: boolean) => {
      if (!name || index < a || index > b || names.has(shorten(name, 30))) return;
      const j = Math.min(idx.length - 1, Math.round((index - a) / step));
      if (drawn.has(j) || drawn.has(j - 1)) names.set(shorten(name, 30), { j, bold });
    };
    if (climb) {
      add(climb.name, climb.to, true);
      add(climb.foot, climb.from, true);
    } else {
      add(start, a, true);
      add(finish, b, true);
      for (const c of [...climbs].sort((x, y) => y.heightM - x.heightM)) add(c.name, c.to, true);
    }
    for (const p of stations(pts, ele, places, a, b, [])) add(p.name, p.index, p.top);
    /** Mitte und halbe Ausdehnung des Körpers: Darum dreht sich die Ansicht, ohne Überhöhung. */
    const center = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, z: (hi - base) / 2 };
    const reach = { x: (x1 - x0) / 2, y: (y1 - y0) / 2, z: (hi - base) / 2 };
    return { idx, base, parts, grades, road, center, reach, names: [...names].map(([name, n]) => ({ name, ...n })) };
  }, [pts, ele, pos, repeats, climb, climbs, all, start, finish, width, places]);

  /** Fester Maßstab: beim Drehen wird nichts größer oder kleiner. Passt in jede Richtung, solange das am Anfang nicht zu klein wirkt. */
  const scale = useMemo(() => {
    if (!scene) return 1;
    const { center } = scene;
    const at = (azimuth: number) => {
      const c = { ...CAMERA_START, azimuth };
      const [ox, oy] = project(c, center.x, center.y, center.z * exaggeration);
      let [side, up, down] = [1, 1, 1];
      for (const edge of [scene.road.left, scene.road.right])
        edge.forEach((p, j) => {
          for (const z of [0, (ele[scene.idx[j]!]! - scene.base) * exaggeration]) {
            const [x, y] = project(c, p.x, p.y, z);
            side = Math.max(side, Math.abs(x - ox));
            up = Math.max(up, oy - y);
            down = Math.max(down, y - oy);
          }
        });
      const mid = middle(height);
      return Math.min((width / 2 - MARGIN) / side, (mid - HEADROOM) / up, (height - mid - MARGIN) / down);
    };
    const first = at(CAMERA_START.azimuth);
    return Math.max(0.9 * first, Math.min(first, ...[1, 2, 3].map((k) => at(CAMERA_START.azimuth + (k * Math.PI) / 4))));
  }, [scene, ele, width, height, exaggeration]);
  const measure: Measure = { scale, exaggeration, reach: scene?.reach ?? { x: 0, y: 0, z: 0 } };
  const latest = useRef(measure);
  useEffect(() => {
    latest.current = measure;
  });

  useEffect(() => {
    const el = canvas.current;
    const c = el?.getContext("2d");
    if (!el || !c || !scene || !pos) return;
    draw(c, { ...scene, pos, ele, width, height, camera, scale, exaggeration, single: climb != null, pivot: turning });
  }, [scene, pos, ele, width, height, camera, scale, exaggeration, climb, dark, turning]);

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
      setCamera((c) => zoomBy(c, Math.exp(-dy * 0.0015), at, latest.current));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  /** Liegt die Strecke unter dem Zeiger hinter dem Drehpunkt? Dann muss sich die Ansicht andersherum drehen, damit sie ihm folgt. */
  const behind = (px: number, py: number): boolean => {
    if (!scene) return false;
    const k = scale * camera.zoom;
    const { center, road } = scene;
    const o = project(camera, center.x + camera.x, center.y + camera.y, (center.z + camera.z) * exaggeration);
    const mid = middle(height);
    let best = { away: 40, depth: ((mid - py) / k) / Math.sin(camera.tilt) };
    road.left.forEach((p, j) => {
      const q = { x: (p.x + road.right[j]!.x) / 2, y: (p.y + road.right[j]!.y) / 2 };
      const foot = project(camera, q.x, q.y, 0);
      const top = project(camera, q.x, q.y, (ele[scene.idx[j]!]! - scene.base) * exaggeration);
      const [x, y0, y1] = [width / 2 + (foot[0] - o[0]) * k, mid + (top[1] - o[1]) * k, mid + (foot[1] - o[1]) * k];
      const away = Math.hypot(px - x, Math.max(y0 - py, 0, py - y1));
      const depth = foot[2] - o[2];
      // bei gleichem Abstand zählt, was vorn steht
      if (away < best.away - 0.5 || (away < best.away + 0.5 && depth < best.depth)) best = { away, depth };
    });
    return best.depth > 0.15 * Math.max(scene.reach.x, scene.reach.y);
  };

  // Ein Finger oder die linke Maustaste dreht; rechte Taste, Umschalttaste oder zwei Finger verschieben, zwei Finger vergrößern zugleich
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const drag = useRef<{ move: boolean; sign: 1 | -1 }>({ move: false, sign: 1 });
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const r = e.currentTarget.getBoundingClientRect();
    const move = e.button === 2 || e.shiftKey || touches.current.size > 1;
    drag.current = { move, sign: !move && behind(e.clientX - r.left, e.clientY - r.top) ? -1 : 1 };
    setTurning(!move);
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const before = touches.current.get(e.pointerId);
    if (!before) return;
    const now = { x: e.clientX, y: e.clientY };
    const other = [...touches.current].find(([id]) => id !== e.pointerId)?.[1];
    touches.current.set(e.pointerId, now);
    const m = latest.current;
    const [dx, dy] = [now.x - before.x, now.y - before.y];
    if (other) {
      const r = e.currentTarget.getBoundingClientRect();
      const was = Math.hypot(before.x - other.x, before.y - other.y);
      const is = Math.hypot(now.x - other.x, now.y - other.y);
      const at = { x: (now.x + other.x) / 2 - r.left - r.width / 2, y: (now.y + other.y) / 2 - r.top - middle(r.height) };
      // die Mitte zwischen den Fingern bewegt sich halb so weit wie der eine Finger
      setCamera((c) => {
        const moved = pan(c, dx / 2, dy / 2, m);
        return was > 0 && is > 0 ? zoomBy(moved, is / was, at, m) : moved;
      });
    } else if (drag.current.move) setCamera((c) => pan(c, dx, dy, m));
    else {
      const { sign } = drag.current;
      setCamera((c) => turn(c, sign * dx, dy));
    }
  };
  const up = (e: PointerEvent<HTMLCanvasElement>) => {
    touches.current.delete(e.pointerId);
    // Nach zwei Fingern verschiebt der letzte weiter, statt plötzlich zu drehen
    if (touches.current.size === 0) setTurning(false);
  };
  const key = (e: KeyboardEvent) => {
    const step = (dx: number, dy: number) => (c: Camera) => (e.shiftKey ? pan(c, 3 * dx, 3 * dy, latest.current) : turn(c, dx, dy));
    const by: Record<string, (c: Camera) => Camera> = {
      ArrowLeft: step(-20, 0),
      ArrowRight: step(20, 0),
      ArrowUp: step(0, -20),
      ArrowDown: step(0, 20),
      "0": () => CAMERA_START,
      "+": (c) => zoomBy(c, 1.2),
      "-": (c) => zoomBy(c, 1 / 1.2),
    };
    const f = by[e.key];
    if (!f) return;
    e.preventDefault();
    setCamera(f);
  };

  return (
    <div className="relative" style={{ width, height }}>
      <canvas
        ref={canvas}
        style={{ width, height }}
        className="block cursor-grab touch-none select-none active:cursor-grabbing"
        role="img"
        aria-label={t("elevationProfile.band.aria")}
        tabIndex={0}
        data-testid="elevation-band"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
        onContextMenu={(e) => e.preventDefault()}
        onDoubleClick={() => setCamera(CAMERA_START)}
        onKeyDown={key}
      />
      {camera !== CAMERA_START && (
        <button type="button" className={`${secondaryButton} absolute bottom-2 left-2 text-sm`} onClick={() => setCamera(CAMERA_START)}>
          {t("elevationProfile.band.reset")}
        </button>
      )}
    </div>
  );
}

/** Höhe des Drehpunkts im Bild: etwas unter der Mitte, oben brauchen die Namen Platz. */
const middle = (height: number) => height / 2 + (HEADROOM - MARGIN) / 2;

interface Drawing {
  idx: number[];
  base: number;
  parts: number[];
  grades: number[];
  road: Ribbon;
  names: { name: string; j: number; bold: boolean }[];
  pos: { x: number; y: number }[];
  ele: number[];
  width: number;
  height: number;
  camera: Camera;
  /** Bildpunkte je Meter bei Zoom 1. */
  scale: number;
  center: { x: number; y: number; z: number };
  exaggeration: number;
  single: boolean;
  /** Drehpunkt einzeichnen. */
  pivot: boolean;
}

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const shade = (c: Rgb, light: number) => `rgb(${c.map((v) => Math.round(v * light)).join(" ")})`;

/** Malt von hinten nach vorn; jedes Stück ist ein Quader, seine Oberseite die Straße. So ragt sie nie über den Körper hinaus. */
function draw(c: CanvasRenderingContext2D, s: Drawing) {
  const { idx, ele, width: w, height: h, camera } = s;
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();
  const ratio = window.devicePixelRatio || 1;
  c.canvas.width = Math.round(w * ratio);
  c.canvas.height = Math.round(h * ratio);
  c.setTransform(ratio, 0, 0, ratio, 0, 0);

  const z = idx.map((i) => (ele[i]! - s.base) * s.exaggeration);
  const edge = (side: { x: number; y: number }[], up: boolean) => side.map((p, j) => project(camera, p.x, p.y, up ? z[j]! : 0));
  const [topL, topR] = [edge(s.road.left, true), edge(s.road.right, true)];
  const [footL, footR] = [edge(s.road.left, false), edge(s.road.right, false)];
  const scale = s.scale * camera.zoom;
  const mid = middle(h);
  const origin = project(camera, s.center.x + camera.x, s.center.y + camera.y, (s.center.z + camera.z) * s.exaggeration);
  const X = (p: readonly number[]) => w / 2 + (p[0]! - origin[0]) * scale;
  const Y = (p: readonly number[]) => mid + (p[1]! - origin[1]) * scale;

  grid(c, s, X, Y, color("--tc-line"));

  const light = rgb(color("--tc-profile-top"));
  const deep = rgb(color("--tc-profile-bottom"));
  const rim = color("--tc-profile-rim");
  const resolved = new Map([DOWNHILL_COLOR, ...GRADE_CLASSES.map((g) => g.color)].map((v) => [v as string, color(v.slice(4, -1))]));
  const roadColor = s.grades.map((g) => resolved.get(gradeColor(g))!);
  c.lineCap = "round";
  c.lineJoin = "round";
  type P = readonly number[];
  const face = (p: P, q: P, r: P, u: P, fill: string | CanvasGradient) => {
    c.fillStyle = c.strokeStyle = fill;
    c.lineWidth = 0.8; // schließt die Haarlinien zwischen den Stücken
    c.beginPath();
    c.moveTo(X(p), Y(p));
    c.lineTo(X(q), Y(q));
    c.lineTo(X(r), Y(r));
    c.lineTo(X(u), Y(u));
    c.closePath();
    c.fill();
    c.stroke();
  };
  /** Wand von der Oberkante p–q bis zum Boden r–u; `lit` hellt je nach Richtung auf. */
  const wall = (p: P, q: P, r: P, u: P, lit: number) => {
    const g = c.createLinearGradient(0, Math.min(Y(p), Y(q)), 0, Math.max(Y(r), Y(u)) + 1);
    g.addColorStop(0, shade(light, lit));
    g.addColorStop(1, shade(deep, lit));
    face(p, q, r, u, g);
  };
  const curb = (p: P, q: P) => {
    c.strokeStyle = rim;
    c.lineWidth = 1.2;
    c.beginPath();
    c.moveTo(X(p), Y(p));
    c.lineTo(X(q), Y(q));
    c.stroke();
  };
  const present = new Set(s.parts);
  const depth = (j: number) => footL[j]![2] + footR[j]![2] + footL[j + 1]![2] + footR[j + 1]![2];
  for (const j of [...s.parts].sort((a, b) => depth(b) - depth(a))) {
    const k = j + 1;
    // Offene Enden (Start, Ziel, Beginn einer Wiederholung) bekommen eine Stirnseite
    const ends = [!present.has(j - 1) ? j : -1, !present.has(k) ? k : -1].filter((e) => e >= 0);
    const sides = [
      { top: topL, foot: footL },
      { top: topR, foot: footR },
    ].sort((a, b) => b.foot[j]![2] + b.foot[k]![2] - a.foot[j]![2] - a.foot[k]![2]);
    const lit = s.road.light[j]!;
    wall(sides[0]!.top[j]!, sides[0]!.top[k]!, sides[0]!.foot[k]!, sides[0]!.foot[j]!, lit * 0.85);
    for (const e of ends) wall(topL[e]!, topR[e]!, footR[e]!, footL[e]!, 0.8);
    wall(sides[1]!.top[j]!, sides[1]!.top[k]!, sides[1]!.foot[k]!, sides[1]!.foot[j]!, lit);
    face(topL[j]!, topL[k]!, topR[k]!, topR[j]!, roadColor[j]!);
    curb(topL[j]!, topL[k]!);
    curb(topR[j]!, topR[k]!);
    for (const e of ends) curb(topL[e]!, topR[e]!);
  }

  // Namen zuletzt, damit nichts sie verdeckt; was mit einem wichtigeren zusammenstößt, entfällt
  const ink = color("--tc-text");
  const halo = color("--tc-card");
  c.textAlign = "center";
  c.textBaseline = "alphabetic";
  const boxes: [x: number, half: number, y: number][] = [];
  for (const n of s.names) {
    c.font = `${n.bold ? 700 : 500} 13px system-ui, sans-serif`;
    const x = (X(topL[n.j]!) + X(topR[n.j]!)) / 2;
    const y = (Y(topL[n.j]!) + Y(topR[n.j]!)) / 2;
    const half = c.measureText(n.name).width / 2;
    if (x < 0 || x > w || y < 0 || y > h) continue;
    const at = Math.min(Math.max(x, half + 6), w - half - 6);
    const free = (v: number) => v > 14 && !boxes.some(([u, r, o]) => Math.abs(u - at) < r + half + 8 && Math.abs(o - v) < 18);
    // Nah am oberen Rand darf der Name auch tiefer stehen
    const text = [...Array.from({ length: LIFTS }, (_, k) => y - LIFT - k * LIFT_STEP), y - LIFT + LIFT_STEP].find(free);
    if (text == null) continue;
    boxes.push([at, half, text]);
    for (const [style, width] of [[halo, 3.5], [ink, 1.4]] as const) {
      c.strokeStyle = style;
      c.lineWidth = width;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x, text + 5);
      c.stroke();
    }
    c.fillStyle = ink;
    c.beginPath();
    c.arc(x, y, 2.6, 0, 2 * Math.PI);
    c.fill();
    c.strokeStyle = halo;
    c.lineWidth = 4;
    c.strokeText(n.name, at, text);
    c.fillText(n.name, at, text);
  }

  if (s.pivot) {
    for (const [style, width] of [[halo, 4], [ink, 1.6]] as const) {
      c.strokeStyle = style;
      c.lineWidth = width;
      c.beginPath();
      c.arc(w / 2, mid, 7, 0, 2 * Math.PI);
      c.moveTo(w / 2 - 12, mid);
      c.lineTo(w / 2 + 12, mid);
      c.moveTo(w / 2, mid - 12);
      c.lineTo(w / 2, mid + 12);
      c.stroke();
    }
  }

  north(c, camera, w - 40, h - 40, color("--tc-muted"));
}

/** Bodengitter als Maßstab: fünf Kilometer (Meilen) je Feld, beim Anstieg einer; bei großen Strecken gröber. */
function grid(c: CanvasRenderingContext2D, s: Drawing, X: (p: readonly number[]) => number, Y: (p: readonly number[]) => number, style: string) {
  const xs = s.idx.map((i) => s.pos[i]!.x);
  const ys = s.idx.map((i) => s.pos[i]!.y);
  const box = [xs, ys].map((v) => v.reduce(([a, b], n) => [Math.min(a!, n), Math.max(b!, n)], [Infinity, -Infinity]) as [number, number]);
  const size = Math.max(...box.map(([a, b]) => b - a));
  let cell = fromDistance(s.single || size < 8000 ? 1 : 5);
  while (size / cell > 30) cell *= 2;
  const [gx, gy] = box.map(([a, b]) => [Math.floor(a / cell), Math.ceil(b / cell)] as const);
  const line = (a: [number, number], b: [number, number]) => {
    const [p, q] = [project(s.camera, a[0] * cell, a[1] * cell, 0), project(s.camera, b[0] * cell, b[1] * cell, 0)];
    c.moveTo(X(p), Y(p));
    c.lineTo(X(q), Y(q));
  };
  c.strokeStyle = style;
  c.lineWidth = 1;
  c.beginPath();
  for (let g = gx![0]; g <= gx![1]; g++) line([g, gy![0]], [g, gy![1]]);
  for (let g = gy![0]; g <= gy![1]; g++) line([gx![0], g], [gx![1], g]);
  c.stroke();
}

function north(c: CanvasRenderingContext2D, camera: Camera, x: number, y: number, style: string) {
  const [dx, dy] = project(camera, 0, 1, 0);
  const n = Math.hypot(dx, dy) || 1;
  c.strokeStyle = c.fillStyle = style;
  c.lineWidth = 2;
  c.beginPath();
  c.moveTo(x, y);
  c.lineTo(x + (dx / n) * 18, y + (dy / n) * 18);
  c.stroke();
  c.font = "600 13px system-ui, sans-serif";
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(t("elevationProfile.north"), x + (dx / n) * 28, y + (dy / n) * 28);
}
