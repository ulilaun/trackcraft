import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { ActivityElevationPage, SegmentElevationPage } from "./ElevationProfilePage";
import { json } from "./testData";
import type { TrackPoint } from "./trackModel";

/** 1 km flach, 4 km mit 8 %, 2 km bergab. */
function points(climb = true): TrackPoint[] {
  let ele = 100;
  return Array.from({ length: 701 }, (_, i) => {
    if (climb && i > 100) ele += i <= 500 ? 0.8 : -0.5;
    return { timeS: i, distM: i * 10, lat: 47 + i * 0.00009, lon: 11, ele, hr: null, power: null, cadence: null, kmh: null };
  });
}

let answer: unknown;
let segments: unknown[] = [];
let asked: string[] = [];

let track: TrackPoint[] = [];

/** Aktivität „Runde“ bzw. ein Segment mit den Punkten `pts`, geöffnet von der übergeordneten Seite. */
function open(pts: TrackPoint[], at: string | null = null, segment = false) {
  track = pts;
  const home = segment ? "/segmente/s9" : "/aktivitaeten/a1";
  const Page = segment ? SegmentElevationPage : ActivityElevationPage;
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={at ? [at] : [home, { pathname: `${home}/3d`, state: { from: "activity" } }]}>
        <Where />
        <Routes>
          <Route path={`${home.slice(0, -2)}:id/3d`} element={<Page />} />
          <Route path={`${home.slice(0, -2)}:id/3d/anstieg/:nr`} element={<Page />} />
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
function Where() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <output data-testid="where">{pathname + search}</output>
      <button onClick={() => navigate(-1)}>Browser zurück</button>
    </>
  );
}
const where = () => screen.getByTestId("where").textContent;
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const browserBack = () => click("Browser zurück");
const ready = () => screen.findByTestId("elevation-profile");

beforeEach(() => {
  localStorage.clear();
  asked = [];
  segments = [];
  answer = { status: "ok", places: [] };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      if (url.endsWith("/config")) return json(200, { data: { map: { track_max_points: 2000, tile_url: "https://karte.test/{z}/{x}/{y}.png", attribution: "© OpenStreetMap-Mitwirkende" } } });
      if (url.endsWith("/activities/a1")) return json(200, { data: { id: "a1", title: "Runde" } });
      if (url.endsWith("/segments/s9")) return json(200, { data: { id: "s9", kind: "segment", name: "Musterdorf - Hausberg" } });
      if (url.includes("/track?")) {
        const columns = { index: track.map((_, i) => i), t_ms: track.map((p) => (p.timeS ?? 0) * 1000), lat: track.map((p) => p.lat), lon: track.map((p) => p.lon), ele_m: track.map((p) => p.ele), hr: track.map(() => null), dist_m: track.map((p) => p.distM) };
        return json(200, { data: url.includes("/segments/") ? { ...columns, point_count: track.length } : { sections: [{ section_index: 0, point_count: track.length, returned_point_count: track.length, simplified: false, ...columns }] } });
      }
      if (url.includes("/map/segments")) return json(200, { data: { segments } });
      asked.push(url);
      return json(200, { data: answer });
    }),
  );
  // jsdom legt nichts aus: feste Größe der Zeichenfläche
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private cb: (e: unknown[]) => void) {}
      observe() {
        this.cb([{ contentRect: { width: 1000, height: 500 } }]);
      }
      disconnect() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

