import { Scissors } from "lucide-react";
import { t } from "../i18n";

/** Track der Aktivität bearbeitet (#106, Uli 06.12.2026): Scherensymbol mit Tooltip neben Titel oder Zeit. */
export function EditedMark({ show, className = "" }: { show: boolean; className?: string }) {
  if (!show) return null;
  return (
    <span className={`inline-flex shrink-0 align-middle text-muted ${className}`} title={t("trim.mark")} data-testid="edited-mark">
      <Scissors size={12} aria-label={t("trim.mark")} />
    </span>
  );
}
