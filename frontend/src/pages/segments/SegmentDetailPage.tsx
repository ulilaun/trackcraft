import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Check, ExternalLink, Hand, ListFilter, Pencil, SearchCheck, Tags, Trash2, Undo2 } from "lucide-react";
import { ApiError, apiDelete, apiGet, apiPut, type Effort, type SegmentResponse, type SegmentTrackResponse, type TrackResponse } from "../../api/client";
import { Card, KpiCard } from "../../components/Card";
import { useFlash } from "../../components/Flash";
import { CategoryIcon } from "../../components/CategoryIcon";
import { PeriodButton, SeasonPill, YearPill } from "../../components/PeriodButton";
import { Problem } from "../../components/Problem";
import { SortTh } from "../../components/SortTh";
import { ActivitySportIcon, SportIcon } from "../../components/SportIcon";
import { useConfig } from "../../hooks/useConfig";
import { useStepParams } from "../../hooks/useStepParams";
import { t, tn, type TextKey } from "../../i18n";
import { dateOnly, dist, distanceUnit, elev, elevationUnit, lengthText, num, segmentTime, shortLength, speed } from "../../utils/format";
import { ActivityMap } from "../activities/ActivityMap";
import { mergeSections, pointRange, trackStartMs } from "../activities/trackModel";
import { CompareMap } from "./CompareMap";
import { maxDeviation, positioned } from "./compareModel";
import { Medal } from "../activities/SegmentEfforts";
import { useSeasons } from "../seasons/useSeasons";
import { ElevationProfileTile } from "../activities/ElevationProfileButton";
import { hasProfile } from "../activities/elevationProfileModel";
import { ElevationProfile, ProgressionChart } from "./SegmentCharts";
import { NameTransferDialog, SegmentDeleteDialog, SegmentEditDialog } from "./SegmentDialogs";
import {
  board,
  effortKmh,
  effortYears,
  fetchAll,
  lastEffort,
  listPath,
  ownEffort,
  progression,
  referencePoints,
  segmentPath,
  type BoardPeriod,
  sortAttempts,
  attemptSortFirstDesc,
  readBoard,
  type AttemptSort,
} from "./segmentModel";
import { EditedMark } from "../../components/EditedMark";

/** Woher die Segmentseite geöffnet wurde (RFC-0006 „Navigation“); `activityId` hebt deren Versuch hervor. */
export interface SegmentOrigin {
  from?: "list" | "activity" | "activities" | "map" | "profile";
  activityId?: string;
  /** Eigene Schritte seit dem Öffnen (`useStepParams`) */
  steps?: number;
  /** Mit diesem Schritt begann der Prüfmodus: „Fertig“ geht dann im Verlauf zurück. */
  review?: boolean;
}

const BACK = {
  list: "segment.backToList",
  activity: "segment.backToActivity",
  activities: "detail.backToList",
  map: "back.map",
  profile: "elevationProfile.back",
} as const;

