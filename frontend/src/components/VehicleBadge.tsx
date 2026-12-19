import { Car } from "lucide-react";
import type { ActivityVehicle } from "../api/client";
import { t } from "../i18n";

/** Kennzeichen „Fahrzeug“ (#153, RFC-0006): nur solange die Aktivität markiert ist und nicht ausgewertet wird. */
export function VehicleBadge({ vehicle, className = "" }: { vehicle: ActivityVehicle | null; className?: string }) {
  if (vehicle?.status !== "flagged") return null;
  const title = [t("vehicle.badgeTitle"), vehicle.message].filter(Boolean).join("\n");
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full border border-warn/50 bg-warn/10 px-1.5 py-0.5 align-middle text-xs text-warn ${className}`}
      title={title}
      data-testid="vehicle-badge"
    >
      <Car size={12} aria-hidden="true" />
      {t("vehicle.badge")}
    </span>
  );
}
