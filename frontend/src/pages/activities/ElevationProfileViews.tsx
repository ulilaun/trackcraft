// Zeichnungen der 3D-Ansicht (#128): ganze Strecke und einzelner Anstieg als SVG in Bildschirmpunkten.
import { useId, useMemo, type PointerEvent, type ReactNode } from "react";
import { t } from "../../i18n";
import { distWithUnit, distanceUnit, elevationUnit, fromDistance, num, toDistance, toElevation } from "../../utils/format";
import { GRADE_CELL_M, MIN_SPAN_M, extent, gradeAt, gradeBins, gradeRuns, indexAt, niceStep, profileBase, type Climb, type ClimbCategory, type ProfilePoint } from "./elevationProfileModel";
import { stations, type PlaceHit } from "./profilePlaces";

export interface ViewProps {
  pts: ProfilePoint[];
  /** Geglättete Höhe je Punkt. */
  ele: number[];
  /** Vorbeifahrten an Orten und Pässen, leer ohne Namen. */
  places: PlaceHit[];
  width: number;
  height: number;
  /** Ausgewählte Stelle, in allen Ansichten dieselbe. */
  cursor: number | null;
  onCursor: (i: number | null) => void;
  /** Flach unter der Karte: ohne Namen, die stehen schon dort. */
  flat?: boolean;
}

/** Platz rechts für die Höhenlinien der flachen Fassung. */
export const SCALE_PX = 44;

export const COMPACT_BELOW = 600;
const meters = (m: number) => `${num(toElevation(m))} ${elevationUnit()}`;
const lengthAndGrade = (c: Pick<Climb, "lengthM" | "gradePct">) => t("elevationProfile.lengthAtGrade", { length: distWithUnit(c.lengthM, 1), grade: num(c.gradePct, 1) });
const path = (p: [number, number][]) => p.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L");

/** Eigene Segmentnamen können lang sein. */
export const shorten = (name: string, max: number) => (name.length > max ? `${name.slice(0, max - 1).trimEnd()}…` : name);

/** So nah an seinem Zeichen steht der Name eines Anstiegs nicht noch einmal. */
const NEAR_MARK_M = 600;
const LABEL_PX = 6.6;
/** Ungefähre Breite eines Textes; reicht, um Beschriftungen auseinanderzuhalten. */
const textWidth = (text: string, size = 12.5) => (text.length * LABEL_PX * size) / 12.5;

/** Kürzt einen senkrechten Namen, bis er über `foot` noch ins Bild passt; `null`, wenn kaum etwas übrig bliebe. */
function fitUpright(height: string, name: string, foot: number): string | null {
  const room = Math.floor(foot / (LABEL_PX * 1.08)) - height.length - 1;
  return name.length <= room ? name : room >= 10 ? shorten(name, room) : null;
}

interface UprightLabel {
  x: number;
  y: number;
  height: string;
  name: string;
  bold: boolean;
}

/** Senkrechte Beschriftung: Höhe und Name, von unten nach oben gelesen, unten beginnend bei `y`. */
function Upright({ x, y, height, name, bold }: UprightLabel) {
  return (
    <text transform={`translate(${x + 4} ${y}) rotate(-90)`} fill="var(--tc-text)">
      {height} <tspan fontWeight={bold ? 700 : 500}>{name}</tspan>
    </text>
  );
}

type Box = [x0: number, x1: number, y0: number, y1: number];
const overlaps = (a: Box, b: Box) => a[0] < b[1] && a[1] > b[0] && a[2] < b[3] && a[3] > b[2];

/** Kategorie als eigenes Zeichen: ein Berg, keine Vorlage eines Rennveranstalters. */
function Badge({ x, y, category }: { x: number; y: number; category: ClimbCategory }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path d="M0 -15L16 11Q17 13 15 13H-15Q-17 13 -16 11Z" fill="var(--tc-profile-badge)" stroke="var(--tc-profile-badge)" strokeWidth={3} strokeLinejoin="round" />
      <text textAnchor="middle" y={10} fill="#fff" fontWeight={800} fontSize={category === "HC" ? 12 : 15}>
        {category}
      </text>
    </g>
  );
}

