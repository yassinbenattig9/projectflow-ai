import { useState } from "react";
import { Button, Dialog } from "../../components/ui";
import { t } from "../../lib/prefs";
import type { LinkedTicket } from "./data";
import type { Changes } from "./changes";
import { TicketPicker } from "./pick";
import { plural } from "../admin/kit";
import { ticketRef } from "../../lib/data";

/** Merge `drops` into a ticket: one of them (`among`, chosen in the list) or one that is searched for. */
export function MergeDialog({ open, onClose, drops, among, changes, onMerged }: {
  open: boolean; onClose: () => void; drops: { id: string; number: number }[]; among?: LinkedTicket[]; changes: Changes; onMerged?: (keep: LinkedTicket) => void;
}) {
  const [keep, setKeep] = useState<LinkedTicket | null>(null);
  const [message, setMessage] = useState("");
  const chosen = keep ?? among?.[0] ?? null;
  const rest = drops.filter((d) => d.id !== chosen?.id);
  const run = async () => { if (chosen && (await changes.merge(chosen, rest.map((d) => d.id), message))) { onClose(); setKeep(null); setMessage(""); onMerged?.(chosen); } };
  return (
    <Dialog open={open} onClose={onClose} title={among ? t("Merge {n} tickets", { n: drops.length }) : t("Merge {ref} into another ticket", { ref: ticketRef(drops[0]?.number ?? 0) })}
      footer={<><Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button><Button disabled={!chosen || !rest.length} loading={changes.busy} onClick={run}>{t("Merge")}</Button></>}>
      <div className="space-y-4">
        {among ? (
          <fieldset><legend className="label">{t("Keep which ticket?")}</legend>
            {among.map((x) => (
              <label key={x.id} className="flex min-h-9 cursor-pointer items-center gap-2"><input type="radio" name="keep" checked={chosen?.id === x.id} onChange={() => setKeep(x)} />
                <span className="text-mute tabular">{ticketRef(x.number)}</span><span className="min-w-0 truncate">{x.title}</span></label>
            ))}
          </fieldset>
        ) : <TicketPicker not={drops.map((d) => d.id)} value={keep} onPick={setKeep} openOnly />}
        <div>
          <label className="label" htmlFor="merge-msg">{t("Message to the requester (optional)")}</label>
          <textarea id="merge-msg" className="field min-h-20" maxLength={5000} value={message} onChange={(e) => setMessage(e.target.value)} placeholder={chosen ? t("Your request is now handled together with {ref}. We will let you know when it is solved.", { ref: ticketRef(chosen.number) }) : undefined} />
        </div>
        <p className="text-mute">{plural(rest.length, t("The other ticket closes and its messages, notes and files show on the one you keep. Its requester gets this message once and still sees only their own request. You can undo it."),
          t("The other tickets close and their messages, notes and files show on the one you keep. Each requester gets this message once and still sees only their own request. You can undo it."))}</p>
      </div>
    </Dialog>
  );
}
