import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Car, Scissors } from "lucide-react";
import { apiPut, type Activity, type ActivityResponse } from "../../api/client";
import { Card } from "../../components/Card";
import { useFlash } from "../../components/Flash";
import { Problem } from "../../components/Problem";
import { t } from "../../i18n";

const button =
  "flex items-center gap-1.5 rounded-lg border border-line bg-card-2 px-3 py-1.5 text-sm hover:border-accent disabled:opacity-40 disabled:hover:border-line";

/**
 * Fahrzeugvermerk auf der Detailseite (#153, RFC-0006): markiert → Hinweis mit „Zuschneiden“ und „Kein Fahrzeug, trotzdem
 * werten“; von Hand bestätigt → kurzer Vermerk mit „Zurücknehmen“; nach dem Zuschneiden ohne Fund → nichts.
 */
export function VehicleNote({ activity: a, onTrim }: { activity: Activity; onTrim: () => void }) {
  const queryClient = useQueryClient();
  const flash = useFlash();
  const set = useMutation({
    mutationFn: (confirmed: boolean) => apiPut<ActivityResponse>(`/activities/${a.id}/vehicle`, { confirmed }),
    onSuccess: (res, confirmed) => {
      queryClient.setQueryData(["activities", "one", a.id], { data: res.data });
      for (const key of ["activities", "stats", "segments", "form", "dashboard", "plan"]) void queryClient.invalidateQueries({ queryKey: [key] });
      flash(t(confirmed ? "vehicle.confirmedFlash" : "vehicle.undoneFlash"));
    },
  });
  const v = a.vehicle;
  if (!v || v.status === "cleared") return null;
  if (v.status === "confirmed")
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted" data-testid="vehicle-confirmed">
        <Car size={14} aria-hidden="true" />
        <span>{t("vehicle.confirmed")}</span>
        <button type="button" className="text-accent hover:underline disabled:opacity-40" disabled={set.isPending} onClick={() => set.mutate(false)}>
          {t("vehicle.undo")}
        </button>
        {set.error && <Problem error={set.error} />}
      </div>
    );
  return (
    <Card>
      <div className="flex flex-wrap items-start gap-3 rounded-lg border border-warn/50 bg-warn/10 px-3 py-2" role="note" data-testid="vehicle-note">
        <Car size={18} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
        <div className="min-w-0 flex-1 text-sm">
          <b>{t("vehicle.title")}</b>
          {v.message && <div>{v.message}</div>}
          <div className="text-muted">{t("vehicle.text")}</div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={button} disabled={set.isPending} onClick={onTrim}>
            <Scissors size={14} />
            {t("vehicle.trim")}
          </button>
          <button type="button" className={button} disabled={set.isPending} onClick={() => set.mutate(true)}>
            {t("vehicle.confirm")}
          </button>
        </div>
      </div>
      {set.error && <Problem error={set.error} />}
    </Card>
  );
}