function BodyGradient({ id }: { id: string }) {
  return (
    <defs>
      <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stopColor="var(--tc-profile-top)" />
        <stop offset="1" stopColor="var(--tc-profile-bottom)" />
      </linearGradient>
    </defs>
  );
}

interface Frame {
  left: number;
  right: number;
  top: number;
  bottom: number;
  from: number;
  to: number;
  x: (d: number) => number;
  y: (e: number) => number;
}

/** Waagerechte Höhenlinien für die flache Fassung, in der keine Namen Höhen nennen. */
function heightLines(f: Pick<Frame, "y">, lo: number, hi: number): { e: number; y: number }[] {
  const perMeter = toElevation(1);
  const step = niceStep((hi - lo) * perMeter, 4);
  const out: { e: number; y: number }[] = [];
  for (let e = Math.ceil((lo * perMeter) / step) * step; e <= hi * perMeter; e += step) out.push({ e, y: f.y(e / perMeter) });
  return out;
}

function HeightLines({ lines, x0, x1 }: { lines: { e: number; y: number }[]; x0: number; x1: number }) {
  return lines.map((g) => (
    <g key={g.e} data-testid="profile-height">
      <line x1={x0} x2={x1} y1={g.y} y2={g.y} stroke="#fff" strokeOpacity={0.22} strokeWidth={0.8} />
      <text x={x1 + 5} y={g.y + 4} fill="var(--tc-muted)" fontSize={11}>
        {num(g.e)}
      </text>
    </g>
  ));
}

/** Kürzestes Farbstück der Straße: 100 m, bei langen Strecken so viel, wie auf wenige Bildpunkte passt. */
const MIN_RUN_PX = 8;
const cellM = (spanM: number, px: number) => Math.max(GRADE_CELL_M, (spanM / Math.max(px, 1)) * MIN_RUN_PX);

/** So weit ragt der Strich am Zeiger über die Straße; an einem benannten Ort reicht er hinauf bis zum Namen. */
const ABOVE_ROAD_PX = 14;
/** So nah am Zeiger liegt ein benannter Ort, damit sein Name erscheint. */
const NAME_REACH_PX = 12;

/** Benannter Ort, der nicht fest angeschrieben ist. */
interface NamedPoint {
  index: number;
  name: string;
}

