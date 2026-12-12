import { useQuery } from "@tanstack/react-query";
import { apiGet, type ModulesResponse } from "../api/client";

export type ModuleKey = "health" | "form" | "plan";
export type Modules = Record<ModuleKey, boolean>;

/** Bis die Antwort da ist, gilt alles als an (Vorgabe), damit nichts kurz verschwindet. */
const ALL_ON: Modules = { health: true, form: true, plan: true };

/** Wählbare Bereiche (#135), gelten für alle Geräte. */
export function useModulesQuery() {
  return useQuery({ queryKey: ["modules"], queryFn: () => apiGet<ModulesResponse>("/modules"), staleTime: Infinity });
}

export function useModules(): Modules & { loaded: boolean } {
  const q = useModulesQuery();
  return { ...(q.data?.data ?? ALL_ON), loaded: !!q.data };
}
