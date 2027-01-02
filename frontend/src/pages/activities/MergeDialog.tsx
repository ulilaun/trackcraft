import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router-dom";
import { apiDelete, apiGet, apiPost, type Activity, type ActivityResponse, type MergeCandidate, type MergeCandidatesResponse } from "../../api/client";
import { Dialog, primaryButton, secondaryButton } from "../../components/Dialog";
import { useFlash } from "../../components/Flash";
import { Problem, problemText } from "../../components/Problem";
import { t, type TextKey } from "../../i18n";
import { dateTime, distWithUnit, duration } from "../../utils/format";

/**
 * Aktivitäten zusammenfügen (#132, Uli 09./17.12.2026): Gegenstück zum Zuschneiden. Angeboten werden der direkte
 * Vorgänger und Nachfolger mit gleicher Sportart, ohne Überschneidung und mit kurzer Pause. Die frühere Aktivität bleibt
 * mit Titel, Beschreibung und Untertyp; „Wieder trennen“ legt alle Teile wieder an.
 */
/** `onCancel` (Abbrechen, Schließen) führt z. B. zurück in den Bearbeiten-Dialog; ohne ihn gilt `onClose`. */
export function MergeDialog({
  activity: a,
  timeZone,
  onClose,
  onCancel,
}: {
  activity: Activity;
  timeZone?: string;
  onClose: () => void;
  onCancel?: () => void;
}) {
  const cancel = onCancel ?? onClose;
  const candidates = useQuery({
    queryKey: ["activities", "merge-candidates", a.id],
    queryFn: () => apiGet<MergeCandidatesResponse>(`/activities/${a.id}/merge-candidates`),
  });
  const queryClient = useQueryClient();
  const flash = useFlash();
  const navigate = useNavigate();
  const location = useLocation();
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["activities"] });
    void queryClient.invalidateQueries({ queryKey: ["stats"] });
    void queryClient.invalidateQueries({ queryKey: ["segments"] });
    void queryClient.invalidateQueries({ queryKey: ["form"] });
    void queryClient.invalidateQueries({ queryKey: ["plan"] });
  };
  const merge = useMutation({
    mutationFn: (other: string) => apiPost<ActivityResponse>(`/activities/${a.id}/merge`, { with: other }),
    onSuccess: (res) => {
      queryClient.setQueryData(["activities", "one", res.data.id], { data: res.data });
      refresh();
      flash(t("merge.saved"));
      onClose();
      // Vom späteren Teil aus: der bleibt nicht, weiter zur zusammengefügten Aktivität
      if (res.data.id !== a.id) navigate(`/aktivitaeten/${res.data.id}`, { replace: true, state: location.state });
    },
  });
  const split = useMutation({
    mutationFn: () => apiDelete(`/activities/${a.id}/merge`),
    onSuccess: () => {
      refresh();
      flash(t("merge.splitDone"));
      onClose();
    },
  });
  const busy = merge.isPending || split.isPending;
  const failure = merge.error ?? split.error;

  const row = (c: MergeCandidate, label: TextKey) => (
    <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line px-3 py-2" data-testid="merge-candidate">
      <span className="grid min-w-0 gap-0.5">
        <span className="text-xs text-muted">{t(label)}</span>
        <span className="truncate text-sm font-medium">{c.title}</span>
        <span className="text-xs text-muted">
          {[dateTime(c.start_time, timeZone), duration(c.total_time_ms), c.distance_m != null ? distWithUnit(c.distance_m) : null, t("merge.gap", { gap: duration(c.gap_ms) })]
            .filter(Boolean)
            .join(" · ")}
        </span>
        {c.blocked_reason && <span className="text-xs text-danger">{t(`merge.blocked.${c.blocked_reason}` as TextKey)}</span>}
      </span>
      <button type="button" className={primaryButton} disabled={busy || c.blocked_reason !== null} onClick={() => merge.mutate(c.id)}>
        {merge.isPending && merge.variables === c.id ? t("merge.merging") : t("merge.button")}
      </button>
    </li>
  );

  let body;
  if (candidates.error) body = <Problem error={candidates.error} />;
  else if (!candidates.data) body = <p className="text-sm text-muted">{t("merge.loading")}</p>;
  else {
    const { previous, next, max_gap_ms } = candidates.data.data;
    body =
      previous || next ? (
        <ul className="grid gap-2">
          {previous && row(previous, "merge.previous")}
          {next && row(next, "merge.next")}
        </ul>
      ) : (
        <p className="text-sm text-muted">{t("merge.none", { hours: max_gap_ms / 3_600_000 })}</p>
      );
  }

  return (
    <Dialog
      title={t("merge.title")}
      busy={busy}
      onClose={cancel}
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          {a.merge && (
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => split.mutate()}>
              {split.isPending ? t("merge.splitting") : t("merge.split")}
            </button>
          )}
          <div className="min-w-0 flex-1 text-sm">{failure && <span className="text-danger">{problemText(failure)}</span>}</div>
          <button type="button" className={secondaryButton} onClick={cancel} disabled={busy}>
            {t("dialog.close")}
          </button>
        </div>
      }
    >
      <div className="grid gap-3">
        <p className="text-sm text-muted">{t("merge.intro")}</p>
        {a.merge && (
          <p className="text-sm" data-testid="merge-state">
            {t("merge.state", { parts: a.merge.part_count })} {t("merge.splitHint")}
          </p>
        )}
        {body}
      </div>
    </Dialog>
  );
}
