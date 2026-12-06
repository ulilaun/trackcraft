import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { ActivityComparePage } from "./ActivityComparePage";
import { activity, config, json } from "./testData";

// Leaflet und Recharts brauchen Layout, das jsdom nicht hat; die Logik testet activityCompareModel.
vi.mock("./TwoTrackMap", async (orig) => ({ ...(await orig<typeof import("./TwoTrackMap")>()), TwoTrackMap: () => <div>Karte</div> }));
vi.mock("./DeltaChart", () => ({ DeltaChart: (p: { deltaMs: number[] }) => <div>Kurve mit {p.deltaMs.length} Stellen</div> }));

const A = activity({ id: "a", title: "Hausrunde" });
const B = activity({ id: "b", title: "Hausrunde schnell", total_time_ms: 3_300_000, avg_speed_kmh: 27.3, track_edit: { cuts: [], removed_point_count: 3, created_at: "x", updated_at: "x" } });
const C = activity({ id: "c", title: "Andere Runde", distance_m: 24_000 });
const route = {
  id: "r1",
  name: "Hausrunde",
  length_m: 24_800,
  a: { effort_id: "ea", start_time: "2026-11-01T09:00:10.000Z", duration_ms: 3_500_000 },
  b: { effort_id: "eb", start_time: "2026-11-02T09:00:10.000Z", duration_ms: 3_260_000 },
  delta: { distance_m: [0, 12_400, 24_800], delta_ms: [0, -100_000, -240_000] },
  splits: [
    { from_m: 0, to_m: 1000, a_ms: 140_000, b_ms: 131_000 },
    { from_m: 1000, to_m: 1800, a_ms: 110_000, b_ms: 112_000 },
  ],
};
let compare: unknown;

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

beforeEach(() => {
  compare = { routes: [{ id: "r1", name: "Hausrunde", length_m: 24_800 }], route };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = new URL(url, "http://x");
      if (u.pathname.endsWith("/config")) return json(200, config);
      if (u.pathname.endsWith("/track")) return json(200, { data: { sections: [] } });
      if (u.pathname.endsWith("/efforts")) return json(200, { data: [], meta: { total: 0, calculation: { status: "current", version_id: "v", published_at: null } } });
      if (u.pathname.includes("/compare/")) return json(200, { data: compare });
      if (u.pathname.endsWith("/compare-candidates"))
        return json(200, {
          data: [
            { reason: "same_route", route: { id: "r1", name: "Hausrunde" }, activity: B },
            { reason: "similar", route: null, activity: C },
          ],
        });
      const one = /\/activities\/(\w+)$/.exec(u.pathname);
      const x = [A, B, C].find((y) => y.id === one?.[1]);
      return x ? json(200, { data: x }) : json(404, { error: { code: "activity_not_found", message: "nope" } });
    }),
  );
});

function setup(path = "/aktivitaeten/a/vergleich/b") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/aktivitaeten/:id/vergleich/:other" element={<><ActivityComparePage /><Where /></>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("ActivityComparePage", () => {
  it("zeigt Kennzahlen, Strecke, Zwischenzeiten und Markierung", async () => {
    setup();
    const time = await screen.findByTestId("compare-row-time");
    // gemeinsame Strecke: kürzere Dauer ist besser und grün
    expect(within(time).getByText("5:00 kürzer")).toHaveClass("text-good");
    expect(within(screen.getByTestId("compare-row-hr")).getByText("gleich")).not.toHaveClass("text-good");
    expect(within(screen.getByTestId("compare-side-B")).getByTestId("edited-mark")).toBeInTheDocument();
    expect(await screen.findByTestId("compare-route-result")).toHaveTextContent("B 4:00 vorn");
    expect(screen.getByText("Kurve mit 3 Stellen")).toBeInTheDocument();
    expect(within(screen.getByTestId("compare-row-s0")).getByText("0:09 schneller")).toHaveClass("text-good");
    expect(within(screen.getByTestId("compare-row-s1")).getByText("0:02 langsamer")).toHaveClass("text-danger");
  });

  it("ohne gemeinsame Strecke nur Hinweis, Dauer neutral", async () => {
    compare = { routes: [], route: null };
    setup();
    expect(await screen.findByTestId("compare-no-route")).toBeInTheDocument();
    expect(within(screen.getByTestId("compare-row-time")).getByText("5:00 kürzer")).not.toHaveClass("text-good");
  });

  it("tauscht A und B und wählt eine andere Aktivität", async () => {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: /Tauschen/ }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/aktivitaeten/b/vergleich/a"));
    fireEvent.click(screen.getByRole("button", { name: /Andere wählen/ }));
    expect(await screen.findByText("Gleiche Strecke")).toBeInTheDocument();
    expect(screen.getByText("Ähnlich lang")).toBeInTheDocument();
    fireEvent.click(screen.getByText("Andere Runde"));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/aktivitaeten/b/vergleich/c"));
  });
});