/** Zeichenfläche mit Fadenkreuz: Zeigen oder Wischen nennt Stelle, Höhe und Steigung. */
function Stage({ pts, ele, width, height, cursor: at, onCursor: setAt, frame: f, label, named, nameY, children }: ViewProps & { frame: Frame; label: string; named: readonly NamedPoint[]; /** Grundlinie des Namens am Zeiger. */ nameY: number; children: ReactNode }) {
  const span = pts[f.to]!.d - pts[f.from]!.d;
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    if (px < f.left || px > width - f.right) return setAt(null);
    const d = pts[f.from]!.d + ((px - f.left) / (width - f.left - f.right)) * span;
    setAt(Math.min(f.to, Math.max(f.from, indexAt(pts, d))));
  };
  const i = at != null && at >= f.from && at <= f.to ? at : null;
  const x = i == null ? 0 : f.x(pts[i]!.d);
  const away = (n: NamedPoint) => Math.abs(f.x(pts[n.index]!.d) - x);
  const here = i == null ? null : named.reduce<NamedPoint | null>((best, n) => (away(n) <= NAME_REACH_PX && (!best || away(n) < away(best)) ? n : best), null);
  const name = here && shorten(here.name, Math.floor(width / 9));
  // Am Rand rückt der Name herein, statt abgeschnitten zu werden
  const half = name ? textWidth(name, 14) / 2 + 6 : 0;
  // Auf langen Strecken deckt ein Bildpunkt viele Meter ab; die Steigung gilt dann für das sichtbare Stück.
  const grade = i == null ? 0 : gradeAt(pts, ele, i, Math.max(GRADE_CELL_M / 2, span / 300));
  return (
    <div className="relative" style={{ width, height }}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={label}
        className="block touch-pan-y select-none"
        fontSize={12.5}
        onPointerMove={move}
        onPointerDown={move}
        onPointerLeave={(e) => e.pointerType !== "touch" && setAt(null)}
      >
        {children}
        {i != null && (
          <g pointerEvents="none">
            <line x1={x} x2={x} y1={name ? nameY + 5 : f.y(ele[i]!) - ABOVE_ROAD_PX} y2={height - f.bottom} stroke="var(--color-selected)" strokeWidth={1.5} />
            <circle cx={x} cy={f.y(ele[i]!)} r={5.5} fill="var(--color-selected)" stroke="var(--tc-card)" strokeWidth={2} />
            {name && (
              <text data-testid="profile-name" x={Math.min(Math.max(x, half), width - half)} y={nameY} textAnchor="middle" fontSize={14} fontWeight={700} fill="var(--tc-text)" stroke="var(--tc-card)" strokeWidth={4} strokeLinejoin="round" paintOrder="stroke">
                {name}
              </text>
            )}
          </g>
        )}
      </svg>
      {i != null && (
        <div
          data-testid="profile-tip"
          className={`num pointer-events-none absolute whitespace-nowrap rounded-lg border border-line bg-card px-2 py-1 text-xs shadow ${x > width / 2 ? "-translate-x-full" : ""}`}
          style={{ left: x > width / 2 ? x - 10 : x + 10, top: height - f.bottom - 44 }}
        >
          {distWithUnit(pts[i]!.d)} · {meters(ele[i]!)} · {num(grade, 1)} %
        </div>
      )}
    </div>
  );
}

