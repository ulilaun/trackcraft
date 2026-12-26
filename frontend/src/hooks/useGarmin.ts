import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiGet, type GarminStatus, type GarminStatusResponse } from "../api/client";
import { finishedRun, pollInterval } from "../pages/settings/garminModel";

/**
 * Status des Garmin-Abrufs für Einstellungen → Quellen und Daten (#166). Fragt während eines Laufs und kurz nach dem
 * Anstoßen (`requestedAt`) schnell nach; endet ein Lauf, lädt alles andere neu (Liste, Dashboard, Sportarten).
 */
export function useGarminStatus(requestedAt: number | null = null) {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: ["garmin", "status"],
    queryFn: () => apiGet<GarminStatusResponse>("/garmin"),
    refetchInterval: (q) => pollInterval(q.state.data?.data, requestedAt, Date.now()),
  });
  const s = status.data?.data;
  const previous = useRef<GarminStatus | undefined>(undefined);
  useEffect(() => {
    if (finishedRun(previous.current, s)) {
      void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "garmin" });
      void queryClient.invalidateQueries({ queryKey: ["garmin", "unsettled"] });
    }
    previous.current = s;
  }, [s, queryClient]);
  return status;
}
