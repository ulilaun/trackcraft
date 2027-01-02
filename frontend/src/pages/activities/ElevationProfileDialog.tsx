import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { Maximize2, Minimize2 } from "lucide-react";
import { apiGet, type MapSegmentsResponse, type PlacesAlongResponse, type TrackResponse } from "../../api/client";
import { Dialog, secondaryButton } from "../../components/Dialog";
import { Problem } from "../../components/Problem";
import { t } from "../../i18n";
import { distWithUnit, elevationUnit, num, shortLength, toElevation } from "../../utils/format";
import {
  GRADE_CLASSES,
  SMOOTHING_MAX_M,
  SMOOTHING_STEP_M,
  climbs as findClimbs,
  loadProfileSmoothing,
  profilePoints,
  saveProfileSmoothing,
  smooth,
} from "./elevationProfileModel";
import { ElevationBand } from "./ElevationBand";
import { ClimbView, RouteView } from "./ElevationProfileViews";
import { fullscreenAvailable } from "./mapFullscreen";
import { climbName, loadPlacesShown, placeHits, savePlacesShown } from "./profilePlaces";
import { ProfileSegments } from "./ProfileSegments";
import { loadSegmentsShown, saveSegmentsShown, segmentFor, segmentHits, type SegmentHit } from "./profileSegmentModel";
import { mergeSections, type TrackPoint } from "./trackModel";

/** Feiner als Karte und Verlauf laden, damit kurze steile Stücke nicht untergehen; reicht für gut fünf Stunden je Sekunde. */
const MAX_POINTS = 20_000;

