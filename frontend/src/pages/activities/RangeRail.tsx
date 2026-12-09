import { useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import { t } from "../../i18n";

interface Props {
  /** Ganzer Bereich in x-Einheiten (km bzw. Meilen oder Sekunden). */
  min: number;
  max: number;
  value: [number, number];
  onChange: (v: [number, number]) => void;
  /** Text für Screenreader und Tooltip eines Griffs. */
  format: (x: number) => string;
  /** Kleinster Abstand der Griffe als Anteil am ganzen Bereich. */
  minSpan?: number;
}

/**
 * Schiene mit Start- und Endgriff und Band dazwischen (#122 Nachbesserung, Uli 09.12.): steuert den Ausschnitt des
 * Verlaufsdiagramms, im Aussehen wie die Auswahl beim Segment-Erstellen (SelectionBar). `touch-none`, damit Ziehen auf
 * dem Tablet nicht die Seite scrollt.
 */
export function RangeRail({ min, max, value, onChange, format, minSpan = 0.01 }: Props) {
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<{ which: "s" | "e" | "band"; x0: number; v0: [number, number] } | null>(null);
  const frame = useRef<number | null>(null);
  const next = useRef<[number, number] | null>(null);
  const width = max - min || 1;
  const gap = width * minSpan;
  const [a, b] = value;
  useEffect(
    () => () => {
      if (frame.current != null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  // Beim Ziehen höchstens einmal je Bild neu zeichnen, sonst ruckelt das Diagramm auf dem Tablet.
  const emit = (v: [number, number]) => {
    next.current = v;
    if (frame.current != null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (next.current) onChange(next.current);
    });
  };
  const xAt = (clientX: number) => {
    const box = rail.current!.getBoundingClientRect();
    return min + Math.min(1, Math.max(0, (clientX - box.left) / box.width)) * width;
  };
  const clamp = ([s, e]: [number, number], which: "s" | "e" | "band"): [number, number] => {
    if (which === "band") {
      const len = e - s;
      const ns = Math.min(Math.max(min, s), max - len);
      return [ns, ns + len];
    }
    if (which === "s") return [Math.min(Math.max(min, s), e - gap), e];
    return [s, Math.max(Math.min(max, e), s + gap)];
  };

  const down = (which: "s" | "e" | "band", ev: PointerEvent<HTMLElement>) => {
    ev.preventDefault();
    ev.stopPropagation();
    ev.currentTarget.setPointerCapture?.(ev.pointerId);
    drag.current = { which, x0: xAt(ev.clientX), v0: value };
  };
  const move = (ev: PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || !rail.current) return;
    const x = xAt(ev.clientX);
    if (d.which === "s") emit(clamp([x, d.v0[1]], "s"));
    else if (d.which === "e") emit(clamp([d.v0[0], x], "e"));
    else emit(clamp([d.v0[0] + x - d.x0, d.v0[1] + x - d.x0], "band"));
  };
  const up = () => (drag.current = null);
  const key = (which: "s" | "e") => (ev: KeyboardEvent) => {
    const k = ({ ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 } as Record<string, number>)[ev.key];
    if (!k) return;
    ev.preventDefault();
    const step = (width / 200) * (ev.shiftKey ? k * 10 : k);
    onChange(which === "s" ? clamp([a + step, b], "s") : clamp([a, b + step], "e"));
  };

  const pct = (x: number) => Math.min(100, Math.max(0, ((x - min) / width) * 100));
  const ls = pct(a);
  const le = pct(b);
  const thumb =
    "absolute top-1.5 h-[22px] w-[18px] -ml-[9px] cursor-ew-resize rounded-md border-2 border-white shadow focus-visible:outline-3 focus-visible:outline-accent";

  return (
    <div
      ref={rail}
      className="relative h-[34px] touch-none select-none"
      data-testid="range-rail"
      onPointerDown={(ev) => {
        if (ev.target !== ev.currentTarget) return;
        // Tippen auf die Schiene zieht den näheren Griff dorthin, wie beim Segment-Erstellen.
        const x = xAt(ev.clientX);
        onChange(Math.abs(x - a) <= Math.abs(x - b) ? clamp([x, b], "s") : clamp([a, x], "e"));
      }}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    >
      <div className="pointer-events-none absolute inset-x-0 top-[15px] h-1 rounded bg-line" />
      <div
        className="absolute top-3 h-2.5 cursor-grab rounded-full bg-accent active:cursor-grabbing"
        style={{ left: `${ls}%`, width: `${le - ls}%` }}
        title={t("chart.rail.band")}
        onPointerDown={(ev) => down("band", ev)}
      />
      {(["s", "e"] as const).map((which) => {
        const x = which === "s" ? a : b;
        return (
          <div
            key={which}
            role="slider"
            tabIndex={0}
            aria-label={t(which === "s" ? "chart.rail.from" : "chart.rail.to")}
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={x}
            aria-valuetext={format(x)}
            title={format(x)}
            className={`${thumb} ${which === "s" ? "bg-[#16a34a]" : "bg-[#dc2626]"}`}
            style={{ left: `${which === "s" ? ls : le}%` }}
            onPointerDown={(ev) => down(which, ev)}
            onKeyDown={key(which)}
          />
        );
      })}
    </div>
  );
}
