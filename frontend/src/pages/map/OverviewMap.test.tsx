import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { project, type MapView, type Shape } from "./mapModel";
import { OverviewMap } from "./OverviewMap";

const SHAPES: never[] = [];
const NONE = new Set<string>();
const onView = () => {};
const page = (view: MapView) => (
  <OverviewMap shapes={SHAPES} view={view} grouped viewKey="" fitKey={0} highlight={null} selected={NONE} zoomTo={null} onPick={onView} tileUrl="/{z}/{x}/{y}.png" attribution="OSM" onView={onView} />
);

// jsdom hat kein Canvas; gezeichnet wird hier nichts.
beforeEach(() => void vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null));
afterEach(() => vi.restoreAllMocks());

it("behält beim Umschalten auf Heatmap und zurück die Klassen von Leaflet, sonst verschwinden die Kacheln", () => {
  const { rerender } = render(page("overview"));
  const map = screen.getByTestId("overview-map");
  const before = map.className;
  expect(before).toContain("leaflet-container");
  rerender(page("heatmap"));
  expect(map.className).toBe(before);
  expect(map.closest(".tc-heat-tiles")).not.toBeNull();
  rerender(page("overview"));
  expect(map.className).toBe(before);
  expect(map.closest(".tc-heat-tiles")).toBeNull();
});

it.each(["overview", "heatmap"] as const)("zeigt über einer Linie den Finger statt der Hand: %s", async (view) => {
  const [x, y] = project(47, 11);
  // Waagerechte Linie durch die Mitte der Karte; jsdom kennt keine Größe, die Mitte liegt bei 0/0.
  const line: Shape = { id: "a", sport: "cycling", lines: [Float64Array.from([x - 1, y, x + 1, y])], box: { x0: x - 1, x1: x + 1, y0: y, y1: y } };
  render(<OverviewMap shapes={[line]} view={view} grouped={false} viewKey="k" fitKey={0} highlight={null} selected={NONE} zoomTo={null} onPick={onView} tileUrl="/{z}/{x}/{y}.png" attribution="OSM" onView={onView} />);
  const map = screen.getByTestId("overview-map");
  fireEvent.mouseMove(map, { clientX: 0, clientY: 0 });
  await waitFor(() => expect(map).toHaveClass("tc-over-line"));
  fireEvent.mouseMove(map, { clientX: 0, clientY: 60 });
  await waitFor(() => expect(map).not.toHaveClass("tc-over-line"));
});
