import { Link } from "react-router-dom";
import { Mountain } from "lucide-react";
import { t } from "../../i18n";

/** Flache Kachel zur „3D-Ansicht“, im Hintergrund der Knöpfe und Auswahlfelder, neben der Karte von Aktivität, Segment und Strecke; gesperrt, solange der Track lädt. */
export function ElevationProfileTile({ to, from, disabled, hasMap }: { to: string; from: string; disabled: boolean; hasMap: boolean }) {
  const look = "col-span-2 flex items-center gap-3 rounded-card border border-line bg-card-2 px-4 py-2.5 text-left shadow-sm";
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
    <Link to={to} state={{ from }} className={`${look} hover:border-accent`}>
      {content}
    </Link>
  );
}
