import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { BodyMeasurement } from "../../api/client";
import { FlashProvider } from "../../components/Flash";
import { config, json } from "../activities/testData";
import { HealthPage } from "./HealthPage";
import {
  LIST_FIRST,
  bodyOf,
  chartRows,
  chartSource,
  formOf,
  formProblem,
  fromLocalInput,
  inPeriod,
  signedFmt,
  tiles,
  timeTicks,
  toggleMetric,
  trend,
  yDomain,
} from "./healthModel";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-12T08:00:00Z");

function m(daysAgo: number, weight_g: number, over: Partial<BodyMeasurement> = {}): BodyMeasurement {
  return {
    id: `m${daysAgo}`,
    measured_at: new Date(NOW - daysAgo * DAY).toISOString(),
    weight_g,
    body_fat_pct: null,
    body_water_pct: null,
    muscle_mass_g: null,
    bone_mass_g: null,
    bmi: null,
    bmi_source: null,
    note: null,
    source: "garmin",
    garmin_source_type: "INDEX_SCALE",
    edited: false,
    ...over,
  };
}

describe("Gesundheit – Modell", () => {
  it("höchstens zwei Kurven, die dritte ersetzt die zweite, die letzte bleibt", () => {
    expect(toggleMetric(["weight"], "fat")).toEqual(["weight", "fat"]);
    expect(toggleMetric(["weight", "fat"], "bmi")).toEqual(["weight", "bmi"]);
    expect(toggleMetric(["weight", "fat"], "weight")).toEqual(["fat"]);
    expect(toggleMetric(["fat"], "fat")).toEqual(["fat"]);
  });

  it("Zeitachse: Teilstriche auf Monats- bzw. Jahresanfängen, keine doppelte Beschriftung", () => {
    const from = Date.UTC(2025, 11, 17);
    const to = Date.UTC(2026, 11, 17);
    const months = timeTicks(from, to, 365)!;
    expect(months.map((v) => new Date(v).toISOString().slice(0, 10))).toEqual(
      ["2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01", "2026-05-01", "2026-06-01", "2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"],
    );
    const years = timeTicks(Date.UTC(2007, 3, 1), to, 7200)!;
    expect(years.map((v) => new Date(v).getUTCFullYear())).toEqual([2008, 2010, 2012, 2014, 2016, 2018, 2020, 2022, 2024, 2026]);
    expect(timeTicks(from, to, 30)).toBeUndefined();
  });

  it("Trend gleitend über 7 Tage", () => {
    expect(trend([{ t: 0, v: 80 }, { t: DAY, v: 82 }, { t: 8 * DAY, v: 90 }])).toEqual([80, 81, 90]);
  });

  it("Kacheln: letzter Wert überhaupt, Änderung im Zeitraum", () => {
    const list = [m(400, 90_000), m(20, 82_000, { body_fat_pct: 18 }), m(1, 80_500)];
    const period = inPeriod(list, "30d", NOW);
    expect(period).toHaveLength(2);
    const [w, fat] = tiles(list, period);
    expect([w!.last, w!.change]).toEqual([80.5, -1.5]);
    expect([fat!.last, fat!.change]).toEqual([18, null]);
    expect(signedFmt(-1.5)).toBe("−1,5");
    expect(signedFmt(0.01)).toBe("±0,0");
  });

  it("Kurvendaten: zweite Kurve nur, wo es Werte gibt", () => {
    const rows = chartRows([m(2, 80_000, { body_fat_pct: 18 }), m(1, 81_000)], ["weight", "fat"]);
    expect(rows.map((r) => [r.a, r.b])).toEqual([
      [80, 18],
      [81, undefined],
    ]);
  });

  it("Kurve beginnt am linken Rand: Woche davor und letzte Messung vor dem Zeitraum, Achse nur aus dem Zeitraum", () => {
    const list = [m(60, 99_000), m(45, 98_000), m(33, 90_000), m(20, 82_000), m(1, 80_000)];
    expect(chartSource(list, "30d", NOW).map((x) => x.id)).toEqual(["m33", "m20", "m1"]);
    // Nichts in der Woche davor: trotzdem die letzte Messung davor
    expect(chartSource([m(60, 99_000), m(45, 98_000), m(20, 82_000)], "30d", NOW).map((x) => x.id)).toEqual(["m45", "m20"]);
    expect(chartSource(list, "all", NOW)).toHaveLength(5);
    // Nichts vorher: nur der Zeitraum
    expect(chartSource(list.slice(3), "30d", NOW).map((x) => x.id)).toEqual(["m20", "m1"]);
    const rows = chartRows(chartSource(list, "30d", NOW), ["weight"]);
    const [lo, hi] = yDomain(rows, "a", NOW - 30 * DAY)!;
    expect(lo).toBeGreaterThan(79);
    expect(hi).toBeLessThan(83);
  });

  it("Formular: Pflichtfelder, Zeitzone, Gramm", () => {
    const f = formOf(undefined, "Europe/Berlin", new Date("2026-12-12T06:05:00Z"));
    expect(f.local).toBe("2026-12-12T07:05");
    expect(formProblem(f)).toBe("body.form.weightMissing");
    expect(formProblem({ ...f, weight: "80,4", fat: "120" })).toBe("body.form.pctInvalid");
    const body = bodyOf({ ...f, weight: "80,4", muscle: "61.2", note: "  " }, "Europe/Berlin");
    expect(body).toMatchObject({ measured_at: "2026-12-12T06:05:00.000Z", weight_g: 80_400, muscle_mass_g: 61_200, body_fat_pct: null, note: null });
    expect(fromLocalInput("2026-07-01T07:00", "Europe/Berlin")).toBe("2026-07-01T05:00:00.000Z");
  });
});

