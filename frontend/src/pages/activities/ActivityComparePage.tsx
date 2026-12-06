import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { ArrowLeft, ArrowLeftRight, Mountain, Shuffle } from "lucide-react";
import {
  ApiError,
  apiGet,
  type ActivityCompareResponse,
  type ActivityDetail,
  type ActivityResponse,
  type EffortListResponse,
  type TrackResponse,
} from "../../api/client";
import { Card } from "../../components/Card";
import { EditedMark } from "../../components/EditedMark";
import { periodSelect } from "../../components/PeriodButton";
import { Problem } from "../../components/Problem";
import { useConfig } from "../../hooks/useConfig";
import { t, type TextKey } from "../../i18n";
import { dateTime, duration, km } from "../../utils/format";
import { positioned } from "../segments/compareModel";
import { commonSegments, leadText, metricRows, splitRows, zoneRows, type Row, type Tone } from "./activityCompareModel";
import { CompareDialog } from "./CompareDialog";
import { DeltaChart } from "./DeltaChart";
import { mergeSections } from "./trackModel";
import { COLOR_A, COLOR_B, TwoTrackMap } from "./TwoTrackMap";

/** Zwischenzeiten eingeklappt: so viele Zeilen, der Rest mit „Alle anzeigen“. */
const SPLITS_SHOWN = 10;

const TONE: Record<Tone, string> = { better: "text-good", worse: "text-danger", neutral: "" };

function Dot({ color }: { color: string }) {
  return <i className="inline-block h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: color }} aria-hidden="true" />;
}

/** Kopf einer Seite des Vergleichs: Farbe, Titel als Link, Zeit, Markierungen für bearbeiteten Track und korrigierte Höhe. */
function Side({ x, color, label, timeZone }: { x: ActivityDetail; color: string; label: string; timeZone?: string }) {
  return (
    <div className="min-w-0" data-testid={`compare-side-${label}`}>
      <div className="flex min-w-0 items-center gap-2">
        <Dot color={color} />
        <span className="text-xs font-semibold text-muted">{label}</span>
        <Link to={`/aktivitaeten/${x.id}`} className="truncate font-semibold hover:underline">
          {x.title}
        </Link>
        <EditedMark show={!!x.track_edit} />
        {x.elevation_correction && (
          <span className="inline-flex shrink-0 text-muted" title={t("compare.elevationCorrected")} data-testid="corrected-mark">
            <Mountain size={12} aria-label={t("compare.elevationCorrected")} />
          </span>
        )}
      </div>
      <div className="pl-[18px] text-sm text-muted">
        {dateTime(x.start_time, timeZone, true)} · {t(`sport.${x.sport_class}` as TextKey)}
      </div>
    </div>
  );
}

