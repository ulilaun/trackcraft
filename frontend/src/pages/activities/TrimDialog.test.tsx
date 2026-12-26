import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { Activity } from "../../api/client";
import { TrimDialog } from "./TrimDialog";
import { activity, json } from "./testData";

vi.mock("./SelectionMap", () => ({
  SelectionMap: ({ onFit }: { onFit?: (what: "sel" | "all") => void }) => (
    <div>
      Karte
      <button type="button" onClick={() => onFit?.("sel")}>
        Auf Auswahl zoomen
      </button>
      <button type="button" onClick={() => onFit?.("all")}>
        Ganze Aufzeichnung
      </button>
    </div>
  ),
}));

const calls: { method: string; url: string; body?: unknown }[] = [];
const N = 10;
const T0 = Date.parse("2026-07-01T08:00:00Z");

const section = {
  section_index: 0,
  point_count: N,
  returned_point_count: N,
  simplified: false,
  index: [...Array(N).keys()],
  t_ms: [...Array(N).keys()].map((i) => T0 + i * 10_000),
  lat: [...Array(N).keys()].map((i) => 47 + i * 0.001),
  lon: Array(N).fill(11),
  ele_m: [...Array(N).keys()].map((i) => 500 + i),
  hr: Array(N).fill(null),
  dist_m: [...Array(N).keys()].map((i) => i * 111),
};

beforeEach(() => {
  localStorage.clear();
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.includes("/track?original=true")) return json(200, { data: { sections: [section] } });
      if (url.endsWith("/track-edit") && method === "PUT") return json(200, { data: activity() });
      if (url.endsWith("/track-edit") && method === "DELETE") return json(200, { data: activity() });
      return json(404, { error: { code: "not_found", message: "?" } });
    }),
  );
});

function setup(a: Activity = activity({ has_position: true })) {
  const onClose = vi.fn();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <TrimDialog activity={a} tileUrl="" attribution="" onClose={onClose} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return onClose;
}

