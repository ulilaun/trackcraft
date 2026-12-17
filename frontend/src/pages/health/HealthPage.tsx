import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Download, Pencil, Plus, RefreshCw } from "lucide-react";
import { CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { apiGet, apiPost, type BodyMeasurement, type BodyMeasurementListResponse, type GarminStatusResponse } from "../../api/client";
import { Card } from "../../components/Card";
import { primaryButton } from "../../components/Dialog";
import { useFlash } from "../../components/Flash";
import { MoreMenu } from "../../components/MoreMenu";
import { PeriodButton } from "../../components/PeriodButton";
import { Problem } from "../../components/Problem";
import { useConfig } from "../../hooks/useConfig";
import { t } from "../../i18n";
import { dateOnly, dateTime, num } from "../../utils/format";
import { saveFile } from "../activities/csvExport";
import { healthCsv, healthCsvName } from "./healthCsv";
import {
  LIST_FIRST,
  LIST_MORE,
  METRICS,
  PERIODS,
  chartRows,
  chartSource,
  fmt,
  inPeriod,
  metricOf,
  signedFmt,
  sourceText,
  tiles,
  timeTicks,
  toggleMetric,
  yDomain,
  type ChartRow,
  type MetricKey,
  type PeriodKey,
} from "./healthModel";
import { MeasurementDialog } from "./MeasurementDialog";

const DEFAULT_METRICS: MetricKey[] = ["weight", "fat"];

function readPeriod(p: URLSearchParams): PeriodKey {
  const v = p.get("zeitraum");
  return PERIODS.some((x) => x.key === v) ? (v as PeriodKey) : "1y";
}

function readMetrics(p: URLSearchParams): MetricKey[] {
  const keys = (p.get("werte") ?? "").split(",").filter((k): k is MetricKey => METRICS.some((m) => m.key === k));
  return keys.length ? [...new Set(keys)].slice(0, 2) : DEFAULT_METRICS;
}

/** Achsenbeschriftung nach Zeitraum: Tag, Monat oder Jahr. */
function tickOf(spanDays: number, timeZone?: string) {
  const opts: Intl.DateTimeFormatOptions =
    spanDays <= 100 ? { day: "2-digit", month: "2-digit" } : spanDays <= 400 ? { month: "short" } : { year: "numeric" };
  const f = new Intl.DateTimeFormat(undefined, { ...opts, timeZone });
  return (v: number) => f.format(new Date(v));
}

function ChartTip({ active, payload, byId, timeZone }: { active?: boolean; payload?: { payload: ChartRow }[]; byId: Map<string, BodyMeasurement>; timeZone?: string }) {
  const row = active ? payload?.[0]?.payload : undefined;
  const m = row ? byId.get(row.id) : undefined;
  if (!m) return null;
  return (
    <div className="min-w-44 rounded-lg border border-line bg-card px-3 py-2 text-xs shadow-lg">
      <div className="mb-1 font-semibold">{dateTime(m.measured_at, timeZone, true)}</div>
      {METRICS.map((metric) => {
        const v = metric.value(m);
        return v == null ? null : (
          <div key={metric.key} className="flex justify-between gap-4">
            <span>{t(metric.label)}</span>
            <span className="num">
              {fmt(v)} {metric.unit()}
            </span>
          </div>
        );
      })}
      <div className="mt-1 text-muted">{sourceText(m)}</div>
    </div>
  );
}

/**
 * Seite Gesundheit (#9, Mockup Uli 12.12.2026): Kacheln mit letztem Wert und Änderung im Zeitraum, Klick schaltet die
 * Kurve (höchstens zwei, zweite auf der rechten Achse, gestrichelt), Trend 7 Tage, darunter die neuesten Messungen.
 */
export function HealthPage() {
  const [params, setParams] = useSearchParams();
  const period = readPeriod(params);
  const selected = readMetrics(params);
  const [trendOn, setTrendOn] = useState(true);
  const [shown, setShown] = useState(LIST_FIRST);
  const [dialog, setDialog] = useState<{ m?: BodyMeasurement } | null>(null);
  const cfg = useConfig().data?.data;
  const tz = cfg?.timezone;
  const flash = useFlash();
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ["body-measurements"], queryFn: () => apiGet<BodyMeasurementListResponse>("/body-measurements") });
  const garmin = useQuery({ queryKey: ["garmin", "status"], queryFn: () => apiGet<GarminStatusResponse>("/garmin") });
  const sync = useMutation({
    mutationFn: () => apiPost<GarminStatusResponse>("/garmin/sync", undefined),
    onSuccess: () => flash(t("body.syncStarted")),
  });

  const all = useMemo(() => list.data?.data ?? [], [list.data]);
  // Zeitpunkt beim Öffnen der Seite; reicht für Zeiträume in Tagen
  const [now] = useState(() => Date.now());
  const inRange = useMemo(() => inPeriod(all, period, now), [all, period, now]);
  const tileList = tiles(all, inRange);
  const rows = useMemo(() => chartRows(chartSource(all, period, now), selected), [all, period, now, selected]);
  const byId = useMemo(() => new Map(all.map((m) => [m.id, m])), [all]);
  const newest = [...inRange].reverse();

  const write = (next: { period?: PeriodKey; metrics?: MetricKey[] }) => {
    const p = new URLSearchParams(params);
    const per = next.period ?? period;
    const mets = next.metrics ?? selected;
    if (per === "1y") p.delete("zeitraum");
    else p.set("zeitraum", per);
    if (mets.join(",") === DEFAULT_METRICS.join(",")) p.delete("werte");
    else p.set("werte", mets.join(","));
    setParams(p, { replace: true });
  };

  const [a, b] = selected.map(metricOf);
  const first = rows[0]?.t ?? now;
  const t0 = period === "all" ? first : now - (PERIODS.find((x) => x.key === period)!.days ?? 0) * 86_400_000;
  const spanDays = (now - t0) / 86_400_000;
  const dense = rows.length > 400;

  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{t("nav.health")}</h1>
        <div className="flex items-center gap-2">
          <button type="button" className={`${primaryButton} inline-flex items-center gap-1.5`} onClick={() => setDialog({})}>
            <Plus size={16} />
            {t("body.add")}
          </button>
          <MoreMenu
            label={t("body.actions")}
            items={[
              {
                key: "csv",
                label: t("body.csv"),
                hint: t("body.csvHint"),
                icon: <Download size={16} />,
                disabled: all.length === 0,
                onSelect: () => saveFile(healthCsvName(tz), healthCsv(all, tz), "text/csv;charset=utf-8"),
              },
              {
                key: "sync",
                label: t("body.sync"),
                hint: t("body.syncHint"),
                icon: <RefreshCw size={16} />,
                disabled: !garmin.data?.data.configured || garmin.data.data.running || sync.isPending,
                onSelect: () => sync.mutate(),
              },
            ]}
          />
        </div>
      </div>
      {sync.error && <Problem error={sync.error} />}

      {list.error ? (
        <Problem error={list.error} />
      ) : !list.data ? (
        <p className="text-muted">{t("state.loading")}</p>
      ) : all.length === 0 ? (
        <Card>
          <p className="text-muted">{t("body.empty")}</p>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            {tileList.map(({ metric, last, lastAt, change }) => {
              const pos = selected.indexOf(metric.key);
              const better = change != null && Math.abs(change) >= 0.05 ? change < 0 === metric.lowerIsBetter : null;
              return (
                <button
                  key={metric.key}
                  type="button"
                  aria-pressed={pos >= 0}
                  onClick={() => write({ metrics: toggleMetric(selected, metric.key) })}
                  className={`rounded-card border bg-card p-3 text-left shadow-sm transition hover:border-accent ${pos >= 0 ? "" : "border-line"}`}
                  style={pos >= 0 ? { borderColor: metric.color, boxShadow: `0 0 0 1px ${metric.color}` } : undefined}
                  data-testid={`tile-${metric.key}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold uppercase tracking-wide text-muted">{t(metric.label)}</span>
                    {pos >= 0 && (
                      <i
                        className={`inline-block size-2.5 ${pos === 1 ? "rounded-full" : "rounded-sm"}`}
                        style={{ background: metric.color }}
                        title={t(pos === 0 ? "body.axisLeft" : "body.axisRight")}
                      />
                    )}
                  </div>
                  <div className="num mt-1 whitespace-nowrap text-2xl font-semibold">
                    {fmt(last)}
                    {metric.unit() && <span className="ml-1 text-sm font-normal text-muted">{metric.unit()}</span>}
                  </div>
                  <div className="truncate text-xs text-muted">
                    {change != null ? (
                      <>
                        <span className={better == null ? "" : better ? "text-good" : "text-warn"}>
                          {signedFmt(change)}
                          {metric.unit() && ` ${metric.unit()}`}
                        </span>{" "}
                        {t("body.inPeriod")}
                      </>
                    ) : lastAt ? (
                      t("body.lastAt", { date: dateOnly(lastAt, tz, true) })
                    ) : (
                      t("body.noValue")
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          <Card>
            <div className="grid gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-2">
                  {PERIODS.map((p) => (
                    <PeriodButton
                      key={p.key}
                      on={p.key === period}
                      onClick={() => {
                        write({ period: p.key });
                        setShown(LIST_FIRST);
                      }}
                    >
                      {t(p.label)}
                    </PeriodButton>
                  ))}
                </div>
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted">
                  <input type="checkbox" checked={trendOn} onChange={(e) => setTrendOn(e.target.checked)} />
                  {t("body.trend")}
                </label>
              </div>
              <div className="h-72" data-testid="health-chart">
                {inRange.length === 0 ? (
                  <p className="grid h-full place-items-center text-sm text-muted">{t("body.noneInPeriod")}</p>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={rows} margin={{ top: 6, right: b ? 0 : 6, bottom: 0, left: -6 }}>
                      <CartesianGrid stroke="var(--tc-line)" vertical={false} />
                      <XAxis
                        dataKey="t"
                        type="number"
                        scale="time"
                        domain={[t0, now]}
                        allowDataOverflow
                        ticks={timeTicks(t0, now, spanDays)}
                        tickFormatter={tickOf(spanDays, tz)}
                        minTickGap={32}
                        tick={{ fill: "var(--tc-muted)", fontSize: 11 }}
                        stroke="var(--tc-line)"
                        tickLine={false}
                      />
                      <YAxis
                        yAxisId="a"
                        domain={yDomain(rows, "a", t0) ?? ["auto", "auto"]}
                        allowDataOverflow
                        tickFormatter={(v: number) => num(v, 1)}
                        tick={{ fill: b ? a!.color : "var(--tc-muted)", fontSize: 11 }}
                        stroke="var(--tc-line)"
                        tickLine={false}
                        width={48}
                      />
                      {b && (
                        <YAxis
                          yAxisId="b"
                          orientation="right"
                          domain={yDomain(rows, "b", t0) ?? ["auto", "auto"]}
                          allowDataOverflow
                          tickFormatter={(v: number) => num(v, 1)}
                          tick={{ fill: b.color, fontSize: 11 }}
                          stroke="var(--tc-line)"
                          tickLine={false}
                          width={44}
                        />
                      )}
                      <Tooltip content={<ChartTip byId={byId} timeZone={tz} />} isAnimationActive={false} />
                      <Line
                        yAxisId="a"
                        dataKey="a"
                        stroke="none"
                        connectNulls={false}
                        dot={{ r: dense ? 1.5 : 2.5, fill: a!.color, stroke: "none", fillOpacity: trendOn ? 0.45 : 0.9 }}
                        activeDot={{ r: 4 }}
                        isAnimationActive={false}
                      />
                      {trendOn && <Line yAxisId="a" dataKey="aTrend" stroke={a!.color} strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />}
                      {b && (
                        <Line
                          yAxisId="b"
                          dataKey="b"
                          stroke="none"
                          connectNulls={false}
                          dot={(p: { cx?: number; cy?: number; index?: number; value?: number }) =>
                            p.cx == null || p.cy == null || p.value == null ? (
                              <g key={`b-${p.index}`} />
                            ) : (
                              <rect
                                key={`b-${p.index}`}
                                x={p.cx - (dense ? 1.5 : 2.5)}
                                y={p.cy - (dense ? 1.5 : 2.5)}
                                width={dense ? 3 : 5}
                                height={dense ? 3 : 5}
                                fill={b.color}
                                fillOpacity={trendOn ? 0.45 : 0.9}
                              />
                            )
                          }
                          activeDot={{ r: 4 }}
                          isAnimationActive={false}
                        />
                      )}
                      {b && trendOn && (
                        <Line yAxisId="b" dataKey="bTrend" stroke={b.color} strokeWidth={2} strokeDasharray="6 3" dot={false} connectNulls isAnimationActive={false} />
                      )}
                    </ComposedChart>
                  </ResponsiveContainer>
                )}
              </div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
                {selected.map((k, i) => {
                  const m = metricOf(k);
                  return (
                    <span key={k} className="inline-flex items-center gap-1.5">
                      <i
                        className="inline-block h-[3px] w-3.5 rounded-sm"
                        style={{ background: i === 0 ? m.color : `repeating-linear-gradient(90deg, ${m.color} 0 6px, transparent 6px 9px)` }}
                      />
                      {t(m.label)}
                      {selected.length > 1 && ` (${t(i === 0 ? "body.axisLeft" : "body.axisRight")})`}
                    </span>
                  );
                })}
                <span>{t("body.countInPeriod", { n: num(inRange.length) })}</span>
                <span>{t("body.secondHint")}</span>
              </div>
            </div>
          </Card>

          <Card>
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold">{t("body.list")}</h2>
              <span className="text-xs text-muted">{t("body.listCount", { shown: num(Math.min(shown, newest.length)), n: num(newest.length) })}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-left text-xs text-muted">
                    <th className="py-1.5 pr-2 font-medium">{t("body.date")}</th>
                    <th className="px-2 text-right font-medium">{t("body.weight")}</th>
                    <th className="px-2 text-right font-medium">{t("body.fatShort")}</th>
                    <th className="hidden px-2 text-right font-medium sm:table-cell">{t("body.waterShort")}</th>
                    <th className="hidden px-2 text-right font-medium sm:table-cell">{t("body.muscleShort")}</th>
                    <th className="hidden px-2 text-right font-medium sm:table-cell">{t("body.boneShort")}</th>
                    <th className="px-2 text-right font-medium">{t("body.bmi")}</th>
                    <th className="hidden px-2 font-medium md:table-cell">{t("body.source")}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {newest.slice(0, shown).map((m) => {
                    const v = (k: MetricKey) => metricOf(k).value(m);
                    const unit = (k: MetricKey) => metricOf(k).unit();
                    const cell = (k: MetricKey) => (v(k) == null ? "–" : `${fmt(v(k))} ${unit(k)}`.trim());
                    return (
                      <tr key={m.id} className="border-b border-line last:border-0">
                        <td className="py-1.5 pr-2">
                          {dateTime(m.measured_at, tz, true)}
                          {m.note && <div className="text-xs text-muted">{m.note}</div>}
                        </td>
                        <td className="num whitespace-nowrap px-2 text-right">{cell("weight")}</td>
                        <td className="num whitespace-nowrap px-2 text-right">{cell("fat")}</td>
                        <td className="num hidden whitespace-nowrap px-2 text-right sm:table-cell">{cell("water")}</td>
                        <td className="num hidden whitespace-nowrap px-2 text-right sm:table-cell">{cell("muscle")}</td>
                        <td className="num hidden whitespace-nowrap px-2 text-right sm:table-cell">{cell("bone")}</td>
                        <td className="num whitespace-nowrap px-2 text-right">{cell("bmi")}</td>
                        <td className="hidden px-2 text-xs text-muted md:table-cell">
                          {sourceText(m)}
                          {m.edited && ` · ${t("body.edited")}`}
                        </td>
                        <td className="text-right">
                          <button
                            type="button"
                            className="rounded-md p-1 text-muted hover:bg-card-2 hover:text-text"
                            title={t("body.edit")}
                            aria-label={`${t("body.edit")}: ${dateTime(m.measured_at, tz, true)}`}
                            onClick={() => setDialog({ m })}
                          >
                            <Pencil size={15} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {newest.length > shown && (
              <div className="mt-3 flex justify-center">
                <button type="button" className="rounded-lg border border-line bg-card-2 px-3 py-1 text-sm hover:border-accent" onClick={() => setShown((n) => n + LIST_MORE)}>
                  {t("body.more")}
                </button>
              </div>
            )}
          </Card>
        </>
      )}

      {dialog && (
        <MeasurementDialog
          measurement={dialog.m}
          onClose={() => setDialog(null)}
          onSaved={() => void queryClient.invalidateQueries({ queryKey: ["body-measurements"] })}
        />
      )}
    </div>
  );
}
