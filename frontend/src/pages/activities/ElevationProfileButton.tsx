import { Link } from "react-router-dom";
import { Mountain } from "lucide-react";
import { t } from "../../i18n";

/** Link zur „3D-Ansicht“ eines Segments; Aufrufer zeigen ihn nur mit Höhen (`hasProfile`). */
export function ElevationProfileButton({ to, from }: { to: string; from: string }) {
  return (
    <Link to={to} state={{ from }} className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-card-2 px-3 py-1 text-sm hover:border-accent">
      <Mountain size={15} aria-hidden />
      {t("elevationProfile.open")}
    </Link>
  );
}

/** Derselbe Link als flache Kachel über beide Spalten der Kennzahlen; gesperrt, solange der Track lädt. */
export function ElevationProfileTile({ to, disabled, hasMap }: { to: string; disabled: boolean; hasMap: boolean }) {
  const look = "col-span-2 flex items-center gap-3 rounded-card border border-line bg-card px-4 py-2.5 text-left shadow-sm";
  const content = (
    <>
      <Mountain size={18} aria-hidden />
      <span className="font-medium">{t("elevationProfile.open")}</span>
      <span className="text-xs text-muted">{t(hasMap ? "elevationProfile.openSub" : "elevationProfile.openSubProfile")}</span>
    </>
  );
  return disabled ? (
    <span role="link" aria-disabled="true" className={`${look} opacity-40`}>
      {content}
    </span>
  ) : (
    <Link to={to} state={{ from: "activity" }} className={`${look} hover:border-accent`}>
      {content}
    </Link>
  );
}
