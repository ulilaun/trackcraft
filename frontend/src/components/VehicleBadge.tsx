import { Car } from "lucide-react";
import type { ActivityVehicle } from "../api/client";
import { t } from "../i18n";

/** Kennzeichen „Fahrzeug“ (#153, RFC-0006): nur solange die Aktivität markiert ist und nicht ausgewertet wird. Volle Warnfarbe, damit es in der Liste auffällt (#165). */
export function VehicleBadge({ vehicle, className = "" }: { vehicle: ActivityVehicle | null; className?: string }) {
  if (vehicle?.status !== "flagged") return null;
  const title = [t("vehicle.badgeTitle"), vehicle.message].filter(Boolean).join("\n");
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 rounded-full bg-warn px-2 py-0.5 align-middle text-xs font-semibold text-black ${className}`}
      title={title}
      data-testid="vehicle-badge"
    >
      <Car size={14} aria-hidden="true" />
      {t("vehicle.badge")}
    </span>
  );
}
