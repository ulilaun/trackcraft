import { t, type TextKey } from "../../i18n";
import { SMOOTHINGS, type Smoothing } from "./trackModel";

/** Auswahl „Glättung aus / leicht / stark“ für die Werteklasse einer Kurve (#136). */
export function SmoothingSelect({
  value,
  onChange,
  label,
  testId = "smoothing-select",
}: {
  value: Smoothing;
  onChange: (s: Smoothing) => void;
  /** Zugänglicher Name, etwa „Glättung Kurve 1“ */
  label: string;
  testId?: string;
}) {
  return (
    <select
      className="min-w-0 rounded-lg border border-line bg-card-2 px-2 py-1 text-sm text-text"
      value={value}
      onChange={(e) => onChange(e.target.value as Smoothing)}
      aria-label={label}
      title={t("chart.smoothing.hint")}
      data-testid={testId}
    >
      {SMOOTHINGS.map((s) => (
        <option key={s} value={s}>
          {t(`chart.smoothing.${s}` as TextKey)}
        </option>
      ))}
    </select>
  );
}
