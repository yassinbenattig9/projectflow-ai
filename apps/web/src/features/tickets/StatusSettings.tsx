import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button, DataState, Dialog, Select, useConfirm, useToast } from "../../components/ui";
import { STATUS } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { TicketStatus } from "../../lib/types";
import { must } from "../admin/kit";
import { useStatuses } from "./data";
import type { StatusRow } from "./lib";
import { StatusChip, statusText } from "./Status";

const CORES: TicketStatus[] = ["new", "queued", "assigned", "in_progress", "pending_user", "resolved", "closed", "cancelled"];
const ADDABLE: TicketStatus[] = ["assigned", "in_progress", "pending_user", "resolved", "closed"];
const COLORS: Record<string, () => string> = { todo: () => t("Grey"), queued: () => t("Amber"), active: () => t("Blue"), waiting: () => t("Purple"), done: () => t("Green"), blocked: () => t("Red") };
const EFFECT: Record<string, () => string> = {
  assigned: () => t("Has an owner, not started"), in_progress: () => t("Being worked on, the clock runs"), pending_user: () => t("Waiting on the requester, a working-hours clock stops"),
  resolved: () => t("Solved, the requester can confirm or reopen"), closed: () => t("Finished"),
};
type Draft = { id?: string; core: TicketStatus; is_default: boolean; name: string; name_fr: string; color: string };

export default function StatusSettings() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const query = useStatuses(me.orgId);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, dialog] = useConfirm();
  const set = (x: Partial<Draft>) => setDraft((d) => d && { ...d, ...x });
  const run = async (p: PromiseLike<{ data: unknown; error: { code?: string } | null }>) => {
    setBusy(true);
    try {
      const { error } = await p;
      if (error?.code === "23505") throw new Error(t("This name is already used."));
      await must(Promise.resolve({ data: null, error }));
      await qc.invalidateQueries({ queryKey: ["ticket-statuses"] }); setDraft(null);
    } catch (e) { toast((e as Error).message, "bad"); }
    finally { setBusy(false); }
  };
  const save = (rows: StatusRow[]) => {
    if (!draft) return;
    const { id, core, is_default, color } = draft, name = draft.name.trim() || draft.name_fr.trim(), name_fr = draft.name_fr.trim();
    void run(id ? supabase.from("ticket_statuses").update({ name, name_fr, color }).eq("id", id)
      : supabase.from("ticket_statuses").insert({ org_id: me.orgId, core, is_default, name, name_fr, color, position: rows.length }));
  };
  const remove = async (s: StatusRow) => {
    if (await confirm(s.is_default ? { title: t("Use the original name again?"), action: t("Reset") }
      : { title: t("Delete the status “{name}”?", { name: statusText(s.core, s.id, [s]).label }), body: t("Tickets that have it keep their state and show “{name}” instead.", { name: statusText(s.core, null, query.data).label }), action: t("Delete status"), danger: true }))
      void run(supabase.from("ticket_statuses").delete().eq("id", s.id));
  };
  return (
    <div className="space-y-4">
      <p className="max-w-2xl text-body text-mute">{t("Rename the steps a ticket goes through, or add your own. Each one keeps a fixed meaning, so deadlines, automations, reports and the API go on working.")}</p>
      <DataState query={query} isEmpty={() => false} empty={null}>
        {(rows) => (
          <>
            <ul className="card divide-y divide-line">
              {CORES.map((core) => {
                const def = rows.find((s) => s.is_default && s.core === core);
                return (
                  <li key={core} className="px-4 py-2.5 text-body">
                    <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-1">
                      <StatusChip ticket={{ status: core }} statuses={rows} /><span className="min-w-0 flex-1 basis-40 text-small text-mute">{def ? t("Originally “{name}”", { name: STATUS[core].label }) : EFFECT[core]?.()}</span>
                      <span className="ml-auto flex">
                      {ADDABLE.includes(core) && <Button variant="quiet" size="sm" onClick={() => setDraft({ core, is_default: false, name: "", name_fr: "", color: core === "pending_user" ? "waiting" : core === "resolved" ? "done" : core === "closed" ? "todo" : "active" })}>{t("Add a status")}</Button>}
                      <Button variant="quiet" size="sm" onClick={() => setDraft(def ?? { core, is_default: true, name: "", name_fr: "", color: /dot-(\w+)/.exec(STATUS[core].tone)![1]! })}>{t("Rename")}</Button>
                      {def && <Button variant="quiet" size="sm" onClick={() => void remove(def)}>{t("Reset")}</Button>}
                      </span>
                    </div>
                    {rows.filter((s) => !s.is_default && s.core === core).map((s) => (
                      <div key={s.id} className="flex min-h-9 items-center gap-3 pl-6"><StatusChip ticket={{ status: core, status_id: s.id }} statuses={rows} />
                        <span className="ml-auto flex"><Button variant="quiet" size="sm" onClick={() => setDraft(s)}>{t("Edit")}</Button><Button variant="quiet" size="sm" onClick={() => void remove(s)}>{t("Delete")}</Button></span></div>
                    ))}
                  </li>
                );
              })}
            </ul>
            <Dialog open={!!draft} onClose={() => setDraft(null)} title={!draft ? "" : draft.is_default ? t("Rename “{name}”", { name: STATUS[draft.core].label }) : draft.id ? t("Edit status") : t("Add a status")}
              footer={<><Button variant="ghost" onClick={() => setDraft(null)}>{t("Cancel")}</Button><Button loading={busy} disabled={!(draft?.name.trim() || draft?.name_fr.trim())} onClick={() => save(rows)}>{t("Save")}</Button></>}>
              {draft && (
                <div className="space-y-4">
                  {!draft.is_default && <p className="text-mute">{t("Counts as:")} <strong className="font-medium text-fg">{STATUS[draft.core].label}</strong>. {EFFECT[draft.core]?.()}.</p>}
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div><label className="label" htmlFor="st-en">{t("Name in English")}</label><input id="st-en" className="field" maxLength={40} autoFocus value={draft.name} onChange={(e) => set({ name: e.target.value })} placeholder={t("e.g. Waiting for parts")} /></div>
                    <div><label className="label" htmlFor="st-fr">{t("Name in French")}</label><input id="st-fr" className="field" maxLength={40} value={draft.name_fr} onChange={(e) => set({ name_fr: e.target.value })} /></div>
                  </div>
                  <div><label className="label" htmlFor="st-color">{t("Colour")}</label>
                    <div className="flex items-center gap-2"><span className="size-2.5 rounded-full" style={{ background: `var(--color-dot-${draft.color})` }} aria-hidden /><Select id="st-color" value={draft.color} onChange={(e) => set({ color: e.target.value })}>{Object.entries(COLORS).map(([k, l]) => <option key={k} value={k}>{l()}</option>)}</Select></div></div>
                </div>
              )}
            </Dialog>
          </>
        )}
      </DataState>
      {dialog}
    </div>
  );
}
