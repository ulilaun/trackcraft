import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { Access } from "../../api/client";
import { FlashProvider } from "../../components/Flash";
import { config, json } from "../activities/testData";
import { AccessSettings } from "./AccessSettings";
import { inputOf, toggleArea } from "./accessModel";

const TOKEN = `tc_${"a".repeat(60)}beef`;
const CODE = "tcsetup1.ZXJmdW5kZW4";

const access = (p: Partial<Access> & { id: string; name: string }): Access => ({
  token_hint: "1234",
  areas: ["activities", "plan"],
  heart_rate: false,
  plan_write: false,
  created_at: "2026-12-20T10:00:00.000Z",
  updated_at: "2026-12-20T10:00:00.000Z",
  last_used_at: null,
  ...p,
});

let caIncluded: boolean;
let list: Access[];
let writes: { method: string; url: string; body: unknown }[];

beforeEach(() => {
  list = [access({ id: "a1", name: "Home Assistant", last_used_at: "2026-12-20T11:00:00.000Z" })];
  writes = [];
  caIncluded = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;
        writes.push({ method, url, body });
        if (method === "DELETE") return new Response(null, { status: 204 });
        if (method === "POST") return json(201, { data: { ...access({ id: "a2", name: "x" }), ...(body as object), token: TOKEN, token_hint: "beef", setup: { code: CODE, url: "https://trackcraft.home.arpa", ca_included: caIncluded } } });
        return json(200, { data: { ...list[0], ...(body as object) } });
      }
      if (url.endsWith("/config")) return json(200, config);
      if (url.endsWith("/modules")) return json(200, { data: { health: false, form: true, plan: true } });
      if (url.includes("/usage")) return json(200, { data: [{ day: "2026-12-20", operation: "GET /activities", count: 42, first_at: "2026-12-20T08:00:00.000Z", last_at: "2026-12-20T11:00:00.000Z" }] });
      if (url.endsWith("/access-tokens")) return json(200, { data: list });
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
          <AccessSettings />
        </FlashProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

test("Liste zeigt Name, Bereiche, Token-Ende und letzte Nutzung", async () => {
  setup();
  const row = await screen.findByRole("button", { name: "Zugang „Home Assistant“ bearbeiten" });
  expect(row).toHaveTextContent("Aktivitäten · Plan");
  expect(row).toHaveTextContent("…1234");
  expect(row).toHaveTextContent("zuletzt");
});

test("Anlegen zeigt das Token einmal, Herzfrequenz aus als Vorgabe", async () => {
  setup();
  fireEvent.click(await screen.findByRole("button", { name: "Zugang" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "Anlegen" }));
  expect(within(dialog).getByRole("alert")).toHaveTextContent("Bitte einen Namen eingeben.");
  expect(writes).toHaveLength(0);

  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: " Claude " } });
  fireEvent.click(within(dialog).getByRole("switch", { name: /^Segmente/ }));
  fireEvent.click(within(dialog).getByRole("switch", { name: /^Aktivitäten/ }));
  expect(within(dialog).getByRole("switch", { name: /^Herzfrequenz/ })).toHaveAttribute("aria-checked", "false");
  // Gesundheit ist als Modul aus
  expect(await within(dialog).findByText(/Bereich ist ausgeschaltet/)).toBeInTheDocument();
  fireEvent.click(within(dialog).getByRole("button", { name: "Anlegen" }));

  await waitFor(() => expect(screen.getByTestId("access-token")).toHaveTextContent(TOKEN));
  expect(writes[0]).toEqual({ method: "POST", url: "/api/v1/access-tokens", body: { name: "Claude", areas: ["activities", "segments"], heart_rate: false, plan_write: false } });
  expect(screen.getByRole("dialog")).toHaveTextContent("Code und Token werden nur jetzt angezeigt");
  fireEvent.click(screen.getByRole("button", { name: "Fertig" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("Einrichtungscode für Home Assistant lässt sich kopieren, ohne CA mit Hinweis", async () => {
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  caIncluded = false;
  setup();
  fireEvent.click(await screen.findByRole("button", { name: "Zugang" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "HA" } });
  fireEvent.click(within(dialog).getByRole("button", { name: "Anlegen" }));
  expect(await screen.findByTestId("access-setup")).toHaveTextContent(CODE);
  expect(screen.getByRole("dialog")).toHaveTextContent("https://trackcraft.home.arpa");
  expect(screen.getByRole("dialog")).toHaveTextContent("Ein CA-Zertifikat steckt nicht darin");
  fireEvent.click(screen.getByRole("button", { name: "Einrichtungscode kopieren" }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(CODE));
  expect(screen.getByText("Kopiert")).toBeInTheDocument();
});

test("Ändern schickt nur Geändertes, Widerrufen fragt nach, Nutzung aufklappbar", async () => {
  setup();
  fireEvent.click(await screen.findByRole("button", { name: "Zugang „Home Assistant“ bearbeiten" }));
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("switch", { name: /^Herzfrequenz/ }));
  fireEvent.click(within(dialog).getByRole("button", { name: "Speichern" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ method: "PATCH", url: "/api/v1/access-tokens/a1", body: { heart_rate: true } });

  fireEvent.click(await screen.findByRole("button", { name: "Zugang „Home Assistant“ bearbeiten" }));
  const again = screen.getByRole("dialog");
  const details = again.querySelector("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
  expect(await within(again).findByText("GET /activities")).toBeInTheDocument();
  expect(within(again).getByText("42")).toBeInTheDocument();

  fireEvent.click(within(again).getByRole("button", { name: "Widerrufen" }));
  expect(writes).toHaveLength(1);
  fireEvent.click(within(again).getByRole("button", { name: "Wirklich widerrufen?" }));
  await waitFor(() => expect(writes[1]).toEqual({ method: "DELETE", url: "/api/v1/access-tokens/a1", body: undefined }));
});

test("„Darf planen“ erscheint erst mit dem Bereich Plan, Vorgabe aus", async () => {
  setup();
  fireEvent.click(await screen.findByRole("button", { name: "Zugang „Home Assistant“ bearbeiten" }));
  const dialog = screen.getByRole("dialog");
  const area = within(dialog).getByRole("switch", { name: /^Plan/ });
  fireEvent.click(area);
  expect(within(dialog).queryByRole("switch", { name: /^Darf planen/ })).toBeNull();
  fireEvent.click(area);
  const write = within(dialog).getByRole("switch", { name: /^Darf planen/ });
  expect(write).toHaveAttribute("aria-checked", "false");
  fireEvent.click(write);
  fireEvent.click(within(dialog).getByRole("button", { name: "Speichern" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({ method: "PATCH", url: "/api/v1/access-tokens/a1", body: { plan_write: true } });
});

test("Modell: Bereiche in fester Reihenfolge, nichts zu speichern ohne Änderung", () => {
  expect(toggleArea(["plan"], "activities")).toEqual(["activities", "plan"]);
  expect(toggleArea(["activities", "plan"], "plan")).toEqual(["activities"]);
  const a = access({ id: "a1", name: "HA" });
  expect(inputOf({ name: "HA ", areas: ["activities", "plan"], heartRate: false, planWrite: false }, a)).toBeNull();
  expect(inputOf({ name: "HA", areas: ["plan"], heartRate: false, planWrite: false }, a)).toEqual({ areas: ["plan"] });
});
