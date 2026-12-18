import { memo, useMemo, useState } from "react";
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import type { ActivityLoad } from "../../api/client";
import { t, type TextKey } from "../../i18n";
import { distanceUnit, duration, num } from "../../utils/format";
import { compareChartData, nearestDatum, type CompareDatum } from "./activityCompareModel";
import { available, channelUnit, type Channel, type TrackPoint } from "./trackModel";
import { COLOR_A, COLOR_B } from "./TwoTrackMap";
import { ZoneBar, zoneAreas, ZonesToggle } from "./ZoneBar";
import { zoneBands, zoneSeconds } from "./zoneModel";
import { useZonesShown } from "./useZonesShown";
import { useSmoothing } from "./smoothing";
import { SmoothingSelect } from "./SmoothingSelect";

interface Props {
  a: TrackPoint[];
  b: TrackPoint[];
  running: boolean;
  /** Punkte unter dem Cursor, Indizes in `a` bzw. `b`; null beim Verlassen. */
  onHover: (hover: { a: number | null; b: number | null } | null) => void;
  /** Belastung von A und B mit Zonensatz (#122); Bänder nach dem Zonensatz von A. */
  loadA?: ActivityLoad | null;
  loadB?: ActivityLoad | null;
}

/** Zeit je Zone: vom Server, sonst aus dem Track mit dem Zonensatz der Aktivität. */
function secondsOf(load: ActivityLoad | null | undefined, pts: TrackPoint[]): number[] | null {
  if (!load?.zone_set) return null;
  if (load.method === "samples" && load.zone_seconds) return load.zone_seconds;
  return zoneSeconds(pts, load.zone_set);
}

const CHANNELS: Channel[] = ["speed", "hr", "ele", "power", "cadence"];

function channelLabel(c: Channel, running: boolean): string {
  if (c === "speed") return t(running ? "detail.chart.pace" : "detail.chart.speed");
  if (c === "cadence") return t(running ? "detail.chart.steps" : "detail.chart.cadence");
  return t(`detail.chart.${c}` as TextKey);
}

/** Achsen- und Tooltipwert; Pace in Minuten je km bzw. Meile als `m:ss`. */
function fmt(c: Channel, running: boolean, v: number): string {
  if (c === "speed" && running) return duration(v * 60_000);
  return num(v, c === "speed" ? 1 : 0);
}

function Dot({ color }: { color: string }) {
  return <i className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} aria-hidden="true" />;
}

/** Tooltip: Distanz, A, B und Unterschied B − A. */
function Tip({ d, c, running }: { d: CompareDatum; c: Channel; running: boolean }) {
  const u = channelUnit(c, running);
  const v = (x: number | null) => (x == null ? "–" : `${fmt(c, running, x)} ${u}`);
  const diff = d.a != null && d.b != null ? d.b - d.a : null;
  const sign = diff == null ? "" : diff > 0 ? "+" : diff < 0 ? "−" : "±";
  return (
    <div className="grid gap-0.5 rounded-[10px] border border-line bg-card px-2.5 py-1.5 text-xs shadow-sm" data-testid="compare-chart-tip">
      <div className="text-muted">{`${num(d.x, 2)} ${distanceUnit()}`}</div>
      <div className="num flex items-center gap-1.5">
        <Dot color={COLOR_A} /> {"A"} {v(d.a)}
      </div>
      <div className="num flex items-center gap-1.5">
        <Dot color={COLOR_B} /> {"B"} {v(d.b)}
      </div>
      {diff != null && <div className="num text-muted">{t("compare.chart.diff", { value: `${sign}${fmt(c, running, Math.abs(diff))} ${u}` })}</div>}
    </div>
  );
}

/**
 * Beide Aktivitäten über der Distanz ab ihrem Start (#118), ein wählbarer Kanal, A blau und B orange. Fährt man darüber,
 * zeigt die Karte die Punkte von A und B an dieser Stelle.
 */