it("zeigt die ganze Strecke und jeden Anstieg als Unterseite mit eigenem Zurück", async () => {
  open(points());
  await ready();
  expect(screen.getByRole("heading", { level: 1, name: "Runde" })).toBeInTheDocument();
  expect(screen.getByRole("img", { name: /^Höhenprofil über 7,0 km, Anstiege: 1/ })).toBeInTheDocument();
  expect(screen.getAllByTestId("profile-mark")).toHaveLength(1);
  expect(screen.getAllByTestId("profile-peak")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: /Vollbild/ })).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: /Kategorie 3/ }));
  expect(where()).toBe("/aktivitaeten/a1/3d/anstieg/1");
  expect(screen.getByRole("heading", { level: 1, name: "Anstieg 1" })).toBeInTheDocument();
  expect(screen.getByText("4,0 km · 317 m · Ø 7,9 %")).toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Anstiege" })).toBeNull();
  expect(screen.getAllByTestId("profile-bin")).toHaveLength(4);
  expect(screen.getAllByTestId("profile-bin")[1]).toHaveTextContent("8,0 %");
  // „Zurück zu …“ überspringt eigene Schritte
  click("Karte");
  expect(where()).toBe("/aktivitaeten/a1/3d/anstieg/1?ansicht=beide");
  click("Zurück zur 3D-Ansicht");
  expect(where()).toBe("/aktivitaeten/a1/3d");
  expect(screen.queryAllByTestId("profile-bin")).toHaveLength(0);
  click("Zurück zur Aktivität");
  expect(where()).toBe("/aktivitaeten/a1");
});

it("lässt sich direkt öffnen; einen unbekannten Anstieg meldet die Seite", async () => {
  const { unmount } = open(points(), "/aktivitaeten/a1/3d/anstieg/1");
  await ready();
  fireEvent.click(screen.getByRole("link", { name: "Zurück zur 3D-Ansicht" }));
  expect(screen.getByRole("link", { name: "Zurück zur Aktivität" })).toHaveAttribute("href", "/aktivitaeten/a1");
  unmount();
  open(points(), "/aktivitaeten/a1/3d/anstieg/7");
  expect(await screen.findByText("Diesen Anstieg gibt es hier nicht.")).toBeInTheDocument();
});

it("blendet Profil und Karte einzeln ein, eine Ansicht bleibt; die Wahl gilt beim nächsten Mal", async () => {
  const { unmount } = open(points());
  await ready();
  const button = (name: string) => screen.getByRole("button", { name });
  const profile = () => screen.queryByRole("img", { name: /^Höhenprofil über/ });
  expect(screen.queryByTestId("route-map")).toBeNull();
  fireEvent.click(button("Profil"));
  expect(screen.getByText(/Eine Ansicht bleibt immer sichtbar/)).toBeInTheDocument();
  expect(profile()).toBeInTheDocument();
  fireEvent.click(button("Karte"));
  expect(screen.queryByText(/Eine Ansicht bleibt immer sichtbar/)).toBeNull();
  expect(screen.getByTestId("route-map")).toBeInTheDocument();
  // Unter der Karte flach, ohne Namen, mit Höhen am Rand
  expect(profile()).toBeInTheDocument();
  expect(screen.queryAllByTestId("profile-mark")).toHaveLength(0);
  expect(screen.getAllByTestId("profile-height").length).toBeGreaterThan(1);
  fireEvent.click(button("Profil"));
  expect(profile()).toBeNull();
  // Jede Ansicht ist ein Schritt für Zurück
  browserBack();
  expect(profile()).toBeInTheDocument();
  browserBack();
  expect(screen.queryByTestId("route-map")).toBeNull();
  unmount();
  const second = open(points());
  await ready();
  expect(screen.getByTestId("route-map")).toBeInTheDocument();
  expect(profile()).toBeNull();
  // Ohne Position bleibt nur das Profil, ohne Umschalter
  second.unmount();
  open(points().map((p) => ({ ...p, lat: null, lon: null })));
  await ready();
  expect(screen.queryByTestId("route-map")).toBeNull();
  expect(screen.queryByRole("button", { name: "Karte" })).toBeNull();
  expect(profile()).toBeInTheDocument();
});

