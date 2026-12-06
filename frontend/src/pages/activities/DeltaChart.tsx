import { useMemo } from "react";
import { Area, CartesianGrid, ComposedChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { t } from "../../i18n";
import { duration, num } from "../../utils/format";
import { leadText } from "./activityCompareModel";
import { COLOR_A, COLOR_B } from "./TwoTrackMap";

interface Props {
  distanceM: number[];
  /** Zeit von B minus Zeit von A (ms); positiv: A liegt vorn. */
  deltaMs: number[];
}

interface Datum {
  km: number;
  ahead: number | null;
  behind: number | null;
  delta: number;
}

/** Sekunden mit Vorzeichen als `±m:ss`. */
function signed(s: number): string {
  if (Math.round(s) === 0) return "0:00";
  return `${s > 0 ? "+" : "−"}${duration(Math.abs(s) * 1000)}`;
}

/**
 * Vorsprung/Rückstand über die Distanz (#107): oberhalb der Null liegt A vorn (blau), unterhalb B (orange).
 * Fläche zur Nulllinie, damit der Wechsel der Führung sofort sichtbar ist.
 */
export function DeltaChart({ distanceM, deltaMs }: Props) {
  const data = useMemo<Datum[]>(
    () =>
      distanceM.map((d, i) => {
        const s = (deltaMs[i] ?? 0) / 1000;
        return { km: d / 1000, ahead: s >= 0 ? s : 0, behind: s <= 0 ? s : 0, delta: s };
      }),
    [distanceM, deltaMs],
  );
  if (data.length < 2) return <p className="text-sm text-muted">{t("compare.delta.none")}</p>;
  return (
    <div className="h-56 w-full" data-testid="delta-chart">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--tc-line)" strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="km"
            type="number"
            domain={[0, "dataMax"]}
            tickFormatter={(v: number) => num(v, v < 10 ? 1 : 0)}
            unit=" km"
            tick={{ fontSize: 11, fill: "var(--tc-muted)" }}
            stroke="var(--tc-line)"
          />
          <YAxis tickFormatter={(v: number) => signed(v)} width={56} tick={{ fontSize: 11, fill: "var(--tc-muted)" }} stroke="var(--tc-line)" />
          <ReferenceLine y={0} stroke="var(--tc-muted)" />
          <Area dataKey="ahead" type="monotone" stroke={COLOR_A} fill={COLOR_A} fillOpacity={0.25} isAnimationActive={false} dot={false} />
          <Area dataKey="behind" type="monotone" stroke={COLOR_B} fill={COLOR_B} fillOpacity={0.25} isAnimationActive={false} dot={false} />
          <Tooltip
            content={({ active, payload }) => {
              const p = active ? (payload?.[0]?.payload as Datum | undefined) : undefined;
              if (!p) return null;
              return (
                <div className="rounded-lg border border-line bg-card px-2 py-1 text-xs shadow">
                  <div className="text-muted">{num(p.km, 2)} km</div>
                  <div>{leadText(p.delta * 1000)}</div>
                </div>
              );
            }}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
