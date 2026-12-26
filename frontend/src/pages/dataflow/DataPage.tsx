import { NavLink } from "react-router-dom";
import { t, type TextKey } from "../../i18n";
import { BackupSection } from "../backup/BackupSection";
import { ExportCard } from "../backup/ExportCard";
import { ImportPage } from "../import/ImportPage";
import { GarminCard } from "./GarminCard";

const TABS: { to: string; key: TextKey }[] = [
  { to: "/daten", key: "data.tab.fetch" },
  { to: "/daten/sicherung", key: "data.tab.backup" },
];

/**
 * Seite „Daten“ (#166): alles zum Datenfluss in zwei Reitern mit eigener Adresse. `/daten`: Abruf aus Garmin Connect und
 * Import von Dateien; `/daten/sicherung`: Sicherung (#57, RFC-0012) und Gesamtexport (#58, RFC-0019).
 */
export function DataPage({ tab }: { tab: "fetch" | "backup" }) {
  return (
    <div className="grid grid-cols-1 gap-4">
      <h1 className="text-2xl font-bold">{t("nav.data")}</h1>
      <nav aria-label={t("data.tabs")} className="flex flex-wrap gap-1 border-b border-line">
        {TABS.map((x) => (
          <NavLink
            key={x.to}
            to={x.to}
            end
            className={({ isActive }) =>
              `-mb-px border-b-2 px-3 py-2 text-sm font-medium ${isActive ? "border-accent text-accent" : "border-transparent text-muted hover:text-text"}`
            }
          >
            {t(x.key)}
          </NavLink>
        ))}
      </nav>
      {tab === "fetch" ? (
        <>
          <GarminCard />
          <ImportPage />
        </>
      ) : (
        <>
          {/* Der Export erscheint auch, wenn der Sicherungsstatus fehlt. */}
          <BackupSection />
          <ExportCard />
        </>
      )}
    </div>
  );
}
