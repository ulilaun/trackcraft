import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Maximize2, Minimize2 } from "lucide-react";
import { apiGet, type MapSegmentsResponse, type PlacesAlongResponse, type TrackResponse } from "../../api/client";
import { Dialog, secondaryButton } from "../../components/Dialog";
import { dialogStep } from "../../components/dialogHistory";
import { Problem } from "../../components/Problem";
import { t } from "../../i18n";
import { distWithUnit, elevationUnit, num, shortLength, toElevation } from "../../utils/format";
import { DOWNHILL_COLOR, GRADE_CLASSES, GRADE_CELL_M, SMOOTHING_M, climbCategory, climbs as findClimbs, gradeAt, profilePoints, smooth, type Climb, type ProfilePoint } from "./elevationProfileModel";
import { BlockView, RouteView, type Block } from "./ElevationProfileViews";
import { fullscreenAvailable } from "./mapFullscreen";
import { climbName, endName, footName, loadPlacesShown, placeHits, savePlacesShown, titleEnds } from "./profilePlaces";
import { ProfileSegments } from "./ProfileSegments";
import { RouteMap } from "./RouteMap";
import { RouteMapSettings } from "./RouteMapSettings";
import { loadView, saveView, type MapSettings, type Views } from "./routeMapModel";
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

/** Höhenprofil als eigenes Fenster (#128, RFC-0020): ganze Strecke oder ein Anstieg, auch im Vollbild. */
export function ElevationProfileDialog({
  name,
  points,
  error,
  placesPath,
  segmentId,
  block = false,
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
  /** Ein Segment erscheint wie ein Anstieg als Block, ohne Auswahl „Segmente“; seine Enden heißen nach seinem Namen („A - B“). */
  block?: boolean;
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
      {error ? <Problem error={error} /> : points ? <Profile points={points} placesPath={placesPath} segmentId={segmentId} ends={block ? titleEnds(name) : null} block={block} /> : <p className="text-muted">{t("state.loading")}</p>}
    </Dialog>
  );
}

/** Höhe einer Ansicht, die allein steht. */
const TALL = "h-[min(56dvh,520px)] min-h-[320px]";

