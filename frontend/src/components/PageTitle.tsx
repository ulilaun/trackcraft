import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { brand } from "../brand";
import { t, type TextKey } from "../i18n";

const TITLES: [path: RegExp, key: TextKey][] = [
  [/^\/aktivitaeten\/[^/]+\/vergleich/, "title.compare"],
  [/^\/(aktivitaeten|segmente|strecken)\/[^/]+\/3d/, "elevationProfile.open"],
  [/^\/aktivitaeten\/./, "title.activity"],
  [/^\/segmente\/./, "title.segment"],
  [/^\/strecken\/./, "title.route"],
  [/^\/aktivitaeten/, "nav.activities"],
  [/^\/segmente/, "nav.segments"],
  [/^\/strecken/, "nav.routes"],
  [/^\/karte/, "nav.map"],
  [/^\/statistik/, "nav.statistics"],
  [/^\/form/, "nav.form"],
  [/^\/plan/, "nav.plan"],
  [/^\/gesundheit/, "nav.health"],
  [/^\/daten/, "nav.data"],
  [/^\/einstellungen/, "nav.settings"],
  [/^\/konto/, "nav.account"],
];

/**
 * Titel der Seite für Tab und Browserverlauf. Nur die Art der Seite, nicht der Name einer Aktivität oder eines Segments:
 * Namen enthalten oft Orte, und die sollen nicht im Browserverlauf stehen (wie der Kartenausschnitt, RFC-0020).
 */
export function PageTitle() {
  const { pathname } = useLocation();
  useEffect(() => {
    const key = TITLES.find(([path]) => path.test(pathname))?.[1];
    document.title = key ? `${t(key)} – ${brand.name}` : brand.name;
  }, [pathname]);
  return null;
}
