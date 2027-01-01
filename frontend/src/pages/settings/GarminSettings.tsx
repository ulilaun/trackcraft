import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { KeyRound, Trash2 } from "lucide-react";
import { apiPatch, type GarminSettingsUpdate, type GarminStatus, type GarminStatusResponse } from "../../api/client";
import { Card } from "../../components/Card";
import { DayInput } from "../../components/DayInput";
import { Problem, problemText } from "../../components/Problem";
import { useConfig } from "../../hooks/useConfig";
import { useGarminStatus } from "../../hooks/useGarmin";
import { useModules } from "../../hooks/useModules";
import { t } from "../../i18n";
import { GarminStatusLine } from "./GarminStatusLine";
import { intervalOptions } from "./garminModel";

const input = "rounded-lg border border-line bg-card-2 px-2 py-1 text-sm text-text disabled:opacity-60";
const button =
  "inline-flex items-center gap-1.5 rounded-lg border border-line bg-card-2 px-3 py-1.5 text-sm text-text hover:bg-card disabled:opacity-50";
const primary = "inline-flex items-center gap-1.5 rounded-lg bg-accent-strong px-3 py-1.5 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50";

/** Der Aufrufer setzt `key` aus Schlüsselzustand und -datum: nach Speichern oder Entfernen beginnt das Feld neu. */
function KeyField({ s, busy, onSave }: { s: GarminStatus; busy: boolean; onSave: (u: GarminSettingsUpdate) => void }) {
  const [editing, setEditing] = useState(!s.configured);
  const [key, setKey] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);

  if (!editing) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <KeyRound size={16} className="text-muted" aria-hidden />
        <span className="font-mono text-muted">••••••••••</span>
        <button type="button" className={button} disabled={busy} onClick={() => setEditing(true)}>
          {t("garmin.replaceKey")}
        </button>
        {confirmRemove ? (
          <>
            <span className="text-warn">{t("garmin.removeConfirm")}</span>
            <button type="button" className={button} disabled={busy} onClick={() => onSave({ api_key: null, enabled: false })}>
              <Trash2 size={14} aria-hidden /> {t("garmin.removeKey")}
            </button>
            <button type="button" className={button} onClick={() => setConfirmRemove(false)}>
              {t("sports.cancel")}
            </button>
          </>
        ) : (
          <button type="button" className={button} disabled={busy || s.running} onClick={() => setConfirmRemove(true)}>
            <Trash2 size={14} aria-hidden /> {t("garmin.removeKey")}
          </button>
        )}
      </div>
    );
  }
  return (
    <form
      className="grid gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (key.trim()) onSave({ api_key: key.trim() });
      }}
    >
      <label className="grid gap-1 text-sm">
        <span>{t("garmin.key")}</span>
        <input
          className={`${input} font-mono`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={key}
          disabled={busy}
          onChange={(e) => setKey(e.target.value)}
        />
      </label>
      <p className="text-xs text-muted">{t("garmin.keyHint")}</p>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={primary} disabled={busy || key.trim().length < 8}>
          {busy ? t("garmin.checking") : t("garmin.saveKey")}
        </button>
        {s.configured && (
          <button type="button" className={button} onClick={() => setEditing(false)}>
            {t("sports.cancel")}
          </button>
        )}
      </div>
    </form>
  );
}

/** Einstellungen → Quellen (#166): Einrichtung von Garmin Connect. Abruf und Verlauf stehen auf der Seite Daten. */
export function GarminSettings() {
  const queryClient = useQueryClient();
  const tz = useConfig().data?.data.timezone;
  const modules = useModules();
  const status = useGarminStatus();
  const s = status.data?.data;

  const save = useMutation({
    mutationFn: (u: GarminSettingsUpdate) => apiPatch<GarminStatusResponse>("/garmin", u),
    onSuccess: (data) => queryClient.setQueryData(["garmin", "status"], data),
  });

  if (status.error) return <Problem error={status.error} />;
  if (!s) return <p className="text-sm text-muted">{t("state.loading")}</p>;
  const busy = save.isPending;

  return (
    <Card title={t("garmin.title")} className="min-w-0">
      <div className="grid gap-4">
        <GarminStatusLine s={s} tz={tz} />

        {s.configured && (
          <div className="grid gap-3 text-sm sm:grid-cols-2">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={s.enabled}
                disabled={busy}
                onChange={(e) => save.mutate({ enabled: e.target.checked })}
              />
              <span>{t("garmin.auto")}</span>
              <select
                className={input}
                aria-label={t("garmin.interval")}
                value={s.interval_minutes}
                disabled={busy}
                onChange={(e) => save.mutate({ interval_minutes: Number(e.target.value) })}
              >
                {intervalOptions(s.interval_minutes).map((m) => (
                  <option key={m} value={m}>
                    {m < 60 ? t("garmin.minutes", { n: m }) : t("garmin.hours", { n: m / 60 })}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-wrap items-center gap-2">
              <span>{t("garmin.startDate")}</span>
              <DayInput
                className={input}
                commit="blur"
                value={s.start_date}
                disabled={busy || s.running}
                onChange={(day) => save.mutate({ start_date: day })}
              />
              <span className="text-xs text-muted">{t("garmin.startDateHint")}</span>
            </label>
          </div>
        )}

        {s.configured && modules.health && (
          <div className="grid gap-1 text-sm" data-testid="garmin-health">
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={s.health.enabled} disabled={busy} onChange={(e) => save.mutate({ health_enabled: e.target.checked })} />
              <span>{t("garmin.health")}</span>
            </label>
            <span className="text-xs text-muted">{t("garmin.healthHint")}</span>
          </div>
        )}

        <KeyField key={`${s.configured}-${s.key_set_at}`} s={s} busy={busy} onSave={(u) => save.mutate(u)} />
        {save.error && <p className="text-sm text-danger">{problemText(save.error)}</p>}

        {s.configured && (
          <p className="text-xs text-muted">
            <Link className="underline" to="/daten/abruf">
              {t("garmin.toData")}
            </Link>
          </p>
        )}
      </div>
    </Card>
  );
}
