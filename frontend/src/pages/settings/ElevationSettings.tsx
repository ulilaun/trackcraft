import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, apiPatch, type ElevationSettingsResponse } from "../../api/client";
import { Card } from "../../components/Card";
import { Problem } from "../../components/Problem";
import { t } from "../../i18n";

/** Einstellungen → Orte und Höhe (#105): ob „Höhe korrigieren“ Kacheln des Höhenmodells laden darf, wie der OpenStreetMap-Abruf. */
export function ElevationSettings() {
  const queryClient = useQueryClient();
  const settings = useQuery({ queryKey: ["elevation", "settings"], queryFn: () => apiGet<ElevationSettingsResponse>("/elevation/settings") });
  const save = useMutation({
    mutationFn: (download_enabled: boolean) => apiPatch<ElevationSettingsResponse>("/elevation/settings", { download_enabled }),
    onSuccess: (r) => queryClient.setQueryData(["elevation", "settings"], r),
  });
  const s = settings.data?.data;

  return (
    <Card>
      <div className="grid gap-3 text-sm">
        <p className="text-muted">{t("elevation.settings.intro")}</p>
        {settings.error ? (
          <Problem error={settings.error} />
        ) : !s ? (
          <p className="text-muted">{t("state.loading")}</p>
        ) : (
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={s.download_enabled}
              disabled={save.isPending}
              onChange={(e) => save.mutate(e.target.checked)}
            />
            <span className="grid gap-0.5">
              <span>{t("elevation.settings.download")}</span>
              <span className="text-xs text-muted">{t("elevation.settings.downloadHint")}</span>
            </span>
          </label>
        )}
        {save.error && <Problem error={save.error} />}
      </div>
    </Card>
  );
}
