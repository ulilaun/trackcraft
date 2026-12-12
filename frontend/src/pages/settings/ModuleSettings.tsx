import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiPatch, type ModulesResponse } from "../../api/client";
import { Card } from "../../components/Card";
import { Problem } from "../../components/Problem";
import { useModulesQuery, type ModuleKey } from "../../hooks/useModules";
import { t, type TextKey } from "../../i18n";

/** Reihenfolge wie in der Kopfzeile. */
const MODULES: { key: ModuleKey; title: TextKey; hint: TextKey }[] = [
  { key: "form", title: "nav.form", hint: "modules.formHint" },
  { key: "plan", title: "nav.plan", hint: "modules.planHint" },
  { key: "health", title: "nav.health", hint: "modules.healthHint" },
];

/** Einstellungen → Wählbare Bereiche (#135): Form, Plan und Gesundheit einzeln ein-/ausschalten, für alle Geräte. */
export function ModuleSettings() {
  const queryClient = useQueryClient();
  const modules = useModulesQuery();
  const save = useMutation({
    mutationFn: (change: Partial<Record<ModuleKey, boolean>>) => apiPatch<ModulesResponse>("/modules", change),
    onSuccess: (r) => queryClient.setQueryData(["modules"], r),
  });
  const m = modules.data?.data;

  return (
    <Card>
      <div className="grid gap-3 text-sm">
        <p className="text-muted">{t("modules.intro")}</p>
        {modules.error ? (
          <Problem error={modules.error} />
        ) : !m ? (
          <p className="text-muted">{t("state.loading")}</p>
        ) : (
          <ul className="grid divide-y divide-line">
            {MODULES.map(({ key, title, hint }) => (
              <li key={key} className="flex items-center gap-3 py-2.5">
                <span id={`module-${key}`} className="grid min-w-0 flex-1 gap-0.5">
                  <span className="font-medium">{t(title)}</span>
                  <span className="text-xs text-muted">{t(hint)}</span>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={m[key]}
                  aria-labelledby={`module-${key}`}
                  disabled={save.isPending}
                  onClick={() => save.mutate({ [key]: !m[key] })}
                  className={`relative h-6 w-11 shrink-0 rounded-full transition-colors disabled:opacity-60 ${m[key] ? "bg-accent-strong" : "bg-line"}`}
                >
                  <span
                    aria-hidden="true"
                    className={`absolute top-1 size-4 rounded-full bg-white shadow transition-[left] ${m[key] ? "left-6" : "left-1"}`}
                  />
                </button>
              </li>
            ))}
          </ul>
        )}
        {save.error && <Problem error={save.error} />}
      </div>
    </Card>
  );
}
