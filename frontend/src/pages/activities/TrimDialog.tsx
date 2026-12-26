import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Car, X } from "lucide-react";
import { apiDelete, apiGet, apiPut, type Activity, type ActivityResponse, type TrackCut, type TrackResponse, type TrackSection } from "../../api/client";
import { Dialog, primaryButton, secondaryButton } from "../../components/Dialog";
import { useFlash } from "../../components/Flash";
import { Problem, problemText } from "../../components/Problem";
import { t } from "../../i18n";
import { duration } from "../../utils/format";
import { makeAxis, selectionPoints, selectionStats, total, type Range, type SelPoint, type XMode } from "./createModel";
import { SelectionBar, distanceText } from "./SelectionBar";
import { SelectionMap } from "./SelectionMap";
import { preventContextMenu } from "./pointerDrag";
import {
  cutInfo,
  cutsForSelection,
  initialSelection,
  loadCurve,
  normalizeCuts,
  removedRanges,
  removesEverything,
  sameCuts,
  saveCurve,
  speedCurve,
  vehicleRange,
  type Curve,
  type CutMode,
} from "./trimModel";

const input = "w-full rounded-lg border border-line bg-card-2 px-2 py-1.5 text-sm text-text";

interface Props {
  activity: Activity;
  tileUrl: string;
  attribution: string;
  onClose: () => void;
  /** Abbrechen/Schließen, z. B. zurück in den Bearbeiten-Dialog; ohne ihn gilt `onClose`. */
  onCancel?: () => void;
}

/**
 * Track zuschneiden (#106, Uli 02./06.12.2026): Start/Ende abschneiden (Bereich wählen, der bleibt) oder einen Abschnitt
 * ausschneiden (Bereich wird eine Lücke). Es werden nur Punkte weggenommen; die Schnitte sammeln sich in einer Liste und
 * gelten erst mit „Speichern“. Originaldatei und Messpunkte bleiben, „Original wiederherstellen“ nimmt alles zurück.
 */
