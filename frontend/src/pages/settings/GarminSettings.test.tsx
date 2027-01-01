import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { GarminStatus } from "../../api/client";
import { json } from "../activities/testData";
import { GarminSettings } from "./GarminSettings";
import { garminBase as base } from "./garminTestData";
import { finishedRun, garminState, intervalOptions, pollInterval, unsettledCount } from "./garminModel";

const AUTO = /^Automatisch abrufen alle/;

describe("Garmin-Modell", () => {
  it("Zustand, Intervalle, Zähler", () => {
    expect(garminState(base({ configured: false }))).toBe("unconfigured");
    expect(garminState(base())).toBe("never");
    expect(garminState(base({ running: true, last_error: { code: "x", message: "y" } }))).toBe("running");
    expect(garminState(base({ last_error: { code: "x", message: "y" }, last_success_at: "2026-11-14T18:00:00Z" }))).toBe("error");
    expect(garminState(base({ last_success_at: "2026-11-14T18:00:00Z" }))).toBe("ok");
    expect(intervalOptions(30)).toEqual([15, 30, 60, 120, 360, 1440]);
    expect(intervalOptions(45)).toEqual([15, 30, 45, 60, 120, 360, 1440]);
    expect(unsettledCount(base({ counts: { imported: 9, linked: 2, locked: 1, rejected: 2, failed: 3 } }))).toBe(6);
  });

  it("fragt während eines Laufs und kurz nach dem Anstoßen schnell nach", () => {
    expect(pollInterval(base({ running: true }), null, 0)).toBe(2_000);
    expect(pollInterval(base(), 1_000, 5_000)).toBe(1_000);
    expect(pollInterval(base(), 1_000, 20_000)).toBe(30_000);
    expect(pollInterval(undefined, null, 0)).toBe(30_000);
    expect(finishedRun(base({ running: true }), base())).toBe(true);
    expect(finishedRun(base(), base())).toBe(false);
  });
});

let status: GarminStatus;
let writes: { method: string; url: string; body: unknown }[];

beforeEach(() => {
  status = base({ configured: false, key_set_at: null });
  writes = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method !== "GET") writes.push({ method, url, body });
      if (url.endsWith("/garmin") && method === "PATCH") {
        if (body.api_key === "falscher-schluessel") {
          return json(400, { error: { code: "garmin_key_invalid", message: "rejected" } });
        }
        status = { ...status, ...body, configured: body.api_key === undefined ? status.configured : body.api_key !== null };
        if (body.api_key) status = { ...status, key_set_at: "2026-11-14T19:00:00.000Z", key_unreadable: false };
        return json(200, { data: status });
      }
      if (url.endsWith("/garmin")) return json(200, { data: status });
      if (url.endsWith("/config")) return json(200, { data: { timezone: "Europe/Berlin", sub_sport_catalog: {} } });
      return json(404, { error: { code: "not_found", message: "nope" } });
    }),
  );
});

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <GarminSettings />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Einstellungen → Quellen: Garmin Connect", () => {
  it("meldet einen unlesbaren Schlüssel und lässt ihn neu eintragen", async () => {
    status = base({ configured: false, key_unreadable: true });
    setup();
    expect(await screen.findByText(/Der gespeicherte Schlüssel lässt sich nicht mehr lesen/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Persönlicher API-Schlüssel"), { target: { value: "richtiger-schluessel" } });
    fireEvent.click(screen.getByRole("button", { name: "Prüfen und speichern" }));
    expect(await screen.findByText("Verbunden · Schlüssel seit 14.11.2026")).toBeInTheDocument();
    expect(screen.queryByText(/Der gespeicherte Schlüssel lässt sich nicht mehr lesen/)).not.toBeInTheDocument();
  });

  it("prüft den Schlüssel, zeigt Ablehnung und startet nichts von selbst", async () => {
    setup();
    expect(await screen.findByText("Nicht verbunden")).toBeInTheDocument();
    const field = screen.getByLabelText("Persönlicher API-Schlüssel");
    fireEvent.change(field, { target: { value: "falscher-schluessel" } });
    fireEvent.click(screen.getByRole("button", { name: "Prüfen und speichern" }));
    expect(await screen.findByText("Garmin lehnt den Schlüssel ab (abgelaufen oder falsch).")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Persönlicher API-Schlüssel"), { target: { value: "richtiger-schluessel" } });
    fireEvent.click(screen.getByRole("button", { name: "Prüfen und speichern" }));
    expect(await screen.findByText("Verbunden · Schlüssel seit 14.11.2026")).toBeInTheDocument();
    expect(writes.map((w) => w.url)).toEqual(["/api/v1/garmin", "/api/v1/garmin"]);
    expect(screen.getByRole("checkbox", { name: AUTO })).not.toBeChecked();
    expect(screen.queryByLabelText("Persönlicher API-Schlüssel")).not.toBeInTheDocument();
  });

  it("schaltet Automatik, Intervall und Anfangsdatum", async () => {
    status = base();
    setup();
    fireEvent.click(await screen.findByRole("checkbox", { name: AUTO }));
    await waitFor(() => expect(writes).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("Abrufintervall"), { target: { value: "60" } });
    await waitFor(() => expect(writes).toHaveLength(2));
    fireEvent.change(screen.getByLabelText(/Ab Datum/), { target: { value: "2020-01-01" } });
    // gespeichert erst beim Verlassen (#154)
    fireEvent.blur(screen.getByLabelText(/Ab Datum/));
    await waitFor(() => expect(writes).toHaveLength(3));
    expect(writes.map((w) => w.body)).toEqual([{ enabled: true }, { interval_minutes: 60 }, { start_date: "2020-01-01" }]);
    // Abrufen und Verlauf stehen auf der Seite Daten (#166)
    expect(screen.queryByRole("button", { name: "Jetzt abrufen" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /unter „Daten“/ })).toHaveAttribute("href", "/daten/abruf");
  });

  it("entfernt den Schlüssel erst nach Rückfrage", async () => {
    status = base({ enabled: true });
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Entfernen" }));
    expect(writes).toHaveLength(0);
    expect(screen.getByText("Schlüssel entfernen und automatischen Abruf ausschalten?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Entfernen" }));
    await waitFor(() => expect(writes).toEqual([{ method: "PATCH", url: "/api/v1/garmin", body: { api_key: null, enabled: false } }]));
    expect(await screen.findByText("Nicht verbunden")).toBeInTheDocument();
  });

  it("Gesundheitswerte (#9): Schalter, nur mit Bereich Gesundheit", async () => {
    status = base({ health: { enabled: true, backfill_done: true, last_success_at: "2026-12-12T05:12:00Z", last_error: null, measurements: 1242 } });
    setup();
    const box = await screen.findByRole("checkbox", { name: "Gewicht und Körperzusammensetzung abrufen" });
    expect(box).toBeChecked();
    fireEvent.click(box);
    await waitFor(() => expect(writes.map((w) => w.body)).toEqual([{ health_enabled: false }]));
  });
});
