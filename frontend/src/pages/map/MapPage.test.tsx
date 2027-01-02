import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { config, json } from "../activities/testData";
import { MapPage } from "./MapPage";
import { project, type Box, type Shape } from "./mapModel";

// Leaflet und Canvas brauchen Layout, das jsdom nicht hat; das Zeichnen ist im Browser geprüft.
let map: { shapes: Shape[]; view: string; highlight: Shape | null; fitKey: number; selected: Set<string>; zoomTo: Shape[] | null; onView: (b: Box) => void; onPick: (ids: string[]) => void };
vi.mock("./OverviewMap", () => ({
  OverviewMap: (p: typeof map) => {
    map = p;
    return <div data-testid="map" />;
  },
}));

const activity = (id: string, title: string, line: string) => ({
  id,
  title,
  sport_class: "cycling",
  sub_sport: null,
  start_time: "2026-03-05T09:00:00.000Z",
  distance_m: 25_000,
  moving_time_ms: 3_600_000,
  lines: [line],
});
// 38,5 −120,2 → 40,7 −120,95 und 0 0 → 1 1
const west = activity("w", "Tour im Westen", "_p~iF~ps|U_ulLnnqC");
const zero = activity("z", "Tour bei Null", "??_ibE_ibE");
let calls: string[] = [];

function Address() {
  const l = useLocation();
  return <output data-testid="address">{l.pathname + l.search}</output>;
}

