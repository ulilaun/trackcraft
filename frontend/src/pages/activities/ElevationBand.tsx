// 3D-Ansicht des Höhenprofil-Fensters (#128): blauer Körper entlang der Strecke, obenauf die Straße in der Farbe der Steigung.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { useIsDark } from "../../hooks/useTheme";
import { t } from "../../i18n";
import { fromDistance } from "../../utils/format";
import { CAMERA_START, positions, project, repeated, ribbon, turn, zoomBy, type Camera, type Ribbon } from "./elevationBandModel";
import { GRADE_CLASSES, extent, gradeAt, profileBase, type Climb, type ProfilePoint } from "./elevationProfileModel";
import { endName, type PlaceHit } from "./profilePlaces";
import { shorten } from "./ElevationProfileViews";

/** Mehr Stücke sieht man nicht, sie machen nur das Drehen zäh. */
const MAX_PARTS = 1200;
/** Ab diesem Gefälle zählt die Straße als bergab. */
const DOWNHILL_PCT = -3;

interface Props {
  pts: ProfilePoint[];
  ele: number[];
  smoothingM: number;
  places: PlaceHit[];
  width: number;
  height: number;
  /** Nur dieser Anstieg, sonst die ganze Strecke. */
  climb: Climb | null;
  climbs: Climb[];
  exaggeration: number;
}