describe("Gesundheit – Seite", () => {
  let list: BodyMeasurement[];
  let writes: { method: string; url: string; body: unknown }[];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    writes = [];
    list = Array.from({ length: 14 }, (_, i) => m(14 - i, 80_000 + i * 100, { body_fat_pct: 18 + i / 10 }));
    list.push(m(0.5, 81_000, { id: "manual", source: "manual", garmin_source_type: null, note: "Hotelwaage", bmi: 24.5, bmi_source: "computed" }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        if (method !== "GET") {
          writes.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
          return method === "DELETE" ? new Response(null, { status: 204 }) : json(201, { data: list[0] });
        }
        if (url.endsWith("/config")) return json(200, config);
        if (url.endsWith("/body-measurements")) return json(200, { data: list, meta: { total: list.length } });
        if (url.endsWith("/profile")) return json(200, { data: { id: "u", nickname: "Uli", height_cm: 182 } });
        return json(404, { error: { code: "not_found", message: "nope" } });
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function setup(path = "/gesundheit") {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[path]}>
          <FlashProvider>
            <HealthPage />
          </FlashProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("Kacheln, zwei Kurven vorgewählt, neueste 10 Messungen und „Mehr …“", async () => {
    setup();
    const weight = await screen.findByTestId("tile-weight");
    expect(within(weight).getByText("81,0")).toBeInTheDocument();
    expect(weight).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("tile-fat")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("tile-bmi")).toHaveAttribute("aria-pressed", "false");
    // Dritte Kachel ersetzt die zweite
    fireEvent.click(screen.getByTestId("tile-bmi"));
    expect(screen.getByTestId("tile-fat")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("tile-bmi")).toHaveAttribute("aria-pressed", "true");

    const rows = () => screen.getAllByRole("button", { name: /^Messung ändern:/ });
    expect(rows()).toHaveLength(LIST_FIRST);
    expect(screen.getByText("neueste 10 von 15 im Zeitraum")).toBeInTheDocument();
    expect(screen.getByText("Hotelwaage")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Mehr …" }));
    expect(rows()).toHaveLength(15);
    expect(screen.queryByRole("button", { name: "Mehr …" })).not.toBeInTheDocument();
  });

  it("Messung eintragen: Gewicht Pflicht, BMI-Hinweis mit Körpergröße, sendet Gramm", async () => {
    setup();
    fireEvent.click(await screen.findByRole("button", { name: "Messung eintragen" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Speichern" }));
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Das Gewicht fehlt.");
    fireEvent.change(within(dialog).getByLabelText("Gewicht (kg) *"), { target: { value: "80.4" } });
    expect(await within(dialog).findByText(/BMI 24,3 \(mit Körpergröße 182 cm/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Speichern" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ method: "POST", url: "/api/v1/body-measurements", body: { weight_g: 80_400, body_fat_pct: null } });
  });

  it("Garmin-Messung löschen: zweiter Klick bestätigt mit Hinweis", async () => {
    setup();
    const edit = await screen.findAllByRole("button", { name: /^Messung ändern:/ });
    fireEvent.click(edit[1]!);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText(/stammt von Garmin/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Löschen" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Löschen? Kommt nicht wieder" }));
    await waitFor(() => expect(writes).toEqual([{ method: "DELETE", url: `/api/v1/body-measurements/m1`, body: undefined }]));
  });

  it("ohne Messungen ein Hinweis", async () => {
    list = [];
    setup();
    expect(await screen.findByText(/Noch keine Messungen/)).toBeInTheDocument();
  });
});
