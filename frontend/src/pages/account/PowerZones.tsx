import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { apiDelete, apiGet, apiPatch, apiPost, type PowerZoneSet, type PowerZoneSetResponse, type PowerZonesResponse, type SportClass } from "../../api/client";
import { Card } from "../../components/Card";
import { primaryButton, secondaryButton } from "../../components/Dialog";
import { useFlash } from "../../components/Flash";
import { Problem } from "../../components/Problem";
import { SportIcon } from "../../components/SportIcon";
import { t, type TextKey } from "../../i18n";
import { SPORT_CLASSES } from "../../utils/sports";
import { addDays, dayDate } from "../../utils/format";
import { zoneColor } from "../activities/ZoneBar";
import { POWER_DEFAULT_BOUNDS, newPowerForm, powerFormOf, powerInput, powerProblem, previewWatts, type PowerZoneForm } from "./powerZoneModel";

const input = "w-full rounded-lg border border-line bg-card-2 px-2 py-1.5 text-sm text-text disabled:opacity-60";
const small = "w-16 rounded-lg border border-line bg-card-2 px-2 py-1 text-right text-sm text-text";
/** Sportklassen, die eigene Leistungszonen bekommen können */
const ZONE_CLASSES: SportClass[] = SPORT_CLASSES.filter((c) => c !== "unknown");

type Tab = SportClass | "general";
const scopeOf = (tab: Tab): SportClass | null => (tab === "general" ? null : tab);

/**
 * Abschnitt „Leistung“ der Kontoseite (#141): FTP und Leistungszonen je Sportklasse mit Verlauf, aufgebaut wie die
 * HF-Zonen. Daraus rechnet der Server IF, TSS und Zeit in Zonen; die Form bleibt bei TRIMP.
 */