/** Ganze Strecke: Silhouette mit Kilometerleiste, Anstiege farbig nach Steigung, Kategorien darüber. */
export function RouteView(props: ViewProps & { climbs: Climb[]; start: string | null; finish: string | null; highlight?: { from: number; to: number } | null }) {
  const { pts, ele, width, height, climbs, places, start, finish, highlight, flat = false } = props;
  const id = useId();
  const compact = width < COMPACT_BELOW;
  const last = pts.length - 1;
  const total = pts[last]!.d;
  const model = useMemo(() => {
    const side = compact ? 8 : 14;
    const [lo, hi] = extent(ele, 0, last);
    const span = Math.max(hi - lo, MIN_SPAN_M);
    const base = profileBase(lo, hi);
    const shown = flat ? Math.max(hi - base, MIN_SPAN_M) : Math.max(hi - base, span * 1.25);
    const frame: Frame = {
      left: side,
      right: flat ? SCALE_PX : side,
      // senkrechte Namen brauchen mehr Platz über den Gipfeln
      top: flat ? 22 : places.length || climbs.some((c) => c.name) ? 190 : compact ? 120 : 136,
      bottom: 34,
      from: 0,
      to: last,
      x: (d) => side + (d / total) * (width - side - frame.right),
      y: (e) => frame.top + ((base + shown - e) / shown) * (height - frame.top - frame.bottom),
    };
    const at = (i: number): [number, number] => [frame.x(pts[i]!.d), frame.y(ele[i]!)];
    const line = (a: number, b: number, step: number) => {
      const p: [number, number][] = [];
      for (let i = a; i < b; i += step) p.push(at(i));
      p.push(at(b));
      return p;
    };
    const step = Math.max(1, Math.floor(pts.length / (width * 1.5)));
    const outline = line(0, last, step);
    const edges = climbs.map((c) => ({ all: line(c.from, c.to, step), runs: gradeRuns(pts, ele, c.from, c.to, cellM(total, width)).map((b) => ({ p: line(b.from, b.to, step), color: b.color })) }));
    const startName = start ?? t("elevationProfile.start");
    const finishName = finish ?? t("elevationProfile.finish");
    const endSize = compact ? 14 : 18;
    const boxes: Box[] = [
      [0, side + textWidth(startName, endSize), 0, 44],
      [width - side - textWidth(finishName, endSize), width, 0, 44],
    ];
    const surface = (x: number, reach: number) => outline.reduce((m, [u, v]) => (Math.abs(u - x) < reach ? Math.min(m, v) : m), Infinity);
    const labels: (UprightLabel & { from: number; top: boolean; index: number })[] = [];
    /** Senkrechter Name über der Stelle, wenn er dort nichts verdeckt; `extra` Platz darüber für ein Zeichen. */
    const upright = (index: number, full: string, bold: boolean, extra: number): number | null => {
      const [x, y] = at(index);
      const foot = Math.min(y, surface(x, 10)) - 13;
      const text = meters(ele[index]!);
      const name = fitUpright(text, full, foot - extra);
      if (!name) return null;
      const end = foot - textWidth(`${text} ${name}`) * (bold ? 1.08 : 1);
      const box: Box = [x - 9, x + 9, end - extra, foot + 6];
      if (x < 9 || x > width - 9 || box[2] < 0 || boxes.some((b) => overlaps(b, box))) return null;
      boxes.push(box);
      labels.push({ x, y: foot, height: text, name, bold, from: y, top: bold, index });
      return end;
    };
    // Zeichen über dem Gipfel, größte Anstiege zuerst; Höhe und Länge nur, wo daneben Platz bleibt
    const used: [number, number][] = [];
    const marks = climbs
      .filter((c) => c.category && !flat)
      .sort((a, b) => b.lengthM * b.gradePct - a.lengthM * a.gradePct)
      .flatMap((c) => {
        const [x, y] = at(c.to);
        const free = (half: number) => used.every(([u, h]) => Math.abs(u - x) >= half + h);
        const name = c.name ? shorten(c.name, 26) : null;
        const wide = Math.max(66, name ? textWidth(name, 14) / 2 + 8 : 0);
        const half = !compact && free(wide) ? wide : 19;
        if (!free(half)) return [];
        used.push([x, half]);
        if (half === 19 && name) {
          const end = upright(c.to, name, true, 36);
          if (end != null) return [{ c, x, y, top: end + 8, textX: x, text: false, name, bare: true }];
        }
        const inset = half > 19 ? half - 4 : 14;
        const textX = Math.min(Math.max(x, side + inset), width - side - inset);
        const reach = half > 19 ? half : 12;
        const top = Math.min(y, surface(textX, reach));
        boxes.push(half > 19 ? [textX - half + 6, textX + half - 6, top - (name ? 98 : 82), top] : [textX - 15, textX + 15, top - 42, top]);
        return [{ c, x, y, top, textX, text: half > 19, name, bare: false }];
      });
    // Danach Pässe, dann Orte nach Größe; am Handy jeder Name nur einmal
    const shownNames = new Set(marks.flatMap((m) => m.c.name ?? []));
    for (const p of flat ? [] : stations(pts, ele, places, 0, last, [])) {
      const atMark = marks.some((m) => m.c.name === p.name && Math.abs(pts[m.c.to]!.d - pts[p.index]!.d) <= NEAR_MARK_M);
      const atEnd = !p.top && (p.name === startName || p.name === finishName) && Math.min(pts[p.index]!.d, total - pts[p.index]!.d) <= 1500;
      if (atMark || atEnd || (compact && shownNames.has(p.name))) continue;
      if (upright(p.index, p.name, p.top, 0) != null) shownNames.add(p.name);
    }
    const unitTotal = toDistance(total);
    const kmStep = niceStep(unitTotal, Math.max(2, Math.floor(width / 55)));
    // Kilometer der Gipfel in der Leiste, die größten Anstiege zuerst; runde Kilometer nur, wo noch Platz ist
    const peaks: { x: number; y: number; label: string | null }[] = [];
    const end = width - frame.right;
    const taken = [side + 8, end - 40, end];
    for (const c of [...climbs].sort((a, b) => b.heightM - a.heightM)) {
      const [x, y] = at(c.to);
      const free = taken.every((u) => Math.abs(u - x) >= 38);
      if (free) taken.push(x);
      peaks.push({ x, y, label: free ? num(toDistance(pts[c.to]!.d), 1) : null });
    }
    // Auch Pässe ohne Anstieg, etwa auf dem Rückweg
    for (const l of labels) {
      if (!l.top || peaks.some((p) => Math.abs(p.x - l.x) < 6)) continue;
      const free = taken.every((u) => Math.abs(u - l.x) >= 38);
      if (free) taken.push(l.x);
      peaks.push({ x: l.x, y: l.from, label: free ? num(toDistance(pts[l.index]!.d), 1) : null });
    }
    const ticks: number[] = [];
    for (let k = 1; k * kmStep < unitTotal; k++) {
      const x = frame.x(fromDistance(k * kmStep));
      if (x > side + 34 && x < end - 74 && taken.every((u) => Math.abs(u - x) >= 38)) ticks.push(k * kmStep);
    }
    // Was nicht fest angeschrieben ist, nennt der Zeiger
    const written = new Set([...labels.map((l) => l.index), ...marks.flatMap((m) => (m.name && (m.text || m.bare) ? [m.c.to] : []))]);
    const named: NamedPoint[] = [
      ...(flat && start ? [{ index: 0, name: start }] : []),
      ...climbs.flatMap((c) => (c.name ? [{ index: c.to, name: c.name }] : [])),
      ...stations(pts, ele, places, 0, last, []).map((p) => ({ index: p.index, name: p.name })),
      ...(flat && finish ? [{ index: last, name: finish }] : []),
    ].filter((n) => !written.has(n.index) && !marks.some((m) => m.name === n.name && written.has(m.c.to) && Math.abs(pts[m.c.to]!.d - pts[n.index]!.d) <= NEAR_MARK_M));
    return { frame, named, outline, edges, marks, labels, peaks, startName, finishName, ticks, digits: kmStep < 1 ? Math.ceil(-Math.log10(kmStep)) : 0, scale: flat ? heightLines(frame, base, hi) : [] };
  }, [pts, ele, climbs, places, start, finish, width, height, compact, flat, last, total]);
  const { frame, named, outline, edges, marks, labels, peaks, startName, finishName, ticks, digits, scale } = model;
  const bar = height - frame.bottom;
  const x0 = frame.left;
  const x1 = width - frame.right;
  const areaTop = flat ? 1 : 48;
  return (
    <Stage {...props} frame={frame} named={named} nameY={flat ? 14 : 62} label={t("elevationProfile.route.aria", { length: distWithUnit(total, 1), count: climbs.length })}>
      <BodyGradient id={id} />
      <path d={`M${x0} ${bar}L${path(outline)}V${bar}Z`} fill={`url(#${id})`} />
      <rect x={x0} y={bar} width={x1 - x0} height={30} fill="var(--tc-profile-bar)" />
      <HeightLines lines={scale} x0={x0} x1={x1} />
      {highlight && (
        <rect data-testid="profile-segment" x={frame.x(pts[highlight.from]!.d)} y={areaTop} width={Math.max(2, frame.x(pts[highlight.to]!.d) - frame.x(pts[highlight.from]!.d))} height={bar - areaTop} className="tc-selected-area" />
      )}
      {peaks.map((p) => (
        <line key={p.x} data-testid="profile-peak" x1={p.x} x2={p.x} y1={p.y} y2={bar} stroke="#fff" strokeOpacity={0.75} strokeWidth={1.2} />
      ))}
      {edges.map((e, i) => (
        <g key={i} fill="none" strokeLinejoin="round">
          <path d={`M${path(e.all)}`} stroke="var(--tc-profile-rim)" strokeWidth={9} />
          {e.runs.map((b, j) => (
            <path key={j} d={`M${path(b.p)}`} stroke={b.color} strokeWidth={6} />
          ))}
        </g>
      ))}
      {!flat && <path d={`M${x0} 48V${bar}M${x1} 48V${bar}`} stroke="var(--tc-muted)" />}
      {labels.map((l) => (
        <g key={`${l.index}-${l.name}`} data-testid="profile-place">
          <line x1={l.x} x2={l.x} y1={l.from} y2={l.y + 5} stroke="var(--tc-text)" />
          <Upright {...l} />
        </g>
      ))}
      {marks.map(({ c, x, y, top, textX, text, name, bare }) => (
        <g key={c.from} data-testid="profile-mark">
          {!bare && <line x1={x} x2={x} y1={y} y2={top - (text ? 14 : 10)} stroke="var(--tc-text)" />}
          {text && (
            <g textAnchor="middle" fill="var(--tc-text)">
              <text x={textX} y={top - (name ? 53 : 36)} fontWeight={name ? 400 : 700}>
                {meters(ele[c.to]!)}
              </text>
              {name && (
                <text x={textX} y={top - 36} fontWeight={750} fontSize={14}>
                  {name}
                </text>
              )}
              <text x={textX} y={top - 20}>
                {lengthAndGrade(c)}
              </text>
            </g>
          )}
          <Badge x={textX} y={top - (text ? (name ? 83 : 66) : 26)} category={c.category!} />
        </g>
      ))}
      {!flat && [
        { i: 0, x: x0, anchor: "start" as const, name: startName },
        { i: last, x: x1, anchor: "end" as const, name: finishName },
      ].map((e) => (
        <g key={e.i} textAnchor={e.anchor} fill="var(--tc-text)">
          <text x={e.x} y={18} fontWeight={800} fontSize={compact ? 14 : 18}>
            {e.name}
          </text>
          <text x={e.x} y={36} fontSize={compact ? 12 : 14}>
            {meters(ele[e.i]!)}
          </text>
        </g>
      ))}
      <g fill="#fff" fontWeight={650}>
        <text x={x0 + 8} y={bar + 20}>
          0
        </text>
        {ticks.map((k) => (
          <text key={k} x={frame.x(fromDistance(k))} y={bar + 20} textAnchor="middle" fontWeight={400} opacity={0.65}>
            {num(k, digits)}
          </text>
        ))}
        {peaks.map((p) =>
          p.label ? (
            <text key={p.x} x={p.x} y={bar + 20} textAnchor="middle">
              {p.label}
            </text>
          ) : null,
        )}
        <text x={x1 - 6} y={bar + 20} textAnchor="end">
          {distWithUnit(total, 1)}
        </text>
      </g>
    </Stage>
  );
}

