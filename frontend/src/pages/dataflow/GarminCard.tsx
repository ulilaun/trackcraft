import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { RefreshCw, RotateCcw } from "lucide-react";
import { apiGet, apiPost, type GarminActivityListResponse, type GarminStatus, type GarminStatusResponse } from "../../api/client";
import { Card } from "../../components/Card";
import { Problem, problemText } from "../../components/Problem";
import { useConfig } from "../../hooks/useConfig";
import { useGarminStatus } from "../../hooks/useGarmin";
import { useModules } from "../../hooks/useModules";
import { t, type TextKey } from "../../i18n";
import { dateTime, num } from "../../utils/format";
import { UNSETTLED, unsettledCount } from "../settings/garminModel";
import { GarminStatusLine } from "../settings/GarminStatusLine";

const button =
  "inline-flex items-center gap-1.5 rounded-lg border border-line bg-card-2 px-3 py-1.5 text-sm text-text hover:bg-card disabled:opacity-50";
const primary = "inline-flex items-center gap-1.5 rounded-lg bg-accent-strong px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50";

function Progress({ s }: { s: GarminStatus }) {
  const p = s.progress;
  const total = s.counts;
  // Gesamtzahl steht erst nach dem Lesen der Liste fest; bis dahin ein pulsierender Balken ohne Anteil.
  const known = p.total > 0;
  const pct = known ? Math.min(100, Math.round((p.processed / p.total) * 100)) : 0;
  return (
    <div className="grid gap-1 text-sm" aria-live="polite">
      {s.running && (
        <>
          <div
            className="h-1.5 overflow-hidden rounded-full bg-card-2"
            role="progressbar"
            aria-label={t("garmin.running")}
            aria-valuemin={known ? 0 : undefined}
            aria-valuemax={known ? 100 : undefined}
            aria-valuenow={known ? pct : undefined}
          >
            {known ? (
              <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${pct}%` }} />
            ) : (
              <div className="h-full w-full animate-pulse rounded-full bg-accent/40" />
            )}
          </div>
          <p>
            {t(s.backfill_done ? "garmin.runningNew" : "garmin.runningBackfill")} ·{" "}
            {t("garmin.progress", { processed: num(p.processed), total: num(p.total), imported: num(p.imported), linked: num(p.linked) })}
            {p.phase && ` · ${t(`garmin.phase.${p.phase}` as TextKey)}`}
          </p>
        </>
      )}
      <p className="text-muted">
        {t("garmin.totals", { imported: num(total.imported), linked: num(total.linked), unsettled: num(unsettledCount(s)) })}
        {!s.backfill_done && s.configured && !s.running && ` · ${t("garmin.backfillPending")}`}
      </p>
    </div>
  );
}

function HealthStatus({ s, tz }: { s: GarminStatus; tz: string | undefined }) {
  const h = s.health;
  return (
    <p className={`text-sm ${h.last_error ? "text-danger" : "text-muted"}`} data-testid="garmin-health-status">
      {t("garmin.phase.health")}
      {": "}
      {h.last_error
        ? h.last_error.message
        : h.last_success_at
          ? t("garmin.healthStatus", { when: dateTime(h.last_success_at, tz, true), n: num(h.measurements) })
          : t("garmin.healthNever")}
    </p>
  );
}

function Unsettled({ s, tz }: { s: GarminStatus; tz: string | undefined }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const count = unsettledCount(s);
  const list = useQuery({
    queryKey: ["garmin", "unsettled", count],
    queryFn: () => apiGet<GarminActivityListResponse>(`/garmin/activities?status=${UNSETTLED.join(",")}&limit=200`),
    enabled: open && count > 0,
  });
  const retry = useMutation({
    mutationFn: () => apiPost("/garmin/activities/retry", undefined),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["garmin"] }),
  });
  if (count === 0) return null;
  return (
    <details className="text-sm" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer select-none">
        {t("garmin.unsettled", { count: num(count) })}
      </summary>
      <div className="mt-2 grid gap-2">
        <p className="text-xs text-muted">{t("garmin.unsettledHint")}</p>
        {list.error && <Problem error={list.error} />}
        {list.data && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted">
                <tr className="border-b border-line">
                  <th className="px-2 py-1 text-left font-medium">{t("garmin.col.date")}</th>
                  <th className="px-2 py-1 text-left font-medium">{t("garmin.col.type")}</th>
                  <th className="px-2 py-1 text-left font-medium">{t("garmin.col.status")}</th>
                  <th className="px-2 py-1 text-left font-medium">{t("garmin.col.reason")}</th>
                </tr>
              </thead>
              <tbody>
                {list.data.data.map((a) => (
                  <tr key={a.garmin_id} className="border-b border-line last:border-0 align-top">
                    <td className="num whitespace-nowrap px-2 py-1">{dateTime(a.start_time, tz, true)}</td>
                    <td className="px-2 py-1 font-mono text-xs">{a.type_key ?? "–"}</td>
                    <td className="whitespace-nowrap px-2 py-1">{t(`garmin.status.${a.status}` as TextKey)}</td>
                    <td className="px-2 py-1 text-muted">{a.reason ?? a.reason_code ?? "–"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {list.data.meta.total > list.data.data.length && (
              <p className="mt-1 text-xs text-muted">{t("garmin.more", { count: num(list.data.meta.total - list.data.data.length) })}</p>
            )}
          </div>
        )}
        <div>
          <button type="button" className={button} disabled={retry.isPending || s.running} onClick={() => retry.mutate()}>
            <RotateCcw size={14} aria-hidden /> {t("garmin.retry")}
          </button>
          {retry.error && <Problem error={retry.error} />}
        </div>
      </div>
    </details>
  );
}

/** Karte „Garmin Connect“ der Seite Daten (#166): Abruf anstoßen, Fortschritt, letzter Lauf, nicht übernommene. */
export function GarminCard() {
  const queryClient = useQueryClient();
  const tz = useConfig().data?.data.timezone;
  const modules = useModules();
  // Angestoßener Lauf: Zeitpunkt und der Laufbeginn davor; ein neuer Laufbeginn zeigt, dass er gestartet ist.
  const [requested, setRequested] = useState<{ at: number; before: string | null } | null>(null);
  const status = useGarminStatus(requested?.at ?? null);
  const s = status.data?.data;
  const sync = useMutation({
    mutationFn: () => apiPost<GarminStatusResponse>("/garmin/sync", undefined),
    onSuccess: (data) => {
      setRequested({ at: Date.now(), before: data.data.last_run_started_at });
      queryClient.setQueryData(["garmin", "status"], data);
    },
  });

  if (status.error) return <Problem error={status.error} />;
  if (!s) return <p className="text-sm text-muted">{t("state.loading")}</p>;
  const starting = requested !== null && !s.running && !s.last_error && s.last_run_started_at === requested.before;
  const active = s.running || starting;

  return (
    <Card title={t("garmin.title")} className="min-w-0">
      <div className="grid gap-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <GarminStatusLine s={s} tz={tz} />
          {s.configured && (
            <button type="button" className={primary} disabled={active || sync.isPending} onClick={() => sync.mutate()}>
              <RefreshCw size={14} className={active ? "animate-spin" : ""} aria-hidden />
              {active ? t("garmin.running") : t("garmin.syncNow")}
            </button>
          )}
        </div>
        {sync.error && <p className="text-sm text-danger">{problemText(sync.error)}</p>}
        {s.configured && <Progress s={s} />}
        {s.configured && modules.health && s.health.enabled && <HealthStatus s={s} tz={tz} />}
        <Unsettled s={s} tz={tz} />
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <Link className="underline" to="/einstellungen/quellen">
            {t(s.configured ? "garmin.toSettings" : "garmin.setUp")}
          </Link>
          {s.counts.imported + s.counts.linked > 0 && (
            <Link className="underline" to="/aktivitaeten">
              {t("garmin.toActivities")}
            </Link>
          )}
        </p>
      </div>
    </Card>
  );
}
