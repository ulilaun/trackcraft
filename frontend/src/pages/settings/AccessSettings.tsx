import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, KeyRound, Pencil, Plus } from "lucide-react";
import {
  apiDelete,
  apiGet,
  apiPatch,
  apiPost,
  type Access,
  type AccessCreatedResponse,
  type AccessListResponse,
  type AccessResponse,
  type AccessUsageResponse,
} from "../../api/client";
import { Card } from "../../components/Card";
import { Dialog, dangerButton, primaryButton, secondaryButton } from "../../components/Dialog";
import { useFlash } from "../../components/Flash";
import { Problem } from "../../components/Problem";
import { useConfig } from "../../hooks/useConfig";
import { useModules } from "../../hooks/useModules";
import { t } from "../../i18n";
import { dateTime, dayDate } from "../../utils/format";
import { AREAS, NAME_MAX, emptyForm, formOf, formProblem, inputOf, toggleArea, type AccessForm } from "./accessModel";

const input = "w-full rounded-lg border border-line bg-card-2 px-2 py-1.5 text-sm text-text disabled:opacity-60";

/**
 * Einstellungen → Zugänge (#150): Programme außerhalb des Browsers (Claude, Home Assistant) lesen mit eigenem
 * Token in freigegebenen Bereichen, mit „Darf planen“ (#180) schreiben sie auch geplante Einheiten. Liste wie Plan-Vorlagen, Anlegen und Ändern im Dialog (Uli 20.12.2026).
 */
