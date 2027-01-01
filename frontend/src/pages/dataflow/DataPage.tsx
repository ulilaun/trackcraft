import { Archive, CloudDownload } from "lucide-react";
import { SectionLayout, type PageSection } from "../../components/SectionLayout";
import { BackupSection } from "../backup/BackupSection";
import { ExportCard } from "../backup/ExportCard";
import { ImportPage } from "../import/ImportPage";
import { GarminCard } from "./GarminCard";

const SECTIONS: PageSection[] = [
  { slug: "abruf", title: "data.fetch", hint: "data.fetchHint", icon: CloudDownload, render: () => (
      <div className="grid grid-cols-1 gap-4">
        <GarminCard />
        <ImportPage />
      </div>
    ),
  },
  { slug: "sicherung", title: "data.backup", hint: "data.backupHint", icon: Archive, render: () => (
      <div className="grid grid-cols-1 gap-4">
        {/* Der Export erscheint auch, wenn der Sicherungsstatus fehlt. */}
        <BackupSection />
        <ExportCard />
      </div>
    ),
  },
];

/**
 * Seite „Daten“ (#166): alles zum Datenfluss, gegliedert wie die Einstellungen (Uli 01.01.2027). `/daten/abruf`: Abruf aus
 * Garmin Connect und Import von Dateien; `/daten/sicherung`: Sicherung (#57, RFC-0012) und Gesamtexport (#58, RFC-0019).
 */
export function DataPage() {
  return <SectionLayout base="/daten" titleKey="nav.data" navLabel="data.sections" back="data.back" sections={SECTIONS} />;
}
