import { useId, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, ChevronRight, type LucideIcon } from "lucide-react";
import { t, type TextKey } from "../i18n";

export type PageSection = { slug: string; title: TextKey; hint: TextKey; icon: LucideIcon; render: () => ReactNode };

/**
 * Seite als Master-Detail (Einstellungen, Daten): links die Abschnitte (ca. 28 %), rechts der gewählte;
 * Abschnitt in der URL `<base>/:section`, ohne Auswahl gilt auf großen Bildschirmen der erste.
 * Unter `lg` zuerst nur die Liste, ein Abschnitt dann allein mit Zurück-Link.
 */
export function SectionLayout({ base, titleKey, navLabel, back, sections }: { base: string; titleKey: TextKey; navLabel: TextKey; back: TextKey; sections: PageSection[] }) {
  const { section } = useParams();
  const fromList = (useLocation().state as { from?: string } | null)?.from === "sections";
  const navigate = useNavigate();
  const headingId = useId();
  const current = section ? sections.find((s) => s.slug === section) : undefined;
  if (section && !current) return <Navigate to={base} replace />;
  const shown = current ?? sections[0]!;

  return (
    <div className="grid grid-cols-1 min-w-0 gap-4">
      <h1 className="text-2xl font-bold">{t(titleKey)}</h1>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(220px,28%)_minmax(0,1fr)] lg:items-start">
        <nav
          aria-label={t(navLabel)}
          className={`${current ? "hidden lg:block" : ""} rounded-card border border-line bg-card p-2 shadow-sm lg:sticky lg:top-20`}
        >
          <ul className="grid gap-1">
            {sections.map((s) => {
              const active = s === shown;
              const Icon = s.icon;
              return (
                <li key={s.slug}>
                  <Link
                    to={`${base}/${s.slug}`}
                    state={section ? undefined : { from: "sections" }}
                    aria-current={active ? "page" : undefined}
                    className={`flex items-center gap-3 rounded-lg px-3 py-2.5 hover:bg-card-2 ${active ? "lg:bg-card-2 lg:text-accent" : ""}`}
                  >
                    <Icon size={18} className="shrink-0" aria-hidden="true" />
                    <span className="grid min-w-0">
                      <span className="font-medium">{t(s.title)}</span>
                      <span className="truncate text-xs text-muted">{t(s.hint)}</span>
                    </span>
                    <ChevronRight size={16} className="ml-auto shrink-0 text-muted lg:hidden" aria-hidden="true" />
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <section aria-labelledby={headingId} className={`${current ? "grid" : "hidden lg:grid"} min-w-0 gap-3`}>
          {current && (
            <Link
              to={base}
              className="flex items-center gap-1.5 text-sm text-muted hover:text-text lg:hidden"
              onClick={(e) => {
                // Aus der Liste geöffnet: wirklich zurück, statt die Liste ein zweites Mal in den Verlauf zu legen
                if (!fromList || e.ctrlKey || e.metaKey || e.shiftKey) return;
                e.preventDefault();
                navigate(-1);
              }}
            >
              <ArrowLeft size={16} />
              {t(back)}
            </Link>
          )}
          <h2 id={headingId} className="text-lg font-semibold">
            {t(shown.title)}
          </h2>
          {shown.render()}
        </section>
      </div>
    </div>
  );
}
