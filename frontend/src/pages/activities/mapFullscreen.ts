import L from "leaflet";
import { t } from "../../i18n";

const SVG = (paths: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ENTER = SVG('<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>');
const LEAVE = SVG('<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>');

/**
 * Vollbild lohnt nur, wo der Browser es kann und der Bildschirm nicht ohnehin schon handygroß ist (#89, Uli: auf dem
 * Handy nicht). Gemessen am Bildschirm, nicht am Fenster, damit Drehen oder ein schmales Desktopfenster nichts ändert.
 */
export function fullscreenAvailable(): boolean {
  if (typeof document === "undefined" || !document.fullscreenEnabled) return false;
  const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  return !(coarse && Math.min(window.screen.width, window.screen.height) < 600);
}

/**
 * Knopf ⛶ unter den Zoom-Knöpfen (#89): schaltet `target` (Vorgabe: die Karte selbst) per Fullscreen-API in den
 * Vollbildmodus und zurück; Escape beendet ihn über den Browser. Danach rechnet Leaflet die Größe neu
 * und zeigt denselben Ausschnitt wie vorher, nur größer bzw. kleiner.
 * Ohne Vollbild-Unterstützung (oder auf dem Handy) erscheint kein Knopf.
 */
export function addFullscreenControl(map: L.Map, target: HTMLElement = map.getContainer()): void {
  if (!fullscreenAvailable()) return;
  let button: HTMLAnchorElement | null = null;
  const active = () => document.fullscreenElement === target;
  const show = () => {
    if (!button) return;
    const label = t(active() ? "map.fullscreenLeave" : "map.fullscreenEnter");
    button.innerHTML = active() ? LEAVE : ENTER;
    button.title = label;
    button.setAttribute("aria-label", label);
  };
  // Zuletzt gezeigter Ausschnitt; beim Umschalten wieder eingepasst, sonst bliebe nur die Mitte und die Spur wirkte im
  // Vollbild winzig. Escape geht am Knopf vorbei, darum über `moveend` statt beim Klick gemerkt.
  let view: L.LatLngBounds | null = null;
  // Ohne sichtbare Fläche (Container ausgeblendet oder noch nicht ausgelegt) ist der Ausschnitt nur ein Punkt, daraus
  // lässt sich kein Zoom berechnen: 0/0 ergibt NaN und Leaflet wirft „Invalid LatLng object“.
  const visible = () => {
    const { x, y } = map.getSize();
    return x > 0 && y > 0;
  };
  const remember = () => {
    if (visible()) view = map.getBounds();
  };
  try {
    remember();
  } catch {
    // Karte hat noch keine Ansicht, das erste `moveend` liefert sie.
  }
  map.on("moveend", remember);
  let on = false;
  const changed = () => {
    if (active() === on) return; // anderes Element wechselte ins oder aus dem Vollbild
    on = active();
    show();
    const before = view;
    map.invalidateSize({ pan: false });
    if (before?.isValid() && visible()) map.fitBounds(before, { animate: false });
  };
  // Escape im Vollbild gehört dem Browser, nicht dem umgebenden Dialog (der sonst gleich mit schlösse).
  const escape = (e: KeyboardEvent) => {
    if (e.key === "Escape" && active()) e.stopPropagation();
  };
  const Control = L.Control.extend({
    onAdd() {
      const bar = L.DomUtil.create("div", "leaflet-bar leaflet-control tc-map-fullscreen");
      button = L.DomUtil.create("a", "", bar) as HTMLAnchorElement;
      button.href = "#";
      button.setAttribute("role", "button");
      L.DomEvent.disableClickPropagation(bar);
      L.DomEvent.on(button, "click", (ev) => {
        L.DomEvent.preventDefault(ev);
        if (active()) void document.exitFullscreen().catch(() => {});
        else void target.requestFullscreen().catch(() => {});
      });
      show();
      return bar;
    },
  });
  new Control({ position: "topleft" }).addTo(map);
  document.addEventListener("fullscreenchange", changed);
  window.addEventListener("keydown", escape, true);
  // `map.remove()` ruft kein `onRemove` der Steuerelemente auf, feuert aber `unload`.
  map.once("unload", () => {
    document.removeEventListener("fullscreenchange", changed);
    window.removeEventListener("keydown", escape, true);
    map.off("moveend", remember);
    if (active()) void document.exitFullscreen().catch(() => {});
    button = null;
  });
}
