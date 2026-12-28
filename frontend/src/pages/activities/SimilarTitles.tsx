import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink, Search } from "lucide-react";
import { apiGet, type Activity, type CompareCandidateListResponse } from "../../api/client";
import { EditedMark } from "../../components/EditedMark";
import { Problem } from "../../components/Problem";
import { t } from "../../i18n";
import { dateTime, distWithUnit, duration, num, shortLength } from "../../utils/format";
import { COMPARE_MAX_GAP_M } from "./activityCompareModel";

/**
 * Ähnliche Aktivitäten beim Vergeben des Titels (#190): sucht erst auf Klick, mit denselben Kriterien wie „Vergleichen
 * mit …“. Ein Klick auf einen Eintrag übergibt dessen Titel an `onPick`; der Link öffnet einen neuen Tab, damit
 * Eingaben im Dialog erhalten bleiben.
 */
export function SimilarTitles({
  activity: a,
  timeZone,
  current,
  disabled,
  onPick,
}: {
  activity: Activity;
  timeZone?: string;
  /** Titel im Eingabefeld: der passende Eintrag wird hervorgehoben. */
  current: string;
  disabled?: boolean;
  onPick: (title: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const similar = useQuery({
    queryKey: ["activities", "compare-candidates", a.id],
    queryFn: () => apiGet<CompareCandidateListResponse>(`/activities/${a.id}/compare-candidates`),
    enabled: open,
  });

  if (!open)
    return (
      <button
        type="button"
        className="flex items-center gap-1.5 justify-self-start text-sm text-accent hover:underline disabled:opacity-60"
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        <Search size={14} aria-hidden="true" />
        {t("edit.similar.button")}
      </button>
    );

  const list = similar.data?.data ?? [];
  return (
    <section className="grid gap-1 rounded-lg border border-line px-3 py-2 text-sm" aria-label={t("edit.similar.title")}>
      {similar.error ? (
        <Problem error={similar.error} />
      ) : !similar.data ? (
        <p className="text-muted">{t("compare.pick.searching")}</p>
      ) : list.length === 0 ? (
        <p className="text-muted">{t("compare.pick.none", { distance: shortLength(COMPARE_MAX_GAP_M) })}</p>
      ) : (
        <>
          <p className="text-xs text-muted">{t("edit.similar.hint")}</p>
          <ul className="-mx-2 grid max-h-56 gap-0.5 overflow-y-auto">
            {list.map(({ activity: x, overlap }) => (
              <li key={x.id} className="flex items-center gap-1">
                <button
                  type="button"
                  className={`grid min-w-0 flex-1 rounded-lg px-2 py-1.5 text-left hover:bg-card-2 ${x.title === current ? "bg-card-2" : ""}`}
                  disabled={disabled}
                  aria-pressed={x.title === current}
                  onClick={() => onPick(x.title)}
                  data-testid="similar-title"
                >
                  {/* Titel in eigener Zeile und ungekürzt: um ihn geht es hier, auch am Handy */}
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="min-w-0 break-words font-medium">{x.title}</span>
                    <EditedMark show={!!x.track_edit} merged={!!x.merge} />
                  </span>
                  <span className="flex flex-wrap justify-between gap-x-3 text-xs text-muted">
                    <span>
                      {dateTime(x.start_time, timeZone)} · {distWithUnit(x.distance_m)} · {duration(x.moving_time_ms)}
                    </span>
                    <span title={t("compare.pick.overlapTitle", { distance: shortLength(COMPARE_MAX_GAP_M) })}>
                      {t("compare.pick.overlap", { value: num(Math.min(overlap.a, overlap.b) * 100) })}
                    </span>
                  </span>
                </button>
                <a
                  href={`/aktivitaeten/${x.id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="rounded-lg p-2 text-muted hover:bg-card-2 hover:text-text"
                  title={t("edit.similar.open")}
                  aria-label={t("edit.similar.openNamed", { title: x.title })}
                >
                  <ExternalLink size={14} aria-hidden="true" />
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
