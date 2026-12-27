import type { Access, AccessArea, AccessInput } from "../../api/client";
import type { ModuleKey } from "../../hooks/useModules";
import type { TextKey } from "../../i18n";

/** Bereiche in der Reihenfolge der Kopfzeile (#150); Form, Plan und Gesundheit hängen an ihrem Modul. */
export const AREAS: { key: AccessArea; title: TextKey; hint: TextKey; module?: ModuleKey }[] = [
  { key: "activities", title: "nav.activities", hint: "access.area.activities" },
  { key: "segments", title: "nav.segments", hint: "access.area.segments" },
  { key: "routes", title: "nav.routes", hint: "access.area.routes" },
  { key: "statistics", title: "nav.statistics", hint: "access.area.statistics" },
  { key: "form", title: "nav.form", hint: "access.area.form", module: "form" },
  { key: "plan", title: "nav.plan", hint: "access.area.plan", module: "plan" },
  { key: "health", title: "nav.health", hint: "access.area.health", module: "health" },
];

export const NAME_MAX = 80;

export interface AccessForm {
  name: string;
  areas: AccessArea[];
  heartRate: boolean;
  planWrite: boolean;
}

/** Neuer Zugang: noch nichts freigegeben, Herzfrequenz (Uli 19.12.2026) und „Darf planen“ (#180) aus. */
export const emptyForm: AccessForm = { name: "", areas: [], heartRate: false, planWrite: false };

export function formOf(a: Access): AccessForm {
  return { name: a.name, areas: [...a.areas], heartRate: a.heart_rate, planWrite: a.plan_write };
}

/** Bereich ein- oder ausschalten; Reihenfolge wie in `AREAS`. */
export function toggleArea(areas: AccessArea[], key: AccessArea): AccessArea[] {
  const set = new Set(areas);
  if (set.has(key)) set.delete(key);
  else set.add(key);
  return AREAS.map((a) => a.key).filter((k) => set.has(k));
}

export function formProblem(form: AccessForm): TextKey | null {
  const name = form.name.trim();
  if (!name) return "access.nameRequired";
  if ([...name].length > NAME_MAX) return "access.nameTooLong";
  return null;
}

/** Body für POST bzw. PATCH; beim Ändern nur, was sich geändert hat, `null` = nichts zu speichern. */
export function inputOf(form: AccessForm, before?: Access): AccessInput | null {
  const name = form.name.trim();
  if (!before) return { name, areas: form.areas, heart_rate: form.heartRate, plan_write: form.planWrite };
  const body: AccessInput = {};
  if (name !== before.name) body.name = name;
  if (form.areas.join() !== before.areas.join()) body.areas = form.areas;
  if (form.heartRate !== before.heart_rate) body.heart_rate = form.heartRate;
  if (form.planWrite !== before.plan_write) body.plan_write = form.planWrite;
  return Object.keys(body).length ? body : null;
}
