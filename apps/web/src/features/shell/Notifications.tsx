import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Bell } from "../../components/icons";
import { Button, DataState, IconButton, useToast } from "../../components/ui";
import { ago, ticketRef, useLive } from "../../lib/data";
import { localizeNote } from "../../lib/notes";
import { t } from "../../lib/prefs";
import { useMe, useSession } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import type { Notification } from "../../lib/types";
import { useClickOutside } from "../workspaces/Switcher";
import { useSwitchWorkspace, useUnread } from "../workspaces/lib";
import { groupNotes, noteLink, type NoteGroup } from "./notes";

const Dot = ({ on }: { on: boolean }) => <span aria-hidden className={clsx("mt-1.5 size-2 shrink-0 rounded-full", on ? "bg-rose-solid" : "bg-transparent")} />;

export function Notifications() {
  const me = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(() => setOpen(false));
  const { workspaces } = useSession();
  const go = useSwitchWorkspace();
  const key = ["notifications", me.id]; // covers this list and the unread count of every workspace (useUnread)
  useLive("notifications", [key], `user_id=eq.${me.id}`);
  const list = useQuery({
    queryKey: [...key, me.orgId],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase.from("notifications").select("*").eq("user_id", me.id).eq("org_id", me.orgId).order("created_at", { ascending: false }).limit(50);
      if (error) throw error;
      const groups = groupNotes(data as Notification[]);
      const ids = groups.filter((g) => g.latest.entity_type === "ticket").map((g) => g.latest.entity_id!);
      const tickets = ids.length ? await supabase.from("tickets").select("id, number, title").in("id", ids) : { data: [], error: null };
      if (tickets.error) throw tickets.error;
      return { groups, titles: new Map((tickets.data as { id: string; number: number; title: string }[]).map((x) => [x.id, x])) };
    },
  });
  const counts = useUnread();
  const unread = counts.get(me.orgId) ?? 0;
  const elsewhere = workspaces.filter((w) => w.org_id !== me.orgId && counts.get(w.org_id));
  const read = useMutation({
    mutationFn: async (ids: string[] | null) => { // null: all of them
      const q = supabase.from("notifications").update({ read_at: new Date().toISOString() }).eq("user_id", me.id).eq("org_id", me.orgId).is("read_at", null);
      const { error } = await (ids ? q.in("id", ids) : q);
      if (error) throw error;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast(errorText(e), "bad"),
  });
  const openOne = (g: NoteGroup) => {
    if (g.unread) read.mutate(g.ids);
    const to = noteLink(g.latest);
    if (to) { setOpen(false); nav(to); }
  };

  const row = (g: NoteGroup, ticket?: { number: number; title: string }) => {
    const n = g.latest, reason = localizeNote(n.title);
    // "Resolution SLA breached", a quoted reply: worth a line; the ticket's own title again is not
    const extra = n.body && n.body !== ticket?.title ? localizeNote(n.body) : "";
    return (
      <li key={g.key}>
        <button onClick={() => openOne(g)} className="flex w-full gap-2.5 border-b border-line px-4 py-3 text-left hover:bg-fg/[.03]">
          <Dot on={g.unread > 0} />
          <span className="min-w-0 flex-1">
            <span className={clsx("block truncate text-body", g.unread > 0 && "font-semibold")}>{ticket?.title ?? reason}{g.unread > 0 && <span className="sr-only"> ({t("unread##one")})</span>}</span>
            <span className="block truncate text-small text-mute">{ticket ? [reason.includes(ticketRef(ticket.number)) ? null : ticketRef(ticket.number), reason, extra].filter(Boolean).join(" · ") : extra}</span>
            {g.ids.length > 1 && <span className="block text-small text-mute">{t(g.ids.length === 2 ? "+{n} earlier update" : "+{n} earlier updates", { n: g.ids.length - 1 })}</span>}
          </span>
          <span className="shrink-0 text-small text-mute">{ago(n.created_at)}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="relative" ref={ref}>
      <span className="relative">
        <IconButton aria-expanded={open} onClick={() => setOpen(!open)}
          label={t("Notifications, {n} unread", { n: unread }) + (elsewhere.length ? `, ${t("unread notifications in another workspace")}` : "")}><Bell size={17} /></IconButton>
        {(unread > 0 || elsewhere.length > 0) && <span aria-hidden className={clsx("pointer-events-none absolute right-1.5 top-0 size-2 rounded-full ring-2 ring-paper", unread > 0 ? "bg-rose-solid" : "bg-dot-todo")} />}
      </span>
      {open && (
        <section aria-label={t("Notifications")} className="fixed inset-x-2 top-[calc(var(--spacing-topbar)+4px)] z-50 animate-rise overflow-hidden rounded-xl border border-line-strong bg-raised shadow-menu sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-[400px]">
          <div className="flex min-h-12 items-center justify-between border-b border-line px-4">
            <h2 className="font-semibold">{t("Notifications")}</h2>
            {unread > 0 && <Button variant="quiet" size="sm" loading={read.isPending} onClick={() => read.mutate(null)}>{t("Mark all as read")}</Button>}
          </div>
          <div className="max-h-[60dvh] overflow-y-auto">
            <DataState query={list} compact isEmpty={(d) => !d.groups.length} skeleton={<div className="space-y-2 p-4">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-11" />)}</div>}
              empty={<p className="px-4 py-10 text-center text-mute">{t("You're all caught up.")}</p>}>
              {(d) => <ul>{d.groups.map((g) => row(g, g.latest.entity_type === "ticket" ? d.titles.get(g.latest.entity_id!) : undefined))}</ul>}
            </DataState>
          </div>
          {elsewhere.length > 0 && (
            <ul className="border-t border-line p-1.5" aria-label={t("Other workspaces")}>
              {elsewhere.map((w) => (
                <li key={w.org_id}>
                  <button onClick={() => { setOpen(false); go(w.org_id); }} className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-fg/[.05]">
                    <span className="min-w-0 flex-1 truncate">{t("{n} unread in {name}", { n: counts.get(w.org_id)!, name: w.orgName })}</span>
                    <span className="shrink-0 text-mute">{t("Open##verb")}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Link to="/app/settings/profile#notifications" onClick={() => setOpen(false)} className="block border-t border-line px-4 py-3 text-small text-mute hover:text-fg">{t("Choose what you are notified about")}</Link>
        </section>
      )}
    </div>
  );
}
