import { Mountain } from "lucide-react";
import { t } from "../../i18n";

/** Knopf, der das Fenster öffnet; Aufrufer zeigen ihn nur mit Höhen (`hasProfile`). */
export function ElevationProfileButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card-2 px-3 py-1 text-sm hover:border-accent" onClick={onClick}>
      <Mountain size={15} aria-hidden />
      {t("elevationProfile.open")}
    </button>
  );
}
