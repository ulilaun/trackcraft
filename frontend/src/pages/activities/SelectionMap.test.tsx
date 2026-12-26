import { fireEvent, render, screen } from "@testing-library/react";
import L from "leaflet";
import { SelectionMap } from "./SelectionMap";
import type { SelPoint } from "./createModel";

const points: SelPoint[] = Array.from({ length: 20 }, (_, i) => ({
  index: i,
  lat: 48 + i * 0.001,
  lon: 8 + i * 0.001,
  ele: null,
  t: i * 10,
  d: i * 130,
}));

function pointerDown(el: Element) {
  const ev = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 });
  Object.assign(ev, { pointerId: 1, pointerType: "mouse" });
  el.dispatchEvent(ev);
  return ev;
}

describe("SelectionMap", () => {
  // #21: Ohne Ansicht beim Hinzufügen hatten die Marker noch kein Element, das eigene Ziehen hing nirgends,
  // die Maus verschob die Karte statt des Punkts.
  it("hängt das Ziehen an Start- und Zielmarker", () => {
    const { container } = render(
      <SelectionMap kind="segment" points={points} range={[2, 10]} onChange={() => {}} hoverIndex={null} tileUrl="" attribution="" />,
    );
    for (const cls of [".tc-mk-start", ".tc-mk-end"]) {
      const marker = container.querySelector(cls);
      expect(marker).not.toBeNull();
      expect(pointerDown(marker!).defaultPrevented).toBe(true);
    }
  });

  // #79: Bei der Strecke zoomt der Knopf auf Start und Ziel, beim Segment auf die ganze Auswahl.
  it.each([
    ["route", "Auf Start und Ziel zoomen", [points[2]!, points[10]!]],
    ["segment", "Auf Auswahl zoomen", points.slice(2, 11)],
  ] as const)("Zoom-Knopf bei %s", (kind, label, expected) => {
    const fit = vi.spyOn(L.Map.prototype, "fitBounds");
    render(<SelectionMap kind={kind} points={points} range={[2, 10]} onChange={() => {}} hoverIndex={null} tileUrl="" attribution="" />);
    fit.mockClear();
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(fit).toHaveBeenCalledTimes(1);
    const [bounds, opts] = fit.mock.calls[0]!;
    const want = L.latLngBounds(expected.map((p) => L.latLng(p.lat, p.lon)));
    expect((bounds as L.LatLngBounds).equals(want)).toBe(true);
    expect(opts).toMatchObject({ maxZoom: 17 });
    fit.mockRestore();
  });

  // #119: Im Zoom wächst die Karte mit, wenn die Auswahl den Ausschnitt verlässt; sonst bleibt sie stehen.
  it("erweitert den Ausschnitt nur im Zoom und nur, wenn die Auswahl hinausragt", () => {
    const view = L.latLngBounds([L.latLng(48.0015, 8.0015), L.latLng(48.0105, 8.0105)]);
    const getBounds = vi.spyOn(L.Map.prototype, "getBounds").mockReturnValue(view);
    const fit = vi.spyOn(L.Map.prototype, "fitBounds");
    const props = { kind: "segment" as const, points, onChange: () => {}, hoverIndex: null, tileUrl: "", attribution: "" };
    const { rerender } = render(<SelectionMap {...props} range={[2, 10]} grow={false} />);
    fit.mockClear();
    rerender(<SelectionMap {...props} range={[2, 18]} grow={false} />);
    expect(fit).not.toHaveBeenCalled();
    rerender(<SelectionMap {...props} range={[2, 9]} grow />);
    expect(fit).not.toHaveBeenCalled();
    rerender(<SelectionMap {...props} range={[2, 18]} grow />);
    expect(fit).toHaveBeenCalledTimes(1);
    const bounds = fit.mock.calls[0]![0] as L.LatLngBounds;
    expect(bounds.contains(view)).toBe(true);
    expect(bounds.contains(L.latLng(points[18]!.lat, points[18]!.lon))).toBe(true);
    fit.mockRestore();
    getBounds.mockRestore();
  });

  // #172: Nach „Auf Auswahl zoomen“ von Hand auf einen Endpunkt gezoomt: Feinjustieren setzt den Zoom nicht zurück.
  it("behält beim Feinjustieren den von Hand gewählten Zoom und folgt dem Punkt", () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    const fit = vi.spyOn(L.Map.prototype, "fitBounds");
    const props = { kind: "segment" as const, points, onChange: () => {}, hoverIndex: null, tileUrl: "", attribution: "", grow: true };
    const at = (i: number) => L.latLng(points[i]!.lat, points[i]!.lon);
    const { rerender } = render(<SelectionMap {...props} range={[5, 15]} />);
    const map = fit.mock.contexts[0] as L.Map;
    map.setView(at(5), 18, { animate: false });
    fit.mockClear();
    const center = map.getCenter();

    // Das Ende außerhalb des Bilds bewegen: Karte bleibt stehen
    rerender(<SelectionMap {...props} range={[5, 14]} />);
    expect(map.getZoom()).toBe(18);
    expect(map.getCenter().equals(center)).toBe(true);

    // Der sichtbare Start wandert aus dem Bild: Karte folgt ohne Zoomwechsel
    expect(map.getBounds().contains(at(7))).toBe(false);
    rerender(<SelectionMap {...props} range={[7, 14]} />);
    expect(map.getZoom()).toBe(18);
    expect(map.getBounds().contains(at(7))).toBe(true);
    expect(fit).not.toHaveBeenCalled();
    for (const m of [width, height, fit]) m.mockRestore();
  });

  // #172: Auch beim Ziehen am Band (beide Enden) bleibt der Zoom; ein Vorschlag ersetzt die Auswahl und passt neu ein.
  it.each([
    ["Start", 5],
    ["Ziel", 15],
  ] as const)("behält den Zoom beim Ziehen am Band und folgt dem sichtbaren Ende (%s), nicht bei Vorschlägen", (_, seen) => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
    const fit = vi.spyOn(L.Map.prototype, "fitBounds");
    const props = { kind: "segment" as const, points, onChange: () => {}, hoverIndex: null, tileUrl: "", attribution: "", grow: true };
    const at = (i: number) => L.latLng(points[i]!.lat, points[i]!.lon);
    const { rerender } = render(<SelectionMap {...props} range={[5, 15]} />);
    const map = fit.mock.contexts[0] as L.Map;
    map.setView(at(seen), 18, { animate: false });
    fit.mockClear();

    rerender(<SelectionMap {...props} range={[7, 17]} />);
    expect(map.getZoom()).toBe(18);
    expect(map.getBounds().contains(at(seen + 2))).toBe(true);
    expect(fit).not.toHaveBeenCalled();

    rerender(<SelectionMap {...props} range={[2, 9]} moved={false} />);
    expect(fit).toHaveBeenCalledTimes(1);
    expect(map.getBounds().contains(L.latLngBounds([at(2), at(9)]))).toBe(true);
    for (const m of [width, height, fit]) m.mockRestore();
  });
});