export function ElevationBand({ pts, ele, smoothingM, places, width, height, climb, climbs, exaggeration }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [camera, setCamera] = useState<Camera>(CAMERA_START);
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
    const half = Math.max(smoothingM / 2, 100, (pts[b]!.d - pts[a]!.d) / 300);
    const parts = idx.slice(1).flatMap((_, j) => (climb || (!repeats[idx[j]!] && !repeats[idx[j + 1]!]) ? [j] : []));
    const grades = idx.map((i) => gradeAt(pts, ele, i, half));
    // Der Körper ist so breit wie die Straße: gut sichtbar statt maßstäblich, fest gegenüber Drehung
    const line = idx.map((i) => pos[i]!);
    const [x0, x1] = extent(line.map((p) => p.x), 0, line.length - 1);
    const [y0, y1] = extent(line.map((p) => p.y), 0, line.length - 1);
    const size = Math.max(x1 - x0, y1 - y0, 1);
    const pixels = width < 600 ? 9 : climb ? 18 : 13;
    const road = ribbon(line, idx.map((i) => pts[i]!.d), (pixels * size) / Math.max(width, 200));
    // Namen am nächsten gezeichneten Punkt: Pässe vor Orten, jeder Name nur einmal
    const names = new Map<string, { j: number; bold: boolean }>();
    const drawn = new Set(parts);
    const add = (name: string, index: number, bold: boolean) => {
      if (index < a || index > b || names.has(name)) return;
      const j = Math.min(idx.length - 1, Math.round((index - a) / step));
      if (drawn.has(j) || drawn.has(j - 1)) names.set(name, { j, bold });
    };
    const ranked = [...places].sort((x, y) => x.rank - y.rank || x.index - y.index);
    for (const p of ranked) if (p.top) add(p.name, p.index, true);
    // Anstiege, die nach einem eigenen Segment heißen, vor den Orten
    for (const c of climb ? [climb] : climbs) if (c.name && !places.some((p) => p.name === c.name)) add(shorten(c.name, 26), c.to, true);
    for (const p of ranked) if (!p.top) add(p.name, p.index, false);
    if (!climb) {
      const start = endName(pts, places, 0);
      if (start && !names.has(start)) names.set(start, { j: 0, bold: false });
    }
    return { idx, base, parts, grades, road, names: [...names].map(([name, n]) => ({ name, ...n })) };
  }, [pts, ele, pos, repeats, climb, climbs, smoothingM, width, places]);

  useEffect(() => {
    const el = canvas.current;
    const c = el?.getContext("2d");
    if (!el || !c || !scene || !pos) return;
    draw(c, { ...scene, pos, ele, width, height, camera, exaggeration, single: climb != null });
  }, [scene, pos, ele, width, height, camera, exaggeration, climb, dark]);

  // Mausrad vergrößert, statt das Fenster zu scrollen; React meldet `wheel` passiv an, darum hier von Hand.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      setCamera((c) => zoomBy(c, Math.exp(-e.deltaY * 0.0015)));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  // Ein Finger oder die Maus dreht, zwei Finger vergrößern
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const down = (e: PointerEvent<HTMLCanvasElement>) => {
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLCanvasElement>) => {
    const before = touches.current.get(e.pointerId);
    if (!before) return;
    const now = { x: e.clientX, y: e.clientY };
    const other = [...touches.current].find(([id]) => id !== e.pointerId)?.[1];
    touches.current.set(e.pointerId, now);
    if (other) {
      const was = Math.hypot(before.x - other.x, before.y - other.y);
      const is = Math.hypot(now.x - other.x, now.y - other.y);
      if (was > 0 && is > 0) setCamera((c) => zoomBy(c, is / was));
    } else setCamera((c) => turn(c, now.x - before.x, now.y - before.y));
  };
  const up = (e: PointerEvent<HTMLCanvasElement>) => touches.current.delete(e.pointerId);
  const key = (e: KeyboardEvent) => {
    const by: Record<string, (c: Camera) => Camera> = {
      ArrowLeft: (c) => turn(c, -15, 0),
      ArrowRight: (c) => turn(c, 15, 0),
      ArrowUp: (c) => turn(c, 0, -15),
      ArrowDown: (c) => turn(c, 0, 15),
      "+": (c) => zoomBy(c, 1.2),
      "-": (c) => zoomBy(c, 1 / 1.2),
    };
    const f = by[e.key];
    if (!f) return;
    e.preventDefault();
    setCamera(f);
  };

  return (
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
      onKeyDown={key}
    />
  );
}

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
  exaggeration: number;
  single: boolean;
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
  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [x, y] of [...topL, ...topR, ...footL, ...footR]) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  const margin = 34;
  const scale = Math.min((w - 2 * margin) / Math.max(x1 - x0, 1), (h - 2 * margin) / Math.max(y1 - y0, 1)) * camera.zoom;
  const X = (p: readonly number[]) => w / 2 + (p[0]! - (x0 + x1) / 2) * scale;
  const Y = (p: readonly number[]) => h / 2 + (p[1]! - (y0 + y1) / 2) * scale;

  grid(c, s, X, Y, color("--tc-line"));

  const light = rgb(color("--tc-profile-top"));
  const deep = rgb(color("--tc-profile-bottom"));
  const rim = color("--tc-profile-rim");
  const down = color("--tc-grade-down");
  const classes = GRADE_CLASSES.map((g) => ({ below: g.below, color: color(g.color.slice(4, -1)) }));
  const roadColor = s.grades.map((g) => (g < DOWNHILL_PCT ? down : classes.find((k) => g < k.below)!.color));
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
  const boxes: [number, number, number][] = [];
  for (const n of s.names) {
    c.font = `${n.bold ? 700 : 500} 13px system-ui, sans-serif`;
    const x = (X(topL[n.j]!) + X(topR[n.j]!)) / 2;
    const y = (Y(topL[n.j]!) + Y(topR[n.j]!)) / 2;
    const half = c.measureText(n.name).width / 2;
    if (x < 0 || x > w || y < 34 || y > h) continue;
    const at = Math.min(Math.max(x, half + 6), w - half - 6);
    if (boxes.some(([u, r, v]) => Math.abs(u - at) < r + half + 6 && Math.abs(v - y) < 18)) continue;
    boxes.push([at, half, y]);
    c.strokeStyle = ink;
    c.lineWidth = 1.2;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x, y - 16);
    c.stroke();
    c.strokeStyle = halo;
    c.lineWidth = 4;
    c.strokeText(n.name, at, y - 21);
    c.fillStyle = ink;
    c.fillText(n.name, at, y - 21);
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
