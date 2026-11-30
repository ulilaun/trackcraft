import type { ReactNode } from "react";

/**
 * Sortierbarer Spaltenkopf (#78): Knopf im Kopf für Maus und Tastatur, aktive Spalte mit ↑/↓,
 * sortierbare, aber inaktive Spalten mit blassem ⇅, damit man sieht, dass man klicken kann.
 */
export function SortTh({
  children,
  active,
  desc,
  onClick,
  align = "right",
  className = "px-3 py-2.5",
  title,
}: {
  children: ReactNode;
  active: boolean;
  desc: boolean;
  onClick: () => void;
  align?: "left" | "right";
  className?: string;
  title?: string;
}) {
  return (
    <th
      className={`${className} font-medium ${align === "left" ? "text-left" : "text-right"}`}
      aria-sort={active ? (desc ? "descending" : "ascending") : "none"}
      title={title}
    >
      <button
        type="button"
        onClick={onClick}
        className={`inline-flex cursor-pointer select-none items-center gap-1 whitespace-nowrap font-medium hover:text-text ${active ? "text-text" : ""}`}
      >
        {children}
        <span aria-hidden="true" className={active ? "" : "opacity-40"} data-testid="sort-mark">
          {active ? (desc ? "↓" : "↑") : "⇅"}
        </span>
      </button>
    </th>
  );
}