export function PowerZones({ today }: { today: string }) {
  const zones = useQuery({ queryKey: ["power-zones"], queryFn: () => apiGet<PowerZonesResponse>("/power-zones") });
  const [tab, setTab] = useState<Tab>("general");
  const [extra, setExtra] = useState<SportClass | null>(null);
  const [picked, setPicked] = useState<string | "new" | null>(null);

  const sets = zones.data?.data ?? [];
  const classesWithSets = ZONE_CLASSES.filter((c) => sets.some((s) => s.sport_class === c) || c === extra);
  const free = ZONE_CLASSES.filter((c) => !classesWithSets.includes(c));
  const history = sets.filter((s) => s.sport_class === scopeOf(tab));
  const current = picked === "new" ? null : (history.find((s) => s.id === picked) ?? history[history.length - 1] ?? null);
  const draft = picked === "new" || !current;
  const base = history[history.length - 1] ?? sets.find((s) => s.sport_class === null);

  const choose = (next: Tab) => {
    setTab(next);
    setPicked(null);
  };

  return (
    <Card>
      <div className="grid gap-4" data-testid="power-zones">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">{t("powerZones.title")}</h2>
          <span className="text-xs text-muted">{t("powerZones.subtitle")}</span>
        </div>
        {zones.error && <Problem error={zones.error} />}

        <div className="flex flex-wrap items-end gap-1 border-b border-line" role="tablist" aria-label={t("powerZones.title")}>
          {(["general", ...classesWithSets] as Tab[]).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              onClick={() => choose(k)}
              className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-1.5 text-sm ${tab === k ? "border-accent font-semibold text-text" : "border-transparent text-muted hover:text-text"}`}
            >
              {k === "general" ? (
                <>
                  {t("zones.general")}
                  <span className="text-[11px] font-normal text-muted">{t("zones.default")}</span>
                </>
              ) : (
                <>
                  <SportIcon sport={k} size={14} decorative />
                  {t(`sport.${k}` as TextKey)}
                </>
              )}
            </button>
          ))}
          {free.length > 0 && sets.some((s) => s.sport_class === null) && (
            <select
              className="mb-1 ml-1 rounded-lg border border-line bg-card-2 px-2 py-1 text-sm text-muted"
              aria-label={t("powerZones.addClass")}
              value=""
              onChange={(e) => {
                const c = e.target.value as SportClass;
                setExtra(c);
                setTab(c);
                setPicked("new");
              }}
            >
              <option value="">+ {t("powerZones.addClass")}</option>
              {free.map((c) => (
                <option key={c} value={c}>
                  {t(`sport.${c}` as TextKey)}
                </option>
              ))}
            </select>
          )}
        </div>

        {zones.data && (
          <PowerZoneEditor
            key={`${tab}/${draft ? "new" : current?.id}/${current?.valid_from ?? ""}`}
            scope={scopeOf(tab)}
            set={draft ? null : current}
            initial={draft ? newPowerForm(base, today) : powerFormOf(current as PowerZoneSet)}
            history={history}
            onPick={(id) => setPicked(id)}
            onSaved={(id) => setPicked(id)}
            onDeleted={() => {
              setPicked(null);
              if (history.length <= 1 && tab !== "general") {
                setExtra(null);
                setTab("general");
              }
            }}
          />
        )}
      </div>
    </Card>
  );
}

function PowerZoneEditor({
  scope,
  set,
  initial,
  history,
  onPick,
  onSaved,
  onDeleted,
}: {
  scope: SportClass | null;
  /** `null`: neuer, noch nicht gespeicherter Stand */
  set: PowerZoneSet | null;
  initial: PowerZoneForm;
  history: PowerZoneSet[];
  onPick: (id: string | "new") => void;
  onSaved: (id: string) => void;
  onDeleted: () => void;
}) {
  const [form, setForm] = useState<PowerZoneForm>(initial);
  const queryClient = useQueryClient();
  const flash = useFlash();
  const problem = powerProblem(form);
  const lower = previewWatts(form);

  const after = () => {
    void queryClient.invalidateQueries({ queryKey: ["power-zones"] });
    void queryClient.invalidateQueries({ queryKey: ["activities"] });
  };
  // „update“ ändert den gewählten Stand, „create“ legt einen weiteren Stand an (ab seinem Datum bis zum nächsten).
  const save = useMutation({
    mutationFn: (mode: "update" | "create") =>
      set && mode === "update"
        ? apiPatch<PowerZoneSetResponse>(`/power-zones/${set.id}`, powerInput(form))
        : apiPost<PowerZoneSetResponse>("/power-zones", { ...powerInput(form), sport_class: scope }),
    onSuccess: (r) => {
      after();
      flash(t("powerZones.saved"));
      onSaved(r.data.id);
    },
  });
  const remove = useMutation({
    mutationFn: () => apiDelete(`/power-zones/${set?.id}`),
    onSuccess: () => {
      after();
      flash(t("zones.deleted"));
      onDeleted();
    },
  });
  const busy = save.isPending || remove.isPending;
  const set_ = (p: Partial<PowerZoneForm>) => {
    setForm((f) => ({ ...f, ...p }));
    save.reset();
  };
  const dateTaken = history.some((h) => h.valid_from === form.valid_from);
  const dateMoved = !!set && form.valid_from !== set.valid_from;
  // Balken bis 20 % über die letzte Grenze, damit Zone 7 sichtbar bleibt
  const top = lower ? Math.round((lower[6] ?? 0) * 1.2) : 0;

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!problem && !busy) save.mutate("update");
      }}
    >
      <p className="text-xs text-muted">
        {scope ? t("zones.classHint", { sport: t(`sport.${scope}` as TextKey) }) : history.length === 0 ? t("powerZones.none") : t("zones.generalHint")}
      </p>
      <div className="grid gap-4 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <div className="grid content-start gap-3">
          <div className="grid grid-cols-2 gap-3">
            <label className="grid content-start gap-1">
              <span className="text-xs font-medium text-muted">{t("zones.validFrom")}</span>
              <input type="date" className={input} value={form.valid_from} disabled={busy} onChange={(e) => set_({ valid_from: e.target.value })} />
              {dateMoved && <span className="text-xs text-warn">{t("zones.dateMoved")}</span>}
            </label>
            <div className="grid content-start gap-1">
              <label className="grid gap-1">
                <span className="text-xs font-medium text-muted">{t("powerZones.ftp")}</span>
                <input className={input} inputMode="numeric" value={form.ftp_w} disabled={busy} onChange={(e) => set_({ ftp_w: e.target.value })} />
              </label>
              <span className="text-xs text-muted">{t("powerZones.ftpHint")}</span>
            </div>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-muted">
                <th className="py-1 text-left font-medium">{t("zones.zone")}</th>
                <th className="py-1 text-right font-medium">{t("powerZones.from")}</th>
                <th className="py-1 text-right font-medium">{t("powerZones.watts")}</th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: 7 }, (_, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="py-1">
                    <span className="inline-flex items-center gap-2">
                      <i className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: zoneColor("power", i + 1) }} />
                      Z{i + 1} {t(`powerZones.name.${i + 1}` as TextKey)}
                    </span>
                  </td>
                  <td className="py-1 text-right">
                    {i === 0 ? (
                      <span className="text-muted">0</span>
                    ) : (
                      <input
                        className={small}
                        inputMode="numeric"
                        aria-label={`Z${i + 1} ${t("powerZones.from")}`}
                        value={form.bounds[i - 1] ?? ""}
                        disabled={busy}
                        onChange={(e) => set_({ bounds: form.bounds.map((x, j) => (j === i - 1 ? e.target.value : x)) })}
                      />
                    )}
                  </td>
                  <td className="num py-1 text-right" data-testid={`power-zone-w-${i + 1}`}>
                    {lower ? (i < 6 ? `${lower[i]}–${(lower[i + 1] ?? 0) - 1}` : `≥ ${lower[i]}`) : "–"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {lower && top > 0 && (
            <div className="flex h-3 overflow-hidden rounded-full" aria-hidden="true">
              {lower.map((lo, i) => {
                const up = i < 6 ? (lower[i + 1] ?? top) : top;
                return <i key={i} style={{ width: `${(Math.max(0, up - lo) / top) * 100}%`, background: zoneColor("power", i + 1) }} />;
              })}
            </div>
          )}
          <p className="text-xs text-muted">
            {t("powerZones.tssHint")}
            {" · "}
            <button type="button" className="text-accent hover:underline" onClick={() => set_({ bounds: POWER_DEFAULT_BOUNDS.map(String) })}>
              {t("powerZones.resetBounds")}
            </button>
          </p>
        </div>

        <div className="grid content-start gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{t("zones.history")}</h3>
          <ul className="grid gap-1">
            {history.map((h, i) => (
              <li key={h.id}>
                <button
                  type="button"
                  onClick={() => onPick(h.id)}
                  className={`num flex w-full justify-between gap-3 rounded-lg px-2 py-1.5 text-left text-sm ${set?.id === h.id ? "bg-card-2 font-semibold" : "hover:bg-card-2"}`}
                >
                  <span>
                    {dayDate(h.valid_from)} – {history[i + 1] ? dayDate(addDays(history[i + 1]!.valid_from, -1)) : t("zones.open")}
                  </span>
                  <span className="text-muted">{t("powerZones.historyFtp", { ftp: h.ftp_w })}</span>
                </button>
              </li>
            ))}
            {!set && <li className="rounded-lg bg-card-2 px-2 py-1.5 text-sm italic text-muted">{t("zones.unsaved")}</li>}
          </ul>
          {set && (
            <button type="button" className={`${secondaryButton} inline-flex items-center justify-center gap-1.5`} onClick={() => onPick("new")} disabled={busy}>
              <Plus size={14} />
              {t("zones.newState")}
            </button>
          )}
          <p className="text-xs text-muted">{t("zones.historyHint")}</p>
          {set && (
            <button
              type="button"
              className="inline-flex items-center gap-1.5 self-start text-sm text-danger hover:underline disabled:opacity-50"
              onClick={() => remove.mutate()}
              disabled={busy}
            >
              <Trash2 size={14} />
              {scope && history.length === 1 ? t("powerZones.removeClass", { sport: t(`sport.${scope}` as TextKey) }) : t("zones.deleteState")}
            </button>
          )}
        </div>
      </div>

      {problem && (
        <p className="text-sm text-danger" role="alert">
          {t(`powerZones.problem.${problem}` as TextKey)}
        </p>
      )}
      {(save.error || remove.error) && <Problem error={save.error ?? remove.error} />}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-3">
        {set && dateTaken && <span className="mr-auto text-xs text-muted">{t("zones.newNeedsDate")}</span>}
        {set && (
          <button type="button" className={secondaryButton} disabled={!!problem || busy || dateTaken} onClick={() => save.mutate("create")}>
            {t("zones.saveAsNew")}
          </button>
        )}
        <button type="submit" className={primaryButton} disabled={!!problem || busy}>
          {save.isPending ? t("edit.saving") : t(set ? "zones.saveChanges" : "zones.save")}
        </button>
      </div>
    </form>
  );
}
