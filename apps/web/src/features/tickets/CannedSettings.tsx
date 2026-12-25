import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button, DataState, Dialog, Empty, Segmented, Select, useConfirm, useToast } from "../../components/ui";
import { PRIORITY } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Priority } from "../../lib/types";
import { must } from "../admin/kit";
import { useCanned, useStatuses, type Canned } from "./data";
import { readStatus, statusItems, statusText } from "./Status";

type Draft = Omit<Canned, "id"> & { id?: string };

export default function CannedSettings() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const list = useCanned(me.orgId);
  const { data: statuses } = useStatuses(me.orgId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, dialog] = useConfirm();
  const blank: Draft = { owner_id: me.id, title: "", category: "", body: "", body_fr: "", set_status: null, set_status_id: null, set_priority: null };
  const set = (x: Partial<Draft>) => setDraft((d) => d && { ...d, ...x });
  const run = async (p: PromiseLike<{ data: unknown; error: unknown }>) => {
    setBusy(true);
    try { await must(p); await qc.invalidateQueries({ queryKey: ["canned"] }); setDraft(null); } catch (e) { toast((e as Error).message, "bad"); }
    finally { setBusy(false); }
  };
  const save = () => {
    if (!draft) return;
    const { id, owner_id, title, category, body, body_fr, set_status, set_status_id, set_priority } = draft;
    const row = { owner_id, title: title.trim(), category: category.trim(), body, body_fr, set_status, set_status_id, set_priority };
    void run(id ? supabase.from("canned_replies").update(row).eq("id", id) : supabase.from("canned_replies").insert({ ...row, org_id: me.orgId }));
  };
  const remove = async (c: Canned) => {
    if (await confirm({ title: t("Delete “{name}”?", { name: c.title }), body: c.owner_id ? t("Replies already sent stay as they are.") : t("The whole team loses this reply. Replies already sent stay as they are."), action: t("Delete reply"), danger: true }))
      void run(supabase.from("canned_replies").delete().eq("id", c.id));
  };
  const mayEdit = (c: Canned) => c.owner_id === me.id || me.isLead;
  const effect = (c: Canned) => [c.set_status && statusText(c.set_status, c.set_status_id, statuses).label, c.set_priority && PRIORITY[c.set_priority].label].filter(Boolean).join(", ");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3 sm:flex-nowrap">
        <p className="mr-auto max-w-xl text-body text-mute">{t("Answers you send often. Type / in a reply to insert one. Give it a status or a priority and it becomes a one-click action.")}</p>
        <Button onClick={() => setDraft(blank)}>{t("New canned reply")}</Button>
      </div>
      <DataState query={list} empty={<Empty title={t("No canned reply yet")}>{t("Write one for the question you answer most.")}</Empty>}>
        {(rows) => (
          <ul className="card divide-y divide-line">
            {rows.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-body">
                <span className="min-w-0 flex-1 basis-40"><span className="font-medium">{c.title}</span>{c.category && <span className="ml-2 text-small text-mute">{c.category}</span>}<span className="block truncate text-small text-mute">{c.body || c.body_fr}</span></span>
                {effect(c) && <span className="text-small text-mute">→ {effect(c)}</span>}
                <span className="text-small text-mute">{[c.body && "EN", c.body_fr && "FR"].filter(Boolean).join(" / ")} · {c.owner_id ? t("Personal") : t("Shared##reply")}</span>
                {mayEdit(c) && <span className="flex"><Button variant="quiet" size="sm" onClick={() => setDraft(c)}>{t("Edit")}</Button><Button variant="quiet" size="sm" onClick={() => void remove(c)}>{t("Delete")}</Button></span>}
              </li>
            ))}
          </ul>
        )}
      </DataState>
      <Dialog wide open={!!draft} onClose={() => setDraft(null)} title={draft?.id ? t("Edit canned reply") : t("New canned reply")}
        footer={<><Button variant="ghost" onClick={() => setDraft(null)}>{t("Cancel")}</Button><Button loading={busy} disabled={!draft?.title.trim() || !(draft.body.trim() || draft.body_fr.trim())} onClick={save}>{t("Save")}</Button></>}>
        {draft && (
          <div className="grid gap-4 sm:grid-cols-2">
            <div><label className="label" htmlFor="cr-title">{t("Name")}</label><input id="cr-title" className="field" maxLength={80} autoFocus value={draft.title} onChange={(e) => set({ title: e.target.value })} /></div>
            <div><label className="label" htmlFor="cr-cat">{t("Category (optional)")}</label><input id="cr-cat" className="field" maxLength={40} list="cr-cats" value={draft.category} onChange={(e) => set({ category: e.target.value })} />
              <datalist id="cr-cats">{[...new Set((list.data ?? []).map((c) => c.category).filter(Boolean))].map((c) => <option key={c} value={c} />)}</datalist></div>
            <div><label className="label" htmlFor="cr-en">{t("Text in English")}</label><textarea id="cr-en" className="field min-h-36" maxLength={10000} value={draft.body} onChange={(e) => set({ body: e.target.value })} /></div>
            <div><label className="label" htmlFor="cr-fr">{t("Text in French")}</label><textarea id="cr-fr" className="field min-h-36" maxLength={10000} value={draft.body_fr} onChange={(e) => set({ body_fr: e.target.value })} /></div>
            {/* the names between braces are typed as they are, in both languages */}
            <p className="text-small text-mute sm:col-span-2">{t("Filled in when inserted:")} <code>{"{requester}"}</code> <code>{"{reference}"}</code> <code>{"{agent}"}</code></p>
            <div><label className="label" htmlFor="cr-status">{t("Also change the status to")}</label>
              <Select id="cr-status" value={draft.set_status ? (draft.set_status_id ? `${draft.set_status}:${draft.set_status_id}` : draft.set_status) : ""}
                onChange={(e) => { const p = e.target.value ? readStatus(e.target.value) : { status: null, status_id: null }; set({ set_status: p.status, set_status_id: p.status_id ?? null }); }}>
                <option value="">{t("No change")}</option>{statusItems(["in_progress", "pending_user", "resolved"], statuses).map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
              </Select></div>
            <div><label className="label" htmlFor="cr-prio">{t("Also change the priority to")}</label>
              <Select id="cr-prio" value={draft.set_priority ?? ""} onChange={(e) => set({ set_priority: (e.target.value || null) as Priority | null })}>
                <option value="">{t("No change")}</option>{(Object.keys(PRIORITY) as Priority[]).map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}
              </Select></div>
            {me.isLead && <div className="sm:col-span-2"><p className="label">{t("Who can use it")}</p><Segmented label={t("Who can use it")} value={draft.owner_id ? "me" : "all"} onChange={(v) => set({ owner_id: v === "me" ? me.id : null })}
              options={[{ id: "me", label: t("Only me") }, { id: "all", label: t("The whole support team") }]} /></div>}
          </div>
        )}
      </Dialog>
      {dialog}
    </div>
  );
}
