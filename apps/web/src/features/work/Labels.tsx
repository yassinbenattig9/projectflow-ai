/** Org labels: pick them for a task, and (staff) create, rename, recolour or delete them in place. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { Check, Plus } from "../../components/icons";
import { useConfirm, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { errorText, supabase } from "../../lib/supabase";
import { LABEL_COLOR_NAMES, LABEL_COLORS, useLabels, type Label, type LabelColor } from "./data";
import { Pencil, TagIcon, Trash } from "./icons";
import { LabelChip, Popover } from "./ui";

function ColorPicker({ value, onChange }: { value: LabelColor; onChange: (c: LabelColor) => void }) {
  return (
    <div className="flex flex-wrap gap-1" role="radiogroup" aria-label={t("Colour")}>
      {(Object.keys(LABEL_COLORS) as LabelColor[]).map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={LABEL_COLOR_NAMES[c]()} title={LABEL_COLOR_NAMES[c]()} onClick={() => onChange(c)}
          className={clsx("grid size-6 place-items-center rounded-full", value === c ? "ring-2 ring-fg ring-offset-1 ring-offset-surface" : "hover:ring-1 hover:ring-line-strong")}>
          <span className="size-3.5 rounded-full" style={{ background: LABEL_COLORS[c] }} />
        </button>
      ))}
    </div>
  );
}

export function useLabelMutations(orgId: string) {
  const qc = useQueryClient();
  const toast = useToast();
  const done = () => { qc.invalidateQueries({ queryKey: ["labels", orgId] }); qc.invalidateQueries({ queryKey: ["tasks", orgId] }); };
  const fail = (e: Error) => toast(e.message, "bad");
  const create = useMutation({
    mutationFn: async (v: { name: string; color: LabelColor }) => {
      const { data, error } = await supabase.from("labels").insert({ org_id: orgId, ...v }).select("*").single();
      if (error) throw new Error(error.code === "23505" ? t("A label with this name already exists") : errorText(error));
      return data as Label;
    },
    onSuccess: done, onError: fail,
  });
  const update = useMutation({
    mutationFn: async ({ id, ...v }: { id: string; name: string; color: LabelColor }) => {
      const { error } = await supabase.from("labels").update(v).eq("id", id);
      if (error) throw new Error(error.code === "23505" ? t("A label with this name already exists") : errorText(error));
    },
    onSuccess: done, onError: fail,
  });
  const remove = useMutation({
    mutationFn: async (id: string) => { const { error } = await supabase.from("labels").delete().eq("id", id); if (error) throw new Error(errorText(error)); },
    onSuccess: done, onError: fail,
  });
  return { create, update, remove };
}

function EditRow({ label, orgId, onDone }: { label: Label; orgId: string; onDone: () => void }) {
  const [name, setName] = useState(label.name);
  const [color, setColor] = useState<LabelColor>(label.color);
  const { update, remove } = useLabelMutations(orgId);
  const [confirm, dialog] = useConfirm();
  return (
    <form className="space-y-2 rounded-lg bg-fg/[.04] p-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) update.mutate({ id: label.id, name: name.trim(), color }, { onSuccess: onDone }); }}>
      <input data-autofocus autoFocus className="field !py-1.5 text-[13px]" aria-label={t("Label name")} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
      <ColorPicker value={color} onChange={setColor} />
      <div className="flex gap-1">
        <button className="btn btn-solid btn-sm" disabled={!name.trim() || update.isPending}>{t("Save")}</button>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onDone}>{t("Cancel")}</button>
        <button type="button" className="btn btn-quiet btn-sm ml-auto !px-2 text-rose-ink" aria-label={t("Delete label {name}", { name: label.name })}
          onClick={async () => { if (await confirm({ title: t("Delete the label “{name}”?", { name: label.name }), body: t("It's removed from every task."), action: t("Delete label"), danger: true })) remove.mutate(label.id, { onSuccess: onDone }); }}>
          <Trash size={14} />
        </button>
      </div>
      {dialog}
    </form>
  );
}

/** Popover listing every org label; checked ones are on the task. */
export function LabelPicker({ orgId, selected, onToggle, canManage, disabled }: {
  orgId: string; selected: string[]; onToggle: (id: string, on: boolean) => void; canManage: boolean; disabled?: boolean;
}) {
  const { data: labels = [] } = useLabels(orgId);
  const [q, setQ] = useState("");
  const [color, setColor] = useState<LabelColor>("slate");
  const [editing, setEditing] = useState<string | null>(null);
  const { create } = useLabelMutations(orgId);
  const shown = labels.filter((l) => l.name.toLowerCase().includes(q.trim().toLowerCase()));
  const exact = labels.some((l) => l.name.toLowerCase() === q.trim().toLowerCase());
  const chosen = labels.filter((l) => selected.includes(l.id));

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {chosen.map((l) => <LabelChip key={l.id} label={l} onRemove={disabled ? undefined : () => onToggle(l.id, false)} />)}
      {!disabled && (
        <Popover label={t("Edit labels")} className="inline-flex items-center gap-1 rounded-full border border-dashed border-line-strong px-2 py-0.5 text-[11.5px] text-mute hover:text-fg"
          button={<><TagIcon size={12} /> {chosen.length ? t("Edit") : t("Add label")}</>}>
          {() => (
            <div>
              <input data-autofocus autoFocus className="field !py-1.5 text-[13px]" placeholder={canManage ? t("Find or create a label") : t("Find a label")} aria-label={t("Find a label")}
                value={q} maxLength={40} onChange={(e) => setQ(e.target.value)} />
              <ul className="mt-1.5 max-h-60 overflow-y-auto" aria-label={t("Labels")}>
                {shown.map((l) => editing === l.id ? (
                  <li key={l.id} className="py-1"><EditRow label={l} orgId={orgId} onDone={() => setEditing(null)} /></li>
                ) : (
                  <li key={l.id} className="group flex items-center gap-1">
                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] hover:bg-fg/[.04]">
                      <input type="checkbox" className="accent-[var(--color-ink)]" checked={selected.includes(l.id)} onChange={(e) => onToggle(l.id, e.target.checked)} />
                      <span className="size-2 shrink-0 rounded-full" style={{ background: LABEL_COLORS[l.color] }} aria-hidden />
                      <span className="truncate">{l.name}</span>
                    </label>
                    {canManage && <button type="button" className="rounded-md p-1.5 text-mute hover:bg-fg/[.06] hover:text-fg" aria-label={t("Edit label {name}", { name: l.name })} onClick={() => setEditing(l.id)}><Pencil size={13} /></button>}
                  </li>
                ))}
                {!shown.length && !q.trim() && <li className="px-2 py-3 text-[12.5px] text-mute">{canManage ? t("No labels yet. Type a name to create the first one.") : t("No labels yet. Ask an agent to create some.")}</li>}
              </ul>
              {canManage && q.trim() && !exact && (
                <form className="mt-1.5 space-y-2 border-t border-line pt-2" onSubmit={(e) => {
                  e.preventDefault();
                  create.mutate({ name: q.trim(), color }, { onSuccess: (l) => { onToggle(l.id, true); setQ(""); } });
                }}>
                  <ColorPicker value={color} onChange={setColor} />
                  <button className="btn btn-ghost btn-sm w-full" disabled={create.isPending}><Plus size={13} /> {t("Create “{name}”", { name: q.trim() })}</button>
                </form>
              )}
              {selected.length > 0 && <p className="mt-1.5 flex items-center gap-1 px-2 text-[11.5px] text-dim"><Check size={11} /> {t("{n} selected", { n: selected.length })}</p>}
            </div>
          )}
        </Popover>
      )}
    </div>
  );
}
