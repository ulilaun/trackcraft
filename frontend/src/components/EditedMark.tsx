import { Merge, Scissors } from "lucide-react";
import { t } from "../i18n";

/**
 * Track der Aktivität bearbeitet (#106, Uli 06.12.2026): Scherensymbol mit Tooltip neben Titel oder Zeit; zusammengefügt
 * (#132) zeigt das Zusammenführen-Symbol.
 */
export function EditedMark({ show, merged = false, className = "" }: { show: boolean; merged?: boolean; className?: string }) {
  if (!show && !merged) return null;
  return (
    <>
      {show && (
        <span className={`inline-flex shrink-0 align-middle text-muted ${className}`} title={t("trim.mark")} data-testid="edited-mark">
          <Scissors size={12} aria-label={t("trim.mark")} />
        </span>
      )}
      {merged && (
        <span className={`inline-flex shrink-0 align-middle text-muted ${className}`} title={t("merge.mark")} data-testid="merged-mark">
          <Merge size={12} aria-label={t("merge.mark")} />
        </span>
      )}
    </>
  );
}
