import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { PriorityTag } from "../../components/ui";
import { ticketRef } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import type { Priority } from "../../lib/types";
import { supabase } from "../../lib/supabase";
import type { PanelProps } from "../registry";

/**
 * The task ↔ ticket link (tasks.ticket_id, set by "add … to my ticket"): the ticket a task is for, and a ticket's tasks.
 * Renders nothing when there is no link, or on a database without the column yet.
 */
export function LinkedTasks({ id }: PanelProps) {
  const { data } = useQuery({
    queryKey: ["copilot", "ticket-tasks", id],
    queryFn: async () => {
      const { data, error } = await supabase.from("tasks").select("id, title, status, priority, due_date").eq("ticket_id", id).order("due_date", { ascending: true, nullsFirst: false }).limit(20);
      return error ? [] : (data as { id: string; title: string; status: string; priority: Priority; due_date: string | null }[]);
    },
  });
  if (!data?.length) return null;
  return (
    <section aria-label={t("Tasks for this ticket")}>
      <p className="eyebrow mb-2.5">{t("Tasks for this ticket")}</p>
      <ul className="space-y-1.5">
        {data.map((x) => (
          <li key={x.id} className="flex items-center gap-2 text-[13px]">
            <Link to={`/app/work/list?task=${x.id}`} className={x.status === "done" ? "min-w-0 flex-1 truncate text-mute line-through" : "min-w-0 flex-1 truncate hover:underline"}>{x.title}</Link>
            {x.due_date && <span className="shrink-0 text-[12px] text-dim">{new Date(`${x.due_date}T12:00:00`).toLocaleDateString(locale(), { day: "numeric", month: "short" })}</span>}
            <PriorityTag priority={x.priority} />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function LinkedTicket({ id }: PanelProps) {
  const { data } = useQuery({
    queryKey: ["copilot", "task-ticket", id],
    queryFn: async () => {
      const { data, error } = await supabase.from("tasks").select("tickets(id, number, title)").eq("id", id).maybeSingle();
      return error ? null : ((data as { tickets: { id: string; number: number; title: string } | null } | null)?.tickets ?? null);
    },
  });
  if (!data) return null;
  return (
    <section aria-label={t("For ticket")}>
      <p className="eyebrow mb-1.5">{t("For ticket")}</p>
      <Link to={`/app/tickets/${data.id}`} className="text-[13px] hover:underline">{ticketRef(data.number)} · {data.title}</Link>
    </section>
  );
}
