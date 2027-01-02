import { useEffect, useId, useState } from "react";
import { Info } from "lucide-react";
import { t } from "../../i18n";

/** So lange steht die Angabe anfangs offen; fünf Sekunden verlangt die OpenStreetMap Foundation mindestens. */
const OPEN_MS = 6000;

export interface Sources {
  /** Ruhige Karte oder Namen: Vektorkacheln von OpenFreeMap. */
  vector: boolean;
  /** Angabe zu den Bildkacheln aus `[maps] attribution`, wenn die volle Karte gezeigt wird. */
  raster: string | null;
  /** Höhen aus dem Copernicus-Modell. */
  heights: boolean;
}

/**
 * Quellen der Karte und der Namen hinter einem „i“ (RFC-0020 „Quellenangabe“): Beim Öffnen steht die Angabe kurz offen und
 * klappt dann von selbst oder beim ersten Griff in die Karte zu, wie es die Attribution Guidelines der OpenStreetMap
 * Foundation erlauben. Das „i“ zeigt jederzeit den vollen Wortlaut.
 */
export function ProfileCredits({ vector, raster, heights, onMap }: Sources & { onMap: boolean }) {
  const [state, setState] = useState<"brief" | "closed" | "full">("brief");
  const id = useId();
  useEffect(() => {
    const close = () => setState((s) => (s === "brief" ? "closed" : s));
    const timer = setTimeout(close, OPEN_MS);
    const grab = (e: PointerEvent) => {
      if ((e.target as Element | null)?.closest?.("canvas")) setState("closed");
    };
    document.addEventListener("pointerdown", grab, true);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerdown", grab, true);
    };
  }, []);
  const link = "underline hover:text-accent";
  const full = state === "full";
  return (
    <div className={`flex items-end justify-end gap-1.5 text-xs ${onMap ? `pointer-events-none absolute bottom-2 right-2 ${full ? "z-10 max-w-[min(26rem,calc(100%-1rem))]" : "sm:max-w-[calc(100%-11rem)]"}` : ""}`}>
      {state !== "closed" && (
        <p id={id} className={`pointer-events-auto rounded-lg ${onMap ? "border border-line bg-card px-2 py-1 shadow max-sm:absolute max-sm:bottom-12 max-sm:right-0 max-sm:w-max max-sm:max-w-[calc(100vw-5rem)]" : "py-1.5 text-muted"}`}>
          <a className={link} href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
            {t("elevationProfile.places.osm")}
          </a>
          {/* Ein anderer Kartendienst in der Konfiguration bringt seine eigene Angabe mit */}
          {raster && !/openstreetmap/i.test(raster) && `, ${raster}`}
          {vector && (
            <>
              {raster && ` (${t("elevationProfile.map.sourceMap")}), ${t("elevationProfile.map.sourceNames")}`}
              {raster ? " " : ", "}
              <a className={link} href="https://openfreemap.org" target="_blank" rel="noreferrer">
                {"OpenFreeMap"}
              </a>
              {", "}
              <a className={link} href="https://www.openmaptiles.org/" target="_blank" rel="noreferrer">
                {"© OpenMapTiles"}
              </a>
            </>
          )}
          {heights && (full ? <span className="mt-1 block">{t("elevationProfile.map.copernicus")}</span> : `, ${t("elevationProfile.map.copernicusShort")}`)}
        </p>
      )}
      <button
        type="button"
        aria-label={t("elevationProfile.credits")}
        aria-expanded={full}
        aria-controls={id}
        className="pointer-events-auto grid size-9 shrink-0 place-items-center rounded-full border border-line bg-card text-muted shadow hover:text-accent"
        onClick={() => setState(full ? "closed" : "full")}
      >
        <Info size={17} aria-hidden />
      </button>
    </div>
  );
}