export function TrimDialog({ activity: a, tileUrl, attribution, onClose, onCancel }: Props) {
  const cancel = onCancel ?? onClose;
  const track = useQuery({
    queryKey: ["activities", "track", a.id, "original"],
    queryFn: () => apiGet<TrackResponse>(`/activities/${a.id}/track?original=true`),
  });
  const sections = useMemo(() => track.data?.data.sections ?? [], [track.data]);
  const [cuts, setCuts] = useState<TrackCut[]>(() => normalizeCuts(a.track_edit?.cuts ?? []));
  const [mode, setMode] = useState<CutMode>("trim");
  const [section, setSection] = useState(0);
  // Zuschneiden geht meist um Zeitabschnitte (Pause, Stopp vergessen): Zeit ist die Vorgabe (Uli, 06.12.2026, #119)
  const [xMode, setXMode] = useState<XMode>("time");
  // Fahrzeugfahrten erkennt man an der Geschwindigkeit: bei offenem Vermerk ist sie die Vorgabe, sonst die letzte Wahl (#165)
  const flagged = a.vehicle?.status === "flagged";
  const [curve, setCurve] = useState<Curve>(() => (flagged ? "speed" : loadCurve()));
  const chooseCurve = (c: Curve) => {
    setCurve(c);
    if (!flagged) saveCurve(c);
  };
  // „Erkannten Abschnitt auswählen“: Auswahl, mit der der Editor neu beginnt; `n` erzwingt den Neubeginn bei jedem Druck
  const [preset, setPreset] = useState<{ n: number; range: Range } | null>(null);
  const vehicles = useMemo(() => sections.map((s) => vehicleRange(a.vehicle, s, selectionPoints(s))), [sections, a.vehicle]);
  const vehicleSection = vehicles.findIndex((r) => r != null);
  const pickVehicle = () => {
    const range = vehicles[vehicleSection];
    if (!range) return;
    setSection(vehicleSection);
    setMode("cut");
    setPreset({ n: (preset?.n ?? 0) + 1, range });
  };
  const points = useMemo(() => (sections[section] ? selectionPoints(sections[section]) : []), [sections, section]);

  const queryClient = useQueryClient();
  const flash = useFlash();
  const done = (res: ActivityResponse | undefined, text: string) => {
    if (res) queryClient.setQueryData(["activities", "one", a.id], { data: res.data });
    void queryClient.invalidateQueries({ queryKey: ["activities"] });
    void queryClient.invalidateQueries({ queryKey: ["stats"] });
    void queryClient.invalidateQueries({ queryKey: ["segments"] });
    void queryClient.invalidateQueries({ queryKey: ["form"] });
    flash(text);
    onClose();
  };
  const save = useMutation({
    mutationFn: () =>
      cuts.length === 0 ? apiDelete(`/activities/${a.id}/track-edit`).then(() => undefined) : apiPut<ActivityResponse>(`/activities/${a.id}/track-edit`, { cuts }),
    onSuccess: (res) => done(res, t(cuts.length === 0 ? "trim.restored" : "trim.saved")),
  });
  const restore = useMutation({
    mutationFn: () => apiDelete(`/activities/${a.id}/track-edit`),
    onSuccess: () => done(undefined, t("trim.restored")),
  });
  const busy = save.isPending || restore.isPending;
  const failure = save.error ?? restore.error;
  const changed = !sameCuts(cuts, a.track_edit?.cuts ?? []);

  const t0 = sections.flatMap((s) => s.t_ms).find((v) => v != null) ?? null;

  let body;
  if (track.error) body = <Problem error={track.error} />;
  else if (!track.data) body = <p className="text-muted">{t("state.loading")}</p>;
  else if (points.length < 2) body = <p className="text-muted">{t("create.noGps")}</p>;
  else
    body = (
      <Editor
        key={`${section}-${mode}-${preset?.n ?? 0}`}
        initial={preset?.range ?? null}
        vehicle={vehicles[section] ?? null}
        curve={curve}
        onCurve={chooseCurve}
        mode={mode}
        section={section}
        sec={sections[section]!}
        points={points}
        cuts={cuts}
        pointCounts={sections.map((s) => s.point_count)}
        tileUrl={tileUrl}
        attribution={attribution}
        disabled={busy}
        xMode={xMode}
        onXMode={setXMode}
        onAdd={(more) => setCuts(normalizeCuts([...cuts, ...more]))}
      />
    );

  return (
    <Dialog
      title={t("trim.title")}
      wide
      busy={busy}
      onClose={cancel}
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          {a.track_edit && (
            <button type="button" className={secondaryButton} disabled={busy} onClick={() => restore.mutate()}>
              {restore.isPending ? t("trim.restoring") : t("trim.restore")}
            </button>
          )}
          <div className="min-w-0 flex-1 text-sm">{failure && <span className="text-danger">{problemText(failure)}</span>}</div>
          <button type="button" className={secondaryButton} onClick={cancel} disabled={busy}>
            {t("edit.cancel")}
          </button>
          <button type="button" className={primaryButton} disabled={!changed || busy} onClick={() => save.mutate()}>
            {save.isPending ? t("edit.saving") : t("edit.save")}
          </button>
        </div>
      }
    >
      <p className="mb-3 text-sm text-muted">{t("trim.intro")}</p>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <div className="grid min-w-0 content-start gap-3">
          <fieldset className="flex flex-wrap gap-2" disabled={busy}>
            <legend className="sr-only">{t("trim.mode")}</legend>
            {(["trim", "cut"] as const).map((m) => (
              <label key={m} className="flex cursor-pointer items-start gap-2 rounded-lg border border-line px-3 py-2 text-sm has-[:checked]:border-accent">
                <input type="radio" name="trim-mode" className="mt-1" checked={mode === m} onChange={() => {
                    setPreset(null);
                    setMode(m);
                  }}
                />
                <span className="grid gap-0.5">
                  <span className="font-medium">{t(m === "trim" ? "trim.mode.trim" : "trim.mode.cut")}</span>
                  <span className="text-xs text-muted">{t(m === "trim" ? "trim.mode.trimHint" : "trim.mode.cutHint")}</span>
                </span>
              </label>
            ))}
          </fieldset>
          {sections.length > 1 && (
            <label className="grid gap-1">
              <span className="text-xs font-medium text-muted">{t("create.section")}</span>
              <select className={input} value={section} onChange={(ev) => {
                  setPreset(null);
                  setSection(Number(ev.target.value));
                }}>
                {sections.map((_, k) => (
                  <option key={k} value={k}>
                    {t("create.sectionN", { n: k + 1 })}
                  </option>
                ))}
              </select>
            </label>
          )}
          {vehicleSection >= 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-warn/50 bg-warn/10 px-3 py-2 text-sm" role="note" data-testid="trim-vehicle">
              <Car size={16} className="shrink-0 text-warn" aria-hidden="true" />
              <span className="min-w-0 flex-1">{t("trim.vehicle")}</span>
              <button type="button" className={secondaryButton} disabled={busy} onClick={pickVehicle}>
                {t("trim.vehicle.select")}
              </button>
            </div>
          )}
          {body}
        </div>
        <div className="grid content-start gap-2">
          <h3 className="text-sm font-semibold">{t("trim.list")}</h3>
          {cuts.length === 0 ? (
            <p className="text-sm text-muted">{t("trim.none")}</p>
          ) : (
            <ul className="grid gap-1.5" data-testid="trim-cuts">
              {cuts.map((c) => (
                <CutRow
                  key={`${c.section_index}-${c.start_index}`}
                  cut={c}
                  sec={sections[c.section_index]}
                  t0={t0}
                  numbered={sections.length > 1}
                  disabled={busy}
                  onRemove={() => setCuts(cuts.filter((x) => x !== c))}
                />
              ))}
            </ul>
          )}
          <p className="text-xs text-muted">{t("trim.effects")}</p>
        </div>
      </div>
    </Dialog>
  );
}

