import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { Activity, ElevationPreview } from "../../api/client";
import { ElevationDialog } from "./ElevationDialog";
import { activity, json } from "./testData";

const calls: { method: string; url: string; body?: unknown }[] = [];
let preview: { status: number; body: unknown };

function previewOf(over: Partial<ElevationPreview> = {}) {
  return {
    status: 200,
    body: {
      data: {
        recorded_elevation: true,
        recorded_gain_m: 312,
        device_gain_m: 312,
        coverage: 1,
        model: "copernicus_glo30",
        smoothing_m: 300,
        options: [
          { method: "dem", elevation_gain_m: 287.4, offset_m: null },
          { method: "offset", elevation_gain_m: 312, offset_m: -12.5 },
        ],
        ...over,
      },
    },
  };
}

beforeEach(() => {
  calls.length = 0;
  preview = previewOf();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/elevation-correction/preview")) return json(preview.status, preview.body);
      if (url.endsWith("/elevation-correction") && method === "PUT") {
        return json(200, { data: activity({ elevation_origin: "dem", elevation_correction: { method: "dem", model: "copernicus_glo30", offset_m: null, created_at: "2026-12-06T10:00:00.000Z" } }) });
      }
      if (url.endsWith("/elevation-correction") && method === "DELETE") return json(200, { data: activity() });
      return json(404, { error: { code: "not_found", message: "?" } });
    }),
  );
});

function setup(a: Activity = activity(), onCancel?: () => void) {
  const onClose = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <ElevationDialog activity={a} onClose={onClose} onCancel={onCancel} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return onClose;
}

describe("Höhe korrigieren", () => {
  it("Abbrechen ruft onCancel statt onClose (zurück zum Bearbeiten-Dialog)", async () => {
    const onCancel = vi.fn();
    const onClose = setup(activity(), onCancel);
    const dialog = screen.getByRole("dialog", { name: "Höhe korrigieren" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Abbrechen" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("zeigt beide Methoden mit Aufstieg, warnt vor dem Überschreiben und übernimmt die gewählte", async () => {
    const onClose = setup();
    const dialog = screen.getByRole("dialog", { name: "Höhe korrigieren" });
    expect(within(dialog).getByRole("status")).toHaveTextContent("Höhenmodell wird gelesen");
    const replace = await within(dialog).findByRole("radio", { name: /Aufgezeichnete Höhe durch Copernicus ersetzen/ });
    expect(replace).toBeChecked();
    expect(within(dialog).getByText(/Aufstieg danach 287 m, bisher 312 m/)).toBeInTheDocument();
    expect(within(dialog).getByText(/verschiebt die Aufzeichnung um −12,5 m/)).toBeInTheDocument();
    expect(within(dialog).getByRole("note")).toHaveTextContent("wird überschrieben");
    expect(within(dialog).getByText(/Copernicus GLO-30: © DLR/)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "Original wiederherstellen" })).toBeNull();

    fireEvent.click(within(dialog).getByRole("radio", { name: /Verlauf behalten/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Übernehmen" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const put = calls.find((c) => c.method === "PUT");
    expect(put).toEqual({ method: "PUT", url: "/api/v1/activities/a1/elevation-correction", body: { method: "offset" } });
  });

  it("ohne aufgezeichnete Höhe nur Copernicus und keine Warnung", async () => {
    preview = previewOf({ recorded_elevation: false, recorded_gain_m: null, device_gain_m: null, options: [{ method: "dem", elevation_gain_m: 410, offset_m: null }] });
    setup(activity({ elevation_gain_m: null, elevation_origin: null }));
    expect(await screen.findByRole("radio", { name: /Höhe aus Copernicus übernehmen/ })).toBeChecked();
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.getAllByRole("radio")).toHaveLength(1);
  });

  it("nennt fehlende Kacheln, wenn das Laden abgeschaltet ist", async () => {
    preview = {
      status: 409,
      body: { error: { code: "elevation_tiles_missing", message: "x", details: { tiles: ["Copernicus_DSM_COG_10_N48_00_E008_00_DEM.tif"] } } },
    };
    setup();
    expect(await screen.findByText(/Fehlende Kacheln: Copernicus_DSM_COG_10_N48_00_E008_00_DEM.tif/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Zu den Einstellungen" })).toHaveAttribute("href", "/einstellungen/orte");
    expect(screen.getByRole("button", { name: "Übernehmen" })).toBeDisabled();
  });

  it("stellt das Original wieder her", async () => {
    const onClose = setup(
      activity({ elevation_correction: { method: "offset", model: "copernicus_glo30", offset_m: 8.4, created_at: "2026-12-06T10:00:00.000Z" } }),
    );
    expect(screen.getByText("Derzeit gilt die Barometerhöhe, verschoben um +8,4 m.")).toBeInTheDocument();
    // Vorauswahl ist die geltende Methode
    expect(await screen.findByRole("radio", { name: /Verlauf behalten/ })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Original wiederherstellen" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/v1/activities/a1/elevation-correction")).toBe(true);
  });
});
