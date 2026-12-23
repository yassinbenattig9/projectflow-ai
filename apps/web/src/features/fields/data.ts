import { useQuery } from "@tanstack/react-query";
import { getLang, locale, t } from "../../lib/prefs";
import { supabase } from "../../lib/supabase";

export const FIELD_TYPES = ["text", "long_text", "number", "date", "select", "multi_select", "user", "checkbox"] as const;
export type FieldType = (typeof FIELD_TYPES)[number];
export interface FieldOption { value: string; label: string; label_fr?: string | null }
export interface FieldDef {
  id: string; org_id: string; application_id: string | null; key: string; label: string; label_fr: string | null; help: string | null;
  type: FieldType; options: FieldOption[]; required: boolean; position: number; is_active: boolean;
}
/** Field id → value as stored (string, number, boolean, string[]). Empty values are left out. */
export type FieldValues = Record<string, unknown>;

export const typeLabel = (x: FieldType) => ({
  text: t("Short text"), long_text: t("Long text"), number: t("Number"), date: t("Date"),
  select: t("Single choice"), multi_select: t("Multiple choice"), user: t("Person"), checkbox: t("Checkbox"),
})[x];

const fr = () => getLang() === "fr";
export const defLabel = (d: Pick<FieldDef, "label" | "label_fr">) => (fr() && d.label_fr) || d.label;
export const optionLabel = (o: FieldOption) => (fr() && o.label_fr) || o.label;

/** Every field of the org, in order (leads also get inactive ones; members only active ones, by RLS). */
export function useFieldDefs(orgId: string) {
  return useQuery({
    queryKey: ["field_defs", orgId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("field_defs").select("*").eq("org_id", orgId).order("position").order("created_at");
      if (error) throw error;
      return data as FieldDef[];
    },
  });
}

/** Active fields shown on a request for this application (or none chosen). */
export const applicable = (defs: FieldDef[] | undefined, applicationId: string | null) =>
  (defs ?? []).filter((d) => d.is_active && (!d.application_id || d.application_id === applicationId));

export const isEmpty = (v: unknown) =>
  v == null || v === false || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && !v.length) || (typeof v === "number" && Number.isNaN(v));

/** Set one value, dropping it when empty so the object holds only what the person filled in. */
export function withValue(values: FieldValues, id: string, v: unknown): FieldValues {
  const { [id]: _old, ...rest } = values;
  return isEmpty(v) ? rest : { ...rest, [id]: v };
}

/** Only the values of fields that apply; returns the same object when nothing was dropped. */
export function prune(values: FieldValues, defs: FieldDef[]): FieldValues {
  const ids = new Set(defs.map((d) => d.id));
  const keys = Object.keys(values);
  return keys.every((k) => ids.has(k)) ? values : Object.fromEntries(keys.filter((k) => ids.has(k)).map((k) => [k, values[k]]));
}

/** Payload for set_ticket_fields: every applicable field, null meaning "clear it". */
export const payload = (values: FieldValues, defs: FieldDef[]) =>
  Object.fromEntries(defs.map((d) => [d.id, isEmpty(values[d.id]) ? null : values[d.id]]));

export const missing = (values: FieldValues, defs: FieldDef[]) => defs.filter((d) => d.required && isEmpty(values[d.id]));

/** "2026-12-31" as a local date (not UTC midnight, which shows the day before west of Greenwich). */
const localDay = (s: string) => { const [y, m, d] = s.split("-").map(Number); return new Date(y!, m! - 1, d!); };

/** A value as people read it. `nameOf` resolves user ids. */
export function display(d: FieldDef, v: unknown, nameOf: (id: string) => string | undefined): string {
  if (isEmpty(v)) return "";
  const opt = (x: unknown) => { const o = d.options.find((o) => o.value === x); return o ? optionLabel(o) : String(x); };
  switch (d.type) {
    case "number": return Number(v).toLocaleString(locale());
    case "date": return localDay(String(v)).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
    case "checkbox": return t("Yes");
    case "select": return opt(v);
    case "multi_select": return (v as unknown[]).map(opt).join(", ");
    case "user": return nameOf(String(v)) ?? t("former member");
    default: return String(v);
  }
}

/** A key people can read in exports and integrations, from the label: "Cost centre" → "cost_centre". */
export const slug = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^[^a-z]+|_+$/g, "").slice(0, 40);

/** The ticket-history line for a 'field' event (to_value is JSON written by field_values_log), after the actor's name. */
export function fieldEventText(toValue: string | null): string {
  let e: { type?: FieldType; label?: string; label_fr?: string | null; from?: string | null; to?: string | null; from_fr?: string | null; to_fr?: string | null };
  try { e = JSON.parse(toValue ?? ""); } catch { return t("changed a request field"); }
  const show = (v: string | null | undefined) => {
    if (v == null) return null;
    if (e.type === "checkbox") return v === "true" ? t("Yes") : t("No");
    if (e.type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return localDay(v).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
    if (e.type === "number" && v !== "" && Number.isFinite(Number(v))) return Number(v).toLocaleString(locale());
    return v;
  };
  const field = defLabel({ label: e.label ?? "", label_fr: e.label_fr ?? null });
  const from = show(fr() ? e.from_fr ?? e.from : e.from), to = show(fr() ? e.to_fr ?? e.to : e.to);
  if (to == null) return t("cleared {field}", { field });
  if (from == null) return t("set {field} to {to}", { field, to });
  return t("changed {field} from {from} to {to}", { field, from, to });
}
