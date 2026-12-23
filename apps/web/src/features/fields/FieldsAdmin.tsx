import { useMutation, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState, type FormEvent } from "react";
import { Plus, X } from "../../components/icons";
import { Empty, ErrorNote, Page, PageHeader, useToast } from "../../components/ui";
import { useCatalog } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Modal, Section, SaveButton, Toggle, asError, must, useConfirm } from "../admin/kit";
import { FIELD_TYPES, defLabel, slug, typeLabel, useFieldDefs, type FieldDef, type FieldOption } from "./data";

type Draft = Omit<FieldDef, "id" | "org_id" | "position"> & { id?: string; keyTouched?: boolean };
const blank = (): Draft => ({ application_id: null, key: "", label: "", label_fr: null, help: null, type: "text", options: [], required: false, is_active: true });
const hasOptions = (x: string) => x === "select" || x === "multi_select";

/** Workspace → Request fields: leads shape what requests ask for, for every request or one application's. */
export default function FieldsAdmin() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const { data: defs, isPending, error } = useFieldDefs(me.orgId);
  const { data: catalog } = useCatalog(me.orgId);
  const [editing, setEditing] = useState<Draft | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["field_defs", me.orgId] });

  const save = useMutation({
    mutationFn: async ({ id, keyTouched: _k, ...d }: Draft) => {
      const row = {
        ...d, label: d.label.trim(), label_fr: d.label_fr?.trim() || null, help: d.help?.trim() || null,
        options: hasOptions(d.type) ? d.options.map((o, i) => ({ value: o.value.trim() || slug(o.label) || `option_${i + 1}`, label: o.label.trim(), label_fr: o.label_fr?.trim() || null })) : [],
      };
      await must(id ? supabase.from("field_defs").update(row).eq("id", id)
        : supabase.from("field_defs").insert({ ...row, org_id: me.orgId, position: Math.max(0, ...(defs ?? []).map((x) => x.position)) + 1 }));
    },
    onSuccess: (_r, d) => { toast(d.id ? t("Saved") : t("Field added")); setEditing(null); void refresh(); },
  });
  const patch = useMutation({
    mutationFn: async (rows: { id: string; values: Partial<FieldDef> }[]) => {
      for (const r of rows) await must(supabase.from("field_defs").update(r.values).eq("id", r.id));
    },
    onError: (e) => toast(asError(e).message, "bad"),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: async (d: FieldDef) => {
      const { error } = await supabase.from("field_defs").delete().eq("id", d.id);
      if (!error) return t("“{name}” removed", { name: d.label });
      if (error.code !== "23503") throw asError(error);
      // tickets already hold values: keep them, stop asking
      await must(supabase.from("field_defs").update({ is_active: false }).eq("id", d.id));
      return t("“{name}” already has answers on tickets, so it was deactivated instead.", { name: d.label });
    },
    onSuccess: (msg) => { toast(msg); void refresh(); },
    onError: (e) => toast(asError(e).message, "bad"),
  });

  /** Swap with the neighbour, renumbering the list so equal positions can't stall the move. */
  const move = (i: number, by: -1 | 1) => {
    const list = [...(defs ?? [])];
    [list[i], list[i + by]] = [list[i + by]!, list[i]!];
    patch.mutate(list.flatMap((d, n) => (d.position === n + 1 ? [] : [{ id: d.id, values: { position: n + 1 } }])));
  };
  const appName = (id: string | null) => (id ? catalog?.apps.find((a) => a.id === id)?.name ?? t("Removed application") : t("Every request"));

  async function askRemove(d: FieldDef) {
    if (await confirm({
      title: t("Remove “{name}”?", { name: d.label }),
      body: t("If tickets already have answers for it, it is deactivated instead so those answers stay."),
      action: t("Remove"), danger: true,
    })) remove.mutate(d);
  }

  return (
    <Page wide>
      {dialog}
      <PageHeader eyebrow={t("Workspace")} title={t("Shape every")} accent={t("request.")}>
        {t("Ask for the details each team needs, such as a cost centre, an asset tag or a start date.")}
      </PageHeader>
      <Section title={t("Fields")} hint={t("Shown on the new request form and on each ticket. Fields tied to an application appear only for requests about it.")}
        actions={<button className="btn btn-ghost btn-sm" onClick={() => { save.reset(); setEditing(blank()); }}><Plus size={14} /> {t("Add field")}</button>}>
        {error ? <ErrorNote error={error} /> : isPending ? <div className="skeleton h-40" /> : !defs.length ? (
          <Empty title={t("No request fields yet")} action={<button className="btn btn-solid btn-sm" onClick={() => setEditing(blank())}><Plus size={14} /> {t("Add field")}</button>}>
            {t("Requests ask only for a description until you add fields.")}
          </Empty>
        ) : (
          <ul className="divide-y divide-line border-y border-line">
            {defs.map((d, i) => (
              <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
                <span className={clsx("min-w-0 flex-1", !d.is_active && "opacity-55")}>
                  <span className="flex flex-wrap items-center gap-2 font-medium">
                    {defLabel(d)}
                    {d.required && <span className="rounded-full bg-rose/10 px-2 py-0.5 text-[11.5px] font-normal text-rose-ink">{t("Required")}</span>}
                    {!d.is_active && <span className="rounded-full bg-fg/[.06] px-2 py-0.5 text-[11.5px] font-normal text-mute">{t("Inactive")}</span>}
                  </span>
                  <span className="block text-[12.5px] text-mute">{typeLabel(d.type)} · {appName(d.application_id)} · <code className="text-[12px]">{d.key}</code></span>
                </span>
                <span className="flex items-center gap-1">
                  <button className="btn btn-quiet btn-sm" disabled={i === 0 || patch.isPending} onClick={() => move(i, -1)} aria-label={t("Move {name} up", { name: d.label })}>↑</button>
                  <button className="btn btn-quiet btn-sm" disabled={i === defs.length - 1 || patch.isPending} onClick={() => move(i, 1)} aria-label={t("Move {name} down", { name: d.label })}>↓</button>
                  <button className="btn btn-quiet btn-sm" onClick={() => patch.mutate([{ id: d.id, values: { is_active: !d.is_active } }])}
                    aria-label={d.is_active ? t("Deactivate {name}", { name: d.label }) : t("Activate {name}", { name: d.label })}>
                    {d.is_active ? t("Deactivate") : t("Activate")}
                  </button>
                  <button className="btn btn-ghost btn-sm" onClick={() => { save.reset(); setEditing({ ...d, keyTouched: true }); }} aria-label={t("Edit {name}", { name: d.label })}>{t("Edit")}</button>
                  <button className="btn btn-quiet btn-sm" onClick={() => void askRemove(d)} aria-label={t("Remove “{name}”", { name: d.label })}>{t("Remove")}</button>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? t("Edit field") : t("New field")} wide>
        {editing && <FieldForm draft={editing} setDraft={setEditing} apps={catalog?.apps ?? []} busy={save.isPending} error={save.error}
          onCancel={() => setEditing(null)} onSubmit={() => save.mutate(editing)} />}
      </Modal>
    </Page>
  );
}

function FieldForm({ draft: d, setDraft, apps, busy, error, onCancel, onSubmit }: {
  draft: Draft; setDraft: (d: Draft) => void; apps: { id: string; name: string }[]; busy: boolean; error: Error | null;
  onCancel: () => void; onSubmit: () => void;
}) {
  const set = (p: Partial<Draft>) => setDraft({ ...d, ...p });
  const setOpt = (i: number, p: Partial<FieldOption>) => set({ options: d.options.map((o, n) => (n === i ? { ...o, ...p } : o)) });
  const dupKey = error && /duplicate key|field_defs_org_id/.test(error.message);
  return (
    <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); onSubmit(); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="fd-label" className="label">{t("Label")}</label>
          <input id="fd-label" className="field" required maxLength={80} autoFocus value={d.label}
            onChange={(e) => set({ label: e.target.value, ...(d.keyTouched ? {} : { key: slug(e.target.value) }) })} />
        </div>
        <div>
          <label htmlFor="fd-label-fr" className="label">{t("Label in French")} <span className="font-normal text-dim">{t("(optional)")}</span></label>
          <input id="fd-label-fr" className="field" maxLength={80} lang="fr" value={d.label_fr ?? ""} onChange={(e) => set({ label_fr: e.target.value })} />
        </div>
      </div>
      <div>
        <label htmlFor="fd-help" className="label">{t("Help text")} <span className="font-normal text-dim">{t("(optional)")}</span></label>
        <input id="fd-help" className="field" maxLength={300} value={d.help ?? ""} onChange={(e) => set({ help: e.target.value })} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <div>
          <label htmlFor="fd-type" className="label">{t("Type")}</label>
          <select id="fd-type" className="field" value={d.type}
            onChange={(e) => { const type = e.target.value as Draft["type"]; set({ type, options: hasOptions(type) && !d.options.length ? [{ value: "", label: "" }] : d.options }); }}>
            {FIELD_TYPES.map((x) => <option key={x} value={x}>{typeLabel(x)}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="fd-app" className="label">{t("Shown for")}</label>
          <select id="fd-app" className="field" value={d.application_id ?? ""} onChange={(e) => set({ application_id: e.target.value || null })}>
            <option value="">{t("Every request")}</option>
            {apps.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor="fd-key" className="label">{t("Key")}</label>
          <input id="fd-key" className="field font-mono text-[13px]" required pattern="[a-z][a-z0-9_]{0,39}" maxLength={40} value={d.key}
            aria-describedby="fd-key-hint" onChange={(e) => set({ key: e.target.value, keyTouched: true })} />
          <p id="fd-key-hint" className="mt-1 text-[12px] text-dim">{t("Lowercase letters, digits and _; used by exports.")}</p>
        </div>
      </div>

      {hasOptions(d.type) && (
        <fieldset>
          <legend className="label">{t("Options")}</legend>
          <ul className="space-y-2">
            {d.options.map((o, i) => (
              <li key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2">
                <input className="field" required maxLength={80} aria-label={t("Option {n} label", { n: i + 1 })} placeholder={t("Label")} value={o.label}
                  onChange={(e) => setOpt(i, { label: e.target.value })} />
                <input className="field" maxLength={80} lang="fr" aria-label={t("Option {n} label in French", { n: i + 1 })} placeholder={t("Label in French")} value={o.label_fr ?? ""}
                  onChange={(e) => setOpt(i, { label_fr: e.target.value })} />
                <button type="button" className="btn btn-quiet btn-sm" disabled={d.options.length < 2} onClick={() => set({ options: d.options.filter((_, n) => n !== i) })}
                  aria-label={t("Remove option {n}", { n: i + 1 })}><X size={14} /></button>
              </li>
            ))}
          </ul>
          <button type="button" className="btn btn-ghost btn-sm mt-2" disabled={d.options.length >= 100}
            onClick={() => set({ options: [...d.options, { value: "", label: "" }] })}><Plus size={14} /> {t("Add option")}</button>
        </fieldset>
      )}

      <div className="divide-y divide-line border-y border-line">
        <Toggle label={t("Required")} hint={d.type === "checkbox" ? t("The box must be ticked to send the request.") : t("Requests can't be sent without it.")}
          checked={d.required} onChange={(required) => set({ required })} />
        <Toggle label={t("Active")} hint={t("Shown on new requests and tickets.")} checked={d.is_active} onChange={(is_active) => set({ is_active })} />
      </div>
      <ErrorNote error={dupKey ? new Error(t("That key is already used for this scope.")) : error} />
      <div className="flex justify-end gap-2 border-t border-line pt-4">
        <button type="button" className="btn btn-ghost" onClick={onCancel}>{t("Cancel")}</button>
        <SaveButton busy={busy}>{d.id ? t("Save") : t("Add field")}</SaveButton>
      </div>
    </form>
  );
}
