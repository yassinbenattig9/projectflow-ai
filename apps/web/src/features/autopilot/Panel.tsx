import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Sparkle } from "../../components/icons";
import { AiBadge, ErrorNote, Spinner, useToast } from "../../components/ui";
import { ticketRef } from "../../lib/data";
import { getLang, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api } from "../../lib/supabase";
import type { PanelProps } from "../registry";

interface Source { kind: "article" | "ticket"; id: string; title: string; ref: string }
interface Run { id: string; draft: string; sources: Source[]; confidence: number; engine: "ai" | "fallback"; created_by: string | null }
interface State { mode: "off" | "suggest" | "auto_reply"; run: Run | null }

// API errors arrive in English; their French lives in this feature's fr.ts
const tErr = (e: unknown) => new Error(t((e as Error).message));

/** "Suggested resolution" in a ticket's side column (staff): draft, edit, then send it as a public reply or discard it. */
export function AutopilotPanel({ entity, id }: PanelProps) {
  const me = useMe();
  if (entity !== "ticket" || !me.isStaff) return null;
  return <Suggestion ticketId={id} />;
}

function Suggestion({ ticketId }: { ticketId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const key = ["autopilot", ticketId];
  const state = useQuery({ queryKey: key, queryFn: () => api<State>(`/v1/autopilot/${ticketId}`, undefined, "GET") });
  const run = state.data?.run ?? null;
  const [text, setText] = useState("");
  const [nothing, setNothing] = useState(false);
  useEffect(() => setText(run?.draft ?? ""), [run?.id, run?.draft]);

  const setRun = (r: Run | null) => qc.setQueryData<State>(key, (old) => (old ? { ...old, run: r } : old));
  const generate = useMutation({
    mutationFn: () => api<{ run: Run | null }>(`/ai/autopilot/${ticketId}`, { lang: getLang() }),
    onSuccess: (r) => { setNothing(!r.run); setRun(r.run); },
    onError: (e) => toast(tErr(e).message, "bad"),
  });
  const send = useMutation({
    mutationFn: () => api(`/v1/autopilot/${run!.id}/send`, { body: text.trim() }),
    onSuccess: () => {
      toast(t("Reply sent"));
      setRun(null);
      void qc.invalidateQueries({ queryKey: ["comments", ticketId] });
      void qc.invalidateQueries({ queryKey: ["events", ticketId] });
    },
    onError: (e) => { toast(tErr(e).message, "bad"); void qc.invalidateQueries({ queryKey: key }); },
  });
  const discard = useMutation({
    mutationFn: () => api(`/v1/autopilot/${run!.id}/discard`),
    onSuccess: () => setRun(null),
    onError: (e) => { toast(tErr(e).message, "bad"); void qc.invalidateQueries({ queryKey: key }); },
  });
  const busy = generate.isPending || send.isPending || discard.isPending;

  return (
    <section aria-label={t("Suggested resolution")} aria-busy={state.isPending || generate.isPending}>
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <p className="eyebrow flex items-center gap-1.5"><Sparkle size={12} className="text-rose-ink" />{t("Suggested resolution")}</p>
        {run && <AiBadge source={run.engine} confidence={run.confidence} />}
      </div>

      {state.isPending ? <div className="skeleton h-16" /> : state.error ? <ErrorNote error={tErr(state.error)} /> : state.data?.mode === "off" ? (
        <p className="text-[13px] text-mute">{t("Autopilot is turned off for this workspace.")}</p>
      ) : run ? (
        <>
          {!run.created_by && <p className="mb-2 text-[12.5px] text-mute">{t("Drafted automatically when the ticket arrived.")}</p>}
          <label htmlFor={`autopilot-${run.id}`} className="sr-only">{t("Reply draft")}</label>
          <textarea id={`autopilot-${run.id}`} className="field min-h-40 w-full text-[14px] leading-relaxed" value={text} maxLength={5000}
            onChange={(e) => setText(e.target.value)} disabled={busy} />
          {run.sources.length > 0 ? (
            <div className="mt-2.5">
              <p className="text-[12.5px] text-mute">{t("Based on")}</p>
              <ul className="mt-1 space-y-1 text-[13px]">
                {run.sources.map((s) => (
                  <li key={s.id} className="truncate">
                    <Link className="hover:underline" to={s.kind === "article" ? `/app/kb/${s.ref}` : `/app/tickets/${s.id}`}>
                      {s.kind === "article" ? t("Article") : ticketRef(Number(s.ref))} · {s.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : <p className="mt-2.5 text-[12.5px] text-mute">{t("No source backs this draft: check it before sending.")}</p>}
          <div className="mt-3 flex flex-wrap gap-1.5">
            <button className="btn btn-solid btn-sm" disabled={busy || !text.trim()} onClick={() => send.mutate()}>{send.isPending && <Spinner size={12} />}{t("Send reply")}</button>
            <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => discard.mutate()}>{t("Discard")}</button>
            <button className="btn btn-quiet btn-sm" disabled={busy} onClick={() => generate.mutate()}>{generate.isPending && <Spinner size={12} />}{t("Regenerate")}</button>
          </div>
        </>
      ) : (
        <>
          <p className="text-[13px] text-mute">{nothing
            ? t("No published article or resolved ticket matches this one yet.")
            : t("A reply drafted from the knowledge base and similar resolved tickets, with its sources. You review it before it is sent.")}</p>
          <button className="btn btn-ghost btn-sm mt-2.5" disabled={busy} onClick={() => generate.mutate()}>
            {generate.isPending && <Spinner size={12} />}{t("Generate")}
          </button>
        </>
      )}
    </section>
  );
}
