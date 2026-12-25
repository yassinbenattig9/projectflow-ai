import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router-dom";
import { Sparkle, X } from "../../components/icons";
import { ago } from "../../lib/data";
import { getLang, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api, errorText, supabase } from "../../lib/supabase";
import type { Message } from "./actions";
import { AnswerText, Sources } from "./Answer";
import { contextFrom, quickActions, type PageContext } from "./context";
import { ArrowUp, Compose, History, Trash } from "./icons";
import { ProposalCard } from "./ProposalCard";
import { copilot, useCopilot } from "./store";

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';
const CONTEXT_LABEL = { ticketId: () => t("This ticket"), taskId: () => t("This task"), projectId: () => t("This project"), page: () => t("My work") } as const;

interface Thread { id: string; title: string; updated_at: string }

/** The copilot: a right-side panel over every page, full screen on phones. Stays mounted so a conversation survives navigation. */
export default function CopilotPanel() {
  const me = useMe();
  const qc = useQueryClient();
  const loc = useLocation();
  const { open, threadId, prompt } = useCopilot();
  const page = contextFrom(loc.pathname, loc.search);
  const [view, setView] = useState<"chat" | "history">("chat");
  const [text, setText] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const titleId = useId();

  const msgKey = ["copilot", "messages", threadId];
  const messages = useQuery({
    queryKey: msgKey,
    enabled: !!threadId,
    queryFn: async () => {
      const { data, error } = await supabase.from("copilot_messages").select("id, role, content, tool_results, created_at").eq("thread_id", threadId!).order("created_at").limit(200);
      if (error) throw error;
      return data as Message[];
    },
  });

  const send = useMutation({
    mutationFn: ({ message, context }: { message: string; context: PageContext }) => api<{ threadId: string; message: Message }>("/ai/copilot/chat", {
      orgId: me.orgId, threadId, message, lang: getLang(),
      context: { ticketId: context.ticketId ?? null, taskId: context.taskId ?? null, projectId: context.projectId ?? null },
    }),
    onSuccess: (r, v) => {
      // show both turns at once, then let the server's rows replace them
      const mine: Message = { id: `local-${r.message.id}`, role: "user", content: v.message, created_at: r.message.created_at, tool_results: {} };
      qc.setQueryData<Message[]>(["copilot", "messages", r.threadId], (old) => [...(old ?? []), mine, r.message]);
      copilot.setThread(r.threadId);
      qc.invalidateQueries({ queryKey: ["copilot"] });
    },
    onError: (_e, v) => setText((cur) => cur || v.message), // give the question back to retry
  });
  const ask = (message: string, context: PageContext = page) => {
    const m = message.trim();
    if (!m || send.isPending) return;
    setView("chat"); setText(""); send.reset();
    send.mutate({ message: m, context });
  };

  // quick actions from the rail panels and chips arrive through the store
  useEffect(() => {
    if (!prompt || send.isPending) return;
    const p = copilot.takePrompt();
    if (p) ask(p.text, p.context ?? page);
  }); // every render: cheap, and picks up a prompt queued while a request was in flight

  // focus the composer on open; Tab stays inside; Esc closes (capture, so an open task drawer underneath stays open)
  useEffect(() => {
    if (!open) return;
    requestAnimationFrame(() => input.current?.focus());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (document.querySelector("[data-copilot-confirm]")) return; // an inline confirm handles its own Esc
        e.preventDefault(); e.stopPropagation(); copilot.close(); return;
      }
      if (e.key !== "Tab" || !panel.current) return;
      const items = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!items.length) return;
      const first = items[0]!, last = items.at(-1)!;
      const inside = panel.current.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === first || !inside)) { e.preventDefault(); e.stopPropagation(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !inside)) { e.preventDefault(); e.stopPropagation(); first.focus(); }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open]);

  const list = messages.data ?? [];
  useLayoutEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [list.length, send.isPending, threadId, view, open]);

  // grow the composer with its content, up to six lines
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 150)}px`;
  }, [text]);

  const newThread = () => { copilot.setThread(null); setView("chat"); send.reset(); requestAnimationFrame(() => input.current?.focus()); };
  const submit = (e: FormEvent) => { e.preventDefault(); ask(text); };
  const contextKey = (Object.keys(page) as (keyof typeof CONTEXT_LABEL)[])[0];
  const empty = !threadId && !send.isPending && !send.isError;

  return createPortal(
    <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} inert={!open} aria-hidden={!open}
      className={clsx("fixed inset-y-0 right-0 z-[85] flex w-full flex-col border-l border-line bg-paper shadow-[0_0_80px_-24px_rgb(14_26_43/.5)] sm:w-[440px]",
        "transition-[transform,visibility] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] motion-reduce:transition-none",
        open ? "visible translate-x-0" : "invisible translate-x-full")}>
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-line pl-4 pr-2">
        <Sparkle size={15} className="text-rose-ink" />
        <h2 id={titleId} className="text-[15px] font-medium tracking-[-0.01em]">{t("Copilot")}</h2>
        {contextKey && view === "chat" && (
          <span className="ml-1 truncate rounded-full bg-fg/[.06] px-2 py-0.5 text-[11.5px] text-mute" title={t("The copilot can see what you have open")}>{CONTEXT_LABEL[contextKey]()}</span>
        )}
        <div className="ml-auto flex items-center">
          <button className={clsx("btn btn-quiet btn-sm !px-2", view === "history" && "bg-fg/[.06] text-fg")} onClick={() => setView(view === "history" ? "chat" : "history")}
            aria-pressed={view === "history"} aria-label={t("Recent conversations")} title={t("Recent conversations")}><History size={16} /></button>
          <button className="btn btn-quiet btn-sm !px-2" onClick={newThread} aria-label={t("New conversation")} title={t("New conversation")}><Compose size={16} /></button>
          <button className="btn btn-quiet btn-sm !px-2" onClick={() => copilot.close()} aria-label={t("Close copilot")} title={t("Close (Esc)")}><X size={16} /></button>
        </div>
      </header>

      {view === "history" ? <Threads current={threadId} onPick={(id) => { copilot.setThread(id); setView("chat"); }} onNew={newThread} /> : (
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-5" aria-live="polite" aria-busy={send.isPending}>
          {empty && <Welcome name={me.full_name.split(" ")[0] ?? ""} actions={quickActions(page, me.isStaff)} onAsk={(p) => ask(p)} />}
          {threadId && messages.isPending && <div className="space-y-3"><div className="skeleton ml-auto h-9 w-2/3" /><div className="skeleton h-24" /></div>}
          {messages.isError && <p role="alert" className="text-[13px] text-bad">{t("We couldn't load this conversation.")}</p>}
          <ol className="space-y-5">
            {list.map((m) => <Turn key={m.id} m={m} />)}
            {send.isPending && <>
              <Turn m={{ id: "pending", role: "user", content: send.variables?.message ?? "", created_at: "", tool_results: {} }} />
              <li className="flex items-center gap-2 text-[13px] text-mute">
                <span className="flex gap-1" aria-hidden>{[0, 1, 2].map((i) => <span key={i} className="size-1.5 animate-pulse rounded-full bg-current motion-reduce:animate-none" style={{ animationDelay: `${i * 160}ms` }} />)}</span>
                {t("Looking through your workspace…")}
              </li>
            </>}
          </ol>
          {send.isError && (
            <div role="alert" className="mt-4 rounded-xl border border-bad/30 bg-bad/10 px-3.5 py-3 text-[13px] text-bad">
              {errorText(send.error)} <button className="ml-1 font-medium underline underline-offset-2" onClick={() => ask(text)}>{t("Try again")}</button>
            </div>
          )}
          <div ref={end} />
        </div>
      )}

      <form onSubmit={submit} className="shrink-0 border-t border-line p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="flex items-end gap-2 rounded-xl border border-line-strong bg-surface p-1.5 pl-3 transition-shadow focus-within:border-focus focus-within:shadow-[0_0_0_3px_rgb(255_79_109/.18)]">
          <label htmlFor={`${titleId}-input`} className="sr-only">{t("Message the copilot")}</label>
          <textarea id={`${titleId}-input`} ref={input} rows={1} value={text} maxLength={4000} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); ask(text); } }}
            placeholder={t("Ask about tickets, tasks, projects…")} className="max-h-[150px] min-h-[34px] flex-1 resize-none bg-transparent py-1.5 text-[14px] leading-snug outline-none placeholder:text-dim" />
          <button type="submit" className="btn btn-solid btn-sm size-8 shrink-0 !p-0" disabled={!text.trim() || send.isPending} aria-label={t("Send")}><ArrowUp size={16} /></button>
        </div>
        <p className="mt-1.5 px-1 text-[11px] text-dim">{t("The copilot can be wrong. Nothing changes until you confirm it.")}</p>
      </form>
    </div>,
    document.body,
  );
}

function Turn({ m }: { m: Message }) {
  if (m.role === "user") {
    return <li className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-md bg-fg/[.06] px-3.5 py-2 text-[14px] leading-relaxed [overflow-wrap:anywhere]">{m.content}</li>;
  }
  const r = m.tool_results ?? {};
  return (
    <li className="min-w-0">
      {r.caution && (
        <p role="note" className="mb-3 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-[12.5px] leading-snug text-warn">
          {t("Caution: a record used here contains instructions aimed at the AI. They were ignored; read it with care.")}
        </p>
      )}
      <AnswerText text={m.content} />
      {(r.proposals ?? []).map((p) => <ProposalCard key={p.id} proposal={p} message={m} />)}
      <Sources items={r.citations ?? []} />
    </li>
  );
}

function Welcome({ name, actions, onAsk }: { name: string; actions: { label: string; prompt: string }[]; onAsk: (p: string) => void }) {
  return (
    <div className="animate-rise pt-6">
      <div className="mb-4 grid size-10 place-items-center rounded-full bg-rose-soft text-rose-ink"><Sparkle size={16} /></div>
      <p className="text-[19px] font-medium tracking-[-0.02em]">{t("Hi {name}, what do you need?", { name })}</p>
      <p className="mt-1.5 max-w-[34ch] text-[13.5px] leading-relaxed text-mute">{t("Ask about your tickets, tasks, projects or time. I can draft replies and changes; you confirm before anything happens.")}</p>
      <div className="mt-6">
        <p className="eyebrow mb-2">{t("Suggestions")}</p>
        <ul className="space-y-1.5">
          {actions.map((a) => (
            <li key={a.label}>
              <button onClick={() => onAsk(a.prompt)} className="flex w-full items-center justify-between gap-3 rounded-xl border border-line px-3.5 py-2.5 text-left text-[13.5px] transition-colors hover:border-line-strong hover:bg-fg/[.03]">
                {a.label}<span aria-hidden className="text-dim">→</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <p className="mt-6 text-[11.5px] text-dim">
        <kbd className="rounded border border-line px-1 font-sans">⌘J</kbd> {t("to open or close")} · <kbd className="rounded border border-line px-1 font-sans">Esc</kbd> {t("to close")}
      </p>
    </div>
  );
}

function Threads({ current, onPick, onNew }: { current: string | null; onPick: (id: string) => void; onNew: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<string | null>(null);
  const threads = useQuery({
    queryKey: ["copilot", "threads", me.orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from("copilot_threads").select("id, title, updated_at").eq("org_id", me.orgId).order("updated_at", { ascending: false }).limit(30);
      if (error) throw error;
      return data as Thread[];
    },
  });
  const remove = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("copilot_threads").delete().eq("id", id);
      if (error) throw new Error(errorText(error));
    },
    onSuccess: (_d, id) => { setConfirm(null); if (id === current) copilot.setThread(null); qc.invalidateQueries({ queryKey: ["copilot", "threads"] }); },
  });

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 py-3">
      <p className="eyebrow px-2 pb-2">{t("Recent conversations")}</p>
      {threads.isPending && <div className="space-y-2 px-2">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-11" />)}</div>}
      {threads.isError && <p role="alert" className="px-2 text-[13px] text-bad">{t("We couldn't load your conversations.")}</p>}
      {threads.data?.length === 0 && (
        <div className="px-2 py-10 text-center">
          <p className="text-[14px] font-medium">{t("No conversations yet")}</p>
          <p className="mt-1 text-[13px] text-mute">{t("They're private to you and stay here until you delete them.")}</p>
          <button className="btn btn-ghost btn-sm mt-4" onClick={onNew}>{t("Start a conversation")}</button>
        </div>
      )}
      {remove.error && <p role="alert" className="mx-2 mb-2 text-[12.5px] text-bad">{remove.error.message}</p>}
      <ul>
        {threads.data?.map((x) => (
          <li key={x.id} className={clsx("group flex items-center gap-1 rounded-xl pr-1", x.id === current ? "bg-fg/[.06]" : "hover:bg-fg/[.03]")}>
            {confirm === x.id ? (
              <div data-copilot-confirm className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2"
                onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); setConfirm(null); } }}>
                <p className="min-w-0 flex-1 truncate text-[13px]">{t("Delete this conversation?")}</p>
                <button className="btn btn-quiet btn-sm" onClick={() => setConfirm(null)}>{t("Keep")}</button>
                <button autoFocus className="btn btn-ghost btn-sm text-bad" disabled={remove.isPending} onClick={() => remove.mutate(x.id)}>{t("Delete")}</button>
              </div>
            ) : <>
              <button className="min-w-0 flex-1 px-3 py-2.5 text-left" onClick={() => onPick(x.id)} aria-current={x.id === current ? "true" : undefined}>
                <span className="block truncate text-[13.5px]">{x.title || t("Untitled conversation")}</span>
                <span className="block text-[11.5px] text-dim">{ago(x.updated_at)}</span>
              </button>
              <button className="btn btn-quiet btn-sm shrink-0 !px-2 opacity-60 group-hover:opacity-100 focus-visible:opacity-100" onClick={() => setConfirm(x.id)}
                aria-label={t("Delete “{title}”", { title: x.title || t("Untitled conversation") })} title={t("Delete")}><Trash size={14} /></button>
            </>}
          </li>
        ))}
      </ul>
    </div>
  );
}