function CutRow({
  cut,
  sec,
  t0,
  numbered,
  disabled,
  onRemove,
}: {
  cut: TrackCut;
  sec: TrackSection | undefined;
  t0: number | null;
  numbered: boolean;
  disabled: boolean;
  onRemove: () => void;
}) {
  const info = sec ? cutInfo(sec, cut) : null;
  const at = (ms: number | null | undefined) => (ms == null || t0 == null ? "–" : duration(ms - t0));
  const kind = cut.start_index === 0 ? "trim.kind.start" : sec && cut.end_index >= sec.point_count - 1 ? "trim.kind.end" : "trim.kind.gap";
  return (
    <li className="flex items-center gap-2 rounded-lg border border-line bg-card-2 px-2 py-1.5 text-sm">
      <span className="grid min-w-0 flex-1">
        <span className="font-medium">
          {t(kind)}
          {numbered && <span className="font-normal text-muted"> · {t("create.sectionN", { n: cut.section_index + 1 })}</span>}
        </span>
        <span className="num text-xs text-muted">
          {at(info?.fromMs)} – {at(info?.toMs)}
          {info?.distanceM != null && ` · ${distanceText(info.distanceM)}`}
        </span>
      </span>
      <button type="button" className="grid min-h-8 min-w-8 place-items-center rounded-md hover:text-danger" aria-label={t("trim.remove")} title={t("trim.remove")} disabled={disabled} onClick={onRemove}>
        <X size={16} />
      </button>
    </li>
  );
}

function Editor({
  mode,
  initial,
  vehicle,
  curve,
  onCurve,
  section,
  sec,
  points,
  cuts,
  pointCounts,
  tileUrl,
  attribution,
  disabled,
  xMode,
  onXMode,
  onAdd,
}: {
  mode: CutMode;
  /** Anfangsauswahl statt der Vorgabe der Schnittart. */
  initial: Range | null;
  /** Erkannter Fahrzeugabschnitt in diesem Abschnitt (#165). */
  vehicle: Range | null;
  curve: Curve;
  onCurve: (c: Curve) => void;
  section: number;
  sec: TrackSection;
  points: SelPoint[];
  cuts: TrackCut[];
  pointCounts: number[];
  tileUrl: string;
  attribution: string;
  disabled: boolean;
  xMode: XMode;
  onXMode: (m: XMode) => void;
  onAdd: (cuts: TrackCut[]) => void;
}) {
  const [range, setRange] = useState<Range>(() => initial ?? initialSelection(mode, points));
  const [hover, setHover] = useState<number | null>(null);
  const [zoom, setZoom] = useState<Range | null>(null);
  const axis = useMemo(() => makeAxis("segment", total(points), 0, 0), [points]);
  const speeds = useMemo(() => speedCurve(sec, points), [sec, points]);
  const removed = useMemo(() => removedRanges(cuts, section, points), [cuts, section, points]);
  const more = cutsForSelection(mode, section, points, range, sec.point_count);
  const nothingLeft = more.length > 0 && removesEverything([...cuts, ...more], pointCounts);
  const stats = selectionStats(points, range);
  const totalM = total(points);
  const totalS = points[points.length - 1]?.t ?? null;
  // Distanz und, wenn vorhanden, Zeit (#119): „Bleibt: 48,3 km (1:42:10)“
  const both = (m: number, sec: number | null) => (sec == null ? distanceText(m) : `${distanceText(m)} (${duration(sec * 1000)})`);
  return (
    <>
      <div className="tc-no-callout grid min-w-0 content-start gap-3" onContextMenuCapture={preventContextMenu} data-testid="selection-controls">
        <SelectionMap
          kind="segment"
          points={points}
          range={range}
          onChange={setRange}
          hoverIndex={hover}
          tileUrl={tileUrl}
          attribution={attribution}
          removed={removed}
          vehicle={vehicle}
          tone={mode === "cut" ? "remove" : "keep"}
          onFit={(what) => setZoom(what === "sel" ? range : null)}
          grow={zoom != null}
        />
        <SelectionBar
          points={points}
          axis={axis}
          kind="segment"
          range={range}
          onChange={setRange}
          onHover={setHover}
          removed={removed}
          tone={mode === "cut" ? "remove" : "keep"}
          xMode={xMode}
          onXMode={onXMode}
          zoom={zoom}
          speeds={speeds}
          curve={curve}
          onCurve={onCurve}
          vehicle={vehicle}
        />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 text-sm text-muted" data-testid="trim-selection">
          {mode === "trim"
            ? t("trim.selection.trim", {
                kept: both(stats.lengthM, stats.durationS),
                removed: both(Math.max(0, totalM - stats.lengthM), totalS == null || stats.durationS == null ? null : Math.max(0, totalS - stats.durationS)),
              })
            : t("trim.selection.cut", { removed: both(stats.lengthM, stats.durationS) })}
          {nothingLeft && <span className="text-danger"> {t("trim.nothingLeft")}</span>}
        </span>
        <button type="button" className={secondaryButton} disabled={disabled || more.length === 0 || nothingLeft} onClick={() => onAdd(more)}>
          {t(mode === "trim" ? "trim.add.trim" : "trim.add.cut")}
        </button>
      </div>
    </>
  );
}
