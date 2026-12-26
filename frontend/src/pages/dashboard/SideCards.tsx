import { Link } from "react-router-dom";
import { Flag } from "lucide-react";
import { Area, ComposedChart, ReferenceLine, ResponsiveContainer, XAxis, YAxis } from "recharts";
import type { FormResponse, PeriodBlock, PlanGoal } from "../../api/client";
import { Card } from "../../components/Card";
import { SportIcon } from "../../components/SportIcon";
import { t, tn, type TextKey } from "../../i18n";
import { addDays, dayDate, dist, distanceUnit, duration, hoursMinutes, num } from "../../utils/format";
import { STATE_CLASS, chartPoints, formState, signed, zeroOffset } from "../form/formModel";
import { classesIn, dayBars, monthTitle, totalOf } from "./dashboardModel";
import { DayBars } from "./DayBars";

/** Höhe einer Aktivitätskachel im Feed (Karte `min-h-40`), damit die Kacheln rechts gleich hoch sind (Uli 01.12.2026). */
const ITEM = "lg:h-40";

export function Kpi({ label, value, unit, className = "" }: { label: string; value: string; unit?: string; className?: string }) {
  return (
    // Beschriftung einzeilig und notfalls gekürzt, Wert immer ganz (längere Texte, z. B. Englisch, überlappten sonst)
    <div className={`min-w-0 ${className}`} title={`${label}: ${value}${unit ? ` ${unit}` : ""}`}>
      <div className="truncate text-xs text-muted">{label}</div>
      <div className="num whitespace-nowrap text-lg font-semibold">
        {value}
        {unit && <span className="ml-1 text-xs font-normal text-muted">{unit}</span>}
      </div>
    </div>
  );
}

/** Tage zwischen zwei Kalendertagen (YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** Nächstes Ziel ab heute (frühestes Datum), sonst `undefined`. */
export function nextGoal(goals: PlanGoal[], today: string): PlanGoal | undefined {
  return goals.filter((g) => g.date >= today).sort((a, b) => a.date.localeCompare(b.date))[0];
}

/**
 * Form (Uli 01.12.2026): Fitness, Ermüdung und Form von heute, darunter die Formkurve der letzten Wochen mit
 * Vorschau nach Plan. So hoch wie „Diese Woche“ links; Klick führt zur Seite „Form“.
 */
