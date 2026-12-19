import { useState, type InputHTMLAttributes } from "react";

const DAY = /^(\d{4})-\d{2}-\d{2}$/;

/** Vollständiger Tag mit plausiblem Jahr; beim Tippen liefert das Feld Zwischenstände wie `0002-05-01`. */
export function plausibleDay(v: string): boolean {
  const m = DAY.exec(v);
  if (!m) return false;
  const year = Number(m[1]);
  return year >= 1900 && year <= 2999;
}

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "defaultValue" | "onChange"> & {
  value: string | null;
  /** Nur vollständige Tage oder `null` (Feld bewusst geleert). */
  onChange: (day: string | null) => void;
};

/**
 * Datumsfeld, das erst einen fertigen Tag weitergibt (#154). Beim Tippen meldet `<input type="date">` für
 * halbe Eingaben einen leeren Wert und Zwischenstände mit kleinem Jahr; sofort übernommen, leerte das
 * die Eingabe oder löste je Ziffer eine Abfrage aus. Kalenderauswahl und fertig getippte Tage gelten sofort,
 * ein bewusst geleertes Feld ebenso; eine halbe oder unplausible Eingabe wird beim Verlassen verworfen.
 */
export function DayInput({ value, onChange, onBlur, ...rest }: Props) {
  const [draft, setDraft] = useState(value ?? "");
  const [seen, setSeen] = useState(value);
  // Von außen geändert (Zeitraumknöpfe, Adresse): Eingabe nachziehen.
  if (value !== seen) {
    setSeen(value);
    setDraft(value ?? "");
  }
  const commit = (day: string | null) => {
    if (day !== value) onChange(day);
  };
  return (
    <input
      {...rest}
      type="date"
      value={draft}
      onChange={(e) => {
        const v = e.target.value;
        setDraft(v);
        if (plausibleDay(v)) commit(v);
        else if (v === "" && !e.target.validity.badInput) commit(null);
      }}
      onBlur={(e) => {
        const v = e.target.value;
        if (plausibleDay(v)) commit(v);
        else if (v === "" && !e.target.validity.badInput) commit(null);
        else setDraft(value ?? "");
        onBlur?.(e);
      }}
    />
  );
}