/** Höhenprofil einer Aktivität, lädt den Track in feinerer Auflösung. */
export function ActivityElevationProfile({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const track = useQuery({
    queryKey: ["activities", "track", id, MAX_POINTS],
    queryFn: () => apiGet<TrackResponse>(`/activities/${id}/track?max_points=${MAX_POINTS}`),
  });
  const points = useMemo(() => (track.data ? mergeSections(track.data.data.sections) : null), [track.data]);
  return <ElevationProfileDialog name={name} points={points} error={track.error} placesPath={`/activities/${id}/places`} onClose={onClose} />;
}

/** Höhenprofil als eigenes Fenster (#128, RFC-0020): ganze Strecke oder ein Anstieg, mit Glättung und Vollbild. */
export function ElevationProfileDialog({
  name,
  points,
  error,
  placesPath,
  segmentId,
  onClose,
}: {
  name: string;
  /** `null`, solange der Track lädt. */
  points: TrackPoint[] | null;
  error?: Error | null;
  /** Endpunkt für Orte und Pässe entlang der Strecke. */
  placesPath: string;
  /** Gehört das Profil selbst zu einem Segment, fehlt es unter den Segmenten der Strecke. */
  segmentId?: string;
  onClose: () => void;
}) {
  return (
    <Dialog
      wide
      title={t("elevationProfile.title", { name })}
      onClose={onClose}
      footer={
        <button type="button" className={secondaryButton} onClick={onClose}>
          {t("dialog.close")}
        </button>
      }
    >
      {error ? <Problem error={error} /> : points ? <Profile points={points} placesPath={placesPath} segmentId={segmentId} /> : <p className="text-muted">{t("state.loading")}</p>}
    </Dialog>
  );
}

/** Ein leerer Bestand, damit die Zeichnungen nicht bei jedem Mal neu rechnen. */
const NO_PLACES: PlacesAlongResponse["data"]["places"] = [];
const SEGMENTS_PATH = "/map/segments?kind=segment";

function Profile({ points, placesPath, segmentId }: { points: TrackPoint[]; placesPath: string; segmentId?: string }) {
  const [smoothing, setSmoothing] = useState(loadProfileSmoothing);
  const [selected, setSelected] = useState<number | null>(null);
  const [named, setNamed] = useState(loadPlacesShown);
  const [barsShown, setBarsShown] = useState(loadSegmentsShown);
  const [segment, setSegment] = useState<SegmentHit | null>(null);
  const [band, setBand] = useState(false);
  /** Überhöhung in 3D; `null`: Vorgabe je nach Ausschnitt. */
  const [height3d, setHeight3d] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const size = useSize(stage);
  const full = useFullscreen(box);
  const pts = useMemo(() => profilePoints(points), [points]);
  const ele = useMemo(() => smooth(pts, smoothing), [pts, smoothing]);
  const hasPosition = pts.some((p) => p.lat != null && p.lon != null);
  // Erst jetzt und nur, wenn eingeschaltet, fragt der Server nach Kacheln (RFC-0020)
  const along = useQuery({
    queryKey: ["places", "along", placesPath],
    queryFn: () => apiGet<PlacesAlongResponse>(placesPath),
    enabled: named && hasPosition,
    retry: false,
  });
  const found = named ? (along.data?.data.places ?? NO_PLACES) : NO_PLACES;
  const places = useMemo(() => placeHits(pts, ele, found), [pts, ele, found]);
  // Kommt vom eigenen Server; derselbe Bestand wie auf der Kartenseite
  const own = useQuery({
    queryKey: ["segments", "map", SEGMENTS_PATH],
    queryFn: () => apiGet<MapSegmentsResponse>(SEGMENTS_PATH),
    enabled: (named || barsShown) && hasPosition,
  });
  const hits = useMemo(() => segmentHits(pts, (own.data?.data.segments ?? []).filter((s) => s.id !== segmentId)), [pts, own.data, segmentId]);
  const bare = useMemo(() => findClimbs(pts), [pts]);
  const climbs = useMemo(() => bare.map((c) => ({ ...c, name: named ? climbName(pts, places, c.to, segmentFor(pts, hits, c)) : null })), [bare, pts, places, hits, named]);
  const marked = barsShown && segment && hits.includes(segment) ? segment : null;
  const climb = selected == null ? null : climbs[selected];

  if (pts.length < 2 || pts[pts.length - 1]!.d <= 0) return <p className="text-muted">{t("segment.profile.none")}</p>;

  const show3d = band && hasPosition;
  const exaggeration = height3d ?? (climb ? 3 : 6);
  const view = { pts, ele, smoothingM: smoothing, places, width: size.width, height: size.height };
  return (
    <div ref={box} className={`flex flex-col gap-3 bg-card text-text ${full.active ? "h-full overflow-y-auto p-4" : ""}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <label className="flex w-full min-w-0 items-center gap-2 sm:w-auto sm:max-w-sm sm:flex-1">
          <span>{t("elevationProfile.smoothing")}</span>
          <input
            type="range"
            className="min-w-0 flex-1 accent-(--tc-accent)"
            min={0}
            max={SMOOTHING_MAX_M}
            step={SMOOTHING_STEP_M}
            value={smoothing}
            aria-valuetext={smoothing ? shortLength(smoothing) : t("elevationProfile.smoothing.off")}
            onChange={(e) => {
              const v = Number(e.target.value);
              setSmoothing(v);
              saveProfileSmoothing(v);
            }}
          />
          <span className="num w-14 text-right">{smoothing ? shortLength(smoothing) : t("elevationProfile.smoothing.off")}</span>
        </label>
        {show3d && (
          <label className="flex w-full min-w-0 items-center gap-2 sm:w-auto sm:max-w-xs sm:flex-1">
            <span>{t("elevationProfile.exaggeration")}</span>
            <input
              type="range"
              className="min-w-0 flex-1 accent-(--tc-accent)"
              min={1}
              max={15}
              value={exaggeration}
              aria-valuetext={t("elevationProfile.exaggeration.value", { factor: exaggeration })}
              onChange={(e) => setHeight3d(Number(e.target.value))}
            />
            <span className="num w-8 text-right">{t("elevationProfile.exaggeration.value", { factor: exaggeration })}</span>
          </label>
        )}
        {hasPosition && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={named}
              onChange={(e) => {
                setNamed(e.target.checked);
                savePlacesShown(e.target.checked);
              }}
            />
            {t("elevationProfile.places")}
          </label>
        )}
        {hasPosition && !show3d && !climb && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={barsShown}
              onChange={(e) => {
                setBarsShown(e.target.checked);
                saveSegmentsShown(e.target.checked);
              }}
            />
            {t("elevationProfile.segments")}
          </label>
        )}
        <span className="hidden flex-1 sm:block" />
        {hasPosition && (
          <div className="flex overflow-hidden rounded-lg border border-line" role="group" aria-label={t("elevationProfile.view")}>
            {[false, true].map((v) => (
              <button key={String(v)} type="button" aria-pressed={band === v} className={`px-3 py-1.5 ${band === v ? "bg-accent text-white" : "bg-card-2 hover:text-accent"}`} onClick={() => setBand(v)}>
                {t(v ? "elevationProfile.view.band" : "elevationProfile.view.profile")}
              </button>
            ))}
          </div>
        )}
        {climb && (
          <button type="button" className={secondaryButton} onClick={() => {
              setSelected(null);
              setHeight3d(null);
            }}>
            {t("elevationProfile.whole")}
          </button>
        )}
        {fullscreenAvailable() && (
          <button type="button" className={`${secondaryButton} inline-flex items-center gap-1.5`} onClick={full.toggle}>
            {full.active ? <Minimize2 size={15} aria-hidden /> : <Maximize2 size={15} aria-hidden />}
            {t(full.active ? "map.fullscreenLeave" : "map.fullscreenEnter")}
          </button>
        )}
      </div>

      <div ref={stage} className={`w-full overflow-hidden ${full.active ? "min-h-[320px] flex-1" : "h-[min(56dvh,520px)] min-h-[320px]"}`} data-testid="elevation-profile">
        {size.width > 0 && (show3d ? <ElevationBand key={selected ?? "all"} {...view} climb={climb ?? null} climbs={climbs} exaggeration={exaggeration} /> : climb ? <ClimbView {...view} climb={climb} /> : <RouteView {...view} climbs={climbs} highlight={marked} />)}
      </div>

      {barsShown && hasPosition && !show3d && !climb && size.width > 0 && (
        own.error ? <Problem error={own.error} /> : own.data ? <ProfileSegments pts={pts} hits={hits} width={size.width} selected={marked} onSelect={setSegment} /> : <p className="text-xs text-muted">{t("state.loading")}</p>
      )}

      {show3d && <p className="text-xs text-muted">{t("elevationProfile.band.hint")}</p>}

      {named && hasPosition && (
        <p className="text-xs text-muted" role="status">
          {along.isPending ? (
            t("elevationProfile.places.loading")
          ) : along.error || along.data?.data.status === "unavailable" ? (
            t("elevationProfile.places.unavailable")
          ) : along.data?.data.status === "disabled" ? (
            t("elevationProfile.places.disabled")
          ) : places.length === 0 ? (
            t("elevationProfile.places.none")
          ) : (
            <Attribution />
          )}
        </p>
      )}

      {(climbs.length > 0 || show3d) && (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted" aria-label={t("elevationProfile.legend")}>
            {GRADE_CLASSES.map((c, i) => {
              const from = i ? GRADE_CLASSES[i - 1]!.below : 0;
              const text = i === 0 ? t("elevationProfile.legend.upTo", { to: c.below }) : c.below === Infinity ? t("elevationProfile.legend.over", { from }) : t("elevationProfile.legend.range", { from, to: c.below });
              return (
                <li key={c.color} className="flex items-center gap-1.5">
                  <span className="inline-block h-3 w-5 rounded-sm border border-line" style={{ background: c.color }} aria-hidden />
                  {text}
                </li>
              );
            })}
            {show3d && (
              <li className="flex items-center gap-1.5">
                <span className="inline-block h-3 w-5 rounded-sm border border-line" style={{ background: "var(--tc-grade-down)" }} aria-hidden />
                {t("elevationProfile.legend.down")}
              </li>
            )}
          </ul>
      )}
      {climbs.length > 0 ? (
        <>
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">{t("elevationProfile.climbs")}</h3>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {climbs.map((c, i) => (
                <button
                  key={c.from}
                  type="button"
                  aria-pressed={i === selected}
                  className={`rounded-lg border bg-card-2 px-3 py-2 text-left text-sm hover:border-selected ${i === selected ? "tc-selected border-selected" : "border-line"}`}
                  onClick={() => {
                    setSelected(i === selected ? null : i);
                    setHeight3d(null);
                    // auf dem Handy liegt die Liste unter dem Bild
                    stage.current?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
                  }}
                >
                  {c.name && <span className="block font-semibold">{c.name}</span>}
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="num font-semibold">
                      {distWithUnit(c.lengthM, 1)} · {num(toElevation(c.heightM))} {elevationUnit()}
                    </span>
                    {c.category && <span className="text-xs text-muted">{t("elevationProfile.category", { category: c.category })}</span>}
                  </span>
                  <span className="block text-xs text-muted">
                    {t(c.steepestPct == null ? "elevationProfile.climb.average" : "elevationProfile.climb.steepest", {
                      grade: num(c.gradePct, 1),
                      max: num(c.steepestPct ?? 0, 1),
                      length: shortLength(100),
                    })}
                  </span>
                  <span className="block text-xs text-muted">
                    {t("elevationProfile.climb.position", { from: distWithUnit(pts[c.from]!.d, 1), to: distWithUnit(pts[c.to]!.d, 1) })}
                  </span>
                </button>
              ))}
            </div>
          </section>
          <p className="text-xs text-muted">{t("elevationProfile.categoryNote")}</p>
        </>
      ) : (
        <p className="text-sm text-muted">{t("elevationProfile.noClimbs")}</p>
      )}
    </div>
  );
}

/** Quellenangabe, wie sie OpenFreeMap, OpenMapTiles und OpenStreetMap verlangen. */
function Attribution() {
  const link = "underline hover:text-text";
  return (
    <>
      {t("elevationProfile.places.source")}{" "}
      <a className={link} href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">
        {t("elevationProfile.places.osm")}
      </a>
      {", "}
      <a className={link} href="https://openfreemap.org" target="_blank" rel="noreferrer">
        {"OpenFreeMap"}
      </a>
      {", "}
      <a className={link} href="https://www.openmaptiles.org/" target="_blank" rel="noreferrer">
        {"© OpenMapTiles"}
      </a>
    </>
  );
}

function useSize(ref: RefObject<HTMLDivElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setSize({ width: Math.floor(e!.contentRect.width), height: Math.floor(e!.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

/** Vollbild für `ref`; Escape beendet dann nur das Vollbild und schließt nicht zugleich das Fenster. */
function useFullscreen(ref: RefObject<HTMLDivElement | null>): { active: boolean; toggle: () => void } {
  const [active, setActive] = useState(false);
  useEffect(() => {
    const changed = () => setActive(document.fullscreenElement != null && document.fullscreenElement === ref.current);
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && document.fullscreenElement) e.stopPropagation();
    };
    document.addEventListener("fullscreenchange", changed);
    window.addEventListener("keydown", escape, true);
    return () => {
      document.removeEventListener("fullscreenchange", changed);
      window.removeEventListener("keydown", escape, true);
    };
  }, [ref]);
  const toggle = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void ref.current?.requestFullscreen().catch(() => {});
  };
  return { active, toggle };
}