export const CompareChart = memo(function CompareChart({ a, b, running, onHover, loadA = null, loadB = null }: Props) {
  const options = useMemo(() => CHANNELS.filter((c) => available(a, c) || available(b, c)), [a, b]);
  const [chosen, setChosen] = useState<Channel>("speed");
  const c = options.includes(chosen) ? chosen : (options[0] ?? "speed");
  const [smoothing, setSmoothing] = useSmoothing();
  const data = useMemo(() => compareChartData(a, b, c, running, smoothing), [a, b, c, running, smoothing]);
  const [at, setAt] = useState<CompareDatum | null>(null);
  const [zonesOn, setZonesOn] = useZonesShown();
  const secsA = useMemo(() => secondsOf(loadA, a), [loadA, a]);
  const secsB = useMemo(() => secondsOf(loadB, b), [loadB, b]);
  const canZones = secsA != null || secsB != null;
  const showZones = canZones && zonesOn;
  const bandSet = loadA?.zone_set ?? loadB?.zone_set ?? null;

  if (data.length < 2 || options.length === 0) return <p className="text-sm text-muted">{t("detail.chart.empty")}</p>;

  const move = (s: { activeLabel?: string | number | undefined }) => {
    if (s.activeLabel == null) return;
    const d = nearestDatum(data, Number(s.activeLabel)) ?? null;
    setAt(d);
    onHover(d ? { a: d.ia, b: d.ib } : null);
  };
  const leave = () => {
    setAt(null);
    onHover(null);
  };
  const reversed = c === "speed" && running;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">{t("compare.chart.title")}</h2>
        <span className="flex items-center gap-1.5 text-xs text-muted">
          <Dot color={COLOR_A} /> {"A"}
        </span>
        <span className="flex items-center gap-1.5 text-xs text-muted">
          <Dot color={COLOR_B} /> {"B"}
        </span>
        <span className="flex-1" />
        <label className="flex items-center gap-1.5 text-xs text-muted">
          {t("compare.chart.channel")}
          <select
            className="rounded-lg border border-line bg-card-2 px-2 py-1 text-sm text-text"
            value={c}
            onChange={(e) => setChosen(e.target.value as Channel)}
            data-testid="compare-chart-channel"
          >
            {options.map((o) => (
              <option key={o} value={o}>
                {channelLabel(o, running)}
              </option>
            ))}
          </select>
        </label>
        <SmoothingSelect value={smoothing[c]} onChange={(v) => setSmoothing(c, v)} label={t("chart.smoothing")} />
        {canZones && (
          <ZonesToggle
            on={zonesOn}
            onChange={setZonesOn}
          />
        )}
      </div>
      <div className="h-[260px] touch-pan-y select-none" data-testid="compare-chart">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={data}
            margin={{ top: 4, right: 4, bottom: 0, left: 4 }}
            onMouseMove={move}
            onMouseLeave={leave}
            onTouchMove={move}
            onTouchEnd={leave}
          >
            <CartesianGrid stroke="var(--tc-line)" vertical={false} />
            {showZones && c === "hr" && bandSet && zoneAreas(zoneBands(bandSet))}
            <XAxis
              dataKey="x"
              type="number"
              domain={["dataMin", "dataMax"]}
              tickFormatter={(v: number) => `${num(v, 0)} ${distanceUnit()}`}
              tick={{ fill: "var(--tc-muted)", fontSize: 11 }}
              stroke="var(--tc-line)"
            />
            <YAxis
              reversed={reversed}
              domain={["auto", "auto"]}
              tickFormatter={(v: number) => fmt(c, running, v)}
              tick={{ fill: "var(--tc-muted)", fontSize: 11 }}
              stroke="var(--tc-line)"
              width={48}
            />
            <Tooltip isAnimationActive={false} content={() => (at ? <Tip d={at} c={c} running={running} /> : null)} />
            <Line dataKey="a" name="A" type="monotone" stroke={COLOR_A} strokeWidth={1.6} isAnimationActive={false} dot={false} activeDot={{ r: 3 }} connectNulls={false} />
            <Line dataKey="b" name="B" type="monotone" stroke={COLOR_B} strokeWidth={1.4} isAnimationActive={false} dot={false} activeDot={{ r: 3 }} connectNulls={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1.5 text-xs text-muted">{t("compare.chart.hint")}</p>
      {showZones && (
        <div className="mt-3 grid gap-1" data-testid="compare-zone-bars">
          <span className="text-xs text-muted">{t("chart.zones.all")}</span>
          {secsA && <ZoneBar seconds={secsA} label={<Dot color={COLOR_A} />} testId="zone-bar-a" />}
          {secsB && <ZoneBar seconds={secsB} label={<Dot color={COLOR_B} />} testId="zone-bar-b" />}
        </div>
      )}
    </div>
  );
});
