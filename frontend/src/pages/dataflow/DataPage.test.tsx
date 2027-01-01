import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Routes, useLocation } from "react-router-dom";
import type { GarminActivity, GarminStatus } from "../../api/client";
import { dataRoutes } from "../../app/App";
import { Header } from "../../components/Header";
import { json } from "../activities/testData";
import { garminBase as base } from "../settings/garminTestData";

let status: GarminStatus;
let unsettled: GarminActivity[];
let writes: { method: string; url: string; body: unknown }[];
let uploads: number;

beforeEach(() => {
  status = base();
  unsettled = [];
  writes = [];
  uploads = 0;
  // Upload läuft über XMLHttpRequest; hier zählt nur, dass er mit den übergebenen Dateien beginnt
  vi.stubGlobal(
    "XMLHttpRequest",
    class {
      upload = {};
      open() {}
      setRequestHeader() {}
      send() {
        uploads++;
      }
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET") writes.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/garmin/sync")) {
        status = { ...status, running: true, progress: { ...status.progress, phase: "list" } };
        return json(202, { data: status });
      }
      if (url.endsWith("/garmin/activities/retry")) return json(200, { data: { reset: unsettled.length } });
      if (url.includes("/garmin/activities")) return json(200, { data: unsettled, meta: { total: unsettled.length, limit: 200, offset: 0 } });
      if (url.endsWith("/garmin")) return json(200, { data: status });
      if (url.endsWith("/config")) {
        return json(200, { data: { timezone: "Europe/Berlin", sub_sport_catalog: {}, import_limits: { max_file_size_mb: 50, max_points_per_session: 100000 } } });
      }
      return json(404, { error: { code: "not_found", message: "nope" } });
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

function setup(path = "/daten", state: unknown = null) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[{ pathname: path, state }]}>
        <Header />
        <Routes>{dataRoutes}</Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Seite Daten (#166)", () => {
  it("zeigt Abruf und Import, Sicherung und Export im zweiten Abschnitt", async () => {
    setup();
    expect(await screen.findByRole("button", { name: "Jetzt abrufen" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Import" })).toBeInTheDocument();
    expect(screen.queryByText("Export")).not.toBeInTheDocument();
    const tabs = within(screen.getByRole("navigation", { name: "Abschnitte der Seite Daten" }));
    expect(tabs.getByRole("link", { name: /^Abruf & Import/ })).toHaveAttribute("aria-current", "page");

    fireEvent.click(tabs.getByRole("link", { name: /^Sicherung & Export/ }));
    expect(screen.getByTestId("where")).toHaveTextContent("/daten/sicherung");
    expect(tabs.getByRole("link", { name: /^Sicherung & Export/ })).toHaveAttribute("aria-current", "page");
    expect(tabs.getByRole("link", { name: /^Abruf & Import/ })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "Alles exportieren (ZIP)" })).toHaveAttribute("href", "/api/v1/export");
    expect(screen.queryByRole("heading", { level: 3, name: "Import" })).not.toBeInTheDocument();
  });

  it("führt aus einem Abschnitt zurück zur Liste", () => {
    setup("/daten/sicherung");
    expect(screen.getByRole("heading", { level: 2, name: "Sicherung & Export" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("link", { name: "Alle Daten-Abschnitte" }));
    expect(screen.getByTestId("where").textContent).toBe("/daten");
  });

  it("führt den Import nicht mehr im Hauptmenü", () => {
    setup();
    const header = within(screen.getByRole("banner"));
    expect(header.getByRole("link", { name: "Daten" })).toHaveAttribute("href", "/daten");
    expect(header.queryByRole("link", { name: "Import" })).not.toBeInTheDocument();
  });

  it.each([
    ["/import", "/daten/abruf"],
    ["/sicherung", "/daten/sicherung"],
    ["/einstellungen/export", "/daten/sicherung"],
    ["/daten/gibt-es-nicht", "/daten"],
  ])("leitet %s nach %s weiter", (from, to) => {
    setup(from);
    expect(screen.getByTestId("where").textContent).toBe(to);
  });

  it("reicht an /import übergebene Dateien an den Import weiter", async () => {
    setup("/import", { files: [new File(["x"], "runde.gpx")] });
    expect(await screen.findByText("runde.gpx")).toBeInTheDocument();
    await waitFor(() => expect(uploads).toBe(1));
  });

  it("verweist ohne eingerichtete Quelle auf die Einstellungen", async () => {
    status = base({ configured: false, key_set_at: null });
    setup();
    expect(await screen.findByText("Nicht verbunden")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Jetzt abrufen" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Garmin Connect einrichten" })).toHaveAttribute("href", "/einstellungen/quellen");
  });

  it("stößt einen Abruf an", async () => {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Jetzt abrufen" }));
    expect(await screen.findByText(/Gesamtimport läuft/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Abruf läuft …" })).toBeDisabled();
    // Während die Liste gelesen wird, ist die Gesamtzahl unbekannt: Balken ohne Anteil.
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
  });

  it("zeigt den Fortschritt als Anteil der Gesamtzahl", async () => {
    status = base({
      running: true,
      progress: { phase: "download", total: 2428, processed: 1214, imported: 1100, linked: 114, locked: 0, rejected: 0, failed: 0, health_new: 0, health_updated: 0 },
    });
    setup();
    expect(await screen.findByText(/1\.214 von 2\.428 bearbeitet, 1\.100 neu, 114 verknüpft/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
  });

  it("listet nicht übernommene Aktivitäten und setzt sie zurück", async () => {
    status = base({ counts: { imported: 10, linked: 1, locked: 1, rejected: 0, failed: 0 }, backfill_done: true });
    unsettled = [
      {
        garmin_id: "123",
        start_time: "2024-01-07T09:00:00.000Z",
        type_key: "running",
        status: "locked",
        activity_id: null,
        activity_title: null,
        reason_code: "locked_vehicle",
        reason: "Fahrzeug erkannt",
        attempts: 1,
        updated_at: "2026-11-14T18:00:00.000Z",
      },
    ];
    setup();
    const summary = await screen.findByText("Nicht übernommen (1)");
    fireEvent.click(summary);
    expect(await screen.findByText("Fahrzeug erkannt")).toBeInTheDocument();
    expect(screen.getByText("gesperrt")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await waitFor(() => expect(writes).toEqual([{ method: "POST", url: "/api/v1/garmin/activities/retry", body: undefined }]));
  });

  it("zeigt den Stand der Gesundheitswerte (#9)", async () => {
    status = base({ health: { enabled: true, backfill_done: true, last_success_at: "2026-12-12T05:12:00Z", last_error: null, measurements: 1242 } });
    setup();
    expect(await screen.findByText(/1\.242 Messungen von Garmin/)).toBeInTheDocument();
  });
});
