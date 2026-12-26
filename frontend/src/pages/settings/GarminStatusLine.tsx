import type { GarminStatus } from "../../api/client";
import { t } from "../../i18n";
import { dateOnly, dateTime } from "../../utils/format";
import { garminState } from "./garminModel";

const DOT: Record<ReturnType<typeof garminState>, string> = {
  unconfigured: "bg-muted",
  never: "bg-muted",
  running: "bg-accent animate-pulse",
  error: "bg-danger",
  ok: "bg-good",
};

/** Verbindung, letzter Lauf und Fehler; auf den Seiten Quellen und Daten gleich. */
export function GarminStatusLine({ s, tz }: { s: GarminStatus; tz: string | undefined }) {
  const state = garminState(s);
  return (
    <div className="grid gap-1 text-sm">
      <p className="flex items-center gap-2 font-medium">
        <span className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${DOT[state]}`} aria-hidden />
        {state === "unconfigured" ? t("garmin.notConnected") : t("garmin.connected", { date: dateOnly(s.key_set_at, tz, true) })}
      </p>
      {s.configured && (
        <p className="text-muted">
          {s.last_run_started_at
            ? t("garmin.lastRun", { time: dateTime(s.last_run_finished_at ?? s.last_run_started_at, tz, true) })
            : t("garmin.neverRun")}
          {s.last_success_at && state === "error" && ` · ${t("garmin.lastSuccess", { time: dateTime(s.last_success_at, tz, true) })}`}
        </p>
      )}
      {s.key_unreadable && <p className="text-warn">{t("garmin.keyUnreadable")}</p>}
      {s.last_error && !s.running && <p className="text-danger">{s.last_error.message}</p>}
    </div>
  );
}
