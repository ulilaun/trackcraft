import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPatch, type PlaceSettingsResponse } from "../../api/client";
import { Card } from "../../components/Card";
import { Problem } from "../../components/Problem";
import { t } from "../../i18n";
import { lengthText } from "../../utils/format";

/** Umkreis für Ortsvorschläge aus eigenen Aktivitäten (Backend `places::OWN_RADIUS_M`). */
const PLACE_SUGGEST_RADIUS_M = 1500;

/** Einstellungen → Orte: ob der Ortsvorschlag OpenStreetMap fragt (#22) und das Höhenprofil Namen lädt (#128). */
export function PlaceSettings() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["places", "settings"], queryFn: () => apiGet<PlaceSettingsResponse>("/places/settings") });
  const save = useMutation({
    mutationFn: (change: Partial<PlaceSettingsResponse["data"]>) => apiPatch<PlaceSettingsResponse>("/places/settings", change),
    onSuccess: (r) => queryClient.setQueryData(["places", "settings"], r),
  });
  const s = settings.data?.data;

  return (
    <Card>
      <div className="grid gap-3 text-sm">
        <p className="text-muted">{t("places.intro", { distance: lengthText(PLACE_SUGGEST_RADIUS_M) })}</p>
        {settings.error ? (
          <Problem error={settings.error} />
        ) : !s ? (
          <p className="text-muted">{t("state.loading")}</p>
        ) : (
          <>
            <Choice title={t("places.osm")} hint={t("places.osmHint")} checked={s.osm_enabled} disabled={save.isPending} onChange={(osm_enabled) => save.mutate({ osm_enabled })} />
            <Choice title={t("places.names")} hint={t("places.namesHint")} checked={s.names_enabled} disabled={save.isPending} onChange={(names_enabled) => save.mutate({ names_enabled })} />
          </>
        )}
        {save.error && <Problem error={save.error} />}
      </div>
    </Card>
  );
}

function Choice({ title, hint, checked, disabled, onChange }: { title: string; hint: string; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex items-start gap-2">
      <input type="checkbox" className="mt-0.5" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="grid gap-0.5">
        <span>{title}</span>
        <span className="text-xs text-muted">{hint}</span>
      </span>
    </label>
  );
}
