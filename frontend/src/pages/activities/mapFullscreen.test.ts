import L from "leaflet";
import { addFullscreenControl, fullscreenAvailable } from "./mapFullscreen";

let fsElement: Element | null = null;

function support(enabled: boolean, phone = false) {
  Object.defineProperty(document, "fullscreenEnabled", { value: enabled, configurable: true });
  Object.defineProperty(document, "fullscreenElement", { get: () => fsElement, configurable: true });
  window.matchMedia = ((q: string) => ({ matches: phone && q.includes("coarse"), media: q })) as unknown as typeof window.matchMedia;
  Object.defineProperty(window.screen, "width", { value: phone ? 390 : 1920, configurable: true });
  Object.defineProperty(window.screen, "height", { value: phone ? 844 : 1080, configurable: true });
}

function makeMap() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const map = L.map(el).setView([48, 8], 12);
  return { el, map };
}

const button = (el: HTMLElement) => el.querySelector<HTMLAnchorElement>(".tc-map-fullscreen a");

describe("Vollbild-Knopf (#89)", () => {
  beforeEach(() => {
    fsElement = null;
    Element.prototype.requestFullscreen = vi.fn(function (this: Element) {
      fsElement = this as Element;
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    });
    document.exitFullscreen = vi.fn(() => {
      fsElement = null;
      document.dispatchEvent(new Event("fullscreenchange"));
      return Promise.resolve();
    });
  });

  it("fehlt ohne Vollbild-Unterstützung", () => {
    support(false);
    const { el, map } = makeMap();
    addFullscreenControl(map);
    expect(button(el)).toBeNull();
    map.remove();
  });

  it("fehlt auf dem Handy", () => {
    support(true, true);
    expect(fullscreenAvailable()).toBe(false);
    const { el, map } = makeMap();
    addFullscreenControl(map);
    expect(button(el)).toBeNull();
    map.remove();
  });

  it("schaltet das Ziel ein und aus und rechnet die Größe neu", () => {
    support(true);
    const { el, map } = makeMap();
    const frame = document.createElement("div");
    addFullscreenControl(map, frame);
    const b = button(el)!;
    expect(b.getAttribute("aria-label")).toBe("Vollbild");
    const resize = vi.spyOn(map, "invalidateSize");
    const fit = vi.spyOn(map, "fitBounds");
    const before = map.getBounds();
    b.click();
    expect(Element.prototype.requestFullscreen).toHaveBeenCalledTimes(1);
    expect(fsElement).toBe(frame);
    expect(b.getAttribute("aria-label")).toBe("Vollbild beenden");
    expect(resize).toHaveBeenCalled();
    expect((fit.mock.calls[0]![0] as L.LatLngBounds).equals(before)).toBe(true);
    b.click();
    expect(document.exitFullscreen).toHaveBeenCalledTimes(1);
    expect(b.getAttribute("aria-label")).toBe("Vollbild");
    map.remove();
  });

  it("Escape im Vollbild erreicht den umgebenden Dialog nicht", () => {
    support(true);
    const { el, map } = makeMap();
    addFullscreenControl(map);
    const onKey = vi.fn();
    document.addEventListener("keydown", onKey);
    button(el)!.click();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onKey).not.toHaveBeenCalled();
    document.exitFullscreen();
    el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onKey).toHaveBeenCalledTimes(1);
    document.removeEventListener("keydown", onKey);
    map.remove();
  });

  it("räumt beim Entfernen der Karte auf und verlässt das Vollbild", () => {
    support(true);
    const { el, map } = makeMap();
    addFullscreenControl(map);
    button(el)!.click();
    map.remove();
    expect(document.exitFullscreen).toHaveBeenCalledTimes(1);
    const onKey = vi.fn();
    document.addEventListener("keydown", onKey);
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(onKey).toHaveBeenCalledTimes(1);
    document.removeEventListener("keydown", onKey);
  });
});
