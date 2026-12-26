import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { Effort } from "../../api/client";
import { ActivityComparePage } from "./ActivityComparePage";
import { activity, config, json } from "./testData";

// Leaflet und Recharts brauchen Layout, das jsdom nicht hat; die Logik testet activityCompareModel.
let mapProps: { highlight?: unknown } = {};
vi.mock("./TwoTrackMap", async (orig) => ({
  ...(await orig<typeof import("./TwoTrackMap")>()),
  TwoTrackMap: (p: { highlight?: unknown }) => {
    mapProps = p;
    return <div>Karte</div>;
  },
}));
vi.mock("./CompareChart", () => ({ CompareChart: () => <div>Diagramm</div> }));

const A = activity({ id: "a", title: "Hausrunde" });
const B = activity({ id: "b", title: "Hausrunde schnell", total_time_ms: 3_300_000, moving_time_ms: 3_300_000, avg_speed_kmh: 27.3, track_edit: { cuts: [], removed_point_count: 3, created_at: "x", updated_at: "x" } });
const C = activity({ id: "c", title: "Hausrunde mit Schleife", distance_m: 29_000, location: "Rottenburg" });
let candidates: unknown[];

const effort = (activity_id: string, duration_ms: number, start: string): Effort =>
  ({
    id: `e-${activity_id}`,
    segment_id: "s1",
    segment_name: "Anstieg",
    activity_id,
    status: "valid",
    start_time: start,
    end_time: start.replace("09:00:10", "09:10:10"),
    duration_ms,
    activity_edited: false,
  }) as Effort;

const track = {
  data: {
    sections: [
      {
        t_ms: [Date.parse("2026-11-01T09:00:00Z"), Date.parse("2026-11-01T09:03:00Z"), Date.parse("2026-11-01T09:10:00Z")],
        dist_m: [0, 1000, 3000],
        lat: [47, 47.01, 47.03],
        lon: [9, 9, 9],
        ele_m: [null, null, null],
        hr: [null, null, null],
      },
    ],
  },
};

function Where() {
  return <div data-testid="where">{useLocation().pathname}</div>;
}

beforeEach(() => {
  mapProps = {};
  candidates = [
    { overlap: { a: 1, b: 0.98 }, activity: B },
    { overlap: { a: 1, b: 0.83 }, activity: C },
  ];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const u = new URL(url, "http://x");
      if (u.pathname.endsWith("/config")) return json(200, config);
      if (u.pathname.endsWith("/track")) return json(200, track);
      if (u.pathname.endsWith("/a/efforts"))
        return json(200, { data: [effort("a", 300_000, "2026-11-01T09:00:10.000Z")], meta: { total: 1, calculation: { status: "current", version_id: "v", published_at: null } } });
      if (u.pathname.endsWith("/efforts"))
        return json(200, { data: [effort("b", 290_000, "2026-11-01T09:00:10.000Z")], meta: { total: 1, calculation: { status: "current", version_id: "v", published_at: null } } });
      if (u.pathname.endsWith("/compare-candidates")) return json(200, { data: candidates });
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
  it("zeigt Kacheln mit Unterschied, A | B und Markierung", async () => {
    setup();
    const time = await screen.findByTestId("compare-tile-time");
    expect(within(time).getByTestId("compare-tile-diff")).toHaveTextContent("−5:00");
    expect(within(time).getByTestId("compare-tile-diff")).toHaveClass("text-good");
    expect(time).toHaveTextContent("1:00:00|55:00");
    expect(within(screen.getByTestId("compare-tile-hr")).getByTestId("compare-tile-diff")).not.toHaveClass("text-good");
    expect(within(screen.getByTestId("compare-side-B")).getByTestId("edited-mark")).toBeInTheDocument();
    expect(screen.queryByText("Gemeinsame Strecke")).not.toBeInTheDocument();
    expect(await screen.findByText("Diagramm")).toBeInTheDocument();
  });

  it("hebt ein gewähltes Segment in beiden Linien hervor", async () => {
    setup();
    const row = await screen.findByTestId("compare-row-s1");
    expect(within(row).getByText("0:10 schneller")).toHaveClass("text-good");
    await screen.findByText("Karte");
    expect(mapProps.highlight).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Anstieg" }));
    await waitFor(() => expect(mapProps.highlight).toEqual({ a: [1, 2], b: [1, 2] }));
    fireEvent.click(within(row).getByRole("button", { name: "Anstieg" }));
    await waitFor(() => expect(mapProps.highlight).toBeNull());
  });

  it("tauscht A und B und wählt eine ähnliche Aktivität", async () => {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: /Tauschen/ }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/aktivitaeten/b/vergleich/a"));
    fireEvent.click(screen.getByRole("button", { name: /Andere wählen/ }));
    expect(await screen.findAllByTestId("compare-candidate")).toHaveLength(2);
    expect(screen.getByText("83 % deckungsgleich")).toBeInTheDocument();
    // Suche filtert nur die ähnlichen
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "rottenburg" } });
    expect(screen.getAllByTestId("compare-candidate")).toHaveLength(1);
    fireEvent.click(screen.getByText("Hausrunde mit Schleife"));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/aktivitaeten/b/vergleich/c"));
  });

  it("ohne ähnliche Aktivität steht ein Hinweis statt der Liste", async () => {
    candidates = [];
    setup();
    fireEvent.click(await screen.findByRole("button", { name: /Andere wählen/ }));
    expect(await screen.findByTestId("compare-none")).toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });
});
