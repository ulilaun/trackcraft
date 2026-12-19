import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { apiDelete, apiPatch, apiPost, type BodyMeasurement, type BodyMeasurementResponse } from "../../api/client";
import { Dialog, dangerButton, primaryButton, secondaryButton } from "../../components/Dialog";
import { useFlash } from "../../components/Flash";
import { Problem } from "../../components/Problem";
import { useConfig } from "../../hooks/useConfig";
import { t } from "../../i18n";
import { num, weightUnit } from "../../utils/format";
import { useProfile } from "../account/useProfile";
import { bmiOf, bodyOf, formOf, formProblem, weightGramsOf, type MeasurementForm } from "./healthModel";
import { DayInput } from "../../components/DayInput";

const input = "w-full rounded-lg border border-line bg-card-2 px-2 py-1.5 text-sm text-text disabled:opacity-60";

/**
 * Messung eintragen (`measurement` fehlt) oder ändern, mit „Löschen“ unten links; der zweite Klick bestätigt.
 * Gewicht Pflicht, Körperwerte freiwillig (Uli 03.12.2026). Garmin-Messungen bleiben nach dem Ändern, wie sie sind.
 */
export function MeasurementDialog({ measurement, onClose, onSaved }: { measurement?: BodyMeasurement; onClose: () => void; onSaved: () => void }) {
  const tz = useConfig().data?.data.timezone;
  const height = useProfile().data?.data.height_cm ?? null;
  const [form, setForm] = useState<MeasurementForm>(() => formOf(measurement, tz, new Date()));
  const [touched, setTouched] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const flash = useFlash();
  const problem = formProblem(form);
  const garmin = measurement?.source === "garmin";
  const save = useMutation({
    mutationFn: () =>
      measurement
        ? apiPatch<BodyMeasurementResponse>(`/body-measurements/${measurement.id}`, bodyOf(form, tz))
        : apiPost<BodyMeasurementResponse>("/body-measurements", bodyOf(form, tz)),
    onSuccess: () => {
      onSaved();
      flash(t(measurement ? "body.saved" : "body.created"));
      onClose();
    },
  });
  const remove = useMutation({
    mutationFn: () => apiDelete(`/body-measurements/${measurement!.id}`),
    onSuccess: () => {
      onSaved();
      flash(t("body.deleted"));
      onClose();
    },
  });
  const busy = save.isPending || remove.isPending;
  const set = (p: Partial<MeasurementForm>) => {
    setForm((f) => ({ ...f, ...p }));
    setTouched(true);
    save.reset();
  };
  const submit = () => {
    setTouched(true);
    if (!problem && !busy) save.mutate();
  };
  const grams = weightGramsOf(form);
  const bmiHint =
    garmin && measurement?.bmi != null
      ? t("body.form.bmiGarmin", { bmi: num(measurement.bmi, 1) })
      : height == null
        ? t("body.form.bmiNoHeight")
        : grams != null && grams >= 1000
          ? t("body.form.bmiComputed", { bmi: num(bmiOf(grams, height), 1), height: num(height) })
          : t("body.form.bmiHint");
  const w = weightUnit();
  const field = (key: keyof MeasurementForm, label: string, step = "0.1") => (
    <label className="grid gap-1">
      <span className="text-xs font-medium text-muted">{label}</span>
      <input type="number" inputMode="decimal" step={step} className={input} value={form[key]} disabled={busy} onChange={(e) => set({ [key]: e.target.value })} />
    </label>
  );

  return (
    <Dialog
      title={t(measurement ? "body.edit" : "body.add")}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          {measurement && (
            <button type="button" className={`${confirm ? dangerButton : secondaryButton} mr-auto`} disabled={busy} onClick={() => (confirm ? remove.mutate() : setConfirm(true))}>
              {t(confirm ? (garmin ? "body.confirmDeleteGarmin" : "body.confirmDelete") : "body.delete")}
            </button>
          )}
          <button type="button" className={secondaryButton} onClick={onClose} disabled={busy}>
            {t("edit.cancel")}
          </button>
          <button type="button" className={primaryButton} disabled={busy} onClick={submit}>
            {save.isPending ? t("edit.saving") : t("edit.save")}
          </button>
        </>
      }
    >
      <form
        className="grid gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          <label className="grid gap-1">
            <span className="text-xs font-medium text-muted">{t("body.form.date")}</span>
            <DayInput
              className={input}
              value={form.local.slice(0, 10) || null}
              disabled={busy}
              onChange={(day) => day && set({ local: `${day}T${form.local.slice(11, 16)}` })}
            />
          </label>
          <label className="grid gap-1">
            <span className="text-xs font-medium text-muted">{t("body.form.time")}</span>
            <input
              type="time"
              className={input}
              value={form.local.slice(11, 16)}
              disabled={busy}
              onChange={(e) => set({ local: `${form.local.slice(0, 10)}T${e.target.value}` })}
            />
          </label>
          {field("weight", `${t("body.weight")} (${w}) *`)}
        </div>
        <div className="text-xs font-semibold uppercase tracking-wide text-muted">{t("body.form.composition")}</div>
        <div className="grid grid-cols-2 gap-3">
          {field("fat", `${t("body.fat")} (%)`)}
          {field("water", `${t("body.water")} (%)`)}
          {field("muscle", `${t("body.muscle")} (${w})`)}
          {field("bone", `${t("body.bone")} (${w})`)}
        </div>
        <label className="grid gap-1">
          <span className="text-xs font-medium text-muted">{t("body.note")}</span>
          <input className={input} value={form.note} maxLength={500} placeholder={t("body.form.notePlaceholder")} disabled={busy} onChange={(e) => set({ note: e.target.value })} />
        </label>
        <p className="text-xs text-muted">{bmiHint}</p>
        {garmin && <p className="text-xs text-muted">{t("body.form.garminKept")}</p>}
        {touched && problem ? (
          <p className="text-sm text-danger" role="alert">
            {t(problem)}
          </p>
        ) : (
          save.error && <Problem error={save.error} />
        )}
        {remove.error && <Problem error={remove.error} />}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