/** Was der Block zeigt: einen Anstieg oder ein ganzes Segment. */
export interface Block {
  from: number;
  to: number;
  foot: string;
  top: string;
  category: ClimbCategory | null;
  /** Lage des Endes auf der Strecke; `false`, wenn der Block die ganze Strecke ist. */
  positioned: boolean;
}

/** Anstieg oder Segment als schräg gestellter Block: Straße fein nach Steigung gefärbt, Prozentwerte je Kilometer auf der Front. */
export function BlockView(props: ViewProps & { block: Block }) {
  const { pts, ele, width, height, block, places, flat = false } = props;
  const id = useId();
  const compact = width < COMPACT_BELOW;
  const { from, to, foot: footName, top: topName } = block;
  const dx = compact ? 10 : 15;
  const dy = compact ? 12 : 17;
  const lengthM = pts[to]!.d - pts[from]!.d;
  const heightM = ele[to]! - ele[from]!;
  const gradePct = (heightM / lengthM) * 100;
  const model = useMemo(() => {
    const [lo, hi] = extent(ele, from, to);
    const start = pts[from]!.d;
    const left = dx + (compact ? 6 : 14);
    const right = compact ? 34 : 60;
    const foot = flat ? 30 : compact ? 40 : 54;
    const frame: Frame = {
      left,
      right,
      top: flat ? 40 : compact ? 110 : 96,
      bottom: 32,
      from,
      to,
      x: (d) => left + ((d - start) / (pts[to]!.d - start)) * (width - left - right),
      y: (e) => frame.top + ((hi - e) / Math.max(hi - lo, 20)) * (height - frame.top - frame.bottom - foot),
    };
    const line = (a: number, b: number) => {
      const p: [number, number][] = [];
      for (let i = a; i <= b; i++) p.push([frame.x(pts[i]!.d), frame.y(ele[i]!)]);
      return p;
    };
    const step = niceStep(toElevation(hi) - toElevation(lo), flat ? 4 : compact ? 6 : 8);
    const perMeter = toElevation(1);
    const grid: { e: number; y: number }[] = [];
    for (let e = Math.ceil(toElevation(lo) / step) * step; e <= toElevation(hi); e += step) grid.push({ e, y: frame.y(e / perMeter) });
    return {
      frame,
      front: line(from, to),
      grid,
      bins: gradeBins(pts, ele, from, to, (width - left - right) / 42).map((b) => ({ ...b, x0: frame.x(pts[b.from]!.d), x1: frame.x(pts[b.to]!.d), y: frame.y(ele[b.from]!) })),
      runs: gradeRuns(pts, ele, from, to, cellM(pts[to]!.d - start, width - left - right)).map((b) => ({ ...b, p: line(b.from, b.to) })),
    };
  }, [pts, ele, from, to, width, height, compact, flat, dx]);
  const { frame, front, grid, bins, runs } = model;
  const bar = height - frame.bottom;
  const foot = height - 4;
  const [x0, y0] = front[0]!;
  const [x1, y1] = front[front.length - 1]!;
  const shift = (p: [number, number][], k: number) => p.map(([x, y]): [number, number] => [x - dx * k, y - dy * k]);
  const side = (a: number, b: number) => `M${x0} ${b}l${-dx} ${-dy}V${a - dy}L${x0} ${a}Z`;
  const labelX = x0 - dx / 2;
  const labelY = front.reduce((m, [x, y]) => (x - dx < labelX + 9 ? Math.min(m, y - dy) : m), y0 - dy / 2);
  const topX = x1 - dx / 2;
  // Orte unterwegs, auf der Mitte der Straße; der Platz oben rechts gehört dem Gipfel
  const between: UprightLabel[] = [];
  const along = stations(pts, ele, places, from, to, [footName, topName]);
  const named: NamedPoint[] = along.map((p) => ({ index: p.index, name: p.name }));
  const unnamed = [t("elevationProfile.foot"), t("elevationProfile.summit"), t("elevationProfile.start"), t("elevationProfile.finish")];
  if (flat) named.push(...[{ index: from, name: footName }, { index: to, name: topName }].filter((n) => !unnamed.includes(n.name)));
  for (const p of flat ? [] : along) {
    const [px, py] = front[p.index - from]!;
    const x = px - dx / 2;
    const y = front.reduce((m, [u, v]) => (Math.abs(u - dx - x) < 9 ? Math.min(m, v - dy) : m), py - dy / 2) - 13;
    const text = meters(ele[p.index]!);
    const name = fitUpright(text, p.name, y);
    if (!name) continue;
    const end = y - textWidth(`${text} ${name}`);
    if ((end < 60 && x > topX - 200) || Math.abs(x - topX) < 14 || Math.abs(x - labelX) < 18 || between.some((b) => Math.abs(b.x - x) < 18)) continue;
    between.push({ x, y, height: text, name, bold: p.top });
    named.splice(named.findIndex((n) => n.index === p.index), 1);
  }
  return (
    <Stage
      {...props}
      frame={frame}
      named={named}
      nameY={flat ? 13 : 70}
      label={t(block.positioned ? "elevationProfile.climb.aria" : "elevationProfile.segment.aria", { length: distWithUnit(lengthM, 1), height: meters(heightM), grade: num(gradePct, 1) })}
    >
      <BodyGradient id={id} />
      <path d={side(y0, bar)} fill="var(--tc-profile-bottom)" />
      <path d={`M${x0} ${bar}L${path(front)}V${bar}Z`} fill={`url(#${id})`} />
      <path d={side(bar, foot)} fill="var(--tc-profile-bar)" />
      <path d={side(bar, foot)} fill="#fff" opacity={0.18} />
      <rect x={x0} y={bar} width={x1 - x0} height={foot - bar} fill="var(--tc-profile-bar)" />
      <clipPath id={`${id}-front`}>
        <path d={`M${x0} ${bar}L${path(front)}V${bar}Z`} />
      </clipPath>
      {grid.map((g) => (
        <g key={g.e}>
          <line clipPath={`url(#${id}-front)`} x1={x0} x2={x1} y1={g.y} y2={g.y} stroke="#fff" strokeOpacity={0.28} strokeWidth={0.8} />
          <text x={x1 + 5} y={g.y + 4} fill="var(--tc-muted)" fontSize={11}>
            {num(g.e)}
            {compact ? "" : ` ${elevationUnit()}`}
          </text>
        </g>
      ))}
      {runs.map((b) => (
        <path key={b.from} data-testid="profile-run" d={`M${path(b.p)}L${path(shift(b.p, 1).reverse())}Z`} fill={b.color} stroke={b.color} strokeWidth={0.8} />
      ))}
      {bins.map((b, j) => {
        const w = b.x1 - b.x0;
        const mid = b.x0 + w / 2;
        const end = toDistance(b.endM);
        return (
          <g key={b.from} data-testid="profile-bin">
            {j > 0 && <line x1={b.x0} x2={b.x0} y1={b.y} y2={bar} stroke="#fff" strokeOpacity={0.4} strokeDasharray="4 3" />}
            {w >= 18 && (
              <>
                <text x={mid} y={bar - 13} textAnchor="middle" fill="#fff" fontWeight={750} fontSize={w < 30 ? 11.5 : w < 60 ? 14 : 18}>
                  {num(b.gradePct, w < 30 ? 0 : 1)}
                  {w >= 60 ? " %" : ""}
                </text>
                <text x={mid} y={bar + 19} textAnchor="middle" fill="#fff" fontWeight={650}>
                  {num(end, Math.abs(end - Math.round(end)) > 0.05 ? 1 : 0)}
                  {w >= 60 ? ` ${distanceUnit()}` : ""}
                </text>
              </>
            )}
          </g>
        );
      })}
      <g fill="none">
        <path d={`M${path(shift(front, 1))}`} stroke="var(--tc-profile-rim)" strokeWidth={1.4} />
        <path d={`M${path(front)}`} stroke="var(--tc-profile-rim)" strokeWidth={1.4} />
      </g>
      {!flat && (
        <>
          <line x1={labelX} x2={labelX} y1={y0 - dy / 2} y2={labelY - 8} stroke="var(--tc-text)" />
          <Upright x={labelX} y={labelY - 13} height={meters(ele[from]!)} name={shorten(footName, 30)} bold />
          {between.map((b) => (
            <g key={`${b.x}-${b.name}`} data-testid="profile-place">
              <line x1={b.x} x2={b.x} y1={b.y + 13} y2={b.y + 5} stroke="var(--tc-text)" />
              <Upright {...b} />
            </g>
          ))}
          <line x1={topX} x2={topX} y1={y1 - dy / 2} y2={block.category ? 34 : 14} stroke="var(--tc-text)" />
          {block.category && <Badge x={topX} y={20} category={block.category} />}
          <g textAnchor="end" fill="var(--tc-text)" fontSize={14}>
            <text x={topX - 24} y={17} fontWeight={750} fontSize={17}>
              {shorten(topName, compact ? 24 : 60)}
            </text>
            <text x={topX - 24} y={36}>
              {block.positioned ? t("elevationProfile.summitAt", { height: meters(ele[to]!), position: distWithUnit(pts[to]!.d, 1) }) : meters(ele[to]!)}
            </text>
            <text x={topX - 24} y={54}>
              {lengthAndGrade({ lengthM, gradePct })}
            </text>
          </g>
        </>
      )}
    </Stage>
  );
}
