import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ArrowLeftRight, Mountain, Shuffle } from "lucide-react";
import { ApiError, apiGet, type ActivityDetail, type ActivityResponse, type EffortListResponse, type TrackResponse } from "../../api/client";
import { Card } from "../../components/Card";
import { EditedMark } from "../../components/EditedMark";
import { Problem } from "../../components/Problem";
import { useConfig } from "../../hooks/useConfig";
import { t, type TextKey } from "../../i18n";
import { dateTime, duration } from "../../utils/format";
import { commonSegments, metricTiles, type CommonSegment, type Tile, type Tone } from "./activityCompareModel";
import { CompareChart } from "./CompareChart";
import { CompareDialog, type CompareOrigin } from "./CompareDialog";
import { hasPosition, mergeSections, pointRange, trackStartMs } from "./trackModel";
import { COLOR_A, COLOR_B, TwoTrackMap } from "./TwoTrackMap";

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
        <Link to={`/aktivitaeten/${x.id}`} state={{ from: "compare" }} className="truncate font-semibold hover:underline">
          {x.title}
        </Link>
        <EditedMark show={!!x.track_edit} merged={!!x.merge} />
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

/** Kachel wie bei SportTracks: groß der Unterschied B − A, darunter klein „A | B“ und die Bezeichnung. */
function TileCard({ tile }: { tile: Tile }) {
  return (
    <section className="rounded-card border border-line bg-card px-3 py-2.5 shadow-sm" data-testid={`compare-tile-${tile.key}`}>
      <div className={`num text-xl font-semibold ${TONE[tile.tone]}`} data-testid="compare-tile-diff">
        {tile.diff}
      </div>
      <div className="num mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted">
        <Dot color={COLOR_A} />
        <span>{tile.a}</span>
        <span aria-hidden="true">|</span>
        <Dot color={COLOR_B} />
        <span>{tile.b}</span>
      </div>
      <div className="mt-0.5 text-xs text-muted">{tile.label}</div>
    </section>
  );
}

