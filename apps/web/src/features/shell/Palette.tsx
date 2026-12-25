/** ⌘K: everything in the workspace by word, and what to do or open when nothing is typed yet. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Arrow, Folder, Inbox, Plus, Search } from "../../components/icons";
import { Spinner, StatusPill } from "../../components/ui";
import { ago, COLUMNS, ticketRef } from "../../lib/data";
import { getLang, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { TicketStatus } from "../../lib/types";
import { feature as copilot } from "../copilot";
import { FEATURES } from "../registry";
import { CheckSquare } from "../work/icons";
import { places, settingsPlace } from "./nav";
import { fold, hitLink, loadRecent, type Hit } from "./search";

interface Row { key: string; group: string; icon: ReactNode; label: string; detail?: ReactNode; end?: ReactNode; run: () => void }

const Letter = ({ children }: { children: string }) => <span className="text-micro font-semibold text-mute">{children}</span>;

export function Palette({ open, onClose, onTask, customers }: { open: boolean; onClose: () => void; onTask: () => void; customers: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const d = ref.current;
    if (!open || !d) return;
    d.showModal();
    return () => d.close(); // hands the focus back to where it was
  }, [open]);
  return (
    <dialog ref={ref} aria-label={t("Search and commands")} onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); onClose(); } }}
      className="mx-auto mb-auto mt-[max(0.5rem,min(14dvh,8rem))] w-[calc(100vw-1rem)] max-w-[640px] overflow-hidden rounded-xl border border-line-strong bg-raised p-0 text-fg shadow-dialog backdrop:bg-[rgb(10_17_28/.45)] open:animate-rise">
      {open && <Body onClose={onClose} onTask={onTask} customers={customers} />}
    </dialog>
  );
}

function Body({ onClose, onTask, customers }: { onClose: () => void; onTask: () => void; customers: boolean }) {
  const me = useMe();
  const nav = useNavigate();
  const id = useId();
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [asked, setAsked] = useState(""); // the server is asked once the person pauses, not on every key
  useEffect(() => { const h = setTimeout(() => setAsked(q.trim()), 150); return () => clearTimeout(h); }, [q]);
  const typed = q.trim();
  const searching = typed.length > 1;
  const found = useQuery({
    queryKey: ["palette", me.orgId, asked, getLang()],
    enabled: asked.length > 1,
    placeholderData: keepPreviousData, // the last results stay up while the next ones load
    queryFn: async ({ signal }) => {
      const [hits, threads] = await Promise.all([
        supabase.rpc("search_all", { p_org: me.orgId, p_query: asked, p_lang: getLang() }).abortSignal(signal),
        copilot.search!(me.orgId, asked, getLang()).catch(() => []),
      ]);
      if (hits.error) throw hits.error;
      return { hits: hits.data as Hit[], threads };
    },
  });
  const recent = useQuery({ queryKey: ["palette-recent", me.orgId], staleTime: 0, queryFn: () => loadRecent(me.orgId) });

  const go = (to: string) => () => { onClose(); nav(to); };
  const ICON: Record<Hit["kind"], ReactNode> = {
    ticket: <Inbox size={15} />, task: <CheckSquare size={15} />, project: <Folder size={15} />,
    article: FEATURES.flatMap((f) => f.nav ?? []).find((n) => n.to === "/app/kb")?.icon, contact: FEATURES.flatMap((f) => f.nav ?? []).find((n) => n.to === "/app/contacts")?.icon,
    file: FEATURES.flatMap((f) => f.nav ?? []).find((n) => n.to === "/app/files")?.icon,
  };
  const GROUP: Record<Hit["kind"], string> = {
    ticket: me.isStaff ? t("Tickets") : t("My requests"), task: t("Tasks"), project: t("Projects"), article: t("Knowledge"), contact: t("Customers"), file: t("Files"),
  };
  const PLACE = { description: t("In the description"), message: t("In a message"), note: t("In an internal note") };
  const hit = (h: Hit): Row => ({
    key: h.kind + h.id, group: GROUP[h.kind], icon: ICON[h.kind], label: h.title, run: go(hitLink(h)),
    detail: h.place ? <><span className="font-medium">{PLACE[h.place]}</span>{h.snippet && `: ${h.snippet}`}</> : undefined,
    end: h.kind === "ticket" ? <>
      <span className="hidden max-w-32 truncate sm:inline">{h.person}</span><span className="hidden sm:inline">{ago(h.at)}</span>
      <span className="tabular">{ticketRef(h.number!)}</span><StatusPill status={h.status as TicketStatus} />
    </> : <span className="max-w-40 truncate">{h.kind === "task" ? [h.person, COLUMNS.find((c) => c.id === h.status)?.label].filter(Boolean).join(" · ") : h.person}</span>,
  });

  const can = (text: string) => fold(text).includes(fold(typed));
  const actions: Row[] = [
    { key: "new-ticket", group: t("Create"), icon: <Plus size={15} />, label: me.isStaff ? t("Create a ticket") : t("New request"), run: go("/app/tickets/new") },
    { key: "new-task", group: t("Create"), icon: <Plus size={15} />, label: t("Create a task"), run: () => { onClose(); onTask(); } },
    { key: "new-project", group: t("Create"), icon: <Plus size={15} />, label: t("Create a project"), run: go("/app/projects/new") },
  ];
  const mine = [...places(me, customers), settingsPlace()];
  const pages: Row[] = mine.map((p) => ({ key: p.to, group: t("Go to"), icon: p.icon, label: p.label, run: go(p.to) }));
  const more: Row[] = FEATURES.flatMap((f) => f.commands ?? []).filter((c) => (!c.show || c.show(me)) && !mine.some((p) => p.to === c.to) && c.to !== "/app/my-work")
    .map((c) => ({ key: c.to, group: t("Go to"), icon: <Arrow size={15} />, label: c.label(), run: go(c.to) }));
  const rows: Row[] = typed
    ? [
      ...(searching ? (found.data?.hits ?? []).map(hit) : []),
      ...[...actions, ...pages, ...more].filter((r) => can(r.label)).slice(0, 8),
      ...(searching ? found.data?.threads ?? [] : []).map((x) => ({ key: x.to, group: t("Copilot"), icon: <Letter>AI</Letter>, label: x.label, run: go(x.to) })),
    ]
    : [
      ...actions,
      ...(recent.data ?? []).map((r) => ({ key: r.ref, group: t("Recently opened"), label: r.title, run: go(r.to),
        icon: ICON[r.ref.startsWith("tickets") ? "ticket" : r.ref.startsWith("projects") ? "project" : "task"], end: r.number ? <span className="tabular">{ticketRef(r.number)}</span> : undefined })),
      ...pages,
    ];

  useEffect(() => setActive(0), [q]);
  const at = Math.min(active, rows.length - 1);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" }); }, [at]);
  const waiting = searching && (asked !== typed || found.isFetching);
  const groups = [...new Set(rows.map((r) => r.group))];

  return (
    <>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search size={16} className="shrink-0 text-mute" />
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Search tickets, tasks, articles, files…")} aria-label={t("Search")} type="text" autoComplete="off" spellCheck={false}
          role="combobox" aria-expanded aria-controls={`${id}-l`} aria-autocomplete="list" aria-activedescendant={at >= 0 ? `${id}-${at}` : undefined}
          className="h-13 min-w-0 flex-1 bg-transparent text-reading outline-none placeholder:text-dim"
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive(Math.min(rows.length - 1, at + 1)); }
            if (e.key === "ArrowUp") { e.preventDefault(); setActive(Math.max(0, at - 1)); }
            // Enter right after typing would open yesterday's results: wait for this word's
            if (e.key === "Enter" && !e.nativeEvent.isComposing && rows[at] && !waiting) { e.preventDefault(); rows[at].run(); }
            if (e.key === "Tab") e.preventDefault(); // the field is the only stop; arrows move through the results
          }} />
        {waiting && <Spinner />}
        <button type="button" className="shrink-0 text-small text-mute sm:hidden" onClick={onClose}>{t("Cancel")}</button>
      </div>
      {searching && found.isError && <p role="alert" className="border-b border-line px-4 py-3 text-body text-bad">{t("Search didn't answer. Check your connection and try again.")}{" "}
        <button type="button" className="font-semibold underline" onClick={() => void found.refetch()}>{t("Try again")}</button></p>}
      <div ref={list} id={`${id}-l`} role="listbox" aria-label={t("Results")} className="max-h-[min(60dvh,30rem)] overflow-y-auto p-2">
        {groups.map((g) => (
          <div key={g} role="group" aria-label={g}>
            <p aria-hidden className="px-2 pb-1 pt-2 text-small font-medium text-mute">{g}</p>
            {rows.map((r, i) => r.group === g && (
              <div key={r.key} id={`${id}-${i}`} role="option" aria-selected={i === at} onPointerMove={() => { if (i !== at) setActive(i); }} onClick={r.run}
                className={clsx("flex min-h-10 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-body", i === at && "bg-fg/[.06]")}>
                <span aria-hidden className="grid size-5 shrink-0 place-items-center text-mute">{r.icon}</span>
                <span className="min-w-0 flex-1"><span className="block truncate">{r.label}</span>{r.detail && <span className="block truncate text-small text-mute">{r.detail}</span>}</span>
                {r.end && <span className="flex shrink-0 items-center gap-3 text-small text-mute">{r.end}</span>}
              </div>
            ))}
          </div>
        ))}
      </div>
      <p role="status" className={rows.length || waiting || found.isError ? "sr-only" : "px-4 pb-10 pt-6 text-center text-body text-mute"}>
        {waiting ? "" : rows.length ? t(rows.length === 1 ? "{n} result" : "{n} results", { n: rows.length }) : t("Nothing matches “{q}”.", { q: typed })}
      </p>
    </>
  );
}
