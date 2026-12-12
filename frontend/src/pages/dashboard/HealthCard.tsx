import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { apiGet, type BodyMeasurementListResponse } from "../../api/client";
import { Card } from "../../components/Card";
import { t } from "../../i18n";
import { dateOnly, weightUnit } from "../../utils/format";
import { fmt, metricOf, signedFmt } from "../health/healthModel";

const DAY_MS = 86_400_000;

/** Dashboard-Karte Gewicht (#9): letzter Wert, Änderung in 30 Tagen, Verlauf der letzten 90 Tage. */
export function HealthCard({ timeZone }: { timeZone?: string }) {
  const [now] = useState(() => Date.now());
  const list = useQuery({ queryKey: ["body-measurements"], queryFn: () => apiGet<BodyMeasurementListResponse>("/body-measurements") });
  const all = list.data?.data ?? [];
  const last = all[all.length - 1];
  if (!last) return null;
  const weight = metricOf("weight");
  const before = [...all].reverse().find((m) => now - Date.parse(m.measured_at) >= 30 * DAY_MS);
  const diff = before ? weight.value(last)! - weight.value(before)! : null;
  const spark = all.filter((m) => now - Date.parse(m.measured_at) < 90 * DAY_MS);
  const vals = spark.map((m) => m.weight_g);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const x = (iso: string) => 2 + ((Date.parse(iso) - (now - 90 * DAY_MS)) / (90 * DAY_MS)) * 256;
  const y = (g: number) => 46 - ((g - lo) / (hi - lo || 1)) * 42;

  return (
    <Link to="/gesundheit" className="block rounded-card transition hover:-translate-y-px" data-testid="dashboard-health">
      <Card title={t("body.weight")} className="hover:border-accent">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="num text-2xl font-semibold">
            {fmt(weight.value(last))}
            <span className="ml-1 text-sm font-normal text-muted">{weightUnit()}</span>
          </span>
          {diff != null && (
            <span className={`num text-sm ${Math.abs(diff) < 0.05 ? "text-muted" : diff < 0 ? "text-good" : "text-warn"}`}>
              {t("body.dashboardChange", { value: `${signedFmt(diff)} ${weightUnit()}` })}
            </span>
          )}
          <span className="ml-auto text-xs text-muted">{dateOnly(last.measured_at, timeZone, true)}</span>
        </div>
        {last.body_fat_pct != null && (
          <div className="mt-1 text-xs text-muted">
            {[
              `${t("body.fat")} ${fmt(last.body_fat_pct)} %`,
              last.muscle_mass_g != null && `${t("body.muscle")} ${fmt(metricOf("muscle").value(last))} ${weightUnit()}`,
              last.bmi != null && `${t("body.bmi")} ${fmt(last.bmi)}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </div>
        )}
        {spark.length > 1 && (
          <svg viewBox="0 0 260 50" className="mt-2 h-12 w-full" role="img" aria-label={t("body.dashboardSpark")}>
            <polyline fill="none" stroke={weight.color} strokeWidth={1.8} points={spark.map((m) => `${x(m.measured_at)},${y(m.weight_g)}`).join(" ")} />
          </svg>
        )}
      </Card>
    </Link>
  );
}
