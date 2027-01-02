import { useMemo, type MouseEvent } from "react";
import { Link } from "react-router-dom";
import { ArrowRight } from "lucide-react";
import { t } from "../../i18n";
import { distWithUnit, num } from "../../utils/format";
import { segmentPath } from "../segments/segmentModel";
import type { ProfilePoint } from "./elevationProfileModel";
import { COMPACT_BELOW, SCALE_PX } from "./ElevationProfileViews";
import { overlaps, type SegmentHit } from "./profileSegmentModel";

/** Mindestbreite eines Balkens, damit er sich antippen lässt. */
const MIN_PX = 16;
/** Schraffur über Stücken, auf denen mehrere Segmente liegen. */
const HATCH = "repeating-linear-gradient(135deg, var(--tc-card) 0 2px, transparent 2px 5px)";

interface Props {
  pts: ProfilePoint[];
  hits: SegmentHit[];
  width: number;
  /** Steht darüber das flache Profil mit Höhen am Rand? Die Balken liegen genau unter ihm. */
  flat: boolean;
  selected: SegmentHit | null;
  onSelect: (h: SegmentHit | null) => void;
  /** Aktivität, deren Versuch die Segmentseite hervorhebt. */
  activityId?: string;
}

/** Eigene Segmente als eine Zeile schmaler Balken; Antippen nennt den Namen und hebt das Stück in Profil und Karte hervor. */
export function ProfileSegments({ pts, hits, width, flat, selected, onSelect, activityId }: Props) {
  const side = width < COMPACT_BELOW ? 8 : 14;
  const total = pts[pts.length - 1]!.d;
  const end = width - (flat ? SCALE_PX : side);
  const scale = (end - side) / total;
  /** Kurze zuletzt: sie liegen obenauf und bleiben sichtbar. */
  const bars = useMemo(
    () =>
      hits
        .map((h) => {
          const w = Math.max(MIN_PX, (pts[h.to]!.d - pts[h.from]!.d) * scale);
          return { h, w, x: Math.min(side + pts[h.from]!.d * scale, end - w) };
        })
        .sort((a, b) => b.w - a.w),
    [pts, hits, scale, side, end],
  );
  const shared = useMemo(() => overlaps(hits), [hits]);
  /** Liegen hier mehrere übereinander, wählt jedes weitere Antippen das nächste, danach keines. */
  const pick = (e: MouseEvent<HTMLElement>, h: SegmentHit) => {
    const x = e.clientX - (e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0);
    // Mit der Tastatur gibt es keine Stelle
    const here = e.detail === 0 ? [h] : bars.filter((b) => b.h === h || (x >= b.x && x <= b.x + b.w)).map((b) => b.h).reverse();
    const at = selected ? here.indexOf(selected) : -1;
    onSelect(here[at + 1] ?? null);
  };
  return (
    <div className="flex flex-col gap-1">
      <div className="relative h-7" role="group" aria-label={t("elevationProfile.segments")}>
        {bars.map(({ h, x, w }) => (
          <button
            key={`${h.id}-${h.from}`}
            type="button"
            aria-pressed={h === selected}
            aria-label={h.name}
            title={h.name}
            className="group absolute inset-y-0 flex items-center"
            style={{ left: x, width: w }}
            onClick={(e) => pick(e, h)}
          >
            <span className={`h-3 w-full rounded-full border border-card group-hover:bg-selected ${h === selected ? "bg-selected" : "bg-muted"}`} />
          </button>
        ))}
        {shared.map((o) => (
          <span
            key={o.from}
            data-testid="segment-overlap"
            className="pointer-events-none absolute top-1/2 h-2.5 -translate-y-1/2"
            style={{ left: side + pts[o.from]!.d * scale, width: (pts[o.to]!.d - pts[o.from]!.d) * scale, background: HATCH }}
            aria-hidden
          />
        ))}
      </div>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted" role="status">
        {selected ? (
          <>
            <span>
              <span className="font-semibold text-text">{selected.name}</span> · {describe(pts, selected)}
            </span>
            <Link to={segmentPath("segment", selected.id)} state={{ from: "profile", activityId }} className="inline-flex min-h-9 items-center gap-1 font-medium text-accent hover:underline">
              {t("elevationProfile.segments.open")}
              <ArrowRight size={14} aria-hidden />
            </Link>
          </>
        ) : (
          <span className="text-xs">{t("elevationProfile.segments.hint")}</span>
        )}
      </p>
    </div>
  );
}

function describe(pts: readonly ProfilePoint[], h: SegmentHit): string {
  const [a, b] = [pts[h.from]!, pts[h.to]!];
  return t("elevationProfile.segments.detail", {
    length: distWithUnit(b.d - a.d, 1),
    grade: num(((b.ele - a.ele) / (b.d - a.d)) * 100, 1),
    from: distWithUnit(a.d, 1),
    to: distWithUnit(b.d, 1),
  });
}
