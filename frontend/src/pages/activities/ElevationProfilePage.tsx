import { useMemo, useRef, useState, useEffect, type ReactNode, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Check, Mountain } from "lucide-react";
import { ApiError, apiGet, type ActivityResponse, type ConfigResponse, type MapSegmentsResponse, type PlacesAlongResponse, type SegmentResponse, type SegmentTrackResponse, type TrackResponse } from "../../api/client";
import { Card } from "../../components/Card";
import { Problem } from "../../components/Problem";
import { useConfig } from "../../hooks/useConfig";
import { useStepParams } from "../../hooks/useStepParams";
import { t, type TextKey } from "../../i18n";
import { distWithUnit, elevationUnit, num, shortLength, toElevation } from "../../utils/format";
import { referencePoints, segmentPath } from "../segments/segmentModel";
import { DESCENT_CLASSES, GRADE_CLASSES, GRADE_CELL_M, SMOOTHING_M, climbCategory, climbs as findClimbs, gradeAt, profilePoints, shownColors, smooth, type Climb, type ProfilePoint } from "./elevationProfileModel";
import { BlockView, RouteView, type Block } from "./ElevationProfileViews";
import { ProfileCredits } from "./ProfileCredits";
import { climbName, endName, footName, loadPlacesShown, placeHits, savePlacesShown, titleEnds } from "./profilePlaces";
import { ProfileSegments } from "./ProfileSegments";
import { RouteMap } from "./RouteMap";
import { RouteMapSettings } from "./RouteMapSettings";
import { loadView, saveView, type MapSettings, type Views } from "./routeMapModel";
import { hitKey, segmentFor, segmentHits, type SegmentHit } from "./profileSegmentModel";
import { mergeSections, type TrackPoint } from "./trackModel";

/** Feiner als Karte und Verlauf laden, damit kurze steile Stücke nicht untergehen; reicht für gut fünf Stunden je Sekunde. */
const MAX_POINTS = 20_000;

/** „3D-Ansicht“ einer Aktivität (`/aktivitaeten/:id/3d`, ein Anstieg unter `/anstieg/:nr`). */
export function ActivityElevationPage() {
  const { id = "" } = useParams();
  const activity = useQuery({ queryKey: ["activities", "one", id], queryFn: () => apiGet<ActivityResponse>(`/activities/${id}`) });
  const track = useQuery({
    queryKey: ["activities", "track", id, MAX_POINTS],
    queryFn: () => apiGet<TrackResponse>(`/activities/${id}/track?max_points=${MAX_POINTS}`),
  });
  const points = useMemo(() => (track.data ? mergeSections(track.data.data.sections) : null), [track.data]);
  return (
    <ElevationPage
      name={activity.data?.data.title}
      points={points}
      error={activity.error ?? track.error}
      placesPath={`/activities/${id}/places`}
      activityId={id}
      parent={{ path: `/aktivitaeten/${id}`, label: "elevationProfile.back.activity", missing: "detail.notFound" }}
    />
  );
}

/** „3D-Ansicht“ eines Segments oder einer Strecke. */
export function SegmentElevationPage() {
  const { id = "" } = useParams();
  const kind = useLocation().pathname.startsWith("/strecken") ? "route" : "segment";
  const segment = useQuery({ queryKey: ["segments", "one", id], queryFn: () => apiGet<SegmentResponse>(`/segments/${id}`) });
  const track = useQuery({
    queryKey: ["segments", "track", id, MAX_POINTS],
    queryFn: () => apiGet<SegmentTrackResponse>(`/segments/${id}/track?max_points=${MAX_POINTS}`),
  });
  const points = useMemo(() => (track.data ? referencePoints(track.data.data) : null), [track.data]);
  const s = segment.data?.data;
  return (
    <ElevationPage
      name={s?.name}
      points={points}
      error={segment.error ?? track.error}
      placesPath={`/segments/${id}/places`}
      segmentId={id}
      block={s?.kind === "segment"}
      parent={{ path: segmentPath(kind, id), label: kind === "route" ? "elevationProfile.back.route" : "elevationProfile.back.segment", missing: "segment.notFound" }}
    />
  );
}

interface PageProps {
  /** Titel der Aktivität, des Segments oder der Strecke; fehlt, solange geladen wird. */
  name: string | undefined;
  /** `null`, solange der Track lädt. */
  points: TrackPoint[] | null;
  error?: Error | null;
  /** Endpunkt für Orte und Pässe entlang der Strecke. */
  placesPath: string;
  /** Gehört das Profil selbst zu einem Segment, fehlt es unter den Segmenten der Strecke. */
  segmentId?: string;
  activityId?: string;
  /** Ein Segment erscheint wie ein Anstieg als Block, ohne Balken der Segmente; seine Enden heißen nach seinem Namen („A - B“). */
  block?: boolean;
  parent: { path: string; label: TextKey; missing: TextKey };
}

