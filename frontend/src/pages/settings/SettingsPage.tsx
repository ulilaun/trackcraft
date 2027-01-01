import { Activity, CalendarRange, KeyRound, LayoutGrid, MapPin, Palette, RefreshCw, Server } from "lucide-react";
import { SectionLayout, type PageSection } from "../../components/SectionLayout";
import { useModules } from "../../hooks/useModules";
import { AccessSettings } from "./AccessSettings";
import { AppearanceSettings } from "./AppearanceSettings";
import { ElevationSettings } from "./ElevationSettings";
import { GarminSettings } from "./GarminSettings";
import { ModuleSettings } from "./ModuleSettings";
import { PlaceSettings } from "./PlaceSettings";
import { PlanTemplateSettings } from "./PlanTemplateSettings";
import { SportsSettings } from "./SportsSettings";
import { SystemPage } from "../SystemPage";

type Section = PageSection & { module?: "plan" };

/** Abschnitte in der Reihenfolge der Liste; der erste ist die Vorgabe auf großen Bildschirmen. */
const SECTIONS: Section[] = [
  { slug: "quellen", title: "settings.sources", hint: "settings.sourcesHint", icon: RefreshCw, render: () => <GarminSettings /> },
  { slug: "sportarten", title: "settings.sports", hint: "settings.sportsHint", icon: Activity, render: () => <SportsSettings /> },
  { slug: "plan-vorlagen", title: "settings.planTemplates", hint: "settings.planTemplatesHint", icon: CalendarRange, render: () => <PlanTemplateSettings />, module: "plan" },
  { slug: "orte", title: "settings.places", hint: "settings.placesHint", icon: MapPin, render: () => (
      <div className="grid gap-4">
        <PlaceSettings />
        <ElevationSettings />
      </div>
    ),
  },
  { slug: "bereiche", title: "settings.modules", hint: "settings.modulesHint", icon: LayoutGrid, render: () => <ModuleSettings /> },
  { slug: "darstellung", title: "settings.appearance", hint: "settings.appearanceHint", icon: Palette, render: () => <AppearanceSettings /> },
  { slug: "zugaenge", title: "settings.access", hint: "settings.accessHint", icon: KeyRound, render: () => <AccessSettings /> },
  { slug: "system", title: "settings.system", hint: "settings.systemHint", icon: Server, render: () => <SystemPage /> },
];

/**
 * Einstellungen hinter dem Zahnrad der Kopfzeile als Master-Detail (Uli 16.11.2026):
 * Aufbau und Adressen `/einstellungen/:section` siehe `SectionLayout`.
 * System (Versionen, Betrieb, Gesundheit) steht seit 27.11.2026 als letzter Abschnitt hier statt in der Kopfzeile.
 */
export function SettingsPage() {
  const modules = useModules();
  // Abschnitte ausgeschalteter Bereiche (#135) entfallen
  const sections = SECTIONS.filter((s) => !s.module || modules[s.module]);
  return <SectionLayout base="/einstellungen" titleKey="settings.title" navLabel="settings.sections" back="settings.back" sections={sections} />;
}