it("stellt Gelände, Strecke und Überhöhung in der Karte ein; Escape schließt die Einstellungen", async () => {
  open(points());
  await ready();
  fireEvent.click(screen.getByRole("button", { name: "Karte" }));
  const settings = screen.getByRole("button", { name: "Einstellungen" });
  fireEvent.click(settings);
  const slider = () => screen.queryByRole("slider", { name: /Überhöhung/ });
  const choose = (group: string, name: string) => fireEvent.click(within(screen.getByRole("group", { name: group })).getByRole("button", { name }));
  // Auf dem Relief liegt die Strecke immer auf dem Boden
  expect(screen.queryByRole("group", { name: "Strecke" })).toBeNull();
  expect(slider()).toHaveValue("3");
  choose("Gelände", "Flach");
  choose("Kartenbild", "OpenStreetMap");
  expect(JSON.parse(localStorage.getItem("trackcraft.elevationProfile.view")!)).toMatchObject({ map: true, terrain: "flat", style: "osm" });
  choose("Strecke", "Flach");
  expect(slider()).toBeNull();
  choose("Strecke", "3D");
  expect(slider()).toHaveValue("3");
  fireEvent.keyDown(settings, { key: "Escape" });
  expect(screen.queryByRole("group", { name: "Gelände" })).toBeNull();
  fireEvent.click(screen.getByRole("link", { name: /Kategorie 3/ }));
  click("Einstellungen");
  expect(slider()).toHaveValue("1.5");
  fireEvent.pointerDown(screen.getByTestId("route-map"), { pointerId: 1 });
  expect(screen.queryByRole("group", { name: "Gelände" })).toBeNull();
});

it("lädt fehlende Höhen nur fürs Relief und ohne Gelände gar nichts", async () => {
  answer = { status: "disabled", places: [], heights: null };
  open(points());
  await ready();
  const maps = () => asked.filter((u) => u.includes("/map/"));
  fireEvent.click(screen.getByRole("button", { name: "Karte" }));
  fireEvent.click(screen.getByRole("button", { name: "Einstellungen" }));
  fireEvent.click(screen.getByRole("button", { name: "Relief" }));
  await waitFor(() => expect(maps().some((u) => u.includes("/map/relief?") && u.endsWith("download=true"))).toBe(true));
  expect(maps().some((u) => /\/map\/tiles\/\d+\/\d+\/\d+$/.test(u))).toBe(true);
  asked = [];
  fireEvent.click(screen.getByRole("button", { name: "Flach" }));
  await waitFor(() => expect(maps().some((u) => u.includes("/map/relief?"))).toBe(true));
  expect(maps().some((u) => u.endsWith("download=true"))).toBe(false);
  // Die volle Karte kommt direkt vom Kartendienst
  asked = [];
  click("OpenStreetMap");
  expect(maps().some((u) => u.includes("/map/tiles/"))).toBe(false);
  asked = [];
  fireEvent.click(screen.getByRole("button", { name: "Ohne" }));
  expect(maps()).toEqual([]);
});

it("zeigt ein Segment wie einen Anstieg als Block, mit seinen Enden und ohne Balken der Segmente", async () => {
  open(points().slice(0, 501), null, true);
  await ready();
  expect(screen.getByRole("img", { name: /^Höhenprofil des Segments: 5,0 km/ })).toBeInTheDocument();
  expect(screen.getAllByTestId("profile-bin")).toHaveLength(5);
  expect(screen.getAllByTestId("profile-run").length).toBeGreaterThan(1);
  expect(screen.getByText("Musterdorf")).toBeInTheDocument();
  expect(screen.getByText("Hausberg")).toBeInTheDocument();
  expect(screen.queryByRole("group", { name: "Segmente" })).toBeNull();
  expect(screen.queryByRole("slider")).toBeNull();
});

it("setzt die Karte nach Drehen und Verschieben zurück", async () => {
  open(points());
  await ready();
  fireEvent.click(screen.getByRole("button", { name: "Karte" }));
  const canvas = screen.getByTestId("route-map");
  expect(fireEvent.contextMenu(canvas)).toBe(false); // rechte Taste verschiebt, kein Menü
  for (const button of [0, 2]) {
    expect(screen.queryByRole("button", { name: "Ansicht zurücksetzen" })).toBeNull();
    fireEvent.pointerDown(canvas, { pointerId: 1, button, clientX: 400, clientY: 200 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 440, clientY: 210 });
    fireEvent.pointerUp(canvas, { pointerId: 1 });
    fireEvent.click(screen.getByRole("button", { name: "Ansicht zurücksetzen" }));
  }
});