/** Höhenprofil und Karte als Unterseite (#128, RFC-0020 „3D-Ansicht“): ganze Strecke oder, eine Ebene tiefer, ein Anstieg. */
function ElevationPage({ name, points, error, parent, block = false, ...rest }: PageProps) {
  const { nr } = useParams();
  const ends = useMemo(() => (block && name ? titleEnds(name) : null), [block, name]);
  const config = useConfig();
  const failed = error ?? config.error;
  if (!failed && name != null && points && points.length > 1 && config.data) {
    return <Profile {...rest} config={config.data.data} name={name} points={points} block={block} ends={ends} parent={parent} nr={nr} />;
  }
  const notFound = failed instanceof ApiError && failed.status === 404;
  return (
    <div className="grid grid-cols-1 gap-4">
      <Back {...parent} />
      {failed && !notFound ? <Problem error={failed} /> : <p className="text-muted">{t(notFound ? parent.missing : name == null || !points || points.length > 1 ? "state.loading" : "segment.profile.none")}</p>}
    </div>
  );
}

/** Dorthin zurück, woher man kam, an eigenen Schritten vorbei; direkt geöffnet zur übergeordneten Seite. */
function Back({ path, label }: { path: string; label: TextKey }) {
  const navigate = useNavigate();
  const state = useLocation().state as { from?: string; steps?: number } | null;
  const look = "flex w-fit items-center gap-1.5 text-sm text-muted hover:text-text";
  return state?.from ? (
    <button type="button" className={look} onClick={() => navigate(-1 - (state.steps ?? 0))}>
      <ArrowLeft size={14} aria-hidden />
      {t(label)}
    </button>
  ) : (
    <Link to={path} className={look}>
      <ArrowLeft size={14} aria-hidden />
      {t(label)}
    </Link>
  );
}

/** Höhe einer Ansicht, die allein steht, und der Karte über dem Profil. */
const TALL = "h-[clamp(320px,64dvh,720px)]";
const OVER_PROFILE = "h-[clamp(320px,54dvh,620px)]";

/** Sichtbare Ansichten in der Adresse; ohne Angabe gilt die gemerkte Wahl. */
const SHOW = { profil: { profile: true, map: false }, karte: { profile: false, map: true }, beide: { profile: true, map: true } } satisfies Record<string, Views>;
const showOf = (v: Views) => (v.profile ? (v.map ? "beide" : "profil") : "karte");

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
const NO_HITS: SegmentHit[] = [];
const SEGMENTS_PATH = "/map/segments?kind=segment";

interface ProfileProps extends Omit<PageProps, "name" | "points" | "error" | "block"> {
  config: ConfigResponse["data"];
  name: string;
  points: TrackPoint[];
  block: boolean;
  ends: [string, string] | null;
  /** Nummer des Anstiegs aus der Adresse, ab 1. */
  nr: string | undefined;
}