function RowsTable({ rows, first }: { rows: Row[]; first: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted">
            <th className="py-1.5 pr-3 font-medium">{first}</th>
            <th className="py-1.5 pr-3 text-right font-medium">
              <span className="inline-flex items-center gap-1.5">
                <Dot color={COLOR_A} />
                {"A"}
              </span>
            </th>
            <th className="py-1.5 pr-3 text-right font-medium">
              <span className="inline-flex items-center gap-1.5">
                <Dot color={COLOR_B} />
                {"B"}
              </span>
            </th>
            <th className="py-1.5 font-medium">{t("compare.diffHeader")}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-t border-line" data-testid={`compare-row-${r.key}`}>
              <td className="py-1.5 pr-3">{r.label}</td>
              <td className="num py-1.5 pr-3 text-right">{r.a}</td>
              <td className="num py-1.5 pr-3 text-right">{r.b}</td>
              <td className={`py-1.5 ${TONE[r.tone]}`}>{r.diff}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Zwei Aktivitäten vergleichen (#107): Kennzahlen, Zonen, bei gemeinsamer Strecke Vorsprung/Rückstand und Zwischenzeiten, gemeinsame Segmente, Karte. */
export function ActivityComparePage() {
  const { id = "", other = "" } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const routeId = params.get("strecke");
  const [picking, setPicking] = useState(false);
  const [allSplits, setAllSplits] = useState(false);
  const config = useConfig();
  const cfg = config.data?.data;
  const maxPoints = cfg?.map.track_max_points ?? 2000;

  const qa = useQuery({ queryKey: ["activities", "one", id], queryFn: () => apiGet<ActivityResponse>(`/activities/${id}`) });
  const qb = useQuery({ queryKey: ["activities", "one", other], queryFn: () => apiGet<ActivityResponse>(`/activities/${other}`) });
  const cmp = useQuery({
    queryKey: ["activities", "compare", id, other, routeId],
    queryFn: () => apiGet<ActivityCompareResponse>(`/activities/${id}/compare/${other}${routeId ? `?route_id=${routeId}` : ""}`),
  });
  const ea = useQuery({ queryKey: ["activities", "efforts", id], queryFn: () => apiGet<EffortListResponse>(`/activities/${id}/efforts`) });
  const eb = useQuery({ queryKey: ["activities", "efforts", other], queryFn: () => apiGet<EffortListResponse>(`/activities/${other}/efforts`) });
  const ta = useQuery({
    queryKey: ["activities", "track", id, maxPoints],
    enabled: config.isSuccess,
    queryFn: () => apiGet<TrackResponse>(`/activities/${id}/track?max_points=${maxPoints}`),
  });
  const tb = useQuery({
    queryKey: ["activities", "track", other, maxPoints],
    enabled: config.isSuccess,
    queryFn: () => apiGet<TrackResponse>(`/activities/${other}/track?max_points=${maxPoints}`),
  });
  const lineA = useMemo(() => (ta.data ? positioned(mergeSections(ta.data.data.sections)) : []), [ta.data]);
  const lineB = useMemo(() => (tb.data ? positioned(mergeSections(tb.data.data.sections)) : []), [tb.data]);

  const a = qa.data?.data;
  const b = qb.data?.data;
  const route = cmp.data?.data.route ?? null;
  const routes = cmp.data?.data.routes ?? [];
  const segments = useMemo(() => (ea.data && eb.data ? commonSegments(ea.data.data, eb.data.data) : null), [ea.data, eb.data]);

  const back = (
    <Link to={`/aktivitaeten/${id}`} className="flex items-center gap-1.5 text-sm text-muted hover:text-text">
      <ArrowLeft size={14} />
      {t("compare.back")}
    </Link>
  );
  const error = qa.error ?? qb.error;
  if (error) {
    const notFound = error instanceof ApiError && error.status === 404;
    return (
      <div className="grid grid-cols-1 gap-3">
        <div>{back}</div>
        <Card>{notFound ? <p className="text-muted">{t("detail.notFound")}</p> : <Problem error={error} />}</Card>
      </div>
    );
  }
  if (!a || !b) return <p className="text-muted">{t("state.loading")}</p>;

  const textButton = "flex items-center gap-1.5 rounded-lg border border-line bg-card-2 px-3 py-1.5 text-sm hover:border-accent";
  const routeDiff = route ? route.b.duration_ms - route.a.duration_ms : 0;
  const routeTone: Tone = Math.abs(routeDiff) < 1000 ? "neutral" : routeDiff < 0 ? "better" : "worse";

  return (
    <div className="grid grid-cols-1 gap-4">
      <div>{back}</div>
      <Card>
        <div className="flex flex-wrap items-start gap-4">
          <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
            <Side x={a} color={COLOR_A} label="A" timeZone={cfg?.timezone} />
            <Side x={b} color={COLOR_B} label="B" timeZone={cfg?.timezone} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={textButton}
              onClick={() => navigate(`/aktivitaeten/${other}/vergleich/${id}${routeId ? `?strecke=${routeId}` : ""}`, { replace: true })}
            >
              <ArrowLeftRight size={14} />
              {t("compare.swap")}
            </button>
            <button type="button" className={textButton} onClick={() => setPicking(true)}>
              <Shuffle size={14} />
              {t("compare.other")}
            </button>
          </div>
        </div>
        {a.sport_class !== b.sport_class && <p className="mt-2 text-sm text-muted">{t("compare.mixedSports")}</p>}
      </Card>

      <Card title={t("compare.metrics")}>
        <RowsTable rows={metricRows(a, b, !!route)} first={t("compare.metric")} />
        {(a.track_edit || b.track_edit || a.elevation_correction || b.elevation_correction) && (
          <p className="mt-2 text-xs text-muted">{t("compare.marksHint")}</p>
        )}
      </Card>

      {zoneRows(a.training_load, b.training_load).length > 0 && (
        <Card title={t("compare.zones")}>
          <RowsTable rows={zoneRows(a.training_load, b.training_load)} first={t("compare.zone")} />
        </Card>
      )}

      <Card title={t("compare.route")}>
        {cmp.error ? (
          <Problem error={cmp.error} />
        ) : !cmp.data ? (
          <p className="text-muted">{t("state.loading")}</p>
        ) : !route ? (
          <p className="text-sm text-muted" data-testid="compare-no-route">
            {t("compare.noRoute")}
          </p>
        ) : (
          <div className="grid gap-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
              {routes.length > 1 ? (
                <select
                  className={periodSelect}
                  value={route.id}
                  aria-label={t("compare.route")}
                  onChange={(e) => setParams({ strecke: e.target.value }, { replace: true })}
                >
                  {routes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({km(r.length_m)} km)
                    </option>
                  ))}
                </select>
              ) : (
                <Link to={`/strecken/${route.id}`} className="font-semibold hover:underline">
                  {route.name}
                </Link>
              )}
              <span className="num inline-flex items-center gap-1.5">
                <Dot color={COLOR_A} /> {duration(route.a.duration_ms)}
              </span>
              <span className="num inline-flex items-center gap-1.5">
                <Dot color={COLOR_B} /> {duration(route.b.duration_ms)}
              </span>
              <span className={TONE[routeTone]} data-testid="compare-route-result">
                {leadText(routeDiff)}
              </span>
            </div>
            <div>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{t("compare.delta.title")}</h3>
              <DeltaChart distanceM={route.delta.distance_m} deltaMs={route.delta.delta_ms} />
            </div>
            {route.splits.length > 0 && (
              <div>
                <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted">{t("compare.splits")}</h3>
                <RowsTable
                  rows={splitRows(route.splits)
                    .map((s, i) => ({ key: `s${i}`, ...s }))
                    .slice(0, allSplits ? undefined : SPLITS_SHOWN)}
                  first={t("compare.splitKm")}
                />
                {route.splits.length > SPLITS_SHOWN && (
                  <button type="button" className="mt-1 text-sm text-accent hover:underline" onClick={() => setAllSplits(!allSplits)}>
                    {allSplits ? t("compare.splitsLess") : t("compare.splitsAll", { n: route.splits.length })}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </Card>

      <Card title={t("compare.segments")}>
        {ea.error || eb.error ? (
          <Problem error={ea.error ?? eb.error} />
        ) : !segments ? (
          <p className="text-muted">{t("state.loading")}</p>
        ) : segments.length === 0 ? (
          <p className="text-sm text-muted">{t("compare.noSegments")}</p>
        ) : (
          <RowsTable
            first={t("compare.segment")}
            rows={segments.map((s) => ({
              key: s.segmentId,
              label: `${s.name}${s.kind === "route" ? ` (${t("compare.isRoute")})` : ""}${s.edited ? " ✂" : ""}`,
              a: duration(s.aMs),
              b: duration(s.bMs),
              diff: s.diff,
              tone: s.tone,
            }))}
          />
        )}
      </Card>

      {cfg && (lineA.length > 0 || lineB.length > 0) && (
        <Card className="p-1.5">
          <TwoTrackMap a={lineA} b={lineB} tileUrl={cfg.map.tile_url} attribution={cfg.map.attribution} />
        </Card>
      )}

      {picking && <CompareDialog activity={a} timeZone={cfg?.timezone} onClose={() => setPicking(false)} />}
    </div>
  );
}