/** Misst seinen Platz und gibt ihn an die Zeichnung weiter. */
function Sized({ className = "", children }: { className?: string; children: (size: { width: number; height: number }) => ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const size = useSize(ref);
  return (
    <div ref={ref} className={`relative w-full overflow-hidden ${className}`}>
      {size.width > 0 && children(size)}
    </div>
  );
}

/** Ein leerer Bestand, damit die Zeichnungen nicht bei jedem Mal neu rechnen. */
const NO_PLACES: PlacesAlongResponse["data"]["places"] = [];
const SEGMENTS_PATH = "/map/segments?kind=segment";

function Profile({ points, placesPath, segmentId, ends, block }: { points: TrackPoint[]; placesPath: string; segmentId?: string; ends: [string, string] | null; block: boolean }) {
  const [selected, setSelected] = useState<number | null>(null);
  const [named, setNamed] = useState(loadPlacesShown);
  const [barsShown, setBarsShown] = useState(() => !block && loadSegmentsShown());
  const [segment, setSegment] = useState<SegmentHit | null>(null);
  const [{ views, map }, setView] = useState(loadView);
  const [lastHint, setLastHint] = useState(false);
  /** Ausgewählte Stelle der Strecke, in allen Ansichten dieselbe. */
  const [cursor, setCursor] = useState<number | null>(null);
  /** Überhöhung der Karte; `null`: Vorgabe je nach Ausschnitt. */
  const [height3d, setHeight3d] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const full = useFullscreen(box);
  const pts = useMemo(() => profilePoints(points), [points]);
  const ele = useMemo(() => smooth(pts, SMOOTHING_M), [pts]);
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
  const climbs = useMemo(
    () =>
      bare.map((c) => {
        if (!named) return c;
        const name = climbName(pts, ele, found, places, c.to, segmentFor(pts, hits, c));
        const foot = footName(pts, ele, found, c.from);
        return { ...c, name, foot: foot === name ? null : foot };
      }),
    [bare, pts, ele, found, places, hits, named],
  );
  const [start, finish] = useMemo(
    () => (named && pts.length ? [endName(pts, ele, 0, found, ends?.[0] ?? null), endName(pts, ele, pts.length - 1, found, ends?.[1] ?? null)] : [null, null]),
    [named, pts, ele, found, ends],
  );
  const marked = barsShown && segment && hits.includes(segment) ? segment : null;
  const climb = selected == null ? null : climbs[selected];

  if (pts.length < 2 || pts[pts.length - 1]!.d <= 0) return <p className="text-muted">{t("segment.profile.none")}</p>;

  const change = (next: { views?: Views; map?: MapSettings }) => {
    const v = { views: next.views ?? views, map: next.map ?? map };
    setView(v);
    saveView(v.views, v.map);
  };
  const toggle = (name: keyof Views) => {
    const next = { ...views, [name]: !views[name] };
    const last = !next.profile && !next.map;
    setLastHint(last);
    if (last) return;
    change({ views: next });
    // Zurück ändert nur die Ansichten; Einstellungen der Karte von dazwischen bleiben
    const show = (v: Views) => {
      setLastHint(false);
      setView((cur) => ({ ...cur, views: v }));
      saveView(v, loadView().map);
    };
    dialogStep(() => show(views), () => show(next));
  };
  /** Einziger Weg, den gezeigten Ausschnitt zu wechseln: ein Anstieg oder mit `null` die ganze Strecke. */
  const select = (i: number | null) => {
    const show = (to: number | null) => {
      setSelected(to);
      setHeight3d(null);
      setCursor(null);
    };
    if (i === selected) return;
    show(i);
    dialogStep(() => show(selected), () => show(i));
  };
  // Ohne Position gibt es keine Karte; die gemerkte Wahl bleibt für die nächste Aktivität
  const mapShown = views.map && hasPosition;
  const mapSource = mapShown && map.terrain !== "none";
  const profileShown = views.profile || !hasPosition;
  const exaggeration = height3d ?? (climb || block ? 1.5 : 3);
  const shared = { pts, ele, places, cursor, onCursor: setCursor };
  const shown = climb ? climbBlock(climb) : block ? wholeBlock(pts, ele, start, finish) : null;
  return (
    <div ref={box} className={`flex flex-col gap-3 bg-card text-text ${full.active ? "h-full overflow-y-auto p-4" : ""}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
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
        {hasPosition && !block && profileShown && !climb && (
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
          <div className="flex items-center gap-2" role="group" aria-label={t("elevationProfile.view")}>
            <span aria-hidden>{t("elevationProfile.view")}</span>
            <span className="flex overflow-hidden rounded-lg border border-line">
              {(["profile", "map"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={views[v]}
                  className={`inline-flex min-h-9 items-center gap-1.5 px-3 [&+&]:border-l [&+&]:border-line ${views[v] ? "bg-accent text-white" : "bg-card-2 hover:text-accent"}`}
                  onClick={() => toggle(v)}
                >
                  <span className="grid size-3.5 place-items-center rounded-[3px] border border-current" aria-hidden>
                    {views[v] && <Check size={11} strokeWidth={4} />}
                  </span>
                  {t(`elevationProfile.view.${v}`)}
                </button>
              ))}
            </span>
          </div>
        )}
        {climb && (
          <button type="button" className={secondaryButton} onClick={() => select(null)}>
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

      {lastHint && (
        <p className="text-sm text-muted" role="status">
          {t("elevationProfile.view.last")}
        </p>
      )}

      <div ref={stage} className={`flex w-full flex-col gap-2.5 ${full.active ? "flex-1" : ""}`} data-testid="elevation-profile">
        {mapShown && (
          <Sized className={full.active ? "min-h-[320px] flex-1" : profileShown ? "h-[min(50dvh,440px)] min-h-[320px]" : TALL}>
            {(size) => (
              <>
                <RouteMap
                  {...shared}
                  {...size}
                  climb={climb ?? null}
                  climbs={climbs}
                  all={block}
                  start={start}
                  finish={finish}
                  settings={map}
                  exaggeration={exaggeration}
                  controls={<RouteMapSettings settings={map} onChange={(m) => change({ map: m })} exaggeration={exaggeration} onExaggeration={setHeight3d} />}
                />
                {!profileShown && cursor != null && (
                  <p data-testid="map-tip" className="num pointer-events-none absolute right-2 top-2 rounded-lg border border-line bg-card px-2 py-1 text-xs shadow">
                    {distWithUnit(pts[cursor]!.d)} · {num(toElevation(ele[cursor]!))} {elevationUnit()} · {num(gradeAt(pts, ele, cursor, GRADE_CELL_M / 2), 1)} %
                  </p>
                )}
              </>
            )}
          </Sized>
        )}
        {profileShown && (
          <Sized className={mapShown ? "h-[170px] shrink-0 sm:h-[190px]" : full.active ? "min-h-[320px] flex-1" : TALL}>
            {(size) => (
              <>
                {shown ? <BlockView {...shared} {...size} flat={mapShown} block={shown} /> : <RouteView {...shared} {...size} flat={mapShown} climbs={climbs} start={start} finish={finish} highlight={marked} />}
              </>
            )}
          </Sized>
        )}
      </div>

      {barsShown && hasPosition && profileShown && !climb && (
        own.error ? <Problem error={own.error} /> : own.data ? <Sized>{({ width }) => <ProfileSegments pts={pts} hits={hits} width={width} selected={marked} onSelect={setSegment} />}</Sized> : <p className="text-xs text-muted">{t("state.loading")}</p>
      )}

      {mapShown && <p className="text-xs text-muted">{t("elevationProfile.map.hint")}</p>}

      {named && hasPosition && !(mapSource && found.length > 0) && (
        <p className="text-xs text-muted" role="status">
          {along.isPending ? (
            t("elevationProfile.places.loading")
          ) : along.error || along.data?.data.status === "unavailable" ? (
            t("elevationProfile.places.unavailable")
          ) : along.data?.data.status === "disabled" ? (
            t("elevationProfile.places.disabled")
          ) : found.length === 0 ? (
            t("elevationProfile.places.none")
          ) : (
            <Attribution source={t("elevationProfile.places.source")} />
          )}
        </p>
      )}
      {mapSource && (
        <p className="text-xs text-muted">
          <Attribution source={t("elevationProfile.map.source")} />. {t("elevationProfile.map.copernicus")}
        </p>
      )}

      {(climbs.length > 0 || mapShown || block) && (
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
            <li className="flex items-center gap-1.5">
              <span className="inline-block h-3 w-5 rounded-sm border border-line" style={{ background: DOWNHILL_COLOR }} aria-hidden />
              {t("elevationProfile.legend.down")}
            </li>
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
                    select(i === selected ? null : i);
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

const climbBlock = (c: Climb): Block => ({
  from: c.from,
  to: c.to,
  foot: c.foot ?? t("elevationProfile.foot"),
  top: c.name ?? t("elevationProfile.summit"),
  category: c.category,
  positioned: true,
});

/** Das ganze Segment; eine Kategorie bekommt es nur, wenn es im Schnitt wie ein Anstieg steigt. */
function wholeBlock(pts: readonly ProfilePoint[], ele: readonly number[], start: string | null, finish: string | null): Block {
  const to = pts.length - 1;
  const lengthM = pts[to]!.d - pts[0]!.d;
  const gradePct = ((ele[to]! - ele[0]!) / lengthM) * 100;
  return {
    from: 0,
    to,
    foot: start ?? t("elevationProfile.start"),
    top: finish ?? t("elevationProfile.finish"),
    category: gradePct >= 3 ? climbCategory(lengthM, gradePct) : null,
    positioned: false,
  };
}

/** Quellenangabe, wie sie OpenFreeMap, OpenMapTiles und OpenStreetMap verlangen. */
function Attribution({ source }: { source: string }) {
  const link = "underline hover:text-text";
  return (
    <>
      {source}{" "}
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
