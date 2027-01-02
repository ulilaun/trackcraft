import { useLayoutEffect } from "react";
import { useLocation, useNavigationType } from "react-router-dom";

/**
 * Eine neu geöffnete Seite beginnt oben; ohne das bliebe sie auf der Scrollhöhe der vorigen stehen, sobald ihre Daten
 * schon im Speicher liegen. Bei Vor und Zurück stellt der Browser die Höhe wieder her, ein ersetzter Eintrag
 * (Filter, nächste Aktivität) behält sie.
 */
export function ScrollToTop() {
  const { pathname } = useLocation();
  const type = useNavigationType();
  useLayoutEffect(() => {
    if (type === "PUSH") window.scrollTo(0, 0);
    // Nur beim Wechsel der Seite, nicht bei neuen Parametern derselben Seite
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  return null;
}
