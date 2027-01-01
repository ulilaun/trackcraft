import type { CompareCandidate, Effort } from "../../api/client";
import { activity } from "./testData";
import { routeTitle, similarTitles } from "./titleModel";

const route = (name: string, length_m: number, over: Partial<Effort> = {}) =>
  ({ segment_name: name, status: "valid", segment: { kind: "route", length_m }, ...over }) as Effort;
const like = (title: string, a: number, b: number, start_time = "2026-10-01T09:00:00.000Z"): CompareCandidate => ({
  overlap: { a, b },
  activity: activity({ title, start_time }),
});

describe("titleModel", () => {
  it("nimmt den Namen der längsten gültigen Strecke", () => {
    const segment = { ...route("Anstieg", 90_000), segment: { kind: "segment", length_m: 90_000 } } as Effort;
    expect(routeTitle([route("Kurz", 10_000), route("Lang", 40_000), route("Ungültig", 80_000, { status: "not_ranked" }), segment])).toBe("Lang");
    expect(routeTitle([segment])).toBeNull();
  });

  it("fasst gleiche Titel zusammen und sortiert nach Übereinstimmung, dann Häufigkeit", () => {
    const list = similarTitles([
      like("Selten", 0.951, 0.99),
      like("Oft", 0.949, 1, "2026-10-01T09:00:00.000Z"),
      like("Oft", 0.9, 0.92, "2026-11-01T09:00:00.000Z"),
      like("Beste", 1, 0.99),
    ]);
    expect(list.map((s) => s.title)).toEqual(["Beste", "Oft", "Selten"]);
    expect(list[1]).toEqual({ title: "Oft", overlap: 0.949, count: 2, latest: "2026-11-01T09:00:00.000Z" });
  });

  it("lässt zu geringe Übereinstimmung und Ersatztitel weg, höchstens fünf", () => {
    expect(similarTitles([like("Knapp", 1, 0.89), like("Genau", 0.9, 1), like("Rennrad 02.07.2023 10:02", 1, 1)]).map((s) => s.title)).toEqual(["Genau"]);
    expect(similarTitles(Array.from({ length: 8 }, (_, i) => like(`T${i}`, 1, 1)))).toHaveLength(5);
  });
});
