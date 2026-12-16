// Leistungszonen (#141): Formular für FTP und Zonengrenzen; reine Logik ohne React.
import type { PowerZoneSet, PowerZoneSetInput } from "../../api/client";

/** Untere Grenzen der Zonen 2–7 in Prozent der FTP nach Coggan, wie im Server (`power::DEFAULT_BOUNDS`). */
export const POWER_DEFAULT_BOUNDS = [55, 75, 90, 105, 120, 150];
export const POWER_ZONES = 7;

export interface PowerZoneForm {
  valid_from: string;
  ftp_w: string;
  /** sechs Grenzen in Prozent, als Text der Eingabefelder */
  bounds: string[];
}

export type PowerProblem = "date" | "ftp" | "bounds";

/** Neuer Stand ab heute; FTP und Grenzen vom zuletzt gültigen Stand, sonst leer und Coggan. */
export function newPowerForm(base: PowerZoneSet | undefined, today: string): PowerZoneForm {
  return {
    valid_from: today,
    ftp_w: base ? String(base.ftp_w) : "",
    bounds: (base?.bounds ?? POWER_DEFAULT_BOUNDS).map(String),
  };
}

export function powerFormOf(set: PowerZoneSet): PowerZoneForm {
  return { valid_from: set.valid_from, ftp_w: String(set.ftp_w), bounds: set.bounds.map(String) };
}

const int = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);

/** Erster Fehler im Formular, wie der Server prüft; `null`, wenn alles passt. */
export function powerProblem(f: PowerZoneForm): PowerProblem | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.valid_from)) return "date";
  const ftp = int(f.ftp_w);
  if (!(ftp >= 50 && ftp <= 1000)) return "ftp";
  const b = f.bounds.map(int);
  if (b.length !== POWER_ZONES - 1 || b.some((x) => !(x >= 20 && x <= 300)) || b.some((x, i) => i > 0 && x <= b[i - 1]!)) return "bounds";
  return null;
}

export function powerInput(f: PowerZoneForm): PowerZoneSetInput {
  return { valid_from: f.valid_from, ftp_w: int(f.ftp_w), bounds: f.bounds.map(int) };
}

/** Untere Grenze jeder Zone in Watt (Zone 1 ab 0), gerundet wie im Server; `null` bei Fehlern im Formular. */
export function previewWatts(f: PowerZoneForm): number[] | null {
  if (powerProblem(f)) return null;
  const ftp = int(f.ftp_w);
  return [0, ...f.bounds.map((b) => Math.round((ftp * int(b)) / 100))];
}
