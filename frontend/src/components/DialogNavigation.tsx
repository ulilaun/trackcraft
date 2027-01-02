import type { ReactNode } from "react";
import { UNSAFE_NavigationContext as NavigationContext } from "react-router-dom";
import { useDialogNavigation } from "./dialogHistory";

/** Im Router um alle Seiten: Zurück im Browser schließt offene Fenster, siehe `dialogHistory`. */
export function DialogNavigation({ children }: { children: ReactNode }) {
  return <NavigationContext.Provider value={useDialogNavigation()}>{children}</NavigationContext.Provider>;
}
