import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import type { Activity, MergeCandidate } from "../../api/client";
import { MergeDialog } from "./MergeDialog";
import { activity, json } from "./testData";

const calls: { method: string; url: string; body?: unknown }[] = [];
let candidates: { previous: MergeCandidate | null; next: MergeCandidate | null } = { previous: null, next: null };

function candidate(over: Partial<MergeCandidate> = {}): MergeCandidate {
  return {
    id: "a0",
    title: "Vormittag",
    start_time: "2026-07-01T06:00:00Z",
    total_time_ms: 3_600_000,
    distance_m: 30_000,
    gap_ms: 300_000,
    blocked_reason: null,
    ...over,
  };
}

beforeEach(() => {
  calls.length = 0;
  candidates = { previous: null, next: null };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/merge-candidates")) return json(200, { data: { ...candidates, max_gap_ms: 21_600_000 } });
      if (url.endsWith("/merge") && method === "POST") return json(200, { data: activity({ id: "a0", merge: { part_count: 2, created_at: "", updated_at: "" } }) });
      if (url.endsWith("/merge") && method === "DELETE") return json(200, { data: activity() });
      return json(404, { error: { code: "not_found", message: "?" } });
    }),
  );
});

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}

function setup(a: Activity = activity()) {
  const onClose = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/aktivitaeten/${a.id}`]}>
        <Routes>
          <Route
            path="*"
            element={
              <>
                <MergeDialog activity={a} onClose={onClose} />
                <Where />
              </>
            }
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return onClose;
}

describe("Aktivitäten zusammenfügen", () => {
  it("fügt mit dem Vorgänger zusammen und wechselt zur früheren Aktivität", async () => {
    candidates.previous = candidate();
    const onClose = setup();
    const dialog = screen.getByRole("dialog", { name: "Aktivitäten zusammenfügen" });
    const row = await within(dialog).findByTestId("merge-candidate");
    expect(row).toHaveTextContent("Davor");
    expect(row).toHaveTextContent("Vormittag");
    expect(row).toHaveTextContent("Pause 5:00");
    fireEvent.click(within(row).getByRole("button", { name: "Zusammenfügen" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "POST")).toMatchObject({ url: "/api/v1/activities/a1/merge", body: { with: "a0" } });
    expect(screen.getByTestId("where")).toHaveTextContent("/aktivitaeten/a0");
  });

  it("zeigt gesperrte Kandidaten mit Grund und ohne Knopf", async () => {
    candidates.next = candidate({ id: "a2", title: "Nachmittag", blocked_reason: "track_edited" });
    setup();
    const row = await screen.findByTestId("merge-candidate");
    expect(row).toHaveTextContent("Danach");
    expect(row).toHaveTextContent("Erst den Track wiederherstellen");
    expect(within(row).getByRole("button", { name: "Zusammenfügen" })).toBeDisabled();
  });

  it("ohne Kandidaten erklärt es die Regel", async () => {
    setup();
    expect(await screen.findByText(/Keine passende Aktivität direkt davor oder danach/)).toHaveTextContent("höchstens 6 Stunden");
  });

  it("trennt eine zusammengefügte Aktivität wieder", async () => {
    const onClose = setup(activity({ merge: { part_count: 3, created_at: "2026-07-01T10:00:00Z", updated_at: "2026-07-01T10:00:00Z" } }));
    expect(screen.getByTestId("merge-state")).toHaveTextContent("Aus 3 Teilen zusammengefügt.");
    fireEvent.click(screen.getByRole("button", { name: "Wieder trennen" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "DELETE")?.url).toBe("/api/v1/activities/a1/merge");
  });
});