/** Segmentseite nach RFC-0006 „Segmentseite“ für ein Segment oder eine Strecke. */
export function SegmentDetailPage() {
  const { id = "" } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const origin = (location.state ?? {}) as SegmentOrigin;
  // Bis das Segment geladen ist, sagt die Adresse, ob es um eine Strecke geht.
  const pathKind = location.pathname.startsWith("/strecken") ? "route" : "segment";
  const config = useConfig();
  const cfg = config.data?.data;
  const tz = cfg?.timezone;
  const flash = useFlash();
  const [hover, setHover] = useState<number | null>(null);
  const [dialog, setDialog] = useState<"edit" | "delete" | "names" | null>(null);
  // Zeitraum der Bestenliste in der Adresse (`jahr`, `saison`), damit er nach „Zurück“ aus einer Aktivität noch gilt
  const [params, setParams] = useStepParams();
  const { year: pickedYear, season: pickedSeason } = readBoard(params);
  const pickPeriod = (key: "jahr" | "saison" | null, value = "") => {
    const p = new URLSearchParams(params);
    p.delete("jahr");
    p.delete("saison");
    if (key) p.set(key, value);
    setParams(p, { state: { review: false } });
  };
  const seasons = useSeasons();
  // Versuch unter der Maus, gemeinsam für Balken und Tabellenzeile
  const [hoverEffort, setHoverEffort] = useState<string | null>(null);
  const [attemptSort, setAttemptSort] = useState<{ field: AttemptSort; desc: boolean } | null>(null);

  const segment = useQuery({
    queryKey: ["segments", "one", id],
    queryFn: () => apiGet<SegmentResponse>(`/segments/${id}`),
    // Bis die Historie ausgewertet ist, den Fortschritt nachladen.
    refetchInterval: (q) => (q.state.data?.data.history.status === "running" ? 1500 : false),
  });
  const s = segment.data?.data;
  const maxPoints = cfg?.map.track_max_points ?? 2000;
  const track = useQuery({
    queryKey: ["segments", "track", id, maxPoints],
    enabled: config.isSuccess,
    queryFn: () => apiGet<SegmentTrackResponse>(`/segments/${id}/track?max_points=${maxPoints}`),
  });
  // Schlüssel mit Stand der Auswertung: ist sie fertig oder kommen Versuche dazu, wird neu geladen.
  const attempts = useQuery({
    queryKey: ["segments", "attempts", id, s?.history.status, s?.history.processed_items, s?.summary.attempt_count],
    enabled: !!s,
    queryFn: () => fetchAll<Effort>(`/segments/${id}/attempts?sort=duration_ms`),
    placeholderData: (prev) => prev,
  });
  const points = useMemo(() => (track.data ? referencePoints(track.data.data) : []), [track.data]);
  const efforts = useMemo(() => attempts.data ?? [], [attempts.data]);
  const tzName = cfg?.timezone;
  const years = useMemo(() => effortYears(efforts, new Date(), tzName), [efforts, tzName]);
  const seasonList = useMemo(() => seasons.data?.data ?? [], [seasons.data]);
  const season =
    seasonList.find((x) => x.id === pickedSeason) ??
    seasonList.find((x) => x.id === seasons.data?.meta.default_season_id) ??
    seasonList[0] ??
    null;
  const year = pickedYear ?? years[0]!;
  const period: BoardPeriod = useMemo(
    () =>
      pickedYear !== null
        ? { kind: "year", year: pickedYear }
        : season && season.id === pickedSeason
          ? { kind: "season", start_date: season.start_date, end_date: season.end_date }
          : { kind: "all" },
    [pickedYear, pickedSeason, season],
  );
  const view = useMemo(() => board(efforts, period, new Date(), tzName, seasonList), [efforts, period, tzName, seasonList]);
  const progress = useMemo(
    () => progression(period.kind === "all" ? efforts : view.rows.map((r) => r.effort), origin.activityId),
    [efforts, view, period, origin.activityId],
  );

  // Prüfmodus (#90): nicht gewertete Versuche stehen nicht in der Liste, sondern lassen sich hier mit der Referenz vergleichen
  const review = params.get("pruefen") === "1";
  const setReview = (on: boolean) => {
    // Gleich nach dem Öffnen: den Schritt zurück. Nach einem anderen Zeitraum ein neuer Schritt, damit der Zeitraum bleibt.
    if (!on && origin.review) return navigate(-1);
    const p = new URLSearchParams(params);
    if (on) p.set("pruefen", "1");
    else p.delete("pruefen");
    setParams(p, { state: { review: on } });
  };
  // Dorthin, woher die Seite geöffnet wurde, an eigenen Schritten (Zeitraum, Prüfmodus) vorbei
  const leave = () => navigate(-1 - (origin.steps ?? 0));
  const [picked, setPicked] = useState<string | null>(null);
  // Prüfliste: nicht gewertete und von Hand gewertete (zum Zurücknehmen, #97)
  const openEfforts = useMemo(
    () =>
      view.rows
        .map((r) => r.effort)
        .filter((e) => e.status !== "valid" || e.manually_ranked)
        .sort((a, b) => (b.start_time ?? "").localeCompare(a.start_time ?? "")),
    [view],
  );
  const notRankedCount = openEfforts.filter((e) => e.status !== "valid").length;
  const queryClient = useQueryClient();
  const manualRank = useMutation({
    mutationFn: ({ effort, on }: { effort: Effort; on: boolean }) => {
      const path = `/segments/${id}/attempts/${effort.id}/manual-rank`;
      return on ? apiPut<void>(path, undefined) : apiDelete(path);
    },
    onSuccess: (_, { on }) => {
      flash(t(on ? "segment.review.rankedDone" : "segment.review.unrankedDone"));
      void queryClient.invalidateQueries({ queryKey: ["segments"] });
      void queryClient.invalidateQueries({ queryKey: ["activities"] });
    },
  });
  const selected = openEfforts.find((e) => e.id === picked) ?? openEfforts[0] ?? null;
  const attemptTrack = useQuery({
    queryKey: ["activities", "track", selected?.activity_id, maxPoints],
    enabled: review && !!selected && config.isSuccess,
    queryFn: () => apiGet<TrackResponse>(`/activities/${selected!.activity_id}/track?max_points=${maxPoints}`),
  });
  const reference = useMemo(() => positioned(points), [points]);
  // Ausschnitt des Versuchs; ohne gültige Zeit die ganze Aktivität
  const attemptPart = useMemo(() => {
    if (!attemptTrack.data || !selected) return { points: [], whole: false };
    const pts = mergeSections(attemptTrack.data.data.sections);
    const range = pointRange(pts, trackStartMs(attemptTrack.data.data.sections), selected.start_time, selected.end_time);
    return { points: positioned(range ? pts.slice(range[0], range[1] + 1) : pts), whole: !range };
  }, [attemptTrack.data, selected]);
  const deviation = useMemo(() => maxDeviation(attemptPart.points, reference), [attemptPart, reference]);

  const back = origin.from ? (
    <button type="button" className="flex items-center gap-1.5 text-sm text-muted hover:text-text" onClick={leave}>
      <ArrowLeft size={14} />
      {t(origin.from === "list" && pathKind === "route" ? "segment.backToRouteList" : BACK[origin.from])}
    </button>
  ) : (
    <Link to={listPath(pathKind)} className="flex items-center gap-1.5 text-sm text-muted hover:text-text">
      <ArrowLeft size={14} />
      {t(pathKind === "route" ? "segment.toRouteList" : "segment.toList")}
    </Link>
  );

  if (segment.error) {
    const notFound = segment.error instanceof ApiError && segment.error.status === 404;
    return (
      <div className="grid grid-cols-1 gap-3">
        <div>{back}</div>
        <Card>{notFound ? <p className="text-muted">{t("segment.notFound")}</p> : <Problem error={segment.error} />}</Card>
      </div>
    );
  }
  if (!s) return <p className="text-muted">{t("state.loading")}</p>;
  // Unter der falschen Adresse geöffnet (z. B. nach einem Wechsel der Art): zur richtigen, damit die Kopfzeile stimmt.
  if (s.kind !== pathKind) return <Navigate to={segmentPath(s.kind, s.id)} replace state={location.state} />;

  const running = s.sport_class === "running";
  const avgOf = (ms: number | null | undefined) => {
    const v = speed(effortKmh(s.length_m, ms), running);
    return v.value === "–" ? "–" : `${v.value} ${v.unit}`;
  };
  const best = s.summary.best;
  const valid = s.summary.valid_attempt_count;
  const last = lastEffort(efforts);
  const own = ownEffort(efforts, origin.activityId);
  const rankSub = (e: Effort, withDate: boolean) =>
    e.rank == null
      ? t("segment.kpi.notRanked")
      : withDate
        ? t("segment.kpi.rank", { date: dateOnly(e.start_time, tz), rank: e.rank, of: valid })
        : t("segment.kpi.rankOnly", { rank: e.rank, of: valid });
  const afterDelete = () => {
    flash(t("segmentDelete.done", { name: s.name }));
    if (origin.from) leave();
    else navigate(listPath(s.kind), { replace: true });
  };
  const textButton = "flex items-center gap-1.5 rounded-lg border border-line bg-card-2 px-3 py-1.5 text-sm hover:border-accent";
  const thBox = "px-2 py-1.5 text-xs text-muted";
  // Versuchsliste: ohne Klick in der Reihenfolge des Zeitraums (Platz), sonst nach der gewählten Spalte (#78)
  const attemptRows = attemptSort ? sortAttempts(view.rows, attemptSort.field, attemptSort.desc) : view.rows;
  // Nicht gewertete Versuche nur im Prüfmodus (#90)
  const rankedRows = attemptRows.filter((r) => r.effort.status === "valid");
  const attemptTh = (field: AttemptSort, label: string, align: "left" | "right", title?: string) => {
    const active = attemptSort?.field === field;
    return (
      <SortTh
        active={active}
        desc={active ? attemptSort.desc : false}
        align={align}
        className={thBox}
        title={title}
        onClick={() => setAttemptSort(active ? { field, desc: !attemptSort.desc } : { field, desc: attemptSortFirstDesc(field) })}
      >
        {label}
      </SortTh>
    );
  };
  const td = "px-2 py-1.5";
  const distance = lengthText;
  const smallButton = "inline-flex items-center gap-1 rounded-md border border-line px-2 py-0.5 text-xs";
  // Trotzdem werten nur bei mehrdeutiger Passage mit Zeit und Abweichung bis zur Schwelle (#97)
  const manualButton = (e: Effort) => {
    if (e.manually_ranked) {
      return (
        <button
          type="button"
          className={`${smallButton} hover:border-accent`}
          disabled={manualRank.isPending}
          onClick={(ev) => {
            ev.stopPropagation();
            manualRank.mutate({ effort: e, on: false });
          }}
        >
          <Undo2 size={12} />
          {t("segment.review.unrank")}
        </button>
      );
    }
    if (e.not_ranked_reason !== "ambiguous_geometry" || e.duration_ms == null || e.deviation_m == null) return null;
    const allowed = e.deviation_m <= s.manual_rank_limit_m;
    return (
      <button
        type="button"
        className={`${smallButton} ${allowed ? "border-accent text-accent hover:bg-accent/10" : "cursor-not-allowed opacity-50"}`}
        disabled={!allowed || manualRank.isPending}
        title={allowed ? undefined : t("segment.review.tooFar", { d: distance(e.deviation_m), limit: distance(s.manual_rank_limit_m) })}
        onClick={(ev) => {
          ev.stopPropagation();
          manualRank.mutate({ effort: e, on: true });
        }}
      >
        <Hand size={12} />
        {t("segment.review.rank")}
      </button>
    );
  };

  return (
    <div className="grid grid-cols-1 gap-4">
      <div>{back}</div>
      <Card>
        <div className="flex flex-wrap items-center gap-4">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-card-2">
            <SportIcon sport={s.sport_class} size={22} />
          </span>
          {/* Auf dem Handy rücken die Knöpfe darunter, der Name bleibt ganz */}
          <div className="min-w-[min(100%-3.5rem,14rem)] flex-1">
            <h1 className="text-2xl font-bold [overflow-wrap:anywhere]">{s.name}</h1>
            <div className="flex flex-wrap items-center gap-x-1.5 text-sm text-muted">
              {s.category ? <CategoryIcon category={s.category} label /> : t(`segment.kind.${s.kind}` as TextKey)}
              <span>· {t(`sport.${s.sport_class}` as TextKey)}</span>
              {s.location && <span>· {s.location}</span>}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {s.kind === "route" && (
              <Link to={`/aktivitaeten?zeitraum=alle&strecke=${s.id}&sort=moving_time_ms`} className={textButton}>
                <ListFilter size={14} />
                {t("segment.compare")}
              </Link>
            )}
            {s.kind === "route" && (
              <button type="button" className={textButton} onClick={() => setDialog("names")}>
                <Tags size={14} />
                {t("segment.nameTransfer")}
              </button>
            )}
            <button type="button" className={textButton} onClick={() => setDialog("edit")}>
              <Pencil size={14} />
              {t("segment.edit")}
            </button>
            <button type="button" className={textButton} onClick={() => setDialog("delete")}>
              <Trash2 size={14} />
              {t("segment.delete")}
            </button>
          </div>
        </div>
        {s.description && <p className="mt-3 whitespace-pre-line text-sm">{s.description}</p>}
        {s.history.status === "running" && (
          <p className="mt-3 text-sm text-muted" role="status">
            {t("segment.history.running", { done: s.history.processed_items, total: s.history.total_items })}
          </p>
        )}
        {s.history.status === "failed" && <p className="mt-3 text-sm text-danger">{t("segment.history.failed")}</p>}
      </Card>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        <KpiCard label={t("segment.kpi.length")} value={dist(s.length_m)} unit={distanceUnit()} />
        <KpiCard
          label={t("segment.kpi.gain")}
          value={elev(s.elevation_gain_m)}
          unit={elevationUnit()}
          sub={s.kind === "route" || s.average_grade_pct == null ? undefined : t("segment.kpi.grade", { grade: num(s.average_grade_pct, 1) })}
        />
        <KpiCard label={t("segment.kpi.best")} value={segmentTime(best?.duration_ms)} sub={best ? avgOf(best.duration_ms) : undefined} />
        <KpiCard
          label={t("segment.kpi.attempts")}
          value={num(s.summary.attempt_count)}
          sub={[
            valid !== s.summary.attempt_count ? t("segment.kpi.attemptsValid", { valid }) : null,
            s.summary.first_attempt_time ? t("segment.kpi.since", { date: dateOnly(s.summary.first_attempt_time, tz, true) }) : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        />
        <KpiCard label={t("segment.kpi.last")} value={segmentTime(last?.duration_ms)} sub={last ? rankSub(last, true) : undefined} />
        {own ? (
          <KpiCard label={t("segment.kpi.thisActivity")} value={segmentTime(own.duration_ms)} sub={rankSub(own, false)} />
        ) : (
          <KpiCard label={t("segment.kpi.average")} value={segmentTime(s.summary.average_duration_ms)} sub={avgOf(s.summary.average_duration_ms)} />
        )}
      </div>

      {!review && (
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="p-1.5">
          {track.error ? (
            <div className="p-3">
              <Problem error={track.error} />
            </div>
          ) : !track.data || !cfg ? (
            <p className="p-3 text-muted">{t("state.loading")}</p>
          ) : (
            <ActivityMap points={points} tileUrl={cfg.map.tile_url} attribution={cfg.map.attribution} hoverIndex={hover} />
          )}
        </Card>
        <div className="flex flex-col gap-4">
          <Card className="grid flex-1 grid-rows-[auto_1fr]">
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-muted">{t("segment.profile")}</h2>
            {track.data ? <ElevationProfile points={points} onHover={setHover} /> : <p className="text-muted">{t("state.loading")}</p>}
          </Card>
          {/* Solange der Track lädt gesperrt, ohne Höhen gibt es nichts zu öffnen */}
          {(track.isPending || hasProfile(points)) && (
            <ElevationProfileTile to={`${segmentPath(s.kind, s.id)}/3d`} from="segment" disabled={!hasProfile(points)} hasMap />
          )}
        </div>
      </div>
      )}

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t("segment.attempts.title")}>
        <PeriodButton on={period.kind === "all"} onClick={() => pickPeriod(null)}>
          {t("segment.board.all")}
        </PeriodButton>
        {/* Jahr und Saison als geteilte Knöpfe mit Menü */}
        <YearPill
          on={period.kind === "year"}
          year={year}
          years={years}
          onPick={() => pickPeriod("jahr", String(year))}
          onSelect={(y) => pickPeriod("jahr", String(y))}
        />
        {season && (
          <SeasonPill
            on={period.kind === "season"}
            season={season}
            seasons={seasonList}
            onPick={() => pickPeriod("saison", season.id)}
            onSelect={(sid) => pickPeriod("saison", sid)}
          />
        )}
      </div>

      {review ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card className="grid grid-rows-[1fr_auto] gap-2 p-1.5">
            {track.error ? (
              <div className="p-3">
                <Problem error={track.error} />
              </div>
            ) : !track.data || !cfg ? (
              <p className="p-3 text-muted">{t("state.loading")}</p>
            ) : (
              <CompareMap
                reference={reference}
                attempt={attemptPart.points}
                toleranceM={s.kind === "route" ? cfg.segments.route_tolerance_m : cfg.segments.tolerance_m}
                tileUrl={cfg.map.tile_url}
                attribution={cfg.map.attribution}
              />
            )}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-2 pb-1.5 text-xs text-muted" data-testid="compare-legend">
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-1.5 w-5 rounded-full bg-accent opacity-75" />
                {t("segment.review.legend.reference")}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-1 w-5 rounded-full bg-[#f59e0b]" />
                {t("segment.review.legend.attempt")}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-1 w-5 rounded-full bg-[#dc2626]" />
                {t("segment.review.legend.off", {
                  m: shortLength(cfg ? (s.kind === "route" ? cfg.segments.route_tolerance_m : cfg.segments.tolerance_m) : 0),
                })}
              </span>
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-5 border-t-[3px] border-dashed border-[#dc2626]" />
                {t("segment.review.legend.skipped")}
              </span>
              {selected && attemptTrack.isFetching && <span>{t("state.loading")}</span>}
              {selected && !attemptTrack.isFetching && deviation != null && (
                <span className="font-medium text-text" data-testid="compare-deviation">
                  {t("segment.review.deviation", { m: shortLength(deviation) })}
                </span>
              )}
              {attemptPart.whole && <span>{t("segment.review.wholeActivity")}</span>}
              {attemptTrack.error && <Problem error={attemptTrack.error} />}
            </div>
          </Card>
          <Card>
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <h2 className="flex-1 text-xs font-semibold uppercase tracking-wide text-muted">{t("segment.review.title")}</h2>
              <button type="button" className={textButton} onClick={() => setReview(false)}>
                <Check size={14} />
                {t("segment.review.done")}
              </button>
            </div>
            <p className="mb-3 text-sm text-muted">{t("segment.review.intro")}</p>
            {!attempts.data ? (
              <p className="text-muted">{t("state.loading")}</p>
            ) : openEfforts.length === 0 ? (
              <p className="text-sm text-muted">{t("segment.review.none")}</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full whitespace-nowrap text-sm">
                  <thead>
                    <tr className="border-b border-line text-left">
                      <th className={thBox}>{t("segment.attempts.col.date")}</th>
                      <th className={`${thBox} text-right`}>{t("efforts.col.time")}</th>
                      <th className={thBox} />
                    </tr>
                  </thead>
                  <tbody>
                    {openEfforts.map((e) => {
                      const on = selected?.id === e.id;
                      return (
                        <tr
                          key={e.id}
                          data-testid="review-row"
                          data-selected={on ? "true" : undefined}
                          aria-selected={on}
                          className={`cursor-pointer border-b border-line last:border-0 hover:bg-card-2 ${on ? "tc-selected" : ""}`}
                          onClick={() => setPicked(e.id)}
                        >
                          {/* Grund, Abweichung und Knopf stehen umbrochen unter dem Namen, damit die Zeile ohne Scrollen passt */}
                          <td className={`${td} whitespace-normal`}>
                            <div>
                              <span className="num whitespace-nowrap">{dateOnly(e.start_time, tz)}</span>{" "}
                              {e.activity_sport_class && (
                                <span className="mr-1 inline-flex align-middle">
                                  <ActivitySportIcon sport={e.activity_sport_class} subKey={e.activity_sub_sport} catalog={cfg?.sub_sport_catalog} size={16} />
                                </span>
                              )}
                              {/* Name wählt nur aus wie die übrige Zeile; die Aktivität öffnet der Knopf am Ende */}
                              <span className="font-medium">{e.activity_title}</span>
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted" data-testid="review-reason">
                              {e.manually_ranked ? (
                                <span className="text-good">{t("segment.review.reason.manual")}</span>
                              ) : (
                                <span>{t(`segment.review.reason.${e.not_ranked_reason ?? "time_invalid"}` as TextKey)}</span>
                              )}
                              {e.deviation_m != null && (
                                <span data-testid="review-deviation">
                                  {t("segment.review.deviationShort", { d: distance(e.deviation_m) })}
                                </span>
                              )}
                              {manualButton(e)}
                            </div>
                          </td>
                          <td className={`${td} num text-right align-top`}>
                            <EditedMark show={e.activity_edited} className="mr-1" />
                            {segmentTime(e.duration_ms)}
                          </td>
                          <td className={`${td} text-right align-top`}>
                            <Link
                              to={`/aktivitaeten/${e.activity_id}`}
                              state={{ from: "segment" }}
                              className="inline-flex rounded-md p-1 text-muted hover:bg-card hover:text-accent"
                              title={t("segment.review.openActivity")}
                              aria-label={t("segment.review.openActivity")}
                              onClick={(ev) => ev.stopPropagation()}
                            >
                              <ExternalLink size={14} />
                            </Link>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      ) : (
      <>
      <Card title={t("segment.progress.title")}>
        {attempts.error ? (
          <Problem error={attempts.error} />
        ) : !attempts.data ? (
          <p className="text-muted">{t("state.loading")}</p>
        ) : (
          <ProgressionChart data={progress} timeZone={tz} yearBestId={view.yearBestId} year={view.year} hoverId={hoverEffort} onHover={setHoverEffort} />
        )}
      </Card>

      <Card title={t("segment.attempts.title")}>
        {attempts.error ? (
          <Problem error={attempts.error} />
        ) : !attempts.data ? (
          <p className="text-muted">{t("state.loading")}</p>
        ) : rankedRows.length === 0 ? (
          <p className="text-sm text-muted">{t("segment.attempts.none")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap text-sm">
              <thead>
                <tr className="border-b border-line">
                  {attemptTh("rank", t("efforts.col.rank"), "left")}
                  {attemptTh("date", t("segment.attempts.col.date"), "left")}
                  {attemptTh("time", t("efforts.col.time"), "right")}
                  {attemptTh("speed", t(running ? "efforts.col.pace" : "efforts.col.speed"), "right")}
                  {attemptTh("hr", t("efforts.col.hr"), "right")}
                  {attemptTh("load", t("efforts.col.load"), "right", t("efforts.col.loadHint"))}
                  {attemptTh("record", t("segment.attempts.col.record"), "left")}
                  {attemptTh("behind", t("efforts.col.saved"), "right", t("segment.board.behind"))}
                </tr>
              </thead>
              <tbody>
                {rankedRows.map(({ effort: e, badge, rank, behindMs, hr }) => {
                  const mine = e.activity_id === origin.activityId;
                  const hovered = hoverEffort === e.id;
                  return (
                    <tr
                      key={e.id}
                      data-testid="attempt-row"
                      data-own={mine ? "true" : undefined}
                      data-hover={hovered ? "true" : undefined}
                      className={`cursor-pointer border-b border-line last:border-0 hover:bg-card-2 ${hovered ? "bg-card-2" : ""} ${
                        mine ? "outline-2 -outline-offset-2 outline-warn" : ""
                      }`}
                      onMouseEnter={() => setHoverEffort(e.id)}
                      onMouseLeave={() => setHoverEffort(null)}
                      onClick={() => navigate(`/aktivitaeten/${e.activity_id}`, { state: { from: "segment" } })}
                    >
                      <td className={td}>
                        {e.rank === 1 ? <Medal rank={1} /> : <span className="num inline-block w-7 text-center text-muted">{rank ?? "–"}</span>}
                      </td>
                      <td className={td}>
                        <span className="num">{dateOnly(e.start_time, tz)}</span>{" "}
                        {/* immer ein Symbol: Untertyp, sonst Sportklasse */}
                        {e.activity_sport_class && (
                          <span className="mr-1 inline-flex align-middle">
                            <ActivitySportIcon sport={e.activity_sport_class} subKey={e.activity_sub_sport} catalog={cfg?.sub_sport_catalog} size={16} />
                          </span>
                        )}
                        <Link
                          to={`/aktivitaeten/${e.activity_id}`}
                          state={{ from: "segment" }}
                          className="font-medium hover:text-accent"
                          onClick={(ev) => ev.stopPropagation()}
                        >
                          {e.activity_title}
                        </Link>
                        {mine && <span className="ml-2 rounded-full bg-warn/20 px-2 py-0.5 text-xs">{t("segment.attempts.own")}</span>}
                      </td>
                      <td className={`${td} num text-right`}>
                        {/* von Hand gewertet (#97) */}
                        {e.manually_ranked && (
                          <span className="mr-1 inline-flex align-middle text-muted" title={t("segment.review.reason.manual")} data-testid="manual-rank-mark">
                            <Hand size={12} aria-label={t("segment.review.reason.manual")} />
                          </span>
                        )}
                        <EditedMark show={e.activity_edited} className="mr-1" />
                        {segmentTime(e.duration_ms)}
                      </td>
                      <td className={`${td} num text-right`}>{avgOf(e.duration_ms)}</td>
                      <td className={`${td} num text-right`}>
                        {hr && view.best?.avg_heart_rate_bpm != null && (
                          <span
                            data-testid={`hr-${hr}`}
                            className={`mr-1 text-[10px] ${hr === "up" ? "text-danger" : "text-good"}`}
                            title={t(hr === "up" ? "segment.board.hrUp" : "segment.board.hrDown", { hr: view.best.avg_heart_rate_bpm })}
                          >
                            {hr === "up" ? "▲" : "▼"}
                          </span>
                        )}
                        {e.avg_heart_rate_bpm ?? "–"} / {e.max_heart_rate_bpm ?? "–"}
                      </td>
                      <td className={`${td} num text-right`} data-testid="attempt-load">
                        {e.load == null ? "–" : num(e.load)}
                      </td>
                      <td className={td}>
                        {/* Saison- vor Jahresbestzeit; bei der absoluten Bestzeit nichts */}
                        {badge?.kind === "season" ? (
                          <span className="rounded-full bg-good/15 px-2 py-0.5 text-xs whitespace-nowrap text-good">
                            {t("segment.board.seasonBest", { name: badge.name })}
                          </span>
                        ) : badge?.kind === "year" ? (
                          <span className="rounded-full bg-accent/15 px-2 py-0.5 text-xs whitespace-nowrap text-accent">
                            {t("segment.board.yearBest", { year: badge.year })}
                          </span>
                        ) : null}
                      </td>
                      <td className={`${td} num text-right text-muted`}>{behindMs ? `+${segmentTime(behindMs)}` : ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {attempts.data && notRankedCount > 0 && (
          <button
            type="button"
            className="mt-3 flex items-center gap-1.5 text-sm text-muted hover:text-accent"
            onClick={() => setReview(true)}
          >
            <SearchCheck size={14} />
            {tn("segment.review.hint", notRankedCount)}
          </button>
        )}
      </Card>
      </>
      )}

      {dialog === "edit" && <SegmentEditDialog segment={s} onClose={() => setDialog(null)} />}
      {dialog === "names" && <NameTransferDialog segment={s} onClose={() => setDialog(null)} />}
      {dialog === "delete" && <SegmentDeleteDialog segment={s} onClose={() => setDialog(null)} onDeleted={afterDelete} />}
    </div>
  );
}
