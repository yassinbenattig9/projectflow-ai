/** One way to change tickets from anywhere, one or many at a time, with the same undo. */
import { useCallback, useEffect, useState } from "react";
import { Button, IconButton, useToast } from "../../components/ui";
import { X } from "../../components/icons";
import { ticketRef } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useShortcuts } from "../../lib/shortcuts";
import { errorText, supabase } from "../../lib/supabase";
import { asError, must, plural } from "../admin/kit";
import { useRefreshTickets } from "./data";
import type { Patch } from "./Status";

interface Failed { id: string; number: number; error: string }
interface Done { batch: string | null; text: string; failed: Failed[] }

export function useTicketChanges() {
  const toast = useToast();
  const refresh = useRefreshTickets();
  const [last, setLast] = useState<Done | null>(null);
  const [busy, setBusy] = useState(false);
  const show = useCallback((d: Done) => { setLast(d); refresh(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const change = async (ids: string[], patch: Patch): Promise<boolean> => {
    setBusy(true);
    try {
      const r = await must(supabase.rpc("tickets_bulk", { p_ids: ids, p_patch: patch })) as { batch: string | null; done: string[]; failed: Failed[] };
      if (ids.length === 1 && r.failed.length) toast(errorText({ message: r.failed[0]!.error }), "bad");
      else show({ batch: r.batch, failed: r.failed, text: plural(r.done.length, t("{n} ticket changed", { n: r.done.length }), t("{n} tickets changed", { n: r.done.length })) });
      return r.done.length > 0;
    } catch (e) { toast(asError(e).message, "bad"); return false; }
    finally { setBusy(false); }
  };
  const merge = async (keep: { id: string; number: number }, drops: string[], message?: string) => {
    setBusy(true);
    try {
      const batch = await must(supabase.rpc("ticket_merge", { p_keep: keep.id, p_drops: drops, p_message: message ?? null })) as string;
      show({ batch, failed: [], text: plural(drops.length, t("Merged into {ref}", { ref: ticketRef(keep.number) }), t("{n} tickets merged into {ref}", { n: drops.length, ref: ticketRef(keep.number) })) });
      return true;
    } catch (e) { toast(asError(e).message, "bad"); return false; }
    finally { setBusy(false); }
  };
  const undo = async () => {
    if (!last?.batch || busy) return;
    setBusy(true);
    try {
      const r = await must(supabase.rpc("tickets_undo", { p_batch: last.batch })) as { done: string[]; failed: Failed[] };
      setLast(null);
      toast(r.failed.length ? t("{list} left as is: changed since, or waiting for an approval", { list: r.failed.map((f) => ticketRef(f.number)).join(", ") }) : t("Undone"), r.failed.length ? "bad" : "ok");
      refresh();
    } catch (e) { toast(asError(e).message, "bad"); }
    finally { setBusy(false); }
  };
  useShortcuts(last?.batch ? [{ keys: "z", label: t("Undo the last change"), run: () => void undo() }] : []);
  useEffect(() => {
    if (!last || last.failed.length) return; // a refusal stays until it is read
    const h = setTimeout(() => setLast(null), 12_000);
    return () => clearTimeout(h);
  }, [last]);

  const bar = (
    <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--bottombar,0px)+1rem)] z-40 flex justify-center px-4">
      {last && (
        <div className="navy pointer-events-auto max-w-lg animate-rise rounded-xl px-4 py-2.5 text-body shadow-dialog">
          <div className="flex items-center gap-3">
            <span>{last.text}</span>
            {last.batch && <Button variant="ghost" size="sm" loading={busy} onClick={undo}>{t("Undo")}</Button>}
            <IconButton label={t("Dismiss")} size="sm" onClick={() => setLast(null)}><X size={14} /></IconButton>
          </div>
          {last.failed.length > 0 && (
            <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto text-small text-mute">
              {last.failed.map((f) => <li key={f.id}><span className="font-medium text-fg">{ticketRef(f.number)}</span> {t("not changed: {why}", { why: errorText({ message: f.error }) })}</li>)}
            </ul>
          )}
        </div>
      )}
    </div>
  );
  return { change, merge, busy, bar };
}
export type Changes = ReturnType<typeof useTicketChanges>;
