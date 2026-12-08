import type { ReactNode } from "react";
import { ReferenceArea } from "recharts";
import { t, type TextKey } from "../../i18n";
import { duration, num } from "../../utils/format";
import type { ZoneBand } from "./zoneModel";

function zoneTitle(i: number): string {
  return `Z${i + 1} ${t(`zones.name.${i + 1}` as TextKey)}`;
}

/**
 * Zeit je HF-Zone als gestapelter Balken (#122); jede Zone zeigt Dauer und Anteil, ohne Maus im Tooltip lesbar.
 * `label` steht vor dem Balken (beim Vergleich A bzw. B).
 */
export function ZoneBar({ seconds, label, testId }: { seconds: number[]; label?: ReactNode; testId?: string }) {
  const total = seconds.reduce((s, v) => s + v, 0);
  if (total <= 0) return null;
  return (
    <div className="flex items-center gap-2" data-testid={testId}>
      {label}
      <div className="flex h-5 min-w-0 flex-1 overflow-hidden rounded bg-card-2" role="img" aria-label={t("chart.zones.bar")}>
        {seconds.map((s, i) => {
          const pct = (s / total) * 100;
          if (pct <= 0) return null;
          const text = `${zoneTitle(i)}: ${duration(s * 1000)} (${num(pct)} %)`;
          return (
            <span
              key={i}
              className="flex h-full items-center justify-center overflow-hidden whitespace-nowrap text-[10px] font-semibold text-white"
              style={{ width: `${pct}%`, background: `var(--color-zone-${i + 1})` }}
              title={text}
              data-zone={i + 1}
            >
              {pct >= 9 ? `Z${i + 1} ${duration(s * 1000)}` : pct >= 4 ? `Z${i + 1}` : ""}
            </span>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Zonenbänder als waagrechte Streifen auf der HF-Achse; als Funktion statt Komponente, damit die Bereiche direkte
 * Kinder des Diagramms bleiben.
 */
export function zoneAreas(bands: ZoneBand[], yAxisId?: string) {
  return bands.map((b) => (
    <ReferenceArea
      key={`zone-${b.zone}`}
      yAxisId={yAxisId}
      y1={b.from}
      y2={b.to ?? 400}
      ifOverflow="hidden"
      className="tc-zone-band"
      fill={`var(--color-zone-${b.zone})`}
      fillOpacity={0.13}
      stroke="none"
      label={{ value: `Z${b.zone}`, position: "insideBottomRight", fill: "var(--tc-muted)", fontSize: 10 }}
    />
  ));
}

/** Knopf „Zonen“ zum Ein- und Ausschalten der Bänder und Balken. */
export function ZonesToggle({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      className={`flex items-center gap-1.5 rounded-lg border px-3 py-1 text-sm ${on ? "border-accent bg-card-2 text-text" : "border-line bg-card-2 text-muted hover:border-accent"}`}
      onClick={() => onChange(!on)}
      title={t("chart.zones.hint")}
      data-testid="zones-toggle"
    >
      <span className="flex h-3 w-3 flex-col overflow-hidden rounded-sm" aria-hidden="true">
        {[5, 4, 3, 2, 1].map((z) => (
          <i key={z} className="block flex-1" style={{ background: `var(--color-zone-${z})` }} />
        ))}
      </span>
      {t("chart.zones")}
    </button>
  );
}
