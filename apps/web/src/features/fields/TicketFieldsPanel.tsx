import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { ErrorNote, Spinner, useToast } from "../../components/ui";
import { usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { errorText, supabase } from "../../lib/supabase";
import type { PanelProps } from "../registry";
import { FieldInput, useFieldErrors } from "./CustomFieldsForm";
import { applicable, defLabel, display, payload, useFieldDefs, withValue, type FieldValues } from "./data";

/** The ticket's custom field values, editable by anyone who can update the ticket (same rule as the database). */
export function TicketFieldsPanel({ id, orgId }: PanelProps) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: all } = useFieldDefs(orgId);
  const { data: people } = usePeople(orgId);
  const key = ["ticket", id, "fields"]; // under ["ticket", id], so the page's refreshes (e.g. a new application) reach it
  const { data, isPending, error } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const [tk, vals] = await Promise.all([
        supabase.from("tickets").select("application_id").eq("id", id).single(),
        supabase.from("ticket_field_values").select("field_id, value").eq("ticket_id", id),
      ]);
      if (tk.error) throw tk.error;
      if (vals.error) throw vals.error;
      return { app: tk.data.application_id as string | null, values: Object.fromEntries(vals.data.map((r) => [r.field_id, r.value])) as FieldValues };
    },
  });
  const [draft, setDraft] = useState<FieldValues | null>(null);
  const save = useMutation({
    mutationFn: async (v: FieldValues) => {
      const { error } = await supabase.rpc("set_ticket_fields", { p_ticket: id, p_values: payload(v, defs) });
      if (error) throw new Error(errorText(error));
    },
    onSuccess: () => { setDraft(null); toast(t("Saved")); void qc.invalidateQueries({ queryKey: key }); },
  });

  const defs = applicable(all, data?.app ?? null);
  const check = useFieldErrors(defs, draft ?? {});
  if (error) return <ErrorNote error={error} />;
  if (isPending || !all) return <div className="skeleton h-16" />;
  if (!defs.length) return null;

  const nameOf = (uid: string) => people?.get(uid)?.full_name;
  const submit = (e: FormEvent) => { e.preventDefault(); if (draft && check.validate()) save.mutate(draft); };

  return (
    <section aria-labelledby={`fields-${id}`}>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 id={`fields-${id}`} className="eyebrow">{t("Request details")}</h2>
        {!draft && <button type="button" className="btn btn-quiet btn-sm" onClick={() => { save.reset(); setDraft(data.values); }}>{t("Edit")}</button>}
      </div>
      {draft ? (
        <form onSubmit={submit} noValidate className="space-y-4">
          <div ref={check.box} className="space-y-4">
          {defs.map((d) => <FieldInput key={d.id} def={d} orgId={orgId} value={draft[d.id]} error={check.errors[d.id]} onChange={(v) => setDraft(withValue(draft, d.id, v))} />)}
          </div>
          <ErrorNote error={save.error} />
          <div className="flex justify-end gap-2">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDraft(null)}>{t("Cancel")}</button>
            <button className="btn btn-solid btn-sm" disabled={save.isPending}>{save.isPending ? <Spinner /> : t("Save")}</button>
          </div>
        </form>
      ) : (
        <dl className="divide-y divide-line border-y border-line text-[14px]">
          {defs.map((d) => {
            const text = display(d, data.values[d.id], nameOf);
            return (
              <div key={d.id} className="flex items-baseline justify-between gap-4 py-2.5">
                <dt className="text-mute">{defLabel(d)}</dt>
                <dd className={text ? "min-w-0 break-words text-right" : "text-dim"}>{text || t("Not set")}</dd>
              </div>
            );
          })}
        </dl>
      )}
    </section>
  );
}
