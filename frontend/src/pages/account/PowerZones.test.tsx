import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { PowerZoneSet } from "../../api/client";
import { FlashProvider } from "../../components/Flash";
import { json } from "../activities/testData";
import { PowerZones } from "./PowerZones";
import { newPowerForm, powerProblem, previewWatts } from "./powerZoneModel";

const general: PowerZoneSet = {
  id: "p1",
  sport_class: null,
  valid_from: "2026-01-01",
  ftp_w: 200,
  bounds: [55, 75, 90, 105, 120, 150],
  zones_w: [
    [0, 109],
    [110, 149],
    [150, 179],
    [180, 209],
    [210, 239],
    [240, 299],
    [300, null],
  ],
};

let sets: PowerZoneSet[];
let writes: { method: string; url: string; body: unknown }[];

beforeEach(() => {
  sets = [];
  writes = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        writes.push({ method, url, body });
        if (method === "DELETE") return new Response(null, { status: 204 });
        return json(method === "POST" ? 201 : 200, { data: { ...general, ...body, id: "new" } });
      }
      if (url.endsWith("/power-zones")) return json(200, { data: sets });
      return json(404, { error: { code: "not_found", message: "nope" } });
    }),
  );
});

function setup() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <FlashProvider>
          <PowerZones today="2026-12-16" />
        </FlashProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("Leistungszonen auf der Kontoseite (#141)", () => {
  it("ohne Stand: FTP eintragen legt den allgemeinen Satz mit Coggan-Grenzen an", async () => {
    setup();
    const ftp = await screen.findByLabelText("FTP (W)");
    expect(screen.getByText(/Noch kein Stand eingetragen/)).toBeInTheDocument();
    fireEvent.change(ftp, { target: { value: "250" } });
    expect(screen.getByTestId("power-zone-w-4")).toHaveTextContent("225–262");
    expect(screen.getByTestId("power-zone-w-7")).toHaveTextContent("≥ 375");
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({
      method: "POST",
      url: "/api/v1/power-zones",
      body: { valid_from: "2026-12-16", ftp_w: 250, bounds: [55, 75, 90, 105, 120, 150], sport_class: null },
    });
  });

  it("vorhandener Stand: FTP ändern schickt PATCH, Fehler sperren das Speichern", async () => {
    sets = [general];
    setup();
    const ftp = await screen.findByLabelText("FTP (W)");
    expect(ftp).toHaveValue("200");
    expect(screen.getByTestId("power-zone-w-2")).toHaveTextContent("110–149");
    fireEvent.change(ftp, { target: { value: "20" } });
    expect(screen.getByRole("alert")).toHaveTextContent("FTP muss zwischen 50 und 1000 W liegen.");
    expect(screen.getByRole("button", { name: "Diesen Stand ändern" })).toBeDisabled();
    fireEvent.change(ftp, { target: { value: "230" } });
    fireEvent.click(screen.getByRole("button", { name: "Diesen Stand ändern" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ method: "PATCH", url: "/api/v1/power-zones/p1", body: { ftp_w: 230 } });
  });
});

describe("Formular der Leistungszonen", () => {
  it("prüft wie der Server und rechnet Watt wie der Server", () => {
    const f = newPowerForm(undefined, "2026-12-16");
    expect(powerProblem(f)).toBe("ftp");
    expect(previewWatts({ ...f, ftp_w: "200" })).toEqual([0, 110, 150, 180, 210, 240, 300]);
    expect(powerProblem({ ...f, ftp_w: "200", bounds: ["55", "75", "75", "105", "120", "150"] })).toBe("bounds");
    expect(powerProblem({ ...f, ftp_w: "200", valid_from: "" })).toBe("date");
  });
});
