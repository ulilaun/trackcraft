// Zeichnungen des Höhenprofil-Fensters (#128): ganze Strecke und einzelner Anstieg als SVG in Bildschirmpunkten.
import { useId, useMemo, useState, type PointerEvent, type ReactNode } from "react";
import { t } from "../../i18n";
import { distWithUnit, distanceUnit, elevationUnit, fromDistance, num, toDistance, toElevation } from "../../utils/format";
import { MIN_SPAN_M, extent, gradeAt, gradeBins, gradeColor, indexAt, niceStep, profileBase, type Climb, type ClimbCategory, type ProfilePoint } from "./elevationProfileModel";

export interface ViewProps {
  pts: ProfilePoint[];
  /** Geglättete Höhe je Punkt. */
  ele: number[];
  /** Fensterbreite der Glättung in Metern. */
  smoothingM: number;
  width: number;
  height: number;
}

const COMPACT_BELOW = 600;
const meters = (m: number) => `${num(toElevation(m))} ${elevationUnit()}`;
const lengthAndGrade = (c: Climb) => t("elevationProfile.lengthAtGrade", { length: distWithUnit(c.lengthM, 1), grade: num(c.gradePct, 1) });
const path = (p: [number, number][]) => p.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L");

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

/** Zeichenfläche mit Fadenkreuz: Zeigen oder Wischen nennt Stelle, Höhe und Steigung. */
function Stage({ pts, ele, smoothingM, width, height, frame: f, label, children }: ViewProps & { frame: Frame; label: string; children: ReactNode }) {
  const [at, setAt] = useState<number | null>(null);
  const span = pts[f.to]!.d - pts[f.from]!.d;
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    if (px < f.left || px > width - f.right) return setAt(null);
    const d = pts[f.from]!.d + ((px - f.left) / (width - f.left - f.right)) * span;
    setAt(Math.min(f.to, Math.max(f.from, indexAt(pts, d))));
  };
  const i = at != null && at >= f.from && at <= f.to ? at : null;
  const x = i == null ? 0 : f.x(pts[i]!.d);
  // Auf langen Strecken deckt ein Bildpunkt viele Meter ab; die Steigung gilt dann für das sichtbare Stück.
  const grade = i == null ? 0 : gradeAt(pts, ele, i, Math.max(smoothingM / 2, 50, span / 300));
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
        onPointerLeave={() => setAt(null)}
      >
        {children}
        {i != null && (
          <g pointerEvents="none">
            <line x1={x} x2={x} y1={f.top - 14} y2={height - f.bottom} stroke="var(--tc-text)" strokeDasharray="3 3" />
            <circle cx={x} cy={f.y(ele[i]!)} r={5} fill="var(--tc-text)" stroke="var(--tc-card)" strokeWidth={2} />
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
export function RouteView(props: ViewProps & { climbs: Climb[] }) {
  const { pts, ele, width, height, climbs } = props;
  const id = useId();
  const compact = width < COMPACT_BELOW;
  const last = pts.length - 1;
  const total = pts[last]!.d;
  const model = useMemo(() => {
    const side = compact ? 8 : 14;
    const [lo, hi] = extent(ele, 0, last);
    const span = Math.max(hi - lo, MIN_SPAN_M);
    const base = profileBase(lo, hi);
    const shown = Math.max(hi - base, span * 1.25);
    const frame: Frame = {
      left: side,
      right: side,
      top: compact ? 120 : 136,
      bottom: 34,
      from: 0,
      to: last,
      x: (d) => side + (d / total) * (width - 2 * side),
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
    const edges = climbs.map((c) => ({ all: line(c.from, c.to, step), bins: gradeBins(pts, ele, c.from, c.to).map((b) => ({ p: line(b.from, b.to, step), pct: b.gradePct })) }));
    // Zeichen über dem Gipfel, größte Anstiege zuerst; Höhe und Länge nur, wo daneben Platz bleibt
    const used: [number, number][] = [];
    const marks = climbs
      .filter((c) => c.category)
      .sort((a, b) => b.lengthM * b.gradePct - a.lengthM * a.gradePct)
      .flatMap((c) => {
        const [x, y] = at(c.to);
        const free = (half: number) => used.every(([u, h]) => Math.abs(u - x) >= half + h);
        const half = !compact && free(66) ? 66 : 19;
        if (!free(half)) return [];
        used.push([x, half]);
        const inset = half > 19 ? 62 : 14;
        const textX = Math.min(Math.max(x, side + inset), width - side - inset);
        const reach = half > 19 ? half : 12;
        const top = outline.reduce((m, [u, v]) => (Math.abs(u - textX) < reach ? Math.min(m, v) : m), y);
        return [{ c, x, y, top, textX, text: half > 19 }];
      });
    const unitTotal = toDistance(total);
    const kmStep = niceStep(unitTotal, Math.max(2, Math.floor(width / 55)));
    // Kilometer der Gipfel in der Leiste, die größten Anstiege zuerst; runde Kilometer nur, wo noch Platz ist
    const peaks: { x: number; y: number; label: string | null }[] = [];
    const taken = [side + 8, width - side - 40];
    for (const c of [...climbs].sort((a, b) => b.heightM - a.heightM)) {
      const [x, y] = at(c.to);
      const free = taken.every((u) => Math.abs(u - x) >= 38);
      if (free) taken.push(x);
      peaks.push({ x, y, label: free ? num(toDistance(pts[c.to]!.d), 1) : null });
    }
    const ticks: number[] = [];
    for (let k = 1; k * kmStep < unitTotal; k++) {
      const x = frame.x(fromDistance(k * kmStep));
      if (x > side + 34 && x < width - side - 74 && taken.every((u) => Math.abs(u - x) >= 38)) ticks.push(k * kmStep);
    }
    return { frame, outline, edges, marks, peaks, ticks, digits: kmStep < 1 ? Math.ceil(-Math.log10(kmStep)) : 0 };
  }, [pts, ele, climbs, width, height, compact, last, total]);
  const { frame, outline, edges, marks, peaks, ticks, digits } = model;
  const bar = height - frame.bottom;
  const x0 = frame.left;
  const x1 = width - frame.right;
  return (
    <Stage {...props} frame={frame} label={t("elevationProfile.route.aria", { length: distWithUnit(total, 1), count: climbs.length })}>
      <BodyGradient id={id} />
      <path d={`M${x0} ${bar}L${path(outline)}V${bar}Z`} fill={`url(#${id})`} />
      <rect x={x0} y={bar} width={x1 - x0} height={30} fill="var(--tc-profile-bar)" />
      {peaks.map((p) => (
        <line key={p.x} data-testid="profile-peak" x1={p.x} x2={p.x} y1={p.y} y2={bar} stroke="#fff" strokeOpacity={0.75} strokeWidth={1.2} />
      ))}
      {edges.map((e, i) => (
        <g key={i} fill="none" strokeLinejoin="round">
          <path d={`M${path(e.all)}`} stroke="var(--tc-profile-rim)" strokeWidth={9} />
          {e.bins.map((b, j) => (
            <path key={j} d={`M${path(b.p)}`} stroke={gradeColor(b.pct)} strokeWidth={6} />
          ))}
        </g>
      ))}
      <path d={`M${x0} 48V${bar}M${x1} 48V${bar}`} stroke="var(--tc-muted)" />
      {marks.map(({ c, x, y, top, textX, text }) => (
        <g key={c.from} data-testid="profile-mark">
          <line x1={x} x2={x} y1={y} y2={top - (text ? 14 : 10)} stroke="var(--tc-text)" />
          {text && (
            <g textAnchor="middle" fill="var(--tc-text)">
              <text x={textX} y={top - 36} fontWeight={700}>
                {meters(ele[c.to]!)}
              </text>
              <text x={textX} y={top - 20}>
                {lengthAndGrade(c)}
              </text>
            </g>
          )}
          <Badge x={textX} y={top - (text ? 66 : 26)} category={c.category!} />
        </g>
      ))}
      {[
        { i: 0, x: x0, anchor: "start" as const, name: t("elevationProfile.start") },
        { i: last, x: x1, anchor: "end" as const, name: t("elevationProfile.finish") },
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

/** Einzelner Anstieg als schräg gestellter Block: Straße nach Steigung gefärbt, Prozentwerte auf der Front. */
export function ClimbView(props: ViewProps & { climb: Climb }) {
  const { pts, ele, width, height, climb } = props;
  const id = useId();
  const compact = width < COMPACT_BELOW;
  const { from, to } = climb;
  const dx = compact ? 14 : 26;
  const dy = compact ? 20 : 30;
  const model = useMemo(() => {
    const [lo, hi] = extent(ele, from, to);
    const start = pts[from]!.d;
    const left = dx + (compact ? 6 : 14);
    const right = compact ? 34 : 60;
    const foot = compact ? 40 : 54;
    const frame: Frame = {
      left,
      right,
      top: compact ? 118 : 104,
      bottom: 32,
      from,
      to,
      x: (d) => left + ((d - start) / (pts[to]!.d - start)) * (width - left - right),
      y: (e) => frame.top + ((hi - e) / Math.max(hi - lo, 1)) * (height - frame.top - frame.bottom - foot),
    };
    const line = (a: number, b: number) => {
      const p: [number, number][] = [];
      for (let i = a; i <= b; i++) p.push([frame.x(pts[i]!.d), frame.y(ele[i]!)]);
      return p;
    };
    const step = niceStep(toElevation(hi) - toElevation(lo), compact ? 6 : 8);
    const perMeter = toElevation(1);
    const grid: { e: number; x: number; y: number }[] = [];
    for (let e = Math.ceil(toElevation(lo) / step) * step; e <= toElevation(hi); e += step) {
      let i = from;
      while (i < to && ele[i]! < e / perMeter) i++;
      grid.push({ e, x: frame.x(pts[i]!.d), y: frame.y(e / perMeter) });
    }
    return { frame, front: line(from, to), grid, bins: gradeBins(pts, ele, from, to).map((b) => ({ ...b, p: line(b.from, b.to) })) };
  }, [pts, ele, from, to, width, height, compact, dx]);
  const { frame, front, grid, bins } = model;
  const bar = height - frame.bottom;
  const foot = height - 4;
  const [x0, y0] = front[0]!;
  const [x1, y1] = front[front.length - 1]!;
  const shift = (p: [number, number][], k: number) => p.map(([x, y]): [number, number] => [x - dx * k, y - dy * k]);
  const side = (a: number, b: number) => `M${x0} ${b}l${-dx} ${-dy}V${a - dy}L${x0} ${a}Z`;
  const labelX = x0 - dx / 2;
  const labelY = front.reduce((m, [x, y]) => (x - dx < labelX + 9 ? Math.min(m, y - dy) : m), y0 - dy / 2);
  const topX = x1 - dx / 2;
  return (
    <Stage
      {...props}
      frame={frame}
      label={t("elevationProfile.climb.aria", { length: distWithUnit(climb.lengthM, 1), height: meters(climb.heightM), grade: num(climb.gradePct, 1) })}
    >
      <BodyGradient id={id} />
      <path d={side(y0, bar)} fill="var(--tc-profile-bottom)" />
      <path d={`M${x0} ${bar}L${path(front)}V${bar}Z`} fill={`url(#${id})`} />
      <path d={side(bar, foot)} fill="var(--tc-profile-bar)" />
      <path d={side(bar, foot)} fill="#fff" opacity={0.18} />
      <rect x={x0} y={bar} width={x1 - x0} height={foot - bar} fill="var(--tc-profile-bar)" />
      {grid.map((g) => (
        <g key={g.e}>
          <line x1={g.x} x2={x1} y1={g.y} y2={g.y} stroke="#fff" strokeOpacity={0.28} strokeWidth={0.8} />
          <text x={x1 + 5} y={g.y + 4} fill="var(--tc-muted)" fontSize={11}>
            {num(g.e)}
            {compact ? "" : ` ${elevationUnit()}`}
          </text>
        </g>
      ))}
      {bins.map((b, j) => {
        const a = b.p[0]!;
        const w = b.p[b.p.length - 1]![0] - a[0];
        const mid = a[0] + w / 2;
        const color = gradeColor(b.gradePct);
        const end = toDistance(b.endM);
        return (
          <g key={b.from} data-testid="profile-bin">
            <path d={`M${path(b.p)}L${path(shift(b.p, 1).reverse())}Z`} fill={color} stroke={color} strokeWidth={0.8} />
            {j > 0 && <line x1={a[0]} x2={a[0]} y1={a[1]} y2={bar} stroke="#fff" strokeOpacity={0.4} strokeDasharray="4 3" />}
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
        <path d={`M${path(shift(front, 0.5))}`} stroke="#fff" strokeWidth={1.8} strokeDasharray="9 8" />
        <path d={`M${path(front)}`} stroke="var(--tc-profile-rim)" strokeWidth={1.4} />
      </g>
      <line x1={labelX} x2={labelX} y1={y0 - dy / 2} y2={labelY - 8} stroke="var(--tc-text)" />
      <text transform={`translate(${labelX + 4} ${labelY - 13}) rotate(-90)`} fill="var(--tc-text)">
        {meters(ele[from]!)} <tspan fontWeight={700}>{t("elevationProfile.foot")}</tspan>
      </text>
      <line x1={topX} x2={topX} y1={y1 - dy / 2} y2={climb.category ? 34 : 14} stroke="var(--tc-text)" />
      {climb.category && <Badge x={topX} y={20} category={climb.category} />}
      <g textAnchor="end" fill="var(--tc-text)" fontSize={14}>
        <text x={topX - 24} y={17} fontWeight={750} fontSize={17}>
          {t("elevationProfile.summit")}
        </text>
        <text x={topX - 24} y={36}>
          {t("elevationProfile.summitAt", { height: meters(ele[to]!), position: distWithUnit(pts[to]!.d, 1) })}
        </text>
        <text x={topX - 24} y={54}>
          {lengthAndGrade(climb)}
        </text>
      </g>
    </Stage>
  );
}