describe("Track zuschneiden", () => {
  it("schneidet den Anfang ab und speichert die Liste", async () => {
    const onClose = setup();
    const dialog = screen.getByRole("dialog", { name: "Track zuschneiden" });
    const start = await within(dialog).findByRole("slider", { name: "Start" });
    expect(within(dialog).getByText("Noch keine Schnitte.")).toBeInTheDocument();
    const add = within(dialog).getByRole("button", { name: "Zuschneiden" });
    // Ganze Aufzeichnung gewählt: nichts abzuschneiden
    expect(add).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Speichern" })).toBeDisabled();
    fireEvent.keyDown(start, { key: "ArrowRight" });
    fireEvent.keyDown(start, { key: "ArrowRight" });
    expect(within(dialog).getByTestId("trim-selection")).toHaveTextContent("fällt weg: 222 m");
    fireEvent.click(add);
    const list = within(dialog).getByTestId("trim-cuts");
    expect(list).toHaveTextContent("Anfang abgeschnitten");
    expect(list).toHaveTextContent("0:00 – 0:10 · 222 m");
    fireEvent.click(within(dialog).getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ cuts: [{ section_index: 0, start_index: 0, end_index: 1 }] });
  });

  it("schneidet einen Abschnitt aus und verhindert, dass nichts übrig bleibt", async () => {
    setup();
    const dialog = screen.getByRole("dialog", { name: "Track zuschneiden" });
    fireEvent.click(await within(dialog).findByRole("radio", { name: /Abschnitt ausschneiden/ }));
    const add = within(dialog).getByRole("button", { name: "Ausschneiden" });
    // Anfangs ein Stück in der Mitte
    fireEvent.click(add);
    expect(within(dialog).getByTestId("trim-cuts")).toHaveTextContent("Lücke");
    // Alles wählen: es bliebe nichts
    const start = within(dialog).getByRole("slider", { name: "Start" });
    const end = within(dialog).getByRole("slider", { name: "Ziel" });
    fireEvent.keyDown(start, { key: "PageDown" });
    fireEvent.keyDown(end, { key: "PageUp" });
    expect(within(dialog).getByText("Es bliebe kein Punkt übrig.")).toBeInTheDocument();
    expect(add).toBeDisabled();
  });

  it("entfernt einen Schnitt und stellt das Original wieder her", async () => {
    const edited = activity({
      has_position: true,
      track_edit: { cuts: [{ section_index: 0, start_index: 3, end_index: 4 }], removed_point_count: 2, created_at: "2026-12-06T10:00:00.000Z", updated_at: "2026-12-06T10:00:00.000Z" },
    });
    const onClose = setup(edited);
    const dialog = screen.getByRole("dialog", { name: "Track zuschneiden" });
    const list = await within(dialog).findByTestId("trim-cuts");
    expect(list).toHaveTextContent("Lücke");
    expect(await within(dialog).findAllByTestId("removed-range")).toHaveLength(1);
    fireEvent.click(within(list).getByRole("button", { name: "Schnitt entfernen" }));
    expect(within(dialog).getByText("Noch keine Schnitte.")).toBeInTheDocument();
    // Leere Liste speichern = Original wiederherstellen
    fireEvent.click(within(dialog).getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual([expect.stringMatching(/\/track-edit$/)]);
  });

  it("bietet „Original wiederherstellen“ nur für bearbeitete Aktivitäten", async () => {
    setup();
    await screen.findByRole("slider", { name: "Start" });
    expect(screen.queryByRole("button", { name: "Original wiederherstellen" })).not.toBeInTheDocument();
  });

  it("zeigt die Zeit als X-Achse, schaltet auf km um und zoomt das Profil auf die Auswahl (#119)", async () => {
    setup();
    const dialog = screen.getByRole("dialog", { name: "Track zuschneiden" });
    await within(dialog).findByRole("slider", { name: "Start" });
    const time = within(dialog).getByRole("button", { name: "Zeit" });
    const km = within(dialog).getByRole("button", { name: "km" });
    expect(time).toHaveAttribute("aria-pressed", "true");
    // Ganze Aufzeichnung 90 s: Achse in Minuten und Sekunden
    expect(within(dialog).getByText("1:30")).toBeInTheDocument();
    expect(within(dialog).getByTestId("trim-selection")).toHaveTextContent("Bleibt: 999 m (1:30)");
    fireEvent.click(km);
    expect(km).toHaveAttribute("aria-pressed", "true");
    expect(within(dialog).queryByText("1:30")).not.toBeInTheDocument();
    expect(within(dialog).getByText("1,00 km")).toBeInTheDocument();
    // Zoom: Auswahl verkleinern, dann auf Auswahl zoomen
    fireEvent.click(time);
    fireEvent.keyDown(within(dialog).getByRole("slider", { name: "Start" }), { key: "ArrowRight" });
    for (let i = 0; i < 5; i++) fireEvent.keyDown(within(dialog).getByRole("slider", { name: "Ziel" }), { key: "ArrowLeft" });
    // Auswahl 0:10 – 0:40, je ein Viertel Rand
    fireEvent.click(within(dialog).getByRole("button", { name: "Auf Auswahl zoomen" }));
    expect(within(dialog).getByTestId("bar-window")).toHaveTextContent("0:03 – 0:48");
    fireEvent.click(within(dialog).getByRole("button", { name: "Ganze Aufzeichnung" }));
    expect(within(dialog).queryByTestId("bar-window")).not.toBeInTheDocument();
  });

  it("bleibt in der Abschnitt-Art bei der gewählten X-Achse", async () => {
    setup();
    const dialog = screen.getByRole("dialog", { name: "Track zuschneiden" });
    await within(dialog).findByRole("slider", { name: "Start" });
    fireEvent.click(within(dialog).getByRole("button", { name: "km" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: /Abschnitt ausschneiden/ }));
    expect(within(dialog).getByRole("button", { name: "km" })).toHaveAttribute("aria-pressed", "true");
  });

  const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed") === "true";

  it("schaltet zwischen Höhe und Geschwindigkeit um und merkt sich die Wahl (#165)", async () => {
    setup();
    await screen.findByRole("slider", { name: "Start" });
    expect(pressed("Höhe")).toBe(true);
    expect(screen.queryByTestId("trim-vehicle")).not.toBeInTheDocument();
    expect(screen.queryByTestId("vehicle-range")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Geschwindigkeit" }));
    expect(pressed("Geschwindigkeit")).toBe(true);
    cleanup();
    setup();
    await screen.findByRole("slider", { name: "Start" });
    expect(pressed("Geschwindigkeit")).toBe(true);
  });

  it("zeigt bei offenem Fahrzeugvermerk die Geschwindigkeit und wählt den erkannten Abschnitt aus (#165)", async () => {
    setup(
      activity({
        has_position: true,
        vehicle: { status: "flagged", message: "Vermutlich Fahrzeug", from: "2026-07-01T08:00:50.000Z", to: "2026-07-01T08:01:10.000Z", max_speed_kmh: 68, limit_kmh: 35 },
      }),
    );
    await screen.findByRole("slider", { name: "Start" });
    expect(pressed("Geschwindigkeit")).toBe(true);
    expect(screen.getByTestId("vehicle-range")).toBeInTheDocument();
    // Umschalten hier ändert die gemerkte Wahl nicht
    fireEvent.click(screen.getByRole("button", { name: "Höhe" }));
    expect(localStorage.length).toBe(0);
    const select = screen.getByRole("button", { name: "Erkannten Abschnitt auswählen" });
    fireEvent.click(select);
    expect(screen.getByRole("radio", { name: /Abschnitt ausschneiden/ })).toBeChecked();
    expect(screen.getByRole("slider", { name: "Start" })).toHaveAttribute("aria-valuenow", "5");
    expect(screen.getByRole("slider", { name: "Ziel" })).toHaveAttribute("aria-valuenow", "7");
    // Nach dem Verschieben setzt ein weiterer Druck die Auswahl zurück
    fireEvent.keyDown(screen.getByRole("slider", { name: "Start" }), { key: "ArrowLeft" });
    fireEvent.click(select);
    expect(screen.getByRole("slider", { name: "Start" })).toHaveAttribute("aria-valuenow", "5");
    fireEvent.click(screen.getByRole("button", { name: "Ausschneiden" }));
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT")?.body).toEqual({ cuts: [{ section_index: 0, start_index: 5, end_index: 7 }] }));
  });
});
