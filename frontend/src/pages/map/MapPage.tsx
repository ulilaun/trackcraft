import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigationType } from "react-router-dom";
import { ChevronRight, Maximize } from "lucide-react";
import { apiGet, type MapActivitiesResponse, type MapSegmentsResponse, type SportClass } from "../../api/client";
import { Card } from "../../components/Card";
import { PeriodButton } from "../../components/PeriodButton";
import { Problem } from "../../components/Problem";
import { SportFilterPill } from "../../components/SportFilterPill";
import { ActivitySportIcon, SportIcon } from "../../components/SportIcon";
import { useConfig } from "../../hooks/useConfig";
import { useStepParams } from "../../hooks/useStepParams";
import { t, tn, type TextKey } from "../../i18n";
import { dateOnly, distWithUnit, duration, localDate, num } from "../../utils/format";
import { PeriodFilter, usePickedSeason } from "../activities/PeriodFilter";
import { segmentPath } from "../segments/segmentModel";
import { CONTENTS, inView, mapPath, readMap, sportsFor, toShape, withContent, writeMap, type Box, type MapSelection, type MapView, type Shape } from "./mapModel";
import { OverviewMap } from "./OverviewMap";

/** So viele Einträge zeigt die Liste auf einmal. */
const LIST_STEP = 100;
const VIEWS: MapView[] = ["overview", "heatmap"];
const CONTENT_KEY = { activities: "nav.activities", segments: "nav.segments", routes: "nav.routes" } as const;

interface Picked {
  ids: ReadonlySet<string>;
  first: boolean;
}

/** Letzte Auswahl samt Eintrag im Verlauf, nur im Speicher: nach „Zurück“ aus einer Aktivität ist sie noch da (RFC-0020). */
let lastPicked: { entry: string; picked: Picked } | null = null;

interface Entry {
  id: string;
  to: string;
  title: string;
  icon: ReactNode;
  details: string;
}