/** Gemeinsame Segmente neben der Karte; ein Klick wählt ein Segment und hebt es auf der Karte hervor. */
function SegmentList({ segments, selected, onSelect }: { segments: CommonSegment[]; selected: string | null; onSelect: (id: string | null) => void }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-xs text-muted">
            <th className="py-1.5 pr-2 pl-3 font-medium">{t("compare.segment")}</th>
            <th className="py-1.5 pr-2 text-right font-medium">
              <span className="inline-flex items-center gap-1.5">
                <Dot color={COLOR_A} />
                {"A"}
              </span>
            </th>
            <th className="py-1.5 pr-2 text-right font-medium">
              <span className="inline-flex items-center gap-1.5">
                <Dot color={COLOR_B} />
                {"B"}
              </span>
            </th>
            <th className="py-1.5 font-medium">{t("compare.diffHeader")}</th>
          </tr>
        </thead>
        <tbody>
          {segments.map((s) => {
            const on = s.segmentId === selected;
            return (
              <tr
                key={s.segmentId}
                className={`cursor-pointer border-t border-line ${on ? "tc-selected" : "hover:bg-card-2"}`}
                onClick={() => onSelect(on ? null : s.segmentId)}
                aria-selected={on}
                data-testid={`compare-row-${s.segmentId}`}
              >
                <td className="py-1.5 pr-2 pl-3">
                  <button type="button" className={`text-left ${on ? "font-semibold" : ""}`} aria-pressed={on}>
                    {`${s.name}${s.kind === "route" ? ` (${t("compare.isRoute")})` : ""}${s.edited ? " ✂" : ""}`}
                  </button>
                </td>
                <td className="num py-1.5 pr-2 text-right">{duration(s.aMs)}</td>
                <td className="num py-1.5 pr-2 text-right">{duration(s.bMs)}</td>
                <td className={`py-1.5 ${TONE[s.tone]}`}>{s.diff}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Zwei Aktivitäten vergleichen (#107, überarbeitet in #118): Kennzahl-Kacheln, Karte mit beiden Linien und den
 * gemeinsamen Segmenten daneben, Diagramm beider Aktivitäten über der Distanz, synchron zur Karte.
 */
export function ActivityComparePage() {
  const { id = "", other = "" } = useParams();
  const navigate = useNavigate();
  const origin = (useLocation().state ?? {}) as CompareOrigin;
  const [picking, setPicking] = useState(false);
  const [hover, setHover] = useState<{ a: number | null; b: number | null } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const config = useConfig();
  const cfg = config.data?.data;
  const maxPoints = cfg?.map.track_max_points ?? 2000;

  const qa = useQuery({ queryKey: ["activities", "one", id], queryFn: () => apiGet<ActivityResponse>(`/activities/${id}`) });
  const qb = useQuery({ queryKey: ["activities", "one", other], queryFn: () => apiGet<ActivityResponse>(`/activities/${other}`) });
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
  const pa = useMemo(() => (ta.data ? mergeSections(ta.data.data.sections) : []), [ta.data]);
  const pb = useMemo(() => (tb.data ? mergeSections(tb.data.data.sections) : []), [tb.data]);
  const t0a = useMemo(() => (ta.data ? trackStartMs(ta.data.data.sections) : null), [ta.data]);
  const t0b = useMemo(() => (tb.data ? trackStartMs(tb.data.data.sections) : null), [tb.data]);

  const a = qa.data?.data;
  const b = qb.data?.data;
  const segments = useMemo(() => (ea.data && eb.data ? commonSegments(ea.data.data, eb.data.data) : null), [ea.data, eb.data]);
  const chosen = segments?.find((s) => s.segmentId === selected) ?? null;
  const highlight = useMemo(
    () => (chosen ? { a: pointRange(pa, t0a, chosen.a.start, chosen.a.end), b: pointRange(pb, t0b, chosen.b.start, chosen.b.end) } : null),
    [chosen, pa, pb, t0a, t0b],
  );

  const back = origin.from ? (
    <button type="button" className="flex items-center gap-1.5 text-sm text-muted hover:text-text" onClick={() => navigate(-1)}>
      <ArrowLeft size={14} />
      {t("compare.back")}
    </button>
  ) : (
    <Link to={`/aktivitaeten/${id}`} className="flex items-center gap-1.5 text-sm text-muted hover:text-text">
      <ArrowLeft size={14} />
      {t("compare.back")}
    </Link>
  );
  const error = qa.error ?? qb.error;
  if (error) {
    const notFound = error instanceof ApiError && error.status === 404;
    return (
      <div className="grid grid-cols-1 gap-4">
        <div>{back}</div>
        <Card>{notFound ? <p className="text-muted">{t("detail.notFound")}</p> : <Problem error={error} />}</Card>
      </div>
    );
  }
  if (!a || !b) return <p className="text-muted">{t("state.loading")}</p>;

  const textButton = "flex items-center gap-1.5 rounded-lg border border-line bg-card-2 px-3 py-1.5 text-sm hover:border-accent";
  const withMap = cfg && (hasPosition(pa) || hasPosition(pb));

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
            <button type="button" className={textButton} onClick={() => navigate(`/aktivitaeten/${other}/vergleich/${id}`, { replace: true, state: origin })}>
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

      <div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" data-testid="compare-tiles">
          {metricTiles(a, b).map((tile) => (
            <TileCard key={tile.key} tile={tile} />
          ))}
        </div>
        <p className="mt-2 text-xs text-muted">
          {t("compare.tilesHint")}
          {(a.track_edit || b.track_edit || a.elevation_correction || b.elevation_correction) && ` ${t("compare.marksHint")}`}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Card className="p-1.5 lg:col-span-8">
          {ta.error || tb.error ? (
            <div className="p-3">
              <Problem error={ta.error ?? tb.error} />
            </div>
          ) : !ta.data || !tb.data || !cfg ? (
            <p className="p-3 text-muted">{t("state.loading")}</p>
          ) : withMap ? (
            <div className="h-[380px] lg:h-[520px]">
              <TwoTrackMap a={pa} b={pb} tileUrl={cfg.map.tile_url} attribution={cfg.map.attribution} hover={hover} highlight={highlight} />
            </div>
          ) : (
            <p className="grid min-h-[200px] place-items-center text-sm text-muted">{t("detail.noGps")}</p>
          )}
        </Card>
        <Card title={t("compare.segments")} className="lg:col-span-4 lg:max-h-[532px] lg:overflow-y-auto">
          {ea.error || eb.error ? (
            <Problem error={ea.error ?? eb.error} />
          ) : !segments ? (
            <p className="text-muted">{t("state.loading")}</p>
          ) : segments.length === 0 ? (
            <p className="text-sm text-muted">{t("compare.noSegments")}</p>
          ) : (
            <>
              <SegmentList segments={segments} selected={selected} onSelect={setSelected} />
              <p className="mt-2 text-xs text-muted">{t("compare.segmentsHint")}</p>
            </>
          )}
        </Card>
      </div>

      {ta.data && tb.data && (pa.length > 0 || pb.length > 0) && (
        <Card>
          <CompareChart a={pa} b={pb} running={a.sport_class === "running"} onHover={setHover} loadA={a.training_load} loadB={b.training_load} />
        </Card>
      )}

      {picking && (
        <CompareDialog
          activity={a}
          timeZone={cfg?.timezone}
          onClose={() => setPicking(false)}
          onPick={(x) => {
            setPicking(false);
            navigate(`/aktivitaeten/${id}/vergleich/${x.id}`, { replace: true, state: origin });
          }}
        />
      )}
    </div>
  );
}
