import { useEffect, useId, useImperativeHandle, useRef, useState, type Ref } from "react";
import { usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { applicable, defLabel, missing, optionLabel, prune, useFieldDefs, withValue, type FieldDef, type FieldValues } from "./data";

export interface CustomFieldsHandle {
  /** Shows an error next to each missing required field and focuses the first; true when nothing is missing. */
  validate: () => boolean;
}

/**
 * In-app validation (forms using it set noValidate, so the browser's untranslated popups never show).
 * Errors appear after the first validate() and then follow the values, so fixing a field clears its error at once.
 */
export function useFieldErrors(defs: FieldDef[], values: FieldValues) {
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  const errors: Record<string, string> = shown
    ? Object.fromEntries(missing(values, defs).map((d) => [d.id, d.type === "checkbox" ? t("Tick this box to continue.") : t("Fill in this field.")]))
    : {};
  const validate = () => {
    const bad = missing(values, defs);
    setShown(true);
    if (bad.length) box.current?.querySelector<HTMLElement>(`[data-field="${bad[0]!.id}"]`)?.focus();
    return !bad.length;
  };
  return { box, errors, validate };
}

/**
 * The org's custom fields for a request, as form inputs. `value` holds only filled-in fields of the current
 * application (others are dropped when the application changes), ready for create_ticket_with_fields.
 * Call `ref.current.validate()` before submitting.
 */
export function CustomFieldsForm({ applicationId, value, onChange, ref }: {
  applicationId: string | null; value: FieldValues; onChange: (v: FieldValues) => void; ref?: Ref<CustomFieldsHandle>;
}) {
  const me = useMe();
  const { data: all } = useFieldDefs(me.orgId);
  const defs = applicable(all, applicationId);
  const pruned = all ? prune(value, defs) : value;
  useEffect(() => { if (pruned !== value) onChange(pruned); }, [pruned, value, onChange]);
  const { box, errors, validate } = useFieldErrors(defs, value);
  useImperativeHandle(ref, () => ({ validate }));
  if (!defs.length) return null;
  return (
    <div ref={box} className="space-y-5">
      {defs.map((d) => <FieldInput key={d.id} def={d} orgId={me.orgId} value={value[d.id]} error={errors[d.id]} onChange={(v) => onChange(withValue(value, d.id, v))} />)}
    </div>
  );
}

/** One labelled input for a field, by type, with its error (if any) announced and linked to the input. */
export function FieldInput({ def: d, orgId, value, error, onChange }: { def: FieldDef; orgId: string; value: unknown; error?: string; onChange: (v: unknown) => void }) {
  const id = useId();
  const help = d.help ? <p id={`${id}-help`} className="mt-1 text-[12px] text-dim">{d.help}</p> : null;
  const err = error ? <p id={`${id}-err`} className="mt-1 text-[12.5px] text-rose-ink">{error}</p> : null;
  const describedBy = [d.help && `${id}-help`, error && `${id}-err`].filter(Boolean).join(" ") || undefined;
  const common = { id, "data-field": d.id, "aria-required": d.required || undefined, "aria-invalid": !!error || undefined, "aria-describedby": describedBy };
  const label = (
    <label htmlFor={id} className="label">
      {defLabel(d)}{!d.required && <span className="ml-1 font-normal text-dim">{t("(optional)")}</span>}
    </label>
  );
  const str = typeof value === "string" ? value : "";

  if (d.type === "checkbox") {
    return (
      <div>
        <label htmlFor={id} className="flex cursor-pointer items-start gap-2.5 text-[14px]">
          <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-ink)]" {...common} checked={value === true} onChange={(e) => onChange(e.target.checked)} />
          <span>{defLabel(d)}</span>
        </label>
        {help}{err}
      </div>
    );
  }
  let input;
  switch (d.type) {
    case "long_text":
      input = <textarea className="field min-h-[96px] resize-y" maxLength={10000} {...common} value={str} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "number":
      input = <input type="number" step="any" className="field tabular" {...common} value={typeof value === "number" ? value : ""}
        onChange={(e) => onChange(e.target.value === "" ? null : e.target.valueAsNumber)} />;
      break;
    case "date":
      input = <input type="date" className="field tabular" {...common} value={str} onChange={(e) => onChange(e.target.value)} />;
      break;
    case "select":
      input = (
        <select className="field" {...common} value={str} onChange={(e) => onChange(e.target.value)}>
          <option value="">{t("Choose…")}</option>
          {d.options.map((o) => <option key={o.value} value={o.value}>{optionLabel(o)}</option>)}
        </select>
      );
      break;
    case "multi_select": {
      const picked = Array.isArray(value) ? (value as string[]) : [];
      input = (
        <fieldset aria-describedby={describedBy} aria-invalid={common["aria-invalid"]} className="flex flex-wrap gap-2">
          <legend className="sr-only">{defLabel(d)}</legend>
          {d.options.map((o, i) => (
            <label key={o.value} className="flex cursor-pointer items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-[13px] has-[:checked]:border-ink has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ink/30">
              <input type="checkbox" className="size-3.5 accent-[var(--color-ink)]" checked={picked.includes(o.value)}
                {...(i === 0 ? { id, "data-field": d.id } : {})}
                onChange={(e) => onChange(e.target.checked ? [...picked, o.value] : picked.filter((x) => x !== o.value))} />
              {optionLabel(o)}
            </label>
          ))}
        </fieldset>
      );
      break;
    }
    case "user":
      input = <PersonSelect orgId={orgId} common={common} value={str} onChange={onChange} />;
      break;
    default:
      input = <input className="field" maxLength={500} {...common} value={str} onChange={(e) => onChange(e.target.value)} />;
  }
  return <div>{label}{input}{help}{err}</div>;
}

function PersonSelect({ orgId, common, value, onChange }: { orgId: string; common: Record<string, unknown>; value: string; onChange: (v: string) => void }) {
  const { data: people } = usePeople(orgId);
  const list = [...(people?.values() ?? [])].sort((a, b) => a.full_name.localeCompare(b.full_name));
  return (
    <select className="field" {...common} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{t("Choose a person…")}</option>
      {list.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
    </select>
  );
}
