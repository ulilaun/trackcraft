// Titel vorschlagen (#196): Name der erkannten Strecke, sonst Titel ähnlicher Aktivitäten; reine Logik ohne React.
import type { CompareCandidate, Effort } from "../../api/client";

/** Ab diesem Anteil (kleinerer beider Richtungen) zählt eine Aktivität als Vorlage für den Titel (Uli 01.01.2027, #201). */
export const TITLE_MIN_OVERLAP = 0.9;
/** Höchstens so viele Titel zur Auswahl. */
export const TITLE_LIMIT = 5;

export interface TitleSuggestion {
  title: string;
  /** Beste Überdeckung unter den Aktivitäten mit diesem Titel, 0 bis 1 */
  overlap: number;
  count: number;
  /** Start der neuesten Aktivität mit diesem Titel */
  latest: string;
}

/** Name der erkannten Strecke; bei mehreren der längsten, wie beim Import (RFC-0016). */
export function routeTitle(efforts: Effort[]): string | null {
  const routes = efforts.filter((e) => e.status === "valid" && e.segment?.kind === "route");
  routes.sort((a, b) => b.segment!.length_m - a.segment!.length_m || a.segment_name.localeCompare(b.segment_name));
  return routes[0]?.segment_name ?? null;
}

/** Ersatztitel des Imports (RFC-0008 Abschnitt 6, „Rennrad 02.07.2023 10:02“): sagt nichts über den Weg. */
const isFallbackTitle = (title: string) => /\s\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/.test(title);

/** Titel ähnlicher Aktivitäten, jeder einmal: beste Überdeckung (in ganzen Prozent) zuerst, dann häufigste, dann neueste. */
export function similarTitles(candidates: CompareCandidate[]): TitleSuggestion[] {
  const byTitle = new Map<string, TitleSuggestion>();
  for (const { activity, overlap: o } of candidates) {
    const title = activity.title.trim();
    const overlap = Math.min(o.a, o.b);
    if (!title || overlap < TITLE_MIN_OVERLAP || isFallbackTitle(title)) continue;
    const s = byTitle.get(title);
    if (!s) byTitle.set(title, { title, overlap, count: 1, latest: activity.start_time });
    else {
      s.overlap = Math.max(s.overlap, overlap);
      s.count += 1;
      if (activity.start_time > s.latest) s.latest = activity.start_time;
    }
  }
  const pct = (s: TitleSuggestion) => Math.round(s.overlap * 100);
  return [...byTitle.values()]
    .sort((a, b) => pct(b) - pct(a) || b.count - a.count || b.latest.localeCompare(a.latest))
    .slice(0, TITLE_LIMIT);
}
