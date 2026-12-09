// Knopf „⋯“ mit Aktionen zur ganzen Seite (#126), rechts in der Titelzeile. Gleiches Verhalten wie DownloadMenu.
import { useCallback, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { useMenuDismiss } from "./useMenuDismiss";

export interface MoreMenuItem {
  key: string;
  label: string;
  hint?: string;
  icon?: ReactNode;
  disabled?: boolean;
  onSelect: () => void;
}

export function MoreMenu({ label, items }: { label: string; items: MoreMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useMenuDismiss(open, box, close);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        className="grid h-9 w-9 place-items-center rounded-full border border-line bg-card text-muted hover:border-accent hover:text-text"
        onClick={() => setOpen((o) => !o)}
        data-testid="more-menu"
      >
        <MoreHorizontal size={18} />
      </button>
      {open && (
        <div role="menu" aria-label={label} className="absolute right-0 z-30 mt-1 min-w-[240px] rounded-lg border border-line bg-card py-1 shadow-lg">
          {items.map((i) => (
            <button
              key={i.key}
              type="button"
              role="menuitem"
              disabled={i.disabled}
              className="flex w-full items-start gap-2 px-3 py-1.5 text-left text-sm hover:bg-card-2 disabled:opacity-40 disabled:hover:bg-transparent"
              onClick={() => {
                setOpen(false);
                i.onSelect();
              }}
            >
              {i.icon && <span className="mt-0.5 text-muted">{i.icon}</span>}
              <span className="grid">
                <span>{i.label}</span>
                {i.hint && <span className="text-xs text-muted">{i.hint}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
