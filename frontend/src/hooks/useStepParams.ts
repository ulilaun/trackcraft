import { useCallback } from "react";
import { useLocation, useSearchParams } from "react-router-dom";

/** Zustand eines Eintrags: woher die Seite geöffnet wurde und wie viele eigene Schritte seitdem dazukamen. */
interface StepState {
  from?: string;
  steps?: number;
}

/**
 * Parameter der Adresse nach der Regel aus RFC-0006 „Verlauf“: Filter und Ansichten sind ein Schritt im Verlauf,
 * mit `replace` (Sortieren, Tippen, Blättern, Datumsfelder) ändert sich nur der aktuelle Eintrag. Ohne Änderung
 * geschieht nichts. Die Herkunft der Seite bleibt erhalten, mit den Schritten, die ein „Zurück zu …“ überspringt.
 */
export function useStepParams(): [URLSearchParams, (next: URLSearchParams, options?: { replace?: boolean; state?: object }) => void] {
  const [params, setParams] = useSearchParams();
  const state = useLocation().state as StepState | null;
  const apply = useCallback(
    (next: URLSearchParams, { replace = false, state: extra }: { replace?: boolean; state?: object } = {}) => {
      if (next.toString() === params.toString()) return;
      const kept = replace || !state?.from ? state : { ...state, steps: (state.steps ?? 0) + 1 };
      setParams(next, { replace, state: extra ? { ...kept, ...extra } : kept });
    },
    [params, setParams, state],
  );
  return [params, apply];
}
