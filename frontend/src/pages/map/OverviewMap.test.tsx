import { render, screen } from "@testing-library/react";
import type { MapView } from "./mapModel";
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