function open(url = "/karte") {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <Address />
        <Back />
        <Routes>
          <Route path="/karte" element={<MapPage />} />
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function Back() {
  const navigate = useNavigate();
  return <button onClick={() => navigate(-1)}>Browser zurück</button>;
}

const year = new Date().getFullYear();

beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = String(input).replace("/api/v1", "");
      calls.push(url);
      if (url.startsWith("/config")) return json(200, config);
      if (url.startsWith("/map/activities")) return json(200, { data: { activities: [west, zero], without_position: 2 } });
      if (url.startsWith("/map/segments"))
        return json(200, { data: { segments: [{ id: "s", name: "Hausberg", kind: "segment", sport_class: "cycling", length_m: 2500, lines: zero.lines }] } });
      if (url.startsWith("/seasons")) return json(200, { data: [], meta: { default_season_id: null, today: `${year}-06-01` } });
      return json(200, { data: { seasons: [], years: [] } });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const mapCalls = () => calls.filter((c) => c.startsWith("/map/"));

it("zeigt anfangs das laufende Jahr und nennt Aktivitäten ohne GPS", async () => {
  open();
  expect(await screen.findByText("2 von 2 im Kartenausschnitt")).toBeInTheDocument();
  expect(mapCalls()).toEqual([`/map/activities?from=${year}-01-01&to=${year}-12-31`]);
  expect(screen.getByText("2 Aktivitäten ohne GPS fehlen auf der Karte.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /Tour im Westen/ })).toHaveAttribute("href", "/aktivitaeten/w");
});

it("führt in der Liste nur, was im Ausschnitt liegt, und hebt die Linie hervor", async () => {
  open();
  await screen.findByText("Tour bei Null");
  const [x, y] = project(0, 0);
  act(() => map.onView({ x0: x - 2, y0: y - 2, x1: x + 2, y1: y + 2 }));
  expect(screen.getByText("1 von 2 im Kartenausschnitt")).toBeInTheDocument();
  expect(screen.queryByText("Tour im Westen")).not.toBeInTheDocument();
  fireEvent.mouseEnter(screen.getByRole("link", { name: /Tour bei Null/ }));
  expect(map.highlight?.id).toBe("z");
  // Der Ausschnitt verrät Orte und steht nicht in der Adresse
  expect(screen.getByTestId("address")).toHaveTextContent(/^\/karte$/);
  act(() => map.onView({ x0: 0, y0: 0, x1: 1, y1: 1 }));
  expect(screen.getByText("Hier liegt nichts. Verschiebe die Karte oder zoome heraus.")).toBeInTheDocument();
  const before = map.fitKey;
  fireEvent.click(screen.getByRole("button", { name: "Alles zeigen" }));
  expect(map.fitKey).toBe(before + 1);
});

it("wählt in der Liste aus und zeigt es auf der Karte", async () => {
  open("/karte?ansicht=heatmap");
  const row = await screen.findByRole("button", { name: /Tour bei Null/ });
  fireEvent.click(row);
  expect(row).toHaveAttribute("aria-pressed", "true");
  expect([...map.selected]).toEqual(["z"]);
  expect(screen.getByText("1 ausgewählt")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Tour im Westen/ }), { ctrlKey: true });
  expect([...map.selected]).toEqual(["z", "w"]);
  // Ein Doppelklick wählt nur diesen Eintrag und hebt ihn nicht mit dem zweiten Klick wieder auf
  fireEvent.click(row, { detail: 1 });
  fireEvent.click(row, { detail: 2 });
  fireEvent.doubleClick(row);
  expect([...map.selected]).toEqual(["z"]);
  expect(map.zoomTo?.map((s) => s.id)).toEqual(["z"]);
  fireEvent.click(row);
  expect(map.selected.size).toBe(0);
  expect(screen.queryByTestId("selection")).not.toBeInTheDocument();
});

it("markiert, was auf der Karte gewählt ist, und stellt es in der Liste nach oben", async () => {
  open("/karte?ansicht=heatmap");
  await screen.findByText("Tour bei Null");
  const titles = () => screen.getAllByRole("button", { name: /Tour/ }).map((b) => [/Westen/.test(b.textContent!) ? "w" : "z", b.getAttribute("aria-pressed")]);
  expect(titles()).toEqual([["w", "false"], ["z", "false"]]);
  act(() => map.onPick(["z"]));
  expect(titles()).toEqual([["z", "true"], ["w", "false"]]);
  fireEvent.click(screen.getByRole("button", { name: "Zoomen" }));
  expect(map.zoomTo?.map((s) => s.id)).toEqual(["z"]);
  fireEvent.click(screen.getByRole("button", { name: "Aufheben" }));
  expect(titles()).toEqual([["w", "false"], ["z", "false"]]);
});

it("schaltet auf Heatmap und filtert über die Adresse", async () => {
  open();
  await screen.findByTestId("map");
  fireEvent.click(screen.getByRole("button", { name: "Heatmap" }));
  expect(map.view).toBe("heatmap");
  fireEvent.click(screen.getByRole("button", { name: "Gesamt" }));
  await waitFor(() => expect(mapCalls()).toContain("/map/activities"));
  expect(screen.getByTestId("address")).toHaveTextContent("/karte?ansicht=heatmap&zeitraum=alle");
});

it("zeigt Segmente ohne Zeitraum und ohne Heatmap", async () => {
  open("/karte?ansicht=heatmap");
  await screen.findByTestId("map");
  fireEvent.click(within(screen.getByRole("group", { name: "Inhalt" })).getByRole("button", { name: "Segmente" }));
  expect(await screen.findByRole("link", { name: /Hausberg/ })).toHaveAttribute("href", "/segmente/s");
  expect(mapCalls()).toContain("/map/segments?kind=segment");
  expect(map.view).toBe("overview");
  expect(screen.queryByRole("button", { name: "Heatmap" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Gesamt" })).not.toBeInTheDocument();
});

it("lässt eine gelöschte Saison fallen", async () => {
  open("/karte?saison=weg");
  await screen.findByTestId("map");
  expect(screen.getByTestId("address")).toHaveTextContent(/^\/karte$/);
});

it("behält die Auswahl nach „Zurück“ aus einer Aktivität", async () => {
  open("/karte?ansicht=heatmap");
  fireEvent.click(await screen.findByRole("button", { name: /Tour bei Null/ }));
  fireEvent.click(screen.getByRole("link", { name: /Tour bei Null/ }));
  expect(screen.getByTestId("address")).toHaveTextContent("/aktivitaeten/z");
  fireEvent.click(screen.getByText("Browser zurück"));
  expect(await screen.findByText("1 ausgewählt")).toBeInTheDocument();
  expect([...map.selected]).toEqual(["z"]);
});

it("macht mit Zurück Ansicht und Filter einzeln rückgängig, gleiche Wahl zählt nicht", async () => {
  open();
  await screen.findByTestId("map");
  fireEvent.click(screen.getByRole("button", { name: "Heatmap" }));
  fireEvent.click(screen.getByRole("button", { name: "Gesamt" }));
  fireEvent.click(screen.getByRole("button", { name: "Gesamt" }));
  const address = screen.getByTestId("address");
  expect(address).toHaveTextContent("/karte?ansicht=heatmap&zeitraum=alle");
  fireEvent.click(screen.getByText("Browser zurück"));
  expect(address).toHaveTextContent(/^\/karte\?ansicht=heatmap$/);
  fireEvent.click(screen.getByText("Browser zurück"));
  expect(address).toHaveTextContent(/^\/karte$/);
});
