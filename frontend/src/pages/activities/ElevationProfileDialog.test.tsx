import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ElevationProfileDialog as Dialog } from "./ElevationProfileDialog";
import { json } from "./testData";
import type { TrackPoint } from "./trackModel";

/** 1 km flach, 4 km mit 8 %, 2 km bergab. */
function points(climb = true): TrackPoint[] {
  let ele = 100;
  return Array.from({ length: 701 }, (_, i) => {
    if (climb && i > 100) ele += i <= 500 ? 0.8 : -0.5;
    return { timeS: i, distM: i * 10, lat: 47 + i * 0.00009, lon: 11, ele, hr: null, power: null, cadence: null, kmh: null };
  });
}

let answer: unknown;
let segments: unknown[] = [];
let asked: string[] = [];

function ElevationProfileDialog(props: { name: string; points: TrackPoint[]; block?: boolean; onClose: () => void }) {
  const [qc] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={qc}>
      <Dialog {...props} placesPath="/activities/a1/places" />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  localStorage.clear();
  asked = [];
  segments = [];
  answer = { status: "ok", places: [] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.includes("/map/segments")) return json(200, { data: { segments } });
      asked.push(url);
      return json(200, { data: answer });
    }),
  );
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

it("zeigt ein Segment wie einen Anstieg als Block, mit seinen Enden und ohne Auswahl der Segmente", async () => {
  render(<ElevationProfileDialog name="Musterdorf - Hausberg" points={points().slice(0, 501)} block onClose={() => {}} />);
  expect(screen.getByRole("img", { name: /^Höhenprofil des Segments: 5,0 km/ })).toBeInTheDocument();
  expect(screen.getAllByTestId("profile-bin")).toHaveLength(5);
  expect(screen.getAllByTestId("profile-run").length).toBeGreaterThan(1);
  expect(screen.getByText("Musterdorf")).toBeInTheDocument();
  expect(screen.getByText("Hausberg")).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "Segmente" })).toBeNull();
  expect(screen.queryByRole("slider")).toBeNull();
});

it("setzt die 3D-Ansicht nach Drehen und Verschieben zurück", () => {
  render(<ElevationProfileDialog name="Runde" points={points()} onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "3D" }));
  const canvas = screen.getByTestId("elevation-band");
  expect(fireEvent.contextMenu(canvas)).toBe(false); // rechte Taste verschiebt, kein Menü
  for (const button of [0, 2]) {
    expect(screen.queryByRole("button", { name: "Ansicht zurücksetzen" })).toBeNull();
    fireEvent.pointerDown(canvas, { pointerId: 1, button, clientX: 400, clientY: 200 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 440, clientY: 210 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Ansicht zurücksetzen" }));
  }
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

it("zeigt Namen an Start, Gipfel und unterwegs; abgeschaltet fragt es nicht", async () => {
  answer = {
    status: "ok",
    places: [
      { name: "Musterdorf", class: "village", lat: 47, lon: 11.001 },
      { name: "Beispielpass", class: "saddle", lat: 47 + 500 * 0.00009, lon: 11 },
      { name: "Almhütte", class: "hamlet", lat: 47 + 300 * 0.00009, lon: 11 },
    ],
  };
  const { unmount } = render(<ElevationProfileDialog name="Runde" points={points()} onClose={() => {}} />);
  const climb = await screen.findByRole("button", { name: /Beispielpass/ });
  expect(asked).toEqual(["/api/v1/activities/a1/places"]);
  expect(screen.getByText("Musterdorf")).toBeInTheDocument();
  expect(screen.queryByText("Start")).toBeNull();
  expect(screen.getByText("Almhütte")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "OpenFreeMap" })).toBeInTheDocument();
  fireEvent.click(climb);
  expect(screen.queryByText("Gipfel")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Orte und Pässe" }));
  expect(screen.getByText("Gipfel")).toBeInTheDocument();
  unmount();
  render(<ElevationProfileDialog name="Runde" points={points()} onClose={() => {}} />);
  expect(screen.getByRole("checkbox", { name: "Orte und Pässe" })).not.toBeChecked();
  expect(asked).toHaveLength(1);
});

it.each([
  ["disabled", /abgeschaltet/],
  ["unavailable", /nicht vollständig geladen/],
])("sagt bei %s, warum Namen fehlen", async (status, text) => {
  answer = { status, places: [] };
  render(<ElevationProfileDialog name="Runde" points={points()} onClose={() => {}} />);
  expect(await screen.findByText(text)).toBeInTheDocument();
  expect(screen.getByText("Start")).toBeInTheDocument();
});

it("benennt Anstiege nach eigenen Segmenten und zeigt Segmente auf Wunsch als Balken", async () => {
  // 47,009° bis 47,045° auf 11° O: der Anstieg von Kilometer 1 bis 5
  segments = [{ id: "s1", name: "Mein Hausberg", kind: "segment", sport_class: "cycling", length_m: 4000, lines: ["gm|}G_mcbA_`F?"] }];
  render(<ElevationProfileDialog name="Runde" points={points()} onClose={() => {}} />);
  expect(await screen.findByRole("button", { name: /Mein Hausberg.*Kategorie 3/ })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Mein Hausberg" })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Segmente" }));
  const bar = screen.getByRole("button", { name: "Mein Hausberg" });
  fireEvent.click(bar);
  expect(bar).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByTestId("profile-segment")).toBeInTheDocument();
  expect(screen.getByText(/4,0 km, Ø 8,0 %, von 1,0 km bis 5,0 km/)).toBeInTheDocument();
  fireEvent.click(bar);
  expect(screen.queryByTestId("profile-segment")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "3D" }));
  expect(screen.queryByRole("checkbox", { name: "Segmente" })).toBeNull();
});
