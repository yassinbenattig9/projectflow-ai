/** "My work": tickets (assigned to me as staff, raised by me as a requester) and my tasks, grouped by when they're due. */
import { useInfiniteQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useMemo } from "react";
import { Link } from "react-router-dom";
import { Check, Inbox } from "../../components/icons";
import { Empty, Page, PageHeader, PriorityTag, QueryError, Spinner, StatusPill, useToast } from "../../components/ui";
import { OPEN_STATUSES, ticketRef, useLive } from "../../lib/data";
import { PAGE, after, flatten, nextCursor, type Cursor } from "../../lib/lists";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Ticket } from "../../lib/types";
import { useMyTasks, useOpenTask, usePatchTasks, useProjectsLite, type WorkTask } from "./data";
import { BUCKETS, bucketOf, isoDay, progress, todayIso, type Bucket } from "./lib";
import { TaskDrawerHost } from "./TaskDrawer";
import { DueTag, TaskStatusTag } from "./ui";

type Item = { kind: "task"; due: string | null; task: WorkTask } | { kind: "ticket"; due: string | null; ticket: Ticket };

const BUCKET_LABEL: Record<Bucket, () => string> = {
  overdue: () => t("Overdue"), today: () => t("Today"), week: () => t("This week"), later: () => t("Later"), none: () => t("No date"),
};

