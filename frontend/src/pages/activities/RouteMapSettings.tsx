// „Einstellungen“ in der Karte der 3D-Ansicht (#128, RFC-0020): Gelände, Strecke und Überhöhung, wie die Ebenen einer Landkarte.
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { SlidersHorizontal } from "lucide-react";
import { t, type TextKey } from "../../i18n";
import { num } from "../../utils/format";
import type { MapSettings, MapStyle, Terrain, TrackStyle } from "./routeMapModel";

interface Option<T> {
  value: T;
  label: TextKey;
  picture: ReactNode;
}

const GRID = <path stroke="var(--tc-muted)" strokeOpacity={0.6} d="M0 12h72M0 25h72M0 38h72M14 0v50M28 0v50M43 0v50M58 0v50" />;
const PLAIN = <path fill="var(--tc-card-2)" d="M0 0h72v50H0z" />;
const TERRAINS: Option<Terrain>[] = [
  { value: "none", label: "elevationProfile.map.terrain.none", picture: <>{PLAIN}{GRID}</> },
  {
    value: "flat",
    label: "elevationProfile.map.terrain.flat",
    picture: (
      <>
        <path className="fill-[#dfe9d9] dark:fill-[#2f4a50]" d="M0 0h72v50H0z" />
        <path className="fill-[#9fcbe6] dark:fill-[#17385c]" d="M0 0h30Q26 12 14 17T0 30z" />
        <path className="stroke-white dark:stroke-[#8fa0ba]" fill="none" strokeWidth={3} d="M8 50Q20 34 38 33T72 12M38 33 46 50" />
      </>
    ),
  },
  {
    value: "relief",
    label: "elevationProfile.map.terrain.relief",
    picture: (
      <>
        <path className="fill-[#d5e6f3] dark:fill-[#182742]" d="M0 0h72v50H0z" />
        <path className="fill-[#a9b8a4] dark:fill-[#44586b]" d="M0 40 20 13 33 28 47 8 72 38V50H0z" />
        <path className="fill-[#7f9080] dark:fill-[#2c3d50]" d="M20 13 33 28 27 42 17 30zM47 8 72 38 50 42 43 26z" />
      </>
    ),
  },
];
const STYLES: Option<MapStyle>[] = [
  { value: "calm", label: "elevationProfile.map.style.calm", picture: TERRAINS[1]!.picture },
  {
    value: "osm",
    label: "elevationProfile.map.style.osm",
    picture: (
      <>
        <path fill="#f2efe9" d="M0 0h72v50H0z" />
        <path fill="#add19e" d="M46 0h26v22L56 28z" />
        <path fill="#aad3df" d="M0 0h30Q26 12 14 17T0 30z" />
        <path fill="none" stroke="#fcd6a4" strokeWidth={4} d="M8 50Q20 34 38 33T72 12" />
        <path fill="none" stroke="#e892a2" strokeWidth={3} d="M38 33 46 50" />
        <path fill="#555" d="M50 38h15v2H50zM20 24h12v2H20z" />
      </>
    ),
  },
];
const TRACKS: Option<TrackStyle>[] = [
  {
    value: "flat",
    label: "elevationProfile.map.track.flat",
    picture: (
      <>
        {PLAIN}
        <g fill="none" strokeLinecap="round">
          <path stroke="var(--tc-profile-rim)" strokeWidth={7} d="M10 39Q20 12 35 26T62 12" />
          <path stroke="var(--tc-grade-3)" strokeWidth={4} d="M10 39Q20 12 35 26T62 12" />
        </g>
      </>
    ),
  },
  {
    value: "3d",
    label: "elevationProfile.map.track.3d",
    picture: (
      <>
        {PLAIN}
        <path fill="var(--tc-profile-bottom)" d="M10 31Q20 10 35 20T62 7V30Q46 46 35 38T10 44z" />
        <path fill="none" stroke="var(--tc-grade-3)" strokeWidth={5} strokeLinecap="round" d="M10 31Q20 10 35 20T62 7" />
      </>
    ),
  },
];

/** Auswahl aus Kacheln mit kleinem Bild. */
function Tiles<T extends string>({ title, options, value, onChange }: { title: string; options: Option<T>[]; value: T; onChange: (v: T) => void }) {
  return (
    <div role="group" aria-label={title}>
      <p className="mb-1 font-semibold">{title}</p>
      <div className="flex gap-2">
        {options.map((o) => (
          <button key={o.value} type="button" aria-pressed={o.value === value} className={`w-14 sm:w-[72px] ${o.value === value ? "font-semibold text-accent" : "hover:text-accent"}`} onClick={() => onChange(o.value)}>
            <svg viewBox="0 0 72 50" aria-hidden className={`mb-0.5 block w-full rounded-lg border-2 ${o.value === value ? "border-accent" : "border-line"}`}>
              {o.picture}
            </svg>
            {t(o.label)}
          </button>
        ))}
      </div>
    </div>
  );
}

export function RouteMapSettings({
  settings,
  onChange,
  exaggeration,
  onExaggeration,
}: {
  settings: MapSettings;
  onChange: (s: MapSettings) => void;
  exaggeration: number;
  onExaggeration: (v: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) setOpen(false);
    };
    // Escape schließt die Einstellungen
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open]);
  const factor = t("elevationProfile.exaggeration.value", { factor: num(exaggeration, 1) });
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-line bg-card px-3 text-sm font-semibold shadow-md hover:text-accent ${open ? "text-accent" : ""}`}
        onClick={() => setOpen(!open)}
      >
        <SlidersHorizontal size={18} aria-hidden />
        {t("elevationProfile.map.settings")}
      </button>
      {open && (
        <div ref={panel} id={id} role="group" aria-label={t("elevationProfile.map.settings")} className="absolute bottom-full left-0 mb-2 grid max-h-[calc(var(--map-height)-5rem)] gap-2 overflow-y-auto rounded-xl border border-line bg-card p-2.5 text-[13px] shadow-lg sm:gap-3 sm:p-3">
          <Tiles title={t("elevationProfile.map.terrain")} options={TERRAINS} value={settings.terrain} onChange={(terrain) => onChange({ ...settings, terrain })} />
          {settings.terrain !== "relief" && <Tiles title={t("elevationProfile.map.track")} options={TRACKS} value={settings.track} onChange={(track) => onChange({ ...settings, track })} />}
          {settings.terrain !== "none" && <Tiles title={t("elevationProfile.map.style")} options={STYLES} value={settings.style} onChange={(style) => onChange({ ...settings, style })} />}
          {(settings.terrain === "relief" || settings.track === "3d") && (
            <label>
              <span className="font-semibold">
                {t("elevationProfile.exaggeration")} <span className="num">{factor}</span>
              </span>
              <input type="range" className="block h-7 w-full accent-(--tc-accent)" min={1} max={8} step={0.5} value={exaggeration} aria-valuetext={factor} onChange={(e) => onExaggeration(Number(e.target.value))} />
            </label>
          )}
        </div>
      )}
    </>
  );
}
