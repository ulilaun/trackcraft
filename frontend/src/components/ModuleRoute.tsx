import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { useModules, type ModuleKey } from "../hooks/useModules";

/** Seite eines wählbaren Bereichs (#135): ausgeschaltet führt die Adresse zum Dashboard. */
export function ModuleRoute({ module, children }: { module: ModuleKey; children: ReactNode }) {
  const modules = useModules();
  if (modules.loaded && !modules[module]) return <Navigate to="/" replace />;
  return <>{children}</>;
}
