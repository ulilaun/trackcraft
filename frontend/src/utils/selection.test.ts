import L from "leaflet";
import { addSelectionLine, SELECTION } from "./selection";

it("zeichnet die Auswahl mit Rand und blendet sie leer wieder aus", () => {
  const map = L.map(document.createElement("div")).setView([48, 8], 12);
  const line = addSelectionLine(map);
  const drawn: L.Polyline[] = [];
  map.eachLayer((l) => void (l instanceof L.Polyline && drawn.push(l)));
  expect(drawn.map((l) => l.options.color)).toEqual([SELECTION.edge, SELECTION.line]);
  line.set([L.latLng(48, 8), L.latLng(48.1, 8)]);
  expect(drawn.every((l) => l.getLatLngs().length === 2)).toBe(true);
  line.set([]);
  expect(drawn.every((l) => l.getLatLngs().length === 0)).toBe(true);
});
