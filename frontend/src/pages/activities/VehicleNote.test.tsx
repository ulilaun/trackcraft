import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { Activity } from "../../api/client";
import { FlashProvider } from "../../components/Flash";
import { VehicleBadge } from "../../components/VehicleBadge";
import { activity } from "./testData";
import { VehicleNote } from "./VehicleNote";

const finding = {
  message: "Vermutlich Fahrzeug: zwischen 13:05 und 13:08 bis zu 68 km/h (Grenze 60 km/h), bitte Aktivität zuschneiden.",
  from: "2026-07-01T11:05:00.000Z",
  to: "2026-07-01T11:08:00.000Z",
  max_speed_kmh: 68,
  limit_kmh: 60,
};

function renderNote(a: Activity, onTrim = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <FlashProvider>
        <VehicleNote activity={a} onTrim={onTrim} />
      </FlashProvider>
    </QueryClientProvider>,
  );
  return onTrim;
}

const puts: unknown[] = [];
beforeEach(() => {
  puts.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { confirmed: boolean };
      puts.push({ url, method: init?.method, body });
      const status = body.confirmed ? "confirmed" : "flagged";
      return new Response(JSON.stringify({ data: activity({ vehicle: { status, ...finding } }) }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("Fahrzeugvermerk (#153)", () => {
  it("markiert: Hinweis mit Zuschneiden und Bestätigen", async () => {
    const onTrim = renderNote(activity({ vehicle: { status: "flagged", ...finding } }));
    expect(screen.getByTestId("vehicle-note")).toHaveTextContent("wird nicht ausgewertet");
    expect(screen.getByText(/68 km\/h/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Zuschneiden" }));
    expect(onTrim).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Kein Fahrzeug, trotzdem werten" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toEqual({ url: expect.stringMatching(/\/activities\/a1\/vehicle$/), method: "PUT", body: { confirmed: true } });
  });

  it("bestätigt: kurzer Vermerk mit Zurücknehmen", async () => {
    renderNote(activity({ vehicle: { status: "confirmed", ...finding } }));
    expect(screen.queryByTestId("vehicle-note")).not.toBeInTheDocument();
    expect(screen.getByTestId("vehicle-confirmed")).toHaveTextContent("Als kein Fahrzeug bestätigt");
    fireEvent.click(screen.getByRole("button", { name: "Zurücknehmen" }));
    await waitFor(() => expect(puts).toEqual([expect.objectContaining({ body: { confirmed: false } })]));
  });

  it("nach dem Zuschneiden ohne Fund und ohne Vermerk: nichts", () => {
    renderNote(activity({ vehicle: { status: "cleared", ...finding } }));
    expect(screen.queryByTestId("vehicle-note")).not.toBeInTheDocument();
    expect(screen.queryByTestId("vehicle-confirmed")).not.toBeInTheDocument();
  });

  it("Kennzeichen nur solange markiert", () => {
    const { rerender } = render(<VehicleBadge vehicle={{ status: "flagged", ...finding }} />);
    expect(screen.getByTestId("vehicle-badge")).toHaveTextContent("Fahrzeug");
    rerender(<VehicleBadge vehicle={{ status: "confirmed", ...finding }} />);
    expect(screen.queryByTestId("vehicle-badge")).not.toBeInTheDocument();
    rerender(<VehicleBadge vehicle={null} />);
    expect(screen.queryByTestId("vehicle-badge")).not.toBeInTheDocument();
  });
});
