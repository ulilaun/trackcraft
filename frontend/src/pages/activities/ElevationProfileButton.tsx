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

/** Derselbe Knopf als flache Kachel über beide Spalten der Kennzahlen; ohne GPS zeigt das Fenster nur das Profil. */
export function ElevationProfileTile({ onClick, disabled, hasMap }: { onClick: () => void; disabled: boolean; hasMap: boolean }) {
  return (
    <button
      type="button"
      className="col-span-2 flex items-center gap-3 rounded-card border border-line bg-card px-4 py-2.5 text-left shadow-sm hover:border-accent disabled:opacity-40 disabled:hover:border-line"
      disabled={disabled}
      onClick={onClick}
    >
      <Mountain size={18} aria-hidden />
      <span className="font-medium">{t("elevationProfile.open")}</span>
      <span className="text-xs text-muted">{t(hasMap ? "elevationProfile.openSub" : "elevationProfile.openSubProfile")}</span>
    </button>
  );
}
