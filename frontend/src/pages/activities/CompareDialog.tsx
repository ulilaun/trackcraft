import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { apiGet, type Activity, type CompareCandidateListResponse } from "../../api/client";
import { Dialog, secondaryButton } from "../../components/Dialog";
import { EditedMark } from "../../components/EditedMark";
import { Problem } from "../../components/Problem";
import { t } from "../../i18n";
import { dateTime, distWithUnit, duration, num, shortLength } from "../../utils/format";

/** Zustand der Vergleichsseite: aus einer Aktivität geöffnet, „Zurück zur Aktivität“ geht dann im Verlauf zurück. */
export interface CompareOrigin {
  from?: "activity";
}

/** Höchstens so weit dürfen die Linien auseinanderliegen (Backend `compare::OVERLAP_TOLERANCE_M`). */
const COMPARE_MAX_GAP_M = 50;

/**
 * Zweite Aktivität für den Vergleich wählen (#107, #118): nur ähnliche Aktivitäten derselben Sportart, größte
 * Überdeckung zuerst (Uli 06.12.2026). Der Suchtext filtert diese Liste nach Titel, Ort und Datum.
 */
export function CompareDialog({ activity: a, timeZone, onClose, onPick }: { activity: Activity; timeZone?: string; onClose: () => void; onPick?: (other: Activity) => void }) {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");

  const candidates = useQuery({
    queryKey: ["activities", "compare-candidates", a.id],
    queryFn: () => apiGet<CompareCandidateListResponse>(`/activities/${a.id}/compare-candidates`),
  });

  const list = useMemo(() => candidates.data?.data ?? [], [candidates.data]);
  const q = search.trim().toLocaleLowerCase();
  const shown = useMemo(
    () =>
      q
        ? list.filter((c) =>
            [c.activity.title, c.activity.location ?? "", dateTime(c.activity.start_time, timeZone)].some((x) => x.toLocaleLowerCase().includes(q)),
          )
        : list,
    [list, q, timeZone],
  );

  const pick = (other: Activity) => {
    if (onPick) onPick(other);
    else navigate(`/aktivitaeten/${a.id}/vergleich/${other.id}`, { state: { from: "activity" } satisfies CompareOrigin });
  };

  return (
    <Dialog
      title={t("compare.pick.title")}
      onClose={onClose}
      footer={
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t("edit.cancel")}
        </button>
      }
    >
      <div className="grid gap-3 text-sm">
        <p className="text-muted">{t("compare.pick.intro", { title: a.title })}</p>
        {candidates.error ? (
          <Problem error={candidates.error} />
        ) : !candidates.data ? (
          <p className="text-muted">{t("compare.pick.searching")}</p>
        ) : list.length === 0 ? (
          <p className="text-muted" data-testid="compare-none">
            {t("compare.pick.none", { distance: shortLength(COMPARE_MAX_GAP_M) })}
          </p>
        ) : (
          <>
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("compare.pick.search")}
              aria-label={t("compare.pick.search")}
              className="rounded-lg border border-line bg-card-2 px-3 py-1.5 text-sm"
              data-autofocus
            />
            {shown.length === 0 ? (
              <p className="text-muted">{t("compare.pick.noHits")}</p>
            ) : (
              <ul className="grid max-h-[50vh] gap-0.5 overflow-y-auto">
                {shown.map(({ activity: x, overlap }) => (
                  <li key={x.id}>
                    <button
                      type="button"
                      className="grid w-full grid-cols-[1fr_auto] gap-x-3 rounded-lg px-2 py-1.5 text-left hover:bg-card-2"
                      onClick={() => pick(x)}
                      data-testid="compare-candidate"
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-medium">{x.title}</span>
                        <EditedMark show={!!x.track_edit} merged={!!x.merge} />
                      </span>
                      <span className="num text-right text-muted">
                        {distWithUnit(x.distance_m)} · {duration(x.moving_time_ms)}
                      </span>
                      <span className="truncate text-xs text-muted">{dateTime(x.start_time, timeZone)}</span>
                      <span className="num text-right text-xs text-muted" title={t("compare.pick.overlapTitle", { distance: shortLength(COMPARE_MAX_GAP_M) })}>
                        {t("compare.pick.overlap", { value: num(Math.min(overlap.a, overlap.b) * 100) })}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
