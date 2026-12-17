import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ApiError,
  apiDelete,
  apiPost,
  apiPut,
  type Activity,
  type ActivityResponse,
  type ElevationMethod,
  type ElevationPreviewResponse,
} from "../../api/client";
import { Dialog, primaryButton, secondaryButton } from "../../components/Dialog";
import { useFlash } from "../../components/Flash";
import { problemText } from "../../components/Problem";
import { t } from "../../i18n";
import { num, shortLength, signedShortLength } from "../../utils/format";

/** Quellenangabe nach den Copernicus-Lizenzbedingungen. */
export const COPERNICUS_ATTRIBUTION =
  "Copernicus GLO-30: © DLR e.V. 2010–2014 und © Airbus Defence and Space GmbH 2014–2018, bereitgestellt im Rahmen von COPERNICUS durch die Europäische Union und die ESA";

function metres(v: number | null | undefined): string {
  return v == null ? "–" : shortLength(v);
}

const signedMetres = signedShortLength;

/**
 * Höhe korrigieren (#105, Uli 02.12.2026): Höhe aus Copernicus GLO-30, nur auf Anforderung. Zeigt je passender Methode den
 * Aufstieg, der herauskäme; überschreibt die Korrektur eine aufgezeichnete Höhe, steht die Warnung vor dem Übernehmen.
 */
/** `onCancel` (Abbrechen, Schließen) führt z. B. zurück in den Bearbeiten-Dialog; ohne ihn gilt `onClose`. */
export function ElevationDialog({
  activity: a,
  onClose,
  onCancel,
}: {
  activity: Activity;
  onClose: () => void;
  onCancel?: () => void;
}) {
  const cancel = onCancel ?? onClose;
  const queryClient = useQueryClient();
  const flash = useFlash();
  const preview = useQuery({
    // Nicht unter „activities“: sonst rechnet das Invalidieren nach dem Übernehmen die Vorschau noch einmal
    queryKey: ["elevation-preview", a.id, a.revision],
    queryFn: () => apiPost<ElevationPreviewResponse>(`/activities/${a.id}/elevation-correction/preview`, undefined),
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const p = preview.data?.data;
  const [chosen, setChosen] = useState<ElevationMethod | null>(null);
  const method = chosen ?? a.elevation_correction?.method ?? p?.options[0]?.method ?? null;

  const done = (res: ActivityResponse | undefined, text: string) => {
    if (res) queryClient.setQueryData(["activities", "one", a.id], (old: { data: Activity } | undefined) => ({ data: { ...old?.data, ...res.data } }));
    void queryClient.invalidateQueries({ queryKey: ["activities"] });
    void queryClient.invalidateQueries({ queryKey: ["stats"] });
    void queryClient.invalidateQueries({ queryKey: ["segments"] });
    flash(text);
    onClose();
  };
  const apply = useMutation({
    mutationFn: (m: ElevationMethod) => apiPut<ActivityResponse>(`/activities/${a.id}/elevation-correction`, { method: m }),
    onSuccess: (res) => done(res, t("elevation.applied")),
  });
  const restore = useMutation({
    mutationFn: () => apiDelete(`/activities/${a.id}/elevation-correction`),
    onSuccess: () => done(undefined, t("elevation.restored")),
  });
  const busy = apply.isPending || restore.isPending;
  const failure = apply.error ?? restore.error;

  const loadError = preview.error;
  const tiles = loadError instanceof ApiError && loadError.code === "elevation_tiles_missing" ? (loadError.details.tiles as string[] | undefined) : undefined;

  return (
    <Dialog
      title={t("elevation.title")}
      onClose={cancel}
      busy={busy}
      footer={
        <>
          {a.elevation_correction && (
            <button type="button" className={`${secondaryButton} mr-auto`} disabled={busy} onClick={() => restore.mutate()}>
              {restore.isPending ? t("elevation.restoring") : t("elevation.restore")}
            </button>
          )}
          <button type="button" className={secondaryButton} onClick={cancel} disabled={busy}>
            {t("edit.cancel")}
          </button>
          <button type="button" className={primaryButton} disabled={!p || !method || busy} onClick={() => method && apply.mutate(method)}>
            {apply.isPending ? t("elevation.applying") : t("elevation.apply")}
          </button>
        </>
      }
    >
      <div className="grid gap-3 text-sm">
        <p className="text-muted">{t("elevation.intro")}</p>
        {a.elevation_correction && (
          <p className="rounded-lg border border-line bg-card-2 px-3 py-2">
            {t(a.elevation_correction.method === "dem" ? "elevation.current.dem" : "elevation.current.offset", {
              offset: signedMetres(a.elevation_correction.offset_m ?? 0),
            })}
          </p>
        )}

        {preview.isPending && (
          <p className="text-muted" role="status">
            {t("elevation.loading")}
          </p>
        )}
        {loadError && (
          <div className="grid gap-1 text-danger">
            <p>{problemText(loadError)}</p>
            {tiles && (
              <p className="text-xs text-muted">
                {t("elevation.tilesHint", { tiles: tiles.join(", ") })}{" "}
                <Link className="underline" to="/einstellungen/orte">
                  {t("elevation.toSettings")}
                </Link>
              </p>
            )}
          </div>
        )}

        {p && (
          <>
            <fieldset className="grid gap-2" disabled={busy}>
              <legend className="sr-only">{t("elevation.title")}</legend>
              {p.options.map((o) => (
                <label key={o.method} className="flex items-start gap-2 rounded-lg border border-line px-3 py-2 has-[:checked]:border-accent">
                  <input type="radio" name="elevation-method" className="mt-1" checked={method === o.method} onChange={() => setChosen(o.method)} />
                  <span className="grid gap-0.5">
                    <span className="font-medium">
                      {t(o.method === "offset" ? "elevation.method.offset" : p.recorded_elevation ? "elevation.method.replace" : "elevation.method.dem")}
                    </span>
                    <span className="text-xs text-muted">
                      {o.method === "offset"
                        ? t("elevation.method.offsetHint", { offset: signedMetres(o.offset_m ?? 0), gain: metres(o.elevation_gain_m) })
                        : t("elevation.method.demHint", { gain: metres(o.elevation_gain_m), before: metres(p.recorded_gain_m) })}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {p.recorded_elevation && (
              <p className="rounded-lg border border-warn/50 bg-warn/10 px-3 py-2" role="note">
                {t("elevation.warning")}
              </p>
            )}
            <p className="text-xs text-muted">
              {t("elevation.details", { smoothing: shortLength(p.smoothing_m), coverage: num(Math.round(p.coverage * 100)) })}
            </p>
          </>
        )}
        {failure && <p className="text-danger">{problemText(failure)}</p>}
        <p className="text-xs text-muted">{COPERNICUS_ATTRIBUTION}</p>
      </div>
    </Dialog>
  );
}
