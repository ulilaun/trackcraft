import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { apiGet, type Activity, type ActivityListResponse, type CompareCandidateListResponse } from "../../api/client";
import { Dialog, secondaryButton } from "../../components/Dialog";
import { EditedMark } from "../../components/EditedMark";
import { Problem } from "../../components/Problem";
import { t } from "../../i18n";
import { dateTime, duration, km } from "../../utils/format";

/**
 * Zweite Aktivität für den Vergleich wählen (#107, Uli 06.12.2026): zuerst Aktivitäten auf gleicher Strecke, dann
 * ähnlich lange derselben Sportart; mit Suchtext stattdessen die Treffer der Aktivitätsliste.
 */
export function CompareDialog({ activity: a, timeZone, onClose }: { activity: Activity; timeZone?: string; onClose: () => void }) {
  const navigate = useNavigate();
  const [search, setSearch] = useState("");
  const [q, setQ] = useState("");
  useEffect(() => {
    const id = setTimeout(() => setQ(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);

  const candidates = useQuery({
    queryKey: ["activities", "compare-candidates", a.id],
    queryFn: () => apiGet<CompareCandidateListResponse>(`/activities/${a.id}/compare-candidates`),
  });
  const found = useQuery({
    queryKey: ["activities", "compare-search", q],
    enabled: q.length > 0,
    queryFn: () => apiGet<ActivityListResponse>(`/activities?q=${encodeURIComponent(q)}&limit=30`),
  });

  const pick = (other: Activity) => navigate(`/aktivitaeten/${a.id}/vergleich/${other.id}`);
  const item = (x: Activity, hint?: string) => (
    <li key={x.id}>
      <button
        type="button"
        className="grid w-full grid-cols-[1fr_auto] gap-x-3 rounded-lg px-2 py-1.5 text-left hover:bg-card-2"
        onClick={() => pick(x)}
        data-testid="compare-candidate"
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium">{x.title}</span>
          <EditedMark show={!!x.track_edit} />
        </span>
        <span className="num text-right text-muted">
          {km(x.distance_m)} km · {duration(x.total_time_ms)}
        </span>
        <span className="truncate text-xs text-muted">
          {dateTime(x.start_time, timeZone)}
          {hint ? ` · ${hint}` : ""}
        </span>
      </button>
    </li>
  );

  const list = candidates.data?.data ?? [];
  const same = list.filter((c) => c.reason === "same_route");
  const similar = list.filter((c) => c.reason === "similar");
  const searchList = (found.data?.data ?? []).filter((x) => x.id !== a.id);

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
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("compare.pick.search")}
          aria-label={t("compare.pick.search")}
          className="rounded-lg border border-line bg-card-2 px-3 py-1.5 text-sm"
          data-autofocus
        />
        {q ? (
          found.error ? (
            <Problem error={found.error} />
          ) : !found.data ? (
            <p className="text-muted">{t("state.loading")}</p>
          ) : searchList.length === 0 ? (
            <p className="text-muted">{t("compare.pick.noHits")}</p>
          ) : (
            <ul className="grid max-h-[50vh] gap-0.5 overflow-y-auto">{searchList.map((x) => item(x))}</ul>
          )
        ) : candidates.error ? (
          <Problem error={candidates.error} />
        ) : !candidates.data ? (
          <p className="text-muted">{t("state.loading")}</p>
        ) : list.length === 0 ? (
          <p className="text-muted">{t("compare.pick.none")}</p>
        ) : (
          <div className="grid max-h-[50vh] gap-3 overflow-y-auto">
            {same.length > 0 && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{t("compare.pick.sameRoute")}</h3>
                <ul className="grid gap-0.5">{same.map((c) => item(c.activity, c.route?.name))}</ul>
              </section>
            )}
            {similar.length > 0 && (
              <section>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{t("compare.pick.similar")}</h3>
                <ul className="grid gap-0.5">{similar.map((c) => item(c.activity))}</ul>
              </section>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
