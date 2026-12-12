// CSV-Export der Messungen (#9), gleiche Regeln wie die Aktivitätenliste: Trennzeichen und Dezimalzeichen nach Format.
import type { BodyMeasurement } from "../../api/client";
import { t } from "../../i18n";
import { localDate, localDateTime, plainNumber, weightUnit } from "../../utils/format";
import { csvDelimiter } from "../activities/csvExport";
import { metricOf, sourceText } from "./healthModel";

function cell(value: string, delimiter: string): string {
  return /["\r\n]/.test(value) || value.includes(delimiter) ? `"${value.replace(/"/g, '""')}"` : value;
}

export function healthCsv(list: BodyMeasurement[], timeZone?: string): string {
  const d = csvDelimiter();
  const w = weightUnit();
  const head = [
    t("body.date"),
    `${t("body.weight")} (${w})`,
    `${t("body.fat")} (%)`,
    `${t("body.water")} (%)`,
    `${t("body.muscle")} (${w})`,
    `${t("body.bone")} (${w})`,
    t("body.bmi"),
    t("body.source"),
    t("body.note"),
  ];
  const v = (m: BodyMeasurement, k: Parameters<typeof metricOf>[0]) => plainNumber(metricOf(k).value(m), 1);
  const rows = list.map((m) => [
    localDateTime(m.measured_at, timeZone),
    v(m, "weight"),
    v(m, "fat"),
    v(m, "water"),
    v(m, "muscle"),
    v(m, "bone"),
    v(m, "bmi"),
    sourceText(m),
    m.note ?? "",
  ]);
  return [head, ...rows].map((r) => r.map((c) => cell(c, d)).join(d)).join("\r\n") + "\r\n";
}

export function healthCsvName(timeZone?: string): string {
  return `trackcraft-gesundheit-${localDate(new Date(), timeZone)}.csv`;
}