function Profile({ config, name, points, placesPath, segmentId, activityId, ends, block, parent, nr }: ProfileProps) {
  const [params, setParams] = useStepParams();
  const [named, setNamed] = useState(loadPlacesShown);
  const [stored] = useState(loadView);
  const [map, setMap] = useState(stored.map);
  const [lastHint, setLastHint] = useState(false);
  /** Ausgewählte Stelle der Strecke, in allen Ansichten dieselbe. */
  const [cursor, setCursor] = useState<number | null>(null);
  /** Überhöhung der Karte für den Ausschnitt `nr`; sonst gilt die Vorgabe. */
  const [height3d, setHeight3d] = useState<{ nr: string | undefined; value: number } | null>(null);
  const views: Views = SHOW[params.get("ansicht") as keyof typeof SHOW] ?? stored.views;
  const selected = nr == null ? null : Number(nr) - 1;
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
    enabled: hasPosition,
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
  const climb = selected == null ? null : climbs[selected];
  // Ohne Position gibt es keine Karte; die gemerkte Wahl bleibt für die nächste Aktivität
  const mapShown = views.map && hasPosition;
  const profileShown = views.profile || !hasPosition;
  // Nur, was zu sehen ist: Die Silhouette färbt Anstiege, Block und Karte die ganze Straße
  const colors = useMemo(() => {
    if (climb === undefined || pts.length < 2) return new Set<string>();
    const [from, to] = climb ? [climb.from, climb.to] : [0, pts.length - 1];
    const inProfile = climb || block ? [{ from, to }] : bare;
    return new Set([
      ...(mapShown ? shownColors(pts, ele, from, to, true) : []),
      ...(profileShown ? inProfile.flatMap((r) => shownColors(pts, ele, r.from, r.to, false)) : []),
    ]);
  }, [pts, ele, climb, bare, block, mapShown, profileShown]);
  // Balken nur für die ganze Strecke, ein Segment zeigt sich selbst
  const bars = !block && selected == null ? hits : NO_HITS;
  const marked = bars.find((h) => hitKey(bars, h) === params.get("segment")) ?? null;
  const home = `${parent.path}/3d`;

  if (pts.length < 2 || pts[pts.length - 1]!.d <= 0 || climb === undefined) {
    return (
      <div className="grid grid-cols-1 gap-4">
        {climb === undefined ? <Back path={home} label="elevationProfile.back" /> : <Back {...parent} />}
        <p className="text-muted">{t(climb === undefined ? "elevationProfile.climb.missing" : "segment.profile.none")}</p>
      </div>
    );
  }

  const toggle = (view: keyof Views) => {
    const next = { ...views, [view]: !views[view] };
    const last = !next.profile && !next.map;
    setLastHint(last);
    if (last) return;
    saveView(next, map);
    const p = new URLSearchParams(params);
    p.set("ansicht", showOf(next));
    setParams(p);
  };
  // Gehört zur Adresse, damit es nach „Zurück“ von der Segmentseite noch gilt, ist aber kein eigener Schritt
  const mark = (h: SegmentHit | null) => {
    const p = new URLSearchParams(params);
    if (h) p.set("segment", hitKey(bars, h));
    else p.delete("segment");
    setParams(p, { replace: true });
  };
  const climbSearch = params.has("ansicht") ? `?ansicht=${params.get("ansicht")}` : "";
  const mapSource = mapShown && map.terrain !== "none";
  const exaggeration = (height3d?.nr === nr ? height3d?.value : null) ?? (climb || block ? 1.5 : 3);
  const shared = { pts, ele, places, cursor, onCursor: setCursor };
  const changeMap = (m: MapSettings) => {
    setMap(m);
    saveView(views, m);
  };
  // Öffnet sich neu, sobald eine Quelle dazukommt
  const osm = mapSource && map.style === "osm";
  const sources = { vector: (mapSource && !osm) || found.length > 0, raster: osm ? config.map.attribution : null, heights: mapSource };
  const credits = (sources.vector || osm) && <ProfileCredits key={`${mapSource}-${mapShown}-${osm}`} {...sources} onMap={mapShown} />;
  const shown = climb ? climbBlock(climb) : block ? wholeBlock(pts, ele, start, finish) : null;
  return (
    <div className="grid grid-cols-1 gap-4">
      {climb ? <Back path={home} label="elevationProfile.back" /> : <Back {...parent} />}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-card-2">
            <Mountain size={22} aria-hidden />
          </span>
          <div className="min-w-[min(100%,14rem)] flex-1">
            <h1 className="text-2xl font-bold">{climb ? (climb.name ?? t("elevationProfile.climb.unnamed", { n: selected! + 1 })) : name}</h1>
            {climb ? <ClimbFacts climb={climb} pts={pts} /> : <p className="text-muted">{t("elevationProfile.pageSub")}</p>}
          </div>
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
        </div>

        {lastHint && (
          <p className="text-sm text-muted" role="status">
            {t("elevationProfile.view.last")}
          </p>
        )}

        <div className="flex w-full flex-col gap-2.5" data-testid="elevation-profile">
          {mapShown && (
            <Sized className={profileShown ? OVER_PROFILE : TALL}>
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
                    tileUrl={config.map.tile_url}
                    exaggeration={exaggeration}
                    segment={marked}
                    credits={credits}
                    controls={<RouteMapSettings settings={map} onChange={changeMap} exaggeration={exaggeration} onExaggeration={(value) => setHeight3d({ nr, value })} />}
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
            <Sized className={mapShown ? "h-[170px] shrink-0 sm:h-[190px]" : TALL}>
              {(size) => (
                <>
                  {shown ? <BlockView {...shared} {...size} flat={mapShown} block={shown} /> : <RouteView {...shared} {...size} flat={mapShown} climbs={climbs} start={start} finish={finish} highlight={marked} />}
                </>
              )}
            </Sized>
          )}
        </div>

        {own.error && !block && !climb && <Problem error={own.error} />}
        {bars.length > 0 && <Sized>{({ width }) => <ProfileSegments pts={pts} hits={bars} width={width} flat={mapShown && profileShown} selected={marked} onSelect={mark} activityId={activityId} />}</Sized>}

        {mapShown && <p className="text-xs text-muted">{t("elevationProfile.map.hint")}</p>}

        {named && hasPosition && found.length === 0 && (
          <p className="text-xs text-muted" role="status">
            {along.isPending ? (
              t("elevationProfile.places.loading")
            ) : along.error || along.data?.data.status === "unavailable" ? (
              t("elevationProfile.places.unavailable")
            ) : along.data?.data.status === "disabled" ? (
              t("elevationProfile.places.disabled")
            ) : (
              t("elevationProfile.places.none")
            )}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <Legend colors={colors} />
          {!mapShown && credits && <div className="ml-auto">{credits}</div>}
        </div>
        {climb?.category && <p className="text-xs text-muted">{t("elevationProfile.categoryNote")}</p>}
      </Card>
      {!climb && (
        <Card className="flex flex-col gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">{t("elevationProfile.climbs")}</h2>
          {climbs.length > 0 ? (
            <>
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {climbs.map((c, i) => (
                  <Link key={c.from} to={`${home}/anstieg/${i + 1}${climbSearch}`} state={{ from: "profile" }} className="rounded-lg border border-line bg-card-2 px-3 py-2 text-left text-sm hover:border-accent">
                    <span className="block font-semibold">{c.name ?? t("elevationProfile.climb.unnamed", { n: i + 1 })}</span>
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
                    <span className="block text-xs text-muted">{position(pts, c)}</span>
                  </Link>
                ))}
              </div>
              <p className="text-xs text-muted">{t("elevationProfile.categoryNote")}</p>
            </>
          ) : (
            <p className="text-sm text-muted">{t("elevationProfile.noClimbs")}</p>
          )}
        </Card>
      )}
    </div>
  );
}

/** Farben der Straße, bergauf und bergab je eine Zeile; nur Stufen, die zu sehen sind. */
function Legend({ colors }: { colors: ReadonlySet<string> }) {
  const rows = [
    { label: "elevationProfile.legend.up", classes: GRADE_CLASSES, first: 0 },
    { label: "elevationProfile.legend.down", classes: DESCENT_CLASSES, first: GRADE_CLASSES[0].below },
  ] as const;
  return (
    <div className="grid gap-1 text-xs text-muted">
      {rows.map(({ label, classes, first }) => {
        const shown = classes.map((c, i) => ({ ...c, from: i ? classes[i - 1]!.below : first })).filter((c) => colors.has(c.color));
        return (
          shown.length > 0 && (
            <div key={label} className="flex gap-x-3">
              <span className="w-14 shrink-0">{t(label)}</span>
              <ul className="flex flex-wrap gap-x-4 gap-y-1" aria-label={t(label)}>
                {shown.map((c) => (
                  <li key={c.color} className="flex items-center gap-1.5">
                    <span className="inline-block h-3 w-5 rounded-sm border border-line" style={{ background: c.color }} aria-hidden />
                    {c.from === 0
                      ? t("elevationProfile.legend.upTo", { to: c.below })
                      : c.below === Infinity
                        ? t("elevationProfile.legend.over", { from: c.from })
                        : t("elevationProfile.legend.range", { from: c.from, to: c.below })}
                  </li>
                ))}
              </ul>
            </div>
          )
        );
      })}
    </div>
  );
}

const position = (pts: readonly ProfilePoint[], c: Climb) => t("elevationProfile.climb.position", { from: distWithUnit(pts[c.from]!.d, 1), to: distWithUnit(pts[c.to]!.d, 1) });

/** Länge, Höhenunterschied und Steigung groß, darunter Kategorie, steilstes Stück und Lage. */
function ClimbFacts({ climb: c, pts }: { climb: Climb; pts: readonly ProfilePoint[] }) {
  const more = [
    c.category && t("elevationProfile.category", { category: c.category }),
    c.steepestPct != null && t("elevationProfile.climb.steepestShort", { length: shortLength(100), max: num(c.steepestPct, 1) }),
    position(pts, c),
  ];
  return (
    <>
      <p className="num text-lg font-semibold">
        {distWithUnit(c.lengthM, 1)} · {num(toElevation(c.heightM))} {elevationUnit()} · {t("elevationProfile.climb.average", { grade: num(c.gradePct, 1) })}
      </p>
      <p className="text-muted">{more.filter(Boolean).join(" · ")}</p>
    </>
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
