import { useSyncExternalStore } from "react";
import { loadZonesShown, saveZonesShown, subscribeZonesShown } from "./zoneModel";

/** Gemeinsamer Schalter „Zonen“ für Diagramm und Karte (#122). */
export function useZonesShown(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(subscribeZonesShown, loadZonesShown, () => true);
  return [on, saveZonesShown];
}
