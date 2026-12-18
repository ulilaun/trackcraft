import { useMemo, useSyncExternalStore } from "react";
import { DEFAULT_SMOOTHING, SMOOTHINGS, type Channel, type Smoothing, type SmoothingByChannel } from "./trackModel";

const STORAGE_KEY = "trackcraft.chart.smoothing";
const listeners = new Set<() => void>();

function readRaw(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Gespeicherte Wahl je Werteklasse; Unbekanntes und Fehlendes nach Vorgabe. */
export function parseSmoothing(raw: string | null): SmoothingByChannel {
  const out = { ...DEFAULT_SMOOTHING };
  if (!raw) return out;
  try {
    const v: unknown = JSON.parse(raw);
    if (v && typeof v === "object") {
      for (const c of Object.keys(out) as Channel[]) {
        const s = (v as Record<string, unknown>)[c];
        if (SMOOTHINGS.includes(s as Smoothing)) out[c] = s as Smoothing;
      }
    }
  } catch {
    // kaputter Wert: Vorgabe
  }
  return out;
}

/** Glättung je Werteklasse, je Browser gemerkt (#136). */
export function loadSmoothing(): SmoothingByChannel {
  return parseSmoothing(readRaw());
}

export function saveSmoothing(c: Channel, s: Smoothing): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...loadSmoothing(), [c]: s }));
  } catch {
    // ohne Speicher gilt die Wahl nur bis zum Neuladen
  }
  listeners.forEach((l) => l());
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Gemeinsame Wahl für Verlauf und Vergleich; Schnappschuss ist der gespeicherte Text, damit er stabil bleibt. */
export function useSmoothing(): [SmoothingByChannel, (c: Channel, s: Smoothing) => void] {
  const raw = useSyncExternalStore(subscribe, readRaw, () => null);
  const value = useMemo(() => parseSmoothing(raw), [raw]);
  return [value, saveSmoothing];
}