export function FormCard({ data }: { data: FormResponse["data"] }) {
  const c = data.current;
  const state = formState(c.form);
  // Vorschau nach Plan kann bis zur letzten Einheit reichen; die Kachel zeigt höchstens zwei Wochen voraus
  const until = addDays(data.today, 14);
  const points = chartPoints(data.days, data.forecast.days).filter((p) => p.date <= until);
  const offset = zeroOffset(points);
  return (
    <Link to="/form" className="block h-full rounded-card transition hover:-translate-y-px" data-testid="dashboard-form">
      <Card title={t("dashboard.formTitle")} className="flex h-full flex-col hover:border-accent">
        <div className="grid grid-cols-3 gap-2">
          <Kpi label={t("form.fitness")} value={num(c.fitness)} />
          <Kpi label={t("form.fatigue")} value={num(c.fatigue)} />
          <Kpi label={t("form.form")} value={signed(c.form)} />
        </div>
        <div className="mt-2">
          <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${STATE_CLASS[state]}`}>{t(`form.state.${state}` as TextKey)}</span>
        </div>
        <div className="mt-2 min-h-24 flex-1" aria-hidden>
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={points} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id="dashFormFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset={offset} stopColor="var(--color-good)" stopOpacity={0.35} />
                  <stop offset={offset} stopColor="var(--color-warn)" stopOpacity={0.35} />
                </linearGradient>
              </defs>
              <XAxis dataKey="date" hide />
              <YAxis hide domain={["dataMin", "dataMax"]} />
              <ReferenceLine y={0} stroke="var(--tc-muted)" strokeOpacity={0.6} />
              <ReferenceLine x={data.today} stroke="var(--tc-muted)" strokeDasharray="2 3" />
              <Area dataKey="form" stroke="var(--color-good)" strokeWidth={1.4} fill="url(#dashFormFill)" isAnimationActive={false} />
              <Area
                dataKey="formForecast"
                stroke="var(--color-good)"
                strokeWidth={1.4}
                strokeDasharray="4 3"
                fill="url(#dashFormFill)"
                fillOpacity={0.45}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </Card>
    </Link>
  );
}

/** Nächstes Ziel aus dem Plan mit Countdown, Strecke, Zielzeit und erwarteter Form am Tag (nur wenn vorhanden). */
export function GoalCard({ goal, today, formOnDay }: { goal: PlanGoal; today: string; formOnDay?: number }) {
  const left = daysBetween(today, goal.date);
  return (
    <Link to="/plan" className={`block rounded-card transition hover:-translate-y-px ${ITEM}`} data-testid="dashboard-goal">
      <Card title={t("dashboard.goalTitle")} className="flex h-full flex-col hover:border-accent">
        <div className="flex min-w-0 items-center gap-2">
          <Flag size={16} className="shrink-0 text-accent" aria-hidden />
          <span className="truncate text-base font-semibold">{goal.name}</span>
          <SportIcon sport={goal.sport_class} size={16} />
        </div>
        <div className="truncate text-xs text-muted">
          {[dayDate(goal.date), goal.target_time_s != null ? t("dashboard.goalTime", { time: duration(goal.target_time_s * 1000) }) : null]
            .filter(Boolean)
            .join(" · ")}
        </div>
        <div className="mt-auto grid grid-cols-3 gap-2 pt-2">
          <Kpi label={t("dashboard.goalLeft")} value={left === 0 ? t("dashboard.today") : tn("dashboard.goalDays", left)} />
          <Kpi label={t("dashboard.distance")} value={dist(goal.distance_m)} unit={goal.distance_m == null ? undefined : distanceUnit()} />
          <Kpi label={t("dashboard.goalForm")} value={formOnDay == null ? "–" : signed(formOnDay)} />
        </div>
      </Card>
    </Link>
  );
}

/** Laufender Monat: Einheiten, Zeit, Distanz und Distanz je Tag, so hoch wie eine Aktivität. */
export function MonthCard({ block }: { block: PeriodBlock }) {
  const total = totalOf(block);
  return (
    <Card title={t("dashboard.month", { month: monthTitle(block.period) })} className={`flex flex-col ${ITEM}`}>
      <div className="grid grid-cols-3 gap-2">
        <Kpi label={t("dashboard.count")} value={num(total.count)} />
        <Kpi label={t("dashboard.time")} value={hoursMinutes(total.moving_time_ms)} unit="h" />
        <Kpi label={t("dashboard.distance")} value={dist(total.distance_m)} unit={distanceUnit()} />
      </div>
      <div className="mt-1 min-h-12 flex-1">
        <DayBars bars={dayBars(block, "month")} classes={classesIn(block)} compact />
      </div>
    </Card>
  );
}

/** Laufendes Kalenderjahr, nur Summen, so hoch wie eine Aktivität. */
export function YearCard({ block }: { block: PeriodBlock }) {
  const total = totalOf(block);
  return (
    <Card title={t("dashboard.year", { year: block.period })} className={`flex flex-col ${ITEM}`}>
      <div className="mt-auto grid grid-cols-3 gap-2">
        <Kpi label={t("dashboard.count")} value={num(total.count)} />
        <Kpi label={t("dashboard.time")} value={hoursMinutes(total.moving_time_ms)} unit="h" />
        <Kpi label={t("dashboard.distance")} value={dist(total.distance_m)} unit={distanceUnit()} />
      </div>
    </Card>
  );
}
