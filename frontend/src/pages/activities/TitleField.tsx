import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { PencilSparkles } from "lucide-react";
import { apiGet, type Activity, type CompareCandidateListResponse, type EffortListResponse } from "../../api/client";
import { problemText } from "../../components/Problem";
import { t } from "../../i18n";
import { dateOnly, num } from "../../utils/format";
import { routeTitle, similarTitles, TITLE_MIN_OVERLAP } from "./titleModel";

/**
 * Titelfeld mit „Titel vorschlagen“ (#196): Das Symbol rechts im Feld setzt den Namen der erkannten Strecke ein, sonst
 * den Titel ähnlicher Aktivitäten. Ein einziger Vorschlag kommt direkt ins Feld, mehrere stehen darunter zur Auswahl.
 */
export function TitleField({
  activity: a,
  timeZone,
  value,
  disabled,
  className,
  onChange,
}: {
  activity: Activity;
  timeZone?: string;
  value: string;
  disabled?: boolean;
  /** Aussehen der Eingabefelder im Dialog */
  className: string;
  onChange: (title: string) => void;
}) {
  const id = useId();
  const queryClient = useQueryClient();
  const [hint, setHint] = useState<string | null>(null);

  const suggest = useMutation({
    mutationFn: async () => {
      const efforts = await queryClient.fetchQuery({
        queryKey: ["activities", "efforts", a.id],
        queryFn: () => apiGet<EffortListResponse>(`/activities/${a.id}/efforts`),
      });
      const route = routeTitle(efforts.data);
      if (route) return { route, similar: [] };
      const candidates = await queryClient.fetchQuery({
        queryKey: ["activities", "compare-candidates", a.id],
        queryFn: () => apiGet<CompareCandidateListResponse>(`/activities/${a.id}/compare-candidates`),
      });
      return { route: null, similar: similarTitles(candidates.data) };
    },
    onMutate: () => setHint(null),
    onSuccess: ({ route, similar }) => {
      const only = similar.length === 1 ? similar[0]! : null;
      if (route) {
        onChange(route);
        setHint(t("edit.suggest.route"));
      } else if (only) {
        onChange(only.title);
        setHint(t("edit.suggest.similar", { value: num(only.overlap * 100) }));
      } else if (similar.length === 0) setHint(t("edit.suggest.none", { value: num(TITLE_MIN_OVERLAP * 100) }));
    },
    onError: (e) => setHint(problemText(e)),
  });
  const choices = suggest.data && suggest.data.similar.length > 1 ? suggest.data.similar : [];
  const busy = disabled || suggest.isPending;

  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted">
        {t("edit.field.title")}
      </label>
      <div className="relative">
        <input
          id={id}
          className={`${className} ${a.has_position ? "pr-10" : ""}`}
          value={value}
          disabled={disabled}
          onChange={(e) => {
            setHint(null);
            onChange(e.target.value);
          }}
        />
        {a.has_position && (
          <button
            type="button"
            className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-lg text-accent hover:text-text disabled:opacity-60"
            disabled={busy}
            onClick={() => suggest.mutate()}
            title={t("edit.suggest.button")}
            aria-label={t("edit.suggest.button")}
          >
            <PencilSparkles size={17} className={suggest.isPending ? "animate-pulse" : undefined} aria-hidden="true" />
          </button>
        )}
      </div>
      <div role="status" className="text-xs text-muted empty:hidden">
        {hint}
      </div>
      {choices.length > 0 && (
        <ul className="grid gap-0.5 rounded-lg border border-line p-1 text-sm" aria-label={t("edit.suggest.choices")}>
          {choices.map((s) => (
            <li key={s.title}>
              <button
                type="button"
                className={`grid w-full rounded-lg px-2 py-1.5 text-left hover:bg-card-2 ${s.title === value ? "bg-card-2" : ""}`}
                disabled={disabled}
                aria-pressed={s.title === value}
                onClick={() => onChange(s.title)}
                data-testid="title-choice"
              >
                <span className="min-w-0 break-words font-medium">{s.title}</span>
                <span className="text-xs text-muted">
                  {t("edit.suggest.overlap", { value: num(s.overlap * 100) })} ·{" "}
                  {s.count > 1
                    ? t("edit.suggest.ridden", { count: s.count, date: dateOnly(s.latest, timeZone) })
                    : dateOnly(s.latest, timeZone)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