it("nennt beim Zeigen Stelle, Höhe und Steigung", async () => {
  open(points());
  await ready();
  fireEvent.pointerMove(screen.getByRole("img"), { clientX: 430 });
  expect(screen.getByTestId("profile-tip")).toHaveTextContent(/km · \d+ m · 8,0 %/);
  fireEvent.pointerLeave(screen.getByRole("img"));
  expect(screen.queryByTestId("profile-tip")).toBeNull();
});

it("nennt Orte am Zeiger oben, wo sie nicht schon stehen", async () => {
  answer = { status: "ok", places: [{ name: "Beispielpass", class: "saddle", lat: 47 + 500 * 0.00009, lon: 11 }] };
  const { unmount } = open(points());
  await ready();
  expect(await screen.findByText("Beispielpass", { selector: "text" })).toBeInTheDocument();
  const point = (clientX: number) => fireEvent.pointerMove(screen.getByRole("img", { name: /Höhenprofil/ }), { clientX });
  // Der Pass liegt bei 5 von 7 km und ist fest angeschrieben
  point(708);
  expect(screen.queryByTestId("profile-name")).toBeNull();
  unmount();
  open(points(), "/aktivitaeten/a1/3d?ansicht=beide");
  await ready();
  await waitFor(() => {
    point(690);
    expect(screen.getByTestId("profile-name")).toHaveTextContent("Beispielpass");
  });
  point(400);
  expect(screen.queryByTestId("profile-name")).toBeNull();
});

it("kommt ohne Anstiege und ohne Höhen aus", async () => {
  const { unmount } = open(points(false));
  await ready();
  expect(screen.getByText(/Kein Anstieg/)).toBeInTheDocument();
  unmount();
  open([]);
  expect(await screen.findByText("Keine Höhendaten.")).toBeInTheDocument();
});

it("zeigt Namen an Start, Gipfel und unterwegs; abgeschaltet fragt es nicht", async () => {
  answer = {
    status: "ok",
    places: [
      { name: "Musterdorf", class: "village", lat: 47, lon: 11.001 },
      { name: "Beispielpass", class: "saddle", lat: 47 + 500 * 0.00009, lon: 11 },
      { name: "Almhütte", class: "hamlet", lat: 47 + 300 * 0.00009, lon: 11 },
    ],
  };
  const { unmount } = open(points());
  await ready();
  const climb = await screen.findByRole("link", { name: /Beispielpass/ });
  expect(asked).toEqual(["/api/v1/activities/a1/places"]);
  expect(screen.getByText("Musterdorf")).toBeInTheDocument();
  expect(screen.queryByText("Start")).toBeNull();
  expect(screen.getByText("Almhütte")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "OpenFreeMap" })).toBeInTheDocument();
  fireEvent.click(climb);
  expect(screen.getByRole("heading", { level: 1, name: "Beispielpass" })).toBeInTheDocument();
  expect(screen.queryByText("Gipfel")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Orte und Pässe" }));
  expect(screen.getByText("Gipfel")).toBeInTheDocument();
  unmount();
  open(points());
  await ready();
  expect(screen.getByRole("checkbox", { name: "Orte und Pässe" })).not.toBeChecked();
  expect(asked).toHaveLength(1);
});

it.each([
  ["disabled", /abgeschaltet/],
  ["unavailable", /nicht vollständig geladen/],
])("sagt bei %s, warum Namen fehlen", async (status, text) => {
  answer = { status, places: [] };
  open(points());
  await ready();
  expect(await screen.findByText(text)).toBeInTheDocument();
  expect(screen.getByText("Start")).toBeInTheDocument();
});

