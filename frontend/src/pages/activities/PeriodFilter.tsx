// Zeitraum-Knöpfe der Aktivitätenliste und der Seite Karte: Gesamt · Letzte 12 Wochen · Jahr · Saison · Von–Bis.
import { useQuery } from "@tanstack/react-query";
import { apiGet, type Season, type StatisticsPeriodsResponse } from "../../api/client";
import { DayInput } from "../../components/DayInput";
import { PeriodButton, periodSelect, SeasonPill, YearPill } from "../../components/PeriodButton";
import { t } from "../../i18n";
import { useSeasons } from "../seasons/useSeasons";
import { rangeFrom, yearChoices, type ListPeriod } from "./listModel";

/** Gewählte Saison; `stale`: Es gibt sie nicht mehr. */
export function usePickedSeason(period: ListPeriod): { season: Season | null; stale: boolean } {
  const seasons = useSeasons();
  const season = period.kind === "season" ? (seasons.data?.data.find((x) => x.id === period.id) ?? null) : null;
  return { season, stale: period.kind === "season" && seasons.isSuccess && !season };
}

export function PeriodFilter({ period, today, onChange }: { period: ListPeriod; today: string; onChange: (z: ListPeriod) => void }) {
  const seasons = useSeasons();
  const seasonList = seasons.data?.data ?? [];
  const { season: pickedSeason } = usePickedSeason(period);
  // Knopf „Saison“ ohne Auswahl zeigt die Vorgabesaison (laufende oder zuletzt beendete)
  const buttonSeason = pickedSeason ?? seasonList.find((x) => x.id === seasons.data?.meta.default_season_id) ?? seasonList[0] ?? null;
  // Jahre mit Aktivitäten für die Jahresauswahl
  const periods = useQuery({ queryKey: ["stats", "periods", "list"], queryFn: () => apiGet<StatisticsPeriodsResponse>("/stats/periods") });
  const thisYear = Number(today.slice(0, 4));
  const years = yearChoices(
    (periods.data?.data.years ?? []).filter((y) => y.count > 0).map((y) => y.year),
    thisYear,
    period.kind === "year" ? period.year : null,
  );
  const shownYear = period.kind === "year" ? period.year : thisYear;
  const setRange = (side: "from" | "to", day: string | null) => {
    if (period.kind === "range") onChange({ ...period, [side]: day });
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <PeriodButton on={period.kind === "all"} onClick={() => onChange({ kind: "all" })}>
        {t("list.periodAll")}
      </PeriodButton>
      <PeriodButton on={period.kind === "last12"} onClick={() => onChange({ kind: "last12" })}>
        {t("list.last12")}
      </PeriodButton>
      {/* Jahr und Saison als geteilte Knöpfe mit Menü */}
      <YearPill
        on={period.kind === "year"}
        year={shownYear}
        years={years}
        onPick={() => onChange({ kind: "year", year: shownYear })}
        onSelect={(year) => onChange({ kind: "year", year })}
      />
      {buttonSeason && (
        <SeasonPill
          on={period.kind === "season"}
          season={buttonSeason}
          seasons={seasonList}
          onPick={() => onChange({ kind: "season", id: buttonSeason.id })}
          onSelect={(id) => onChange({ kind: "season", id })}
        />
      )}
      <PeriodButton on={period.kind === "range"} onClick={() => onChange(rangeFrom(period, today, pickedSeason))}>
        {t("list.range")}
      </PeriodButton>
      {period.kind === "range" && (
        <span className="flex items-center gap-1.5">
          <DayInput className={periodSelect} aria-label={t("list.rangeStart")} value={period.from} onChange={(day) => setRange("from", day)} />
          <span className="text-muted">–</span>
          <DayInput className={periodSelect} aria-label={t("list.rangeEnd")} value={period.to} onChange={(day) => setRange("to", day)} />
        </span>
      )}
    </div>
  );
}
