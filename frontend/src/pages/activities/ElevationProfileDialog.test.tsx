import { fireEvent, render, screen } from "@testing-library/react";
import { ElevationProfileDialog } from "./ElevationProfileDialog";
import type { TrackPoint } from "./trackModel";

/** 1 km flach, 4 km mit 8 %, 2 km bergab. */
function points(climb = true): TrackPoint[] {
  let ele = 100;
  return Array.from({ length: 701 }, (_, i) => {
    if (climb && i > 100) ele += i <= 500 ? 0.8 : -0.5;
    return { timeS: i, distM: i * 10, lat: 0, lon: 0, ele, hr: null, power: null, cadence: null, kmh: null };
  });
}

beforeEach(() => {
  localStorage.clear();
  // jsdom legt nichts aus: feste Größe der Zeichenfläche
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private cb: (e: unknown[]) => void) {}
      observe() {
        this.cb([{ contentRect: { width: 1000, height: 500 } }]);
      }
      disconnect() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

it("zeigt die ganze Strecke, nach Auswahl den Anstieg mit Prozentwerten je Kilometer und zurück", () => {
  render(<ElevationProfileDialog name="Runde" points={points()} onClose={() => {}} />);
  expect(screen.getByRole("dialog", { name: "Höhenprofil: Runde" })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: /^Höhenprofil über 7,0 km, Anstiege: 1/ })).toBeInTheDocument();
  expect(screen.getAllByTestId("profile-mark")).toHaveLength(1);
  expect(screen.getAllByTestId("profile-peak")).toHaveLength(1);
  const climb = screen.getByRole("button", { name: /Kategorie 3/ });
  fireEvent.click(climb);
  expect(climb).toHaveAttribute("aria-pressed", "true");
  expect(screen.getAllByTestId("profile-bin")).toHaveLength(4);
  expect(screen.getAllByTestId("profile-bin")[1]).toHaveTextContent("8,0 %");
  fireEvent.click(screen.getByRole("button", { name: "Ganze Strecke" }));
  expect(screen.queryAllByTestId("profile-bin")).toHaveLength(0);
});

it("wechselt zu 3D mit Überhöhung, ohne Position gibt es keinen Umschalter", () => {
  const { rerender } = render(<ElevationProfileDialog name="Runde" points={points()} onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "3D" }));
  expect(screen.getByTestId("elevation-band")).toBeInTheDocument();
  expect(screen.getByText("bergab")).toBeInTheDocument();
  expect(screen.getByRole("slider", { name: /Überhöhung/ })).toHaveValue("6");
  fireEvent.click(screen.getByRole("button", { name: /Kategorie 3/ }));
  expect(screen.getByRole("slider", { name: /Überhöhung/ })).toHaveValue("3");
  rerender(<ElevationProfileDialog name="Runde" points={points().map((p) => ({ ...p, lat: null, lon: null }))} onClose={() => {}} />);
  expect(screen.queryByRole("button", { name: "3D" })).toBeNull();
  expect(screen.queryByTestId("elevation-band")).toBeNull();
});

it("merkt sich die Glättung und lässt die Anstiege unverändert", () => {
  const { unmount } = render(<ElevationProfileDialog name="Runde" points={points()} onClose={() => {}} />);
  const before = screen.getByRole("button", { name: /Kategorie 3/ }).textContent;
  fireEvent.change(screen.getByRole("slider", { name: /Glättung/ }), { target: { value: "300" } });
  expect(screen.getByRole("button", { name: /Kategorie 3/ }).textContent).toBe(before);
  unmount();
  render(<ElevationProfileDialog name="Runde" points={points()} onClose={() => {}} />);
  expect(screen.getByRole("slider", { name: /Glättung/ })).toHaveValue("300");
});

it("nennt beim Zeigen Stelle, Höhe und Steigung", () => {
  render(<ElevationProfileDialog name="Runde" points={points()} onClose={() => {}} />);
  fireEvent.pointerMove(screen.getByRole("img"), { clientX: 430 });
  expect(screen.getByTestId("profile-tip")).toHaveTextContent(/km · \d+ m · 8,0 %/);
  fireEvent.pointerLeave(screen.getByRole("img"));
  expect(screen.queryByTestId("profile-tip")).toBeNull();
});

it("kommt ohne Anstiege und ohne Höhen aus", () => {
  const { rerender } = render(<ElevationProfileDialog name="Runde" points={points(false)} onClose={() => {}} />);
  expect(screen.getByText(/Kein Anstieg/)).toBeInTheDocument();
  rerender(<ElevationProfileDialog name="Runde" points={[]} onClose={() => {}} />);
  expect(screen.getByText("Keine Höhendaten.")).toBeInTheDocument();
});
