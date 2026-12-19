import { useState, type InputHTMLAttributes } from "react";

const DAY = /^(\d{4})-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Vollständiger Tag mit plausiblem Jahr; beim Tippen liefert das Feld Zwischenstände wie `0002-05-01`. */
export function plausibleDay(v: string): boolean {
  const m = DAY.exec(v);
  if (!m) return false;
  const year = Number(m[1]);
  return year >= 1900 && year <= 2999;
}

/** Wann der Wert weitergegeben wird. */
type Commit =
  /** sobald ein vollständiger Wert dasteht (Filter, die nur anzeigen) */
  | "complete"
  /** erst beim Verlassen oder mit Enter (Felder, die sofort speichern und dabei gesperrt sind) */
  | "blur";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "value" | "defaultValue" | "onChange"> & {
  value: string | null;
  /** Nur vollständige Werte oder `null` (Feld bewusst geleert). */
  onChange: (value: string | null) => void;
  commit?: Commit;
};

/**
 * Datums- oder Zeitfeld, das erst einen fertigen Wert weitergibt (#154). Beim Tippen melden
 * `<input type="date|time">` für halbe Eingaben einen leeren Wert und Zwischenstände (Jahr `0002`, Stunde
 * `00:00`); sofort übernommen, leerte das die Eingabe, fragte je Ziffer ab oder speicherte Zwischenstände,
 * und ein während des Speicherns gesperrtes Feld verlor den Fokus. Eine halbe oder unplausible Eingabe wird
 * beim Verlassen verworfen.
 */
function CommitInput({ type, plausible, value, onChange, commit = "complete", onBlur, onKeyDown, ...rest }: Props & { type: "date" | "time"; plausible: (v: string) => boolean }) {
  const [draft, setDraft] = useState(value ?? "");
  const [seen, setSeen] = useState(value);
  // Von außen geändert (Zeitraumknöpfe, Adresse, Antwort des Servers): Eingabe nachziehen.
  if (value !== seen) {
    setSeen(value);
    setDraft(value ?? "");
  }
  const pass = (next: string | null) => {
    if (next !== value) onChange(next);
  };
  /** Fertiger Wert oder bewusst geleert (`badInput` = halbe Eingabe); sonst `undefined`. */
  const finished = (el: HTMLInputElement): string | null | undefined =>
    plausible(el.value) ? el.value : el.value === "" && !el.validity.badInput ? null : undefined;
  const settle = (el: HTMLInputElement) => {
    const v = finished(el);
    if (v === undefined) setDraft(value ?? "");
    else pass(v);
  };
  return (
    <input
      {...rest}
      type={type}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value);
        const v = finished(e.target);
        if (commit === "complete" && v !== undefined) pass(v);
      }}
      onBlur={(e) => {
        settle(e.target);
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") settle(e.currentTarget);
        onKeyDown?.(e);
      }}
    />
  );
}

/** Datumsfeld (`YYYY-MM-DD`), siehe {@link CommitInput}. */
export function DayInput(props: Props) {
  return <CommitInput {...props} type="date" plausible={plausibleDay} />;
}

/** Zeitfeld (`HH:MM`), siehe {@link CommitInput}. */
export function TimeInput(props: Props) {
  return <CommitInput {...props} type="time" plausible={(v) => TIME.test(v)} />;
}
