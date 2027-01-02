/**
 * Ein Mausklick soll Diagrammen keinen Fokus geben: Recharts macht das SVG und seine Ebenen fokussierbar, und der Browser
 * zöge nach dem Klick einen Rahmen um das Diagramm oder die Punkte am Cursor. Tab und Pfeiltasten wirken weiter.
 */
export function keepFocusOnChartClick(ev: MouseEvent): void {
  if (ev.target instanceof Element && ev.target.closest(".recharts-wrapper")) ev.preventDefault();
}