it("zeigt Segmente in einer Zeile, nennt das ausgewählte darunter und führt zu seiner Seite", async () => {
  // 47,009° bis 47,045° auf 11° O: der Anstieg von Kilometer 1 bis 5
  segments = [
    { id: "s1", name: "Mein Hausberg", kind: "segment", sport_class: "cycling", length_m: 4000, lines: ["gm|}G_mcbA_`F?"] },
    { id: "s2", name: "Derselbe Berg", kind: "segment", sport_class: "cycling", length_m: 4000, lines: ["gm|}G_mcbA_`F?"] },
  ];
  open(points());
  expect(await screen.findByRole("link", { name: /(Mein Hausberg|Derselbe Berg).*Kategorie 3/ })).toBeInTheDocument();
  expect(screen.queryByRole("checkbox", { name: "Segmente" })).toBeNull();
  const bar = () => screen.getByRole("button", { name: "Mein Hausberg" });
  expect(screen.getByTestId("segment-overlap")).toBeInTheDocument();
  fireEvent.click(bar());
  expect(bar()).toHaveAttribute("aria-pressed", "true");
  expect(where()).toBe("/aktivitaeten/a1/3d?segment=s1");
  expect(screen.getByTestId("profile-segment")).toBeInTheDocument();
  expect(screen.getByText("Mein Hausberg", { selector: "p span" })).toBeInTheDocument();
  expect(screen.getByText(/4,0 km, Ø 8,0 %, von 1,0 km bis 5,0 km/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Zur Segmentseite" })).toHaveAttribute("href", "/segmente/s1");
  // Mit der Maus wählt jedes weitere Antippen das nächste der übereinanderliegenden, danach keines
  const names = new Set<string>();
  for (let i = 0; i < 2; i++) {
    fireEvent.click(bar(), { detail: 1, clientX: 400 });
    names.add(where()!);
  }
  expect(names).toContain("/aktivitaeten/a1/3d");
  fireEvent.click(bar());
  // Auch unter der Karte allein bleiben die Balken
  click("Karte");
  click("Profil");
  expect(bar()).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(bar());
  expect(where()).toBe("/aktivitaeten/a1/3d?ansicht=karte");
});

it("zeigt die Quellen beim Öffnen und klappt sie dann hinter das „i“", async () => {
  open(points());
  await ready();
  click("Karte");
  const osm = () => screen.queryByRole("link", { name: "© OpenStreetMap-Mitwirkende" });
  expect(osm()).toBeInTheDocument();
  expect(screen.queryByText(/Airbus/)).toBeNull();
  fireEvent.pointerDown(screen.getByTestId("route-map"), { pointerId: 1 });
  expect(osm()).toBeNull();
  click("Quellen und Lizenzen");
  expect(osm()).toBeInTheDocument();
  expect(screen.getByText(/Airbus Defence and Space/)).toBeInTheDocument();
  click("Quellen und Lizenzen");
  expect(osm()).toBeNull();
  // Volle Karte ohne Namen: nichts von OpenFreeMap, die Quellen stehen wieder offen
  expect(screen.queryByRole("link", { name: "OpenFreeMap" })).toBeNull();
  click("Einstellungen");
  click("OpenStreetMap");
  expect(osm()).toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "OpenFreeMap" })).toBeNull();
  click("Ruhig");
  expect(screen.getByRole("link", { name: "OpenFreeMap" })).toBeInTheDocument();
});

it("nennt in der Legende nur sichtbare Stufen, bergauf und bergab getrennt", async () => {
  const legend = (name: string) => within(screen.getByRole("list", { name })).getAllByRole("listitem").map((li) => li.textContent);
  // Ein Segment mit 6 % Gefälle
  const { unmount } = open(points(false).map((p) => ({ ...p, ele: 400 - p.distM! * 0.06 })), null, true);
  await ready();
  expect(legend("bergab")).toEqual(["5 bis 7 %"]);
  expect(screen.queryByRole("list", { name: "bergauf" })).not.toBeInTheDocument();
  unmount();
  // Das Profil einer Aktivität färbt nur Anstiege
  open(points());
  await ready();
  expect(legend("bergauf")).toContain("7 bis 9 %");
  expect(screen.queryByRole("list", { name: "bergab" })).not.toBeInTheDocument();
});
