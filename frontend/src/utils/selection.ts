import L from "leaflet";

/**
 * Farbe für ausgewählte und überfahrene Inhalte auf Karten und in Diagrammen (RFC-0006), wie `--color-selected`.
 * Listen und Kacheln nehmen die Klasse `tc-selected`. Aktive Bedienelemente (Filter, Reiter, Schalter) bleiben in der Akzentfarbe.
 */
export const SELECTION = { line: "#c026d3", edge: "#ffffff" };

export interface SelectionLine {
  /** Neuer Verlauf; leer blendet die Linie aus. */
  set(points: L.LatLng[]): void;
  bringToFront(): void;
}

/** Ausgewähltes Stück einer Strecke: Linie in der Auswahlfarbe mit hellem Rand, anfangs leer. */
export function addSelectionLine(map: L.Map): SelectionLine {
  const style = { interactive: false, opacity: 1 };
  const lines = [L.polyline([], { ...style, color: SELECTION.edge, weight: 9 }), L.polyline([], { ...style, color: SELECTION.line, weight: 5 })];
  lines.forEach((l) => l.addTo(map));
  return {
    set: (points) => lines.forEach((l) => l.setLatLngs(points)),
    bringToFront: () => lines.forEach((l) => l.bringToFront()),
  };
}
