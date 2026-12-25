/** Who has how much to do, week by week, against their working hours minus approved leave. Give a task to somebody else by drag or menu. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useMemo, useState } from "react";
import { Navigate } from "react-router-dom";
import { Avatar, Menu, Page, PageHeader, QueryError, Segmented, Skeleton } from "../../components/ui";
import { allRows, usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { useHolidays, useLeaveDays, useOrgWork } from "../time/lib";
import { useOpenTask, useTaskActions } from "./data";
import { ChevronLeft, ChevronRight } from "./icons";
import { addDays, spreadWork, todayIso, weekday } from "./lib";
import { ProjectsNav } from "./ProjectsNav";
import { TaskDrawerHost } from "./TaskDrawer";
import { Bar, DueTag, shortDate } from "./ui";

const WEEKS = 4;
interface LoadTask { id: string; title: string; start_date: string | null; due_date: string | null; estimate_hours: number | null; estimate_points: number | null; task_assignees: { user_id: string }[] }
const NONE: LoadTask[] = [];

export default function Workload() {
  const me = useMe();
  if (!me.isStaff) return <Navigate to="/app/projects" replace />;
  return <Page wide><PageHeader title={t("Workload")} tabs={<ProjectsNav />} /><Grid /><TaskDrawerHost /></Page>;
}

function Grid() {
  const me = useMe();
  const openTask = useOpenTask();
  const today = todayIso();
  const monday = addDays(today, -weekday(today));
  const [from, setFrom] = useState(monday);
  const [unit, setUnit] = useState<"hours" | "points">("hours");
  const [cell, setCell] = useState<{ user: string; week: string } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const weeks = Array.from({ length: WEEKS }, (_, i) => addDays(from, i * 7)), to = addDays(from, WEEKS * 7 - 1);
  // every open task that touches these weeks, late ones included: a partial count would show a busy week as free
  const query = useQuery({
    queryKey: ["tasks", me.orgId, "workload", to], placeholderData: keepPreviousData,
    queryFn: () => allRows<LoadTask>((a, b) => supabase.from("tasks").select("id, title, start_date, due_date, estimate_hours, estimate_points, task_assignees(user_id)")
      .eq("org_id", me.orgId).neq("status", "done").or(`start_date.lte.${to},and(start_date.is.null,due_date.lte.${to})`).order("due_date").order("id").range(a, b)),
  });
  const { data: people } = usePeople(me.orgId);
  const work = useOrgWork(me.orgId), leave = useLeaveDays(me.orgId, from, to), holidays = useHolidays(me.orgId, from, to);
  const act = useTaskActions(me.orgId);
  const tasks = query.data ?? NONE;
  const load = useMemo(() => spreadWork(tasks, unit, work.data?.days ?? new Set([1, 2, 3, 4, 5]), today), [tasks, unit, work.data, today]);
  const failed = [query, work, leave, holidays].find((q) => q.isError && !q.data);
  if (failed) return <QueryError error={failed.error} onRetry={() => failed.refetch()} />;
  if (!query.data || !work.data || !leave.data || !holidays.data || !people) return <Skeleton rows={8} />;

  const busy = new Set(tasks.flatMap((x) => x.task_assignees.map((a) => a.user_id)));
  const staff = [...people.values()].filter((p) => p.role !== "requester" || busy.has(p.id)).sort((a, b) => a.full_name.localeCompare(b.full_name));
  /** Days the person works that week, in days: leave and public holidays taken off. */
  const available = (u: string, week: string) => Array.from({ length: 7 }, (_, i) => addDays(week, i)).reduce((n, d) => {
    if (!work.data!.days.has(weekday(d) + 1) || holidays.data!.has(d)) return n;
    const half = leave.data!.get(`${u}|${d}`);
    return n + (half === undefined ? 1 : half ? 0.5 : 0);
  }, 0);
  const round = (n: number) => Math.round(n * 10) / 10;
  const give = (x: LoadTask, from: string, user: string) => { if (user !== from) void act.reassign(x, from === "none" ? null : from, user, t("“{title}” given to {name}", { title: x.title, name: people.get(user)?.full_name ?? "" })); };
  const drop = (user: string, data: string) => { setOver(null); const [id, giver] = data.split("|"); const x = tasks.find((k) => k.id === id); if (x && giver) give(x, giver, user); };
  const rows = [...staff.map((p) => ({ id: p.id, name: p.full_name, color: p.avatar_color })), { id: "none", name: t("Unassigned"), color: undefined }];
  const picked = cell ? load.get(`${cell.user}|${cell.week}`)?.tasks ?? [] : [];

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented label={t("Count in")} value={unit} onChange={setUnit} options={[{ id: "hours", label: t("Hours") }, { id: "points", label: t("Points") }]} />
        <span className="ml-auto flex items-center gap-1">
          <button className="btn btn-ghost btn-sm" onClick={() => setFrom(monday)}>{t("This week")}</button>
          <button className="btn btn-quiet btn-icon btn-sm" onClick={() => setFrom(addDays(from, -7))} aria-label={t("Previous week")}><ChevronLeft size={16} /></button>
          <button className="btn btn-quiet btn-icon btn-sm" onClick={() => setFrom(addDays(from, 7))} aria-label={t("Next week")}><ChevronRight size={16} /></button>
        </span>
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[640px] table-fixed text-body">
          <thead className="border-b border-line text-left text-small text-mute"><tr><th scope="col" className="w-44 px-3 py-2 font-medium">{t("Person")}</th>{weeks.map((w) => <th key={w} scope="col" className="px-2 py-2 font-medium">{w === monday ? t("This week") : t("Week of {date}", { date: shortDate(w) })}</th>)}</tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} className={clsx("border-b border-line last:border-0", over === p.id && "bg-rose-soft")}
                onDragOver={p.id === "none" ? undefined : (e) => { e.preventDefault(); if (over !== p.id) setOver(p.id); }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }}
                onDrop={p.id === "none" ? undefined : (e) => { e.preventDefault(); drop(p.id, e.dataTransfer.getData("text/x-load")); }}>
                <th scope="row" className="px-3 py-2 text-left font-medium"><span className="flex items-center gap-2">{p.id !== "none" && <Avatar name={p.name} color={p.color} size={22} />}<span className="truncate">{p.name}</span></span></th>
                {weeks.map((w) => {
                  const l = load.get(`${p.id}|${w}`), n = round(l?.load ?? 0), days = p.id === "none" ? 0 : available(p.id, w), cap = round((days * work.data!.minutesFor(p.id)) / 60);
                  const heavy = unit === "hours" && p.id !== "none" && n > cap, on = cell?.user === p.id && cell.week === w;
                  const blank = l?.tasks.filter((x) => (unit === "hours" ? x.estimate_hours : x.estimate_points) == null).length ?? 0;
                  return (
                    <td key={w} className="p-1 align-top">
                      <button type="button" aria-pressed={on} onClick={() => setCell(on ? null : { user: p.id, week: w })} className={clsx("block min-h-14 w-full rounded-lg px-2 py-1.5 text-left hover:bg-fg/[.04]", on && "bg-fg/[.07]")}>
                        <span className={clsx("tabular", heavy ? "font-semibold text-rose-ink" : !l && "text-mute")}>{p.id === "none" ? (unit === "hours" ? `${n} h` : t("{n} pts", { n })) : unit === "hours" ? t("{n} of {cap} h", { n, cap }) : t("{n} pts, {d} days free", { n, d: days })}{heavy && <span className="sr-only"> ({t("over capacity")})</span>}</span>
                        {unit === "hours" && p.id !== "none" && <Bar ratio={cap ? n / cap : n ? 1 : 0} className="mt-1" label={t("Load")} />}
                        {blank > 0 && <span className="mt-0.5 block text-small text-mute">{blank === 1 ? t("+ 1 without estimate") : t("+ {n} without estimate", { n: blank })}</span>}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {cell ? (
        <section className="card mt-3 p-4" aria-label={t("Tasks of this week")}>
          <h2 className="mb-1 text-[15px] font-semibold">{cell.user === "none" ? t("Unassigned") : people.get(cell.user)?.full_name} · {t("Week of {date}", { date: shortDate(cell.week) })}</h2>
          {!picked.length && <p className="text-body text-mute">{t("Nothing planned that week.")}</p>}
          <ul>
            {picked.map((x) => (
              <li key={x.id} draggable onDragStart={(e) => { e.dataTransfer.setData("text/x-load", `${x.id}|${cell.user}`); e.dataTransfer.effectAllowed = "move"; }} className="flex min-h-10 cursor-grab flex-wrap items-center gap-3 border-t border-line text-body first:border-0">
                <button type="button" className="min-w-40 flex-1 truncate text-left hover:underline" onClick={() => openTask(x.id)}>{x.title}</button>
                <span className="tabular text-mute">{unit === "hours" ? (x.estimate_hours != null ? `${x.estimate_hours} h` : t("no estimate")) : x.estimate_points != null ? t("{n} pts", { n: x.estimate_points }) : t("no estimate")}</span>
                <DueTag due={x.due_date} overdue={!!x.due_date && x.due_date < today} />
                <Menu label={t("Give “{title}” to…", { title: x.title })} align="end" className="btn btn-ghost btn-sm" button={t("Give to…")} items={staff.filter((p) => p.id !== cell.user).map((p) => ({ id: p.id, label: p.full_name }))} onSelect={(u) => give(x, cell.user, u)} />
              </li>
            ))}
          </ul>
        </section>
      ) : <p className="mt-2 text-small text-mute">{t("Pick a cell to see its tasks, then drag one onto somebody else or use “Give to…”. A task's estimate is shared between its people and spread over its working days.")}</p>}
    </>
  );
}