/** Seite Karte (#113, RFC-0020): alle Aktivitäten, Segmente oder Strecken auf einer Karte, daneben die Einträge im Ausschnitt. */
export function MapPage() {
  const [params, setParams] = useStepParams();
  const config = useConfig();
  const cfg = config.data?.data;
  const tz = cfg?.timezone;
  const catalog = cfg?.sub_sport_catalog;
  const today = localDate(new Date(), tz);
  const thisYear = Number(today.slice(0, 4));
  const sel = readMap(params, thisYear);
  const apply = (s: MapSelection, replace = false) => setParams(writeMap(s, thisYear), { replace });
  const activities = sel.content === "activities";

  const { season, stale } = usePickedSeason(sel.period);
  // Gewählte Saison gibt es nicht mehr: zurück zum laufenden Jahr
  useEffect(() => {
    if (stale) setParams(writeMap({ ...readMap(params, thisYear), period: { kind: "year", year: thisYear } }, thisYear), { replace: true });
  }, [stale, params, setParams, thisYear]);

  const path = mapPath(sel, today, season);
  const query = useQuery({
    queryKey: [activities ? "activities" : "segments", "map", path],
    enabled: config.isSuccess && path !== null,
    queryFn: () => apiGet<MapActivitiesResponse | MapSegmentsResponse>(path!),
    // Beim Filtern bleibt das alte Bild bis zum neuen stehen.
    placeholderData: (prev) => prev,
  });
  const data = query.data?.data;

  const [box, setBox] = useState<Box | null>(null);
  const [fitKey, setFitKey] = useState(0);
  const [hover, setHover] = useState<string | null>(null);
  // Auf der Karte Gewähltes steht in der Liste oben; ein Klick in der Liste lässt die Reihenfolge, sonst spränge der Eintrag weg.
  const entry = useLocation().key;
  const back = useNavigationType() === "POP";
  const [picked, setPicked] = useState<Picked>(() => (back && lastPicked?.entry === entry ? lastPicked.picked : { ids: new Set(), first: false }));
  useEffect(() => {
    lastPicked = { entry, picked };
  }, [entry, picked]);
  const [zoomTo, setZoomTo] = useState<Shape[] | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const pickOnMap = useCallback((ids: string[]) => {
    setPicked({ ids: new Set(ids), first: true });
    if (ids.length > 0 && list.current) list.current.scrollTop = 0;
  }, [setPicked]);
  const pickInList = (id: string, add: boolean) => {
    const ids = new Set(add ? picked.ids : []);
    if (picked.ids.has(id) && (add || picked.ids.size === 1)) ids.delete(id);
    else ids.add(id);
    setPicked({ ids, first: add && picked.first });
  };
  // Nach jedem Verschieben beginnt die Liste wieder von vorn.
  const [more, setMore] = useState<{ box: Box | null; limit: number }>({ box: null, limit: LIST_STEP });
  const limit = more.box === box ? more.limit : LIST_STEP;

  const shapes = useMemo(() => {
    const items: { id: string; sport_class: SportClass; lines: string[] }[] = !data ? [] : "activities" in data ? data.activities : data.segments;
    return items.map(toShape);
  }, [data]);
  const entries = useMemo<Map<string, Entry>>(() => {
    if (!data) return new Map();
    const list: Entry[] =
      "activities" in data
        ? data.activities.map((a) => ({
            id: a.id,
            to: `/aktivitaeten/${a.id}`,
            title: a.title,
            icon: <ActivitySportIcon sport={a.sport_class} catalog={catalog} subKey={a.sub_sport} size={18} />,
            details: [dateOnly(a.start_time, tz), distWithUnit(a.distance_m, 1), duration(a.moving_time_ms)].join(" · "),
          }))
        : data.segments.map((s) => ({
            id: s.id,
            to: segmentPath(s.kind, s.id),
            title: s.name,
            icon: <SportIcon sport={s.sport_class} size={18} />,
            details: distWithUnit(s.length_m, 1),
          }));
    return new Map(list.map((e) => [e.id, e]));
  }, [data, catalog, tz]);
  const inBox = useMemo(() => (box ? shapes.filter((s) => inView(s, box)) : shapes), [shapes, box]);
  const selected = useMemo(() => shapes.filter((s) => picked.ids.has(s.id)), [shapes, picked]);
  const rows = useMemo(
    () => (picked.first ? [...inBox.filter((s) => picked.ids.has(s.id)), ...inBox.filter((s) => !picked.ids.has(s.id))] : inBox),
    [inBox, picked],
  );
  const highlight = useMemo(() => inBox.find((s) => s.id === hover) ?? null, [inBox, hover]);
  const without = data && "activities" in data ? data.without_position : 0;
  const error = config.error ?? query.error;

  return (
    <div className="grid grid-cols-1 gap-4">
      <h1 className="text-2xl font-bold">{t("nav.map")}</h1>
      <Card>
        <div className="grid gap-3">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("map.content")}>
              {CONTENTS.map((c) => (
                <PeriodButton key={c} on={sel.content === c} onClick={() => apply(withContent(sel, c))}>
                  {t(CONTENT_KEY[c])}
                </PeriodButton>
              ))}
            </div>
            {activities && (
              <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("map.view")}>
                {VIEWS.map((v) => (
                  <PeriodButton key={v} on={sel.view === v} onClick={() => apply({ ...sel, view: v })}>
                    {t(`map.${v}`)}
                  </PeriodButton>
                ))}
              </div>
            )}
          </div>
          {activities && <PeriodFilter period={sel.period} today={today} onChange={(period) => apply({ ...sel, period }, period.kind === "range" && sel.period.kind === "range")} />}
          <div className="flex flex-wrap items-center gap-1.5">
            <PeriodButton on={sel.sport === null} onClick={() => apply({ ...sel, sport: null, sub: null })}>
              {t("list.allData")}
            </PeriodButton>
            {sportsFor(sel.content).map((c) => (
              <SportFilterPill
                key={c}
                sport={c}
                label={t(`sport.${c}` as TextKey)}
                on={sel.sport === c}
                sub={sel.sport === c ? sel.sub : null}
                subs={activities ? (catalog?.[c] ?? []) : []}
                onPick={() => apply({ ...sel, sport: c, sub: sel.sport === c ? sel.sub : null })}
                onPickSub={(sub) => apply({ ...sel, sport: c, sub })}
              />
            ))}
          </div>
        </div>
      </Card>

      {error ? (
        <Card>
          <Problem error={error} />
        </Card>
      ) : !cfg || !data ? (
        <Card>
          <p className="text-muted">{t("state.loading")}</p>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="h-[60vh] min-h-[340px] lg:h-[max(480px,calc(100vh-19rem))]">
            <OverviewMap
              shapes={shapes}
              view={sel.view}
              grouped={activities}
              viewKey={path ?? ""}
              fitKey={fitKey}
              highlight={highlight}
              selected={picked.ids}
              zoomTo={zoomTo}
              tileUrl={cfg.map.tile_url}
              attribution={cfg.map.attribution}
              onView={setBox}
              onPick={pickOnMap}
            />
          </div>
          <section className="flex min-h-0 flex-col overflow-hidden rounded-card border border-line bg-card shadow-sm lg:h-[max(480px,calc(100vh-19rem))]">
            <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
              <span className="text-sm text-muted" data-testid="in-view">
                {t("map.inView", { n: num(inBox.length), total: num(shapes.length) })}
              </span>
              <button
                type="button"
                className="inline-flex shrink-0 items-center gap-1 text-sm text-accent hover:underline disabled:opacity-40"
                disabled={shapes.length === 0}
                onClick={() => setFitKey((k) => k + 1)}
              >
                <Maximize size={14} aria-hidden="true" />
                {t("map.fitAll")}
              </button>
            </div>
            {selected.length > 0 && (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-card-2 px-4 py-2 text-sm" data-testid="selection">
                <span className="mr-auto inline-flex items-center gap-2 font-medium">
                  <span className="size-2.5 rounded-full bg-selected" aria-hidden="true" />
                  {t("map.selected", { n: num(selected.length) })}
                </span>
                <button type="button" className="text-accent hover:underline" onClick={() => setZoomTo([...selected])}>
                  {t("map.zoomToSelected")}
                </button>
                <button type="button" className="text-accent hover:underline" onClick={() => pickOnMap([])}>
                  {t("map.clearSelection")}
                </button>
              </div>
            )}
            {inBox.length === 0 ? (
              <p className="p-4 text-sm text-muted">{t(shapes.length === 0 ? "map.empty" : "map.emptyView")}</p>
            ) : (
              <ul ref={list} className="min-h-0 flex-1 divide-y divide-line lg:overflow-y-auto" onMouseLeave={() => setHover(null)}>
                {rows.slice(0, limit).map((s) => {
                  const e = entries.get(s.id)!;
                  const on = picked.ids.has(s.id);
                  return (
                    <li
                      key={s.id}
                      className={`flex items-stretch hover:bg-card-2 ${on ? "tc-selected" : ""}`}
                      onMouseEnter={() => setHover(s.id)}
                      onFocus={() => setHover(s.id)}
                      onBlur={() => setHover(null)}
                    >
                      <button
                        type="button"
                        aria-pressed={on}
                        className="flex min-w-0 flex-1 items-start gap-3 py-2.5 pl-4 text-left"
                        // Der zweite Klick eines Doppelklicks soll die Auswahl nicht gleich wieder aufheben.
                        onClick={(ev) => ev.detail < 2 && pickInList(s.id, ev.ctrlKey || ev.metaKey)}
                        onDoubleClick={() => {
                          setPicked({ ids: new Set([s.id]), first: false });
                          setZoomTo([s]);
                        }}
                      >
                        <span className="mt-0.5 shrink-0">{e.icon}</span>
                        <span className="grid min-w-0">
                          <span className="truncate text-sm font-medium">{e.title}</span>
                          <span className="num text-xs text-muted">{e.details}</span>
                        </span>
                      </button>
                      <Link to={e.to} state={{ from: "map" }} aria-label={t("map.open", { title: e.title })} title={t("map.openShort")} className="grid w-11 shrink-0 place-items-center text-muted hover:text-accent">
                        <ChevronRight size={18} aria-hidden="true" />
                      </Link>
                    </li>
                  );
                })}
                {inBox.length > limit && (
                  <li className="px-4 py-2.5">
                    <button type="button" className="text-sm text-accent hover:underline" onClick={() => setMore({ box, limit: limit + LIST_STEP })}>
                      {t("map.showMore", { n: num(Math.min(LIST_STEP, inBox.length - limit)) })}
                    </button>
                  </li>
                )}
              </ul>
            )}
            {without > 0 && <p className="border-t border-line px-4 py-2.5 text-xs text-muted">{tn("map.withoutPosition", without)}</p>}
          </section>
        </div>
      )}
    </div>
  );
}