export function AccessSettings() {
  const accesses = useQuery({ queryKey: ["access-tokens"], queryFn: () => apiGet<AccessListResponse>("/access-tokens") });
  const timeZone = useConfig().data?.data.timezone;
  const [open, setOpen] = useState<{ access: Access | null } | null>(null);
  const list = accesses.data?.data ?? [];

  return (
    <Card>
      <div className="grid gap-3 text-sm">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <p className="min-w-0 flex-1 text-muted">{t("access.intro")}</p>
          <button type="button" className={`${primaryButton} inline-flex items-center gap-1`} onClick={() => setOpen({ access: null })}>
            <Plus size={15} aria-hidden />
            {t("access.add")}
          </button>
        </div>
        {accesses.error && <Problem error={accesses.error} />}
        {accesses.data && list.length === 0 && <p className="text-muted">{t("access.empty")}</p>}
        {list.length > 0 && (
          <ul className="grid gap-1" data-testid="accesses">
            {list.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-lg border border-line bg-card-2 px-3 py-2 text-left hover:border-accent"
                  onClick={() => setOpen({ access: a })}
                  aria-label={t("access.editNamed", { name: a.name })}
                >
                  <KeyRound size={15} className="shrink-0 text-muted" aria-hidden />
                  <span className="grid min-w-0 flex-1">
                    <b className="truncate">{a.name}</b>
                    <span className="truncate text-xs text-muted">{areaSummary(a)}</span>
                  </span>
                  <span className="grid shrink-0 text-right text-xs text-muted">
                    <span className="num">…{a.token_hint}</span>
                    <span>{a.last_used_at ? t("access.lastUsed", { when: dateTime(a.last_used_at, timeZone) }) : t("access.neverUsed")}</span>
                  </span>
                  <Pencil size={14} className="shrink-0 text-muted" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {open && <AccessDialog access={open.access} onClose={() => setOpen(null)} />}
    </Card>
  );
}

function areaSummary(a: Access): string {
  if (a.areas.length === 0) return t("access.noAreas");
  const names = AREAS.filter((x) => a.areas.includes(x.key)).map((x) => t(x.title));
  if (a.heart_rate) names.push(t("access.heartRate"));
  if (a.plan_write && a.areas.includes("plan")) names.push(t("access.planWrite"));
  return names.join(" · ");
}

function Switch({ on, label, disabled, onToggle }: { on: boolean; label: string; disabled?: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-labelledby={label}
      disabled={disabled}
      onClick={onToggle}
      className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-60 ${on ? "bg-accent-strong" : "bg-line"}`}
    >
      <span aria-hidden="true" className={`absolute top-1 size-4 rounded-full bg-white shadow transition-[left] ${on ? "left-6" : "left-1"}`} />
    </button>
  );
}

/** Eingerückter Schalter unter einem Bereich. */
function SubSwitch({ id, title, hint, ...rest }: { id: string; title: string; hint: string; on: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <div className="ml-4 flex items-center gap-3 border-l-2 border-line pl-3">
      <span id={id} className="grid min-w-0 flex-1 gap-0.5">
        <span className="font-medium">{title}</span>
        <span className="text-xs text-muted">{hint}</span>
      </span>
      <Switch label={id} {...rest} />
    </div>
  );
}

/** Anlegen oder Ändern; nach dem Anlegen zeigt der Dialog Einrichtungscode und Token einmal. */
function AccessDialog({ access, onClose }: { access: Access | null; onClose: () => void }) {
  const [form, setForm] = useState<AccessForm>(() => (access ? formOf(access) : emptyForm));
  const [touched, setTouched] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [created, setCreated] = useState<Created | null>(null);
  const modules = useModules();
  const queryClient = useQueryClient();
  const flash = useFlash();
  const problem = formProblem(form);
  const body = inputOf(form, access ?? undefined);
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["access-tokens"] });

  const save = useMutation({
    mutationFn: async (): Promise<Created | null> => {
      if (access) {
        await apiPatch<AccessResponse>(`/access-tokens/${access.id}`, body);
        return null;
      }
      return (await apiPost<AccessCreatedResponse>("/access-tokens", body)).data;
    },
    onSuccess: (data) => {
      refresh();
      if (data) {
        setCreated(data);
      } else {
        flash(t("access.saved"));
        onClose();
      }
    },
  });
  const remove = useMutation({
    mutationFn: () => apiDelete(`/access-tokens/${access?.id}`),
    onSuccess: () => {
      refresh();
      flash(t("access.revoked"));
      onClose();
    },
  });
  const busy = save.isPending || remove.isPending;
  const set = (change: Partial<AccessForm>) => setForm((f) => ({ ...f, ...change }));
  const submit = () => {
    setTouched(true);
    if (!problem && body) save.mutate();
  };

  if (created) {
    return (
      <Dialog
        title={t("access.createdTitle", { name: form.name.trim() })}
        onClose={onClose}
        footer={
          <button type="button" className={primaryButton} data-autofocus onClick={onClose}>
            {t("access.done")}
          </button>
        }
      >
        <CreatedView created={created} />
      </Dialog>
    );
  }

  return (
    <Dialog
      title={access ? t("access.editTitle") : t("access.newTitle")}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          {access && (
            <button
              type="button"
              className={`${confirm ? dangerButton : secondaryButton} mr-auto`}
              disabled={busy}
              onClick={() => (confirm ? remove.mutate() : setConfirm(true))}
            >
              {t(confirm ? "access.confirmRevoke" : "access.revoke")}
            </button>
          )}
          <button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>
            {t("edit.cancel")}
          </button>
          <button type="button" className={primaryButton} disabled={(touched && !!problem) || !body || busy} onClick={submit}>
            {save.isPending ? t("edit.saving") : access ? t("edit.save") : t("access.create")}
          </button>
        </>
      }
    >
      <form
        className="grid gap-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <label className="grid gap-1">
          <span className="text-xs font-medium text-muted">{t("access.name")}</span>
          <input
            className={input}
            value={form.name}
            maxLength={NAME_MAX}
            placeholder={t("access.namePlaceholder")}
            disabled={busy}
            onChange={(e) => set({ name: e.target.value })}
          />
        </label>
        <div className="grid gap-1">
          <span className="text-xs font-medium text-muted">{t("access.areas")}</span>
          <ul className="grid divide-y divide-line">
            {AREAS.map(({ key, title, hint, module }) => {
              const off = module && !modules[module];
              return (
                <li key={key} className="grid gap-2 py-2">
                  <div className="flex items-center gap-3">
                    <span id={`access-area-${key}`} className="grid min-w-0 flex-1 gap-0.5">
                      <span className="font-medium">{t(title)}</span>
                      <span className="text-xs text-muted">{off ? t("access.moduleOff") : t(hint)}</span>
                    </span>
                    <Switch
                      on={form.areas.includes(key)}
                      label={`access-area-${key}`}
                      disabled={busy}
                      onToggle={() => set({ areas: toggleArea(form.areas, key), ...(key === "plan" && { planWrite: false }) })}
                    />
                  </div>
                  {key === "activities" && (
                    <SubSwitch
                      id="access-heart-rate"
                      title={t("access.heartRate")}
                      hint={t("access.heartRateHint")}
                      on={form.heartRate}
                      disabled={busy}
                      onToggle={() => set({ heartRate: !form.heartRate })}
                    />
                  )}
                  {key === "plan" && form.areas.includes("plan") && (
                    <SubSwitch
                      id="access-plan-write"
                      title={t("access.planWrite")}
                      hint={t("access.planWriteHint")}
                      on={form.planWrite}
                      disabled={busy}
                      onToggle={() => set({ planWrite: !form.planWrite })}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
        <p className="text-xs text-muted">{t("access.never")}</p>
        {touched && problem ? (
          <p className="text-sm text-danger" role="alert">
            {t(problem)}
          </p>
        ) : (
          save.error && <Problem error={save.error} />
        )}
        {remove.error && <Problem error={remove.error} />}
        {access && <Usage id={access.id} />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

type Created = AccessCreatedResponse["data"];

/** Einrichtungscode für Home Assistant (#151) und Token für andere Programme, beide nur einmal sichtbar. */
function CreatedView({ created }: { created: Created }) {
  return (
    <div className="grid gap-4 text-sm">
      <p>{t("access.once")}</p>
      <section className="grid gap-1.5">
        <h3 className="font-medium">{t("access.setupTitle")}</h3>
        <CopyBox value={created.setup.code} label={t("access.copySetup")} testId="access-setup" short />
        <p className="text-xs text-muted">{t("access.setupUse", { url: created.setup.url })}</p>
        <p className="text-xs text-muted">{t(created.setup.ca_included ? "access.setupCa" : "access.setupNoCa")}</p>
      </section>
      <section className="grid gap-1.5">
        <h3 className="font-medium">{t("access.tokenTitle")}</h3>
        <CopyBox value={created.token} label={t("access.copyToken")} testId="access-token" />
        <p className="text-xs text-muted">{t("access.tokenUse")}</p>
      </section>
      <p className="text-xs text-muted">{t("access.lost")}</p>
    </div>
  );
}

function CopyBox({ value, label, testId, short }: { value: string; label: string; testId: string; short?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(value).then(() => setCopied(true));
  };
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line bg-card-2 p-2">
      <code className={`min-w-0 flex-1 select-all break-all text-xs ${short ? "max-h-12 overflow-y-auto" : ""}`} data-testid={testId}>
        {value}
      </code>
      <button type="button" aria-label={label} className={`${secondaryButton} inline-flex shrink-0 items-center gap-1`} onClick={copy}>
        {copied ? <Check size={14} aria-hidden /> : <Copy size={14} aria-hidden />}
        {t(copied ? "access.copied" : "access.copy")}
      </button>
    </div>
  );
}

/** Nutzung der letzten 30 Tage, erst beim Aufklappen geladen. */
function Usage({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const timeZone = useConfig().data?.data.timezone;
  const usage = useQuery({
    queryKey: ["access-tokens", id, "usage"],
    queryFn: () => apiGet<AccessUsageResponse>(`/access-tokens/${id}/usage?days=30`),
    enabled: open,
  });
  const rows = usage.data?.data ?? [];
  return (
    <details className="rounded-lg border border-line" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">{t("access.usage")}</summary>
      <div className="grid gap-2 px-3 pb-3 text-xs">
        {usage.error && <Problem error={usage.error} />}
        {usage.isLoading && <p className="text-muted">{t("state.loading")}</p>}
        {usage.data && rows.length === 0 && <p className="text-muted">{t("access.usageEmpty")}</p>}
        {rows.length > 0 && (
          <table className="w-full">
            <thead className="text-left text-muted">
              <tr>
                <th className="py-1 font-medium">{t("access.usageDay")}</th>
                <th className="py-1 font-medium">{t("access.usageOperation")}</th>
                <th className="py-1 text-right font-medium">{t("access.usageCount")}</th>
                <th className="py-1 text-right font-medium">{t("access.usageLast")}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.day} ${r.operation}`} className="border-t border-line">
                  <td className="num py-1 pr-2">{dayDate(r.day)}</td>
                  <td className="break-all py-1 pr-2 font-mono">{r.operation}</td>
                  <td className="num py-1 text-right">{r.count}</td>
                  <td className="num py-1 pl-2 text-right">{dateTime(r.last_at, timeZone)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </details>
  );
}