export default function MyWork() {
  const me = useMe();
  const toast = useToast();
  const openTask = useOpenTask();
  const myTasks = useMyTasks(me.orgId, me.id);
  const tasks = myTasks.data;
  const { data: projects = [] } = useProjectsLite(me.orgId);
  const patch = usePatchTasks(me.orgId);
  const ticketsKey = ["my-tickets", me.orgId, me.id];
  useLive("tickets", [ticketsKey], `org_id=eq.${me.orgId}`);
  // soonest due first; pages load on demand, so a long backlog never stops at an arbitrary row count
  const ticketList = useInfiniteQuery({
    queryKey: ticketsKey,
    initialPageParam: undefined as Cursor | undefined,
    queryFn: async ({ pageParam }) => {
      let q = supabase.from("tickets").select("*").eq("org_id", me.orgId).in("status", OPEN_STATUSES)
        .order("resolution_due", { ascending: true, nullsFirst: false }).order("id").limit(PAGE);
      q = me.isStaff ? q.eq("assignee_id", me.id) : q.eq("requester_id", me.id);
      if (pageParam) q = q.or(after("resolution_due", true, pageParam));
      const { data, error } = await q;
      if (error) throw error;
      return data as Ticket[];
    },
    getNextPageParam: (last) => nextCursor(last, (r) => r.resolution_due),
  });
  const tickets = useMemo(() => flatten(ticketList.data?.pages), [ticketList.data]);

  const today = todayIso();
  const groups = useMemo(() => {
    const items: Item[] = [
      ...(tasks ?? []).filter((x) => x.status !== "done" && x.task_assignees?.some((a) => a.user_id === me.id)).map((task) => ({ kind: "task" as const, due: task.due_date, task })),
      ...tickets.map((ticket) => ({ kind: "ticket" as const, due: ticket.resolution_due ? isoDay(new Date(ticket.resolution_due)) : null, ticket })),
    ];
    const g = new Map<Bucket, Item[]>(BUCKETS.map((b) => [b, []]));
    for (const it of items) g.get(bucketOf(it.due, today))!.push(it);
    for (const list of g.values()) list.sort((a, b) => (a.due ?? "").localeCompare(b.due ?? ""));
    return g;
  }, [tasks, tickets, me.id, today]);
  const total = [...groups.values()].reduce((s, l) => s + l.length, 0);
  const pending = myTasks.isPending || ticketList.isPending;
  const failed = (myTasks.isError && !myTasks.data) || (ticketList.isError && !ticketList.data);

  const complete = (x: WorkTask) => patch.mutate({ ids: [x.id], patch: { status: "done" } }, {
    onSuccess: () => toast(t("“{title}” done", { title: x.title })),
    onError: (e) => toast(e.message, "bad"),
  });

  return (
    <Page>
      <PageHeader eyebrow={t("My work")} title={t("What's on")} accent={t("your plate.")}>
        {me.isStaff ? t("Tickets assigned to you and your tasks, by due date.") : t("Your open requests and the tasks assigned to you, by due date.")}
      </PageHeader>
      {failed ? (
        <QueryError error={myTasks.error ?? ticketList.error} onRetry={() => { myTasks.refetch(); ticketList.refetch(); }} />
      ) : pending ? (
        <div className="space-y-6">{[0, 1].map((i) => <div key={i} className="space-y-2"><div className="skeleton h-5 w-32" /><div className="skeleton h-14" /><div className="skeleton h-14" /></div>)}</div>
      ) : total === 0 ? (
        <Empty title={t("Nothing on your plate")} action={<Link to="/app/board" className="btn btn-ghost">{t("Open the board")}</Link>}>{t("New tasks and tickets assigned to you will show up here.")}</Empty>
      ) : (
        <div className="space-y-8">
          {BUCKETS.map((b) => {
            const list = groups.get(b)!;
            if (!list.length) return null;
            return (
              <section key={b} aria-labelledby={`mw-${b}`}>
                <h2 id={`mw-${b}`} className={clsx("mb-2 flex items-center gap-2 text-[14px] font-medium", b === "overdue" && "text-rose-ink")}>
                  {BUCKET_LABEL[b]()}<span className="tabular text-mute">{list.length}</span>
                </h2>
                <ul className="card divide-y divide-line overflow-hidden">
                  {list.map((it) => it.kind === "task" ? (
                    <li key={it.task.id} className="flex items-center gap-3 px-4 py-3 hover:bg-fg/[.02]">
                      <button className="grid size-5 shrink-0 place-items-center rounded-full border border-line-strong text-transparent hover:border-ok hover:text-ok focus-visible:text-ok"
                        onClick={() => complete(it.task)} aria-label={t("Mark “{title}” as done", { title: it.task.title })} title={t("Mark as done")}>
                        <Check size={12} />
                      </button>
                      <div className="min-w-0 flex-1">
                        <button className="block max-w-full truncate text-left text-[14.5px] hover:underline" onClick={() => openTask(it.task.id)}>{it.task.title}</button>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-mute">
                          <TaskStatusTag status={it.task.status} />
                          {projects.find((p) => p.id === it.task.project_id)?.title && <span className="truncate">{projects.find((p) => p.id === it.task.project_id)!.title}</span>}
                          {progress(it.task.task_checklist_items).total > 0 && <span className="tabular">{t("{done}/{n} items", { done: progress(it.task.task_checklist_items).done, n: progress(it.task.task_checklist_items).total })}</span>}
                        </p>
                      </div>
                      <PriorityTag priority={it.task.priority} />
                      <span className="hidden w-20 justify-end sm:flex"><DueTag due={it.due} overdue={b === "overdue"} /></span>
                    </li>
                  ) : (
                    <li key={it.ticket.id} className="flex items-center gap-3 px-4 py-3 hover:bg-fg/[.02]">
                      <span className="grid size-5 shrink-0 place-items-center text-mute" aria-hidden><Inbox size={14} /></span>
                      <div className="min-w-0 flex-1">
                        <Link to={`/app/tickets/${it.ticket.id}`} className="block truncate text-[14.5px] hover:underline">{it.ticket.title}</Link>
                        <p className="mt-0.5 flex flex-wrap items-center gap-x-3 text-[12px] text-mute"><span className="tabular">{ticketRef(it.ticket.number)}</span><StatusPill status={it.ticket.status} /></p>
                      </div>
                      <PriorityTag priority={it.ticket.priority} />
                      <span className="hidden w-20 justify-end sm:flex"><DueTag due={it.due} overdue={b === "overdue"} /></span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
          {ticketList.hasNextPage && (
            <div className="flex items-center justify-center gap-3 text-[13px]">
              {ticketList.isFetchNextPageError && <span role="alert" className="text-bad">{t("We couldn't load this.")}</span>}
              <button type="button" className="btn btn-ghost" onClick={() => ticketList.fetchNextPage()} disabled={ticketList.isFetchingNextPage}>
                {ticketList.isFetchingNextPage ? <Spinner /> : ticketList.isFetchNextPageError ? t("Try again") : t("Load more")}
              </button>
            </div>
          )}
        </div>
      )}
      <TaskDrawerHost />
    </Page>
  );
}
