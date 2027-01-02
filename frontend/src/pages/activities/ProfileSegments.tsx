import { useMemo } from "react";
import { t } from "../../i18n";
import { distWithUnit, num } from "../../utils/format";
import type { ProfilePoint } from "./elevationProfileModel";
import { COMPACT_BELOW } from "./ElevationProfileViews";
import { lanes, type SegmentHit } from "./profileSegmentModel";

/** Mindestbreite eines Balkens, damit er sich antippen lässt. */
const MIN_PX = 16;

/** Eigene Segmente als schmale Balken unter dem Profil der ganzen Strecke; Antippen nennt den Namen und hebt das Stück hervor. */
export function ProfileSegments({ pts, hits, width, selected, onSelect }: { pts: ProfilePoint[]; hits: SegmentHit[]; width: number; selected: SegmentHit | null; onSelect: (h: SegmentHit | null) => void }) {
  const side = width < COMPACT_BELOW ? 8 : 14;
  const total = pts[pts.length - 1]!.d;
  const scale = (width - 2 * side) / total;
  const rows = useMemo(() => lanes(pts, hits, MIN_PX / scale), [pts, hits, scale]);
  if (hits.length === 0) return <p className="text-xs text-muted">{t("elevationProfile.segments.none")}</p>;
  const describe = (h: SegmentHit) => {
    const [a, b] = [pts[h.from]!, pts[h.to]!];
    return t("elevationProfile.segments.detail", {
      length: distWithUnit(b.d - a.d, 1),
      grade: num(((b.ele - a.ele) / (b.d - a.d)) * 100, 1),
      from: distWithUnit(a.d, 1),
      to: distWithUnit(b.d, 1),
    });
  };
  return (
    <div className="-mt-2 flex flex-col gap-1">
      <div className="max-h-28 overflow-y-auto" role="group" aria-label={t("elevationProfile.segments")}>
        {rows.map((row, i) => (
          <div key={i} className="relative h-5">
            {row.map((h) => {
              const w = Math.max(MIN_PX, (pts[h.to]!.d - pts[h.from]!.d) * scale);
              return (
                <button
                  key={`${h.id}-${h.from}`}
                  type="button"
                  aria-pressed={h === selected}
                  aria-label={h.name}
                  title={h.name}
                  className="group absolute inset-y-0 flex items-center"
                  style={{ left: Math.min(side + pts[h.from]!.d * scale, width - side - w), width: w }}
                  onClick={() => onSelect(h === selected ? null : h)}
                >
                  <span className={`h-2 w-full rounded-full group-hover:bg-selected ${h === selected ? "bg-selected" : "bg-muted"}`} />
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <p className="text-xs text-muted" role="status">
        {selected ? (
          <>
            <span className="font-semibold text-text">{selected.name}</span> · {describe(selected)}
          </>
        ) : (
          t("elevationProfile.segments.hint")
        )}
      </p>
    </div>
  );
}
