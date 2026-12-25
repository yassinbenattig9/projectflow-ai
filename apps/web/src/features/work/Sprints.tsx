/** A project's sprints: plan, start, follow, close. Every figure adds up recorded events, so the past never changes. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type FormEvent } from "react";
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Plus } from "../../components/icons";
import { Button, Dialog, Empty, ErrorNote, PriorityTag, QueryError, Skeleton, useConfirm, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { useChartTheme } from "../reports/charts";
import { useAddTask, useOpenTask, useRefreshTasks, useSprints, useTaskEdit, useTaskPage, type PageTask, type Sprint } from "./data";
import { X } from "../../components/icons";
import { addDays, burndown, todayIso, type SprintEvent } from "./lib";
import { Bar, TaskStatusTag, shortDate } from "./ui";

export default function Sprints({ projectId }: { projectId: string }) {
  const me = useMe();
  const query = useSprints(me.orgId);
  const [creating, setCreating] = useState(false);
  const all = (query.data ?? []).filter((s) => s.project_id === projectId);
  const open = all.filter((s) => s.state !== "closed").sort((a, b) => +(b.state === "active") - +(a.state === "active")), closed = all.filter((s) => s.state === "closed").reverse();
  if (!query.data) return query.isError ? <QueryError error={query.error} onRetry={() => query.refetch()} /> : <Skeleton rows={4} />;
  const create = <button type="button" className="btn btn-solid" onClick={() => setCreating(true)}><Plus size={14} /> {t("New sprint")}</button>;
  return (
    <div className="space-y-4">
      {!all.length ? <Empty title={t("No sprint yet")} action={me.isStaff && create}>{t("A sprint is one to four weeks with a goal and a list of tasks you commit to.")}</Empty> : (
        <>
          {me.isStaff && <div className="flex justify-end">{create}</div>}
          {open.map((s) => <SprintCard key={s.id} sprint={s} others={open.filter((x) => x.id !== s.id)} />)}
          {open.length > 0 && me.isStaff && <Backlog projectId={projectId} open={open} />}
          {closed.length > 0 && <Past closed={closed} />}
        </>
      )}
      <SprintForm key={String(creating)} open={creating} onClose={() => setCreating(false)} projectId={projectId} last={all.at(-1)} />
    </div>
  );
}

const useAfter = () => {
  const me = useMe();
  const qc = useQueryClient();
  const refresh = useRefreshTasks(me.orgId);
  return () => { void refresh(); void qc.invalidateQueries({ queryKey: ["sprints", me.orgId] }); };
};

function SprintForm({ open, onClose, projectId, last, sprint }: { open: boolean; onClose: () => void; projectId: string; last?: Sprint; sprint?: Sprint }) {
  const me = useMe();
  const id = useId();
  const after = useAfter();
  const first = sprint?.starts_on ?? (last && last.ends_on >= todayIso() ? addDays(last.ends_on, 1) : todayIso());
  const [v, setV] = useState({ name: sprint?.name ?? "", goal: sprint?.goal ?? "", starts_on: first, ends_on: sprint?.ends_on ?? addDays(first, 13) });
  const wrong = v.ends_on < v.starts_on;
  const save = useMutation({
    mutationFn: async () => {
      const row = { ...v, name: v.name.trim(), goal: v.goal.trim() };
      const { error } = sprint ? await supabase.from("sprints").update(row).eq("id", sprint.id) : await supabase.from("sprints").insert({ ...row, org_id: me.orgId, project_id: projectId });
      if (error) throw new Error(errorText(error));
    },
    onSuccess: onClose, onSettled: after,
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (v.name.trim() && !wrong) save.mutate(); };
  return (
    <Dialog open={open} onClose={onClose} title={sprint ? t("Edit sprint") : t("New sprint")}
      footer={<><Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button><Button type="submit" form={id} loading={save.isPending} disabled={!v.name.trim() || wrong}>{sprint ? t("Save") : t("Create sprint")}</Button></>}>
      <form id={id} onSubmit={submit} className="space-y-3">
        <div><label htmlFor={`${id}-n`} className="label">{t("Name")}</label><input id={`${id}-n`} data-autofocus className="field" value={v.name} maxLength={80} placeholder={t("e.g. Sprint 1")} onChange={(e) => setV({ ...v, name: e.target.value })} /></div>
        <div><label htmlFor={`${id}-g`} className="label">{t("Goal (optional)")}</label><textarea id={`${id}-g`} className="field" rows={2} value={v.goal} maxLength={500} onChange={(e) => setV({ ...v, goal: e.target.value })} /></div>
        <div className="grid grid-cols-2 gap-3">
          <div><label htmlFor={`${id}-a`} className="label">{t("First day")}</label><input id={`${id}-a`} type="date" required className="field" value={v.starts_on} onChange={(e) => setV({ ...v, starts_on: e.target.value })} /></div>
          <div><label htmlFor={`${id}-b`} className="label">{t("Last day")}</label><input id={`${id}-b`} type="date" required className="field" value={v.ends_on} min={v.starts_on} onChange={(e) => setV({ ...v, ends_on: e.target.value })} aria-invalid={wrong} aria-describedby={wrong ? `${id}-e` : undefined} /></div>
        </div>
        {wrong && <p id={`${id}-e`} role="alert" className="text-bad">{t("The last day must be on or after the first.")}</p>}
        <ErrorNote error={save.error} />
      </form>
    </Dialog>
  );
}

function SprintCard({ sprint: s, others }: { sprint: Sprint; others: Sprint[] }) {
  const me = useMe();
  const id = useId();
  const toast = useToast();
  const after = useAfter();
  const edit = useTaskEdit(me.orgId);
  const [confirm, dialog] = useConfirm();
  const [editing, setEditing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [next, setNext] = useState("");
  const query = useTaskPage(me.orgId, { filters: { sprint: s.id }, sort: "status", limit: 500 });
  const tasks = query.data?.groups[0]?.tasks ?? [];
  const running = s.state === "active";
  const sum = (list: PageTask[]) => list.reduce((n, x) => n + (x.estimate_points ?? 0), 0);
  const done = tasks.filter((x) => x.status === "done"), points = sum(tasks), left = tasks.length - done.length;
  const run = useMutation({
    mutationFn: async (op: "start" | "close" | "delete") => {
      const { error, data } = op === "start" ? await supabase.rpc("sprint_start", { p_sprint: s.id }) : op === "close" ? await supabase.rpc("sprint_close", { p_sprint: s.id, p_next: next || null })
        : await supabase.from("sprints").delete().eq("id", s.id);
      if (error) throw new Error(errorText(error));
      return op === "start" ? t("Sprint started") : op === "close" ? t("Sprint closed. {n} unfinished tasks moved.", { n: data as number }) : t("Sprint deleted");
    },
    onSuccess: (msg) => { setClosing(false); toast(msg); }, onError: (e) => toast(e.message, "bad"), onSettled: after,
  });
  const planned = others.filter((x) => x.state === "planned");
  return (
    <section className="card p-4" aria-labelledby={id}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id={id} className="text-[15px] font-semibold">{s.name}</h2>
        <span className="text-small text-mute">{running ? t("Running") : t("Planned")} · {shortDate(s.starts_on)} → {shortDate(s.ends_on)}{running && s.ends_on < todayIso() && <span className="font-semibold text-rose-ink"> · {t("past its last day")}</span>}</span>
        {me.isStaff && <span className="ml-auto flex flex-wrap gap-2">
          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setEditing(true)}>{t("Edit")}</button>
          {!running && <button type="button" className="btn btn-quiet btn-sm" onClick={async () => { if (await confirm({ title: t("Delete the sprint “{name}”?", { name: s.name }), body: t("Its tasks go back to the backlog."), action: t("Delete sprint"), danger: true })) run.mutate("delete"); }}>{t("Delete")}</button>}
          {running ? <Button size="sm" onClick={() => setClosing(true)}>{t("Close sprint")}</Button>
            : !others.some((x) => x.state === "active") && <Button size="sm" loading={run.isPending} disabled={!tasks.length} onClick={() => run.mutate("start")}>{t("Start sprint")}</Button>}
        </span>}
      </header>
      {s.goal && <p className="mt-1 text-body">{s.goal}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-3 text-small text-mute"><Bar ratio={points ? sum(done) / points : tasks.length ? done.length / tasks.length : 0} className="w-40" label={t("Progress")} />
        <span className="tabular">{t("{done}/{n} tasks", { done: done.length, n: tasks.length })}{points > 0 && ` · ${t("{done}/{n} points", { done: sum(done), n: points })}`}{running && s.committed_tasks != null && ` · ${t("committed: {n} tasks, {p} points", { n: s.committed_tasks, p: s.committed_points ?? 0 })}`}</span></div>
      {running && <Burndown sprint={s} />}
      {query.isError ? <QueryError error={query.error} onRetry={() => query.refetch()} compact /> : !query.data ? <Skeleton rows={3} /> : !tasks.length ? <p className="mt-3 text-body text-mute">{t("No tasks in this sprint yet: add some from the backlog below.")}</p>
        : <ul className="mt-2">{tasks.map((x) => <TaskLine key={x.id} task={x}>
          {me.isStaff && <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={t("Take “{title}” out of the sprint", { title: x.title })} onClick={() => void edit([x], { sprint_id: null }, t("Back to the backlog"))}><X size={13} /></button>}
        </TaskLine>)}</ul>}
      {dialog}
      <SprintForm key={String(editing)} open={editing} onClose={() => setEditing(false)} projectId={s.project_id} sprint={s} />
      <Dialog open={closing} onClose={() => setClosing(false)} title={t("Close “{name}”?", { name: s.name })}
        footer={<><Button variant="ghost" onClick={() => setClosing(false)}>{t("Cancel")}</Button><Button loading={run.isPending} onClick={() => run.mutate("close")}>{t("Close sprint")}</Button></>}>
        <p>{t("{done} tasks done, {left} not finished. The results are recorded and can't be changed afterwards.", { done: done.length, left })}</p>
        {left > 0 && <div className="mt-3"><label htmlFor={`${id}-m`} className="label">{t("Move the unfinished tasks to")}</label>
          <select id={`${id}-m`} className="field" value={next} onChange={(e) => setNext(e.target.value)}><option value="">{t("The backlog")}</option>{planned.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></div>}
      </Dialog>
    </section>
  );
}

function TaskLine({ task: x, children }: { task: PageTask; children?: React.ReactNode }) {
  const me = useMe();
  const openTask = useOpenTask();
  const edit = useTaskEdit(me.orgId);
  return (
    <li className="flex min-h-9 flex-wrap items-center gap-x-3 border-t border-line py-0.5 text-body first:border-0">
      <button type="button" className="min-w-40 flex-1 truncate py-1 text-left hover:underline" onClick={() => openTask(x.id)}>{x.title}</button>
      <TaskStatusTag status={x.status} /><PriorityTag priority={x.priority} />
      <input key={x.estimate_points ?? "none"} type="number" min={0} max={999} step={1} inputMode="numeric" className="field !w-16" disabled={!me.isStaff} defaultValue={x.estimate_points ?? ""} placeholder="—" title={t("Points")} aria-label={t("Points for {title}", { title: x.title })}
        onBlur={(e) => { const v = e.target.value === "" ? null : Math.min(999, Math.max(0, Math.round(Number(e.target.value)))); if (v !== x.estimate_points) void edit([x], { estimate_points: v }, t("Points updated")); }} />
      {children}
    </li>
  );
}

/** Open tasks of the project in no sprint, ready to be added to one. */
function Backlog({ projectId, open }: { projectId: string; open: Sprint[] }) {
  const me = useMe();
  const id = useId();
  const edit = useTaskEdit(me.orgId);
  const add = useAddTask(me.orgId);
  const [target, setTarget] = useState("");
  const [limit, setLimit] = useState(30);
  const [title, setTitle] = useState("");
  const query = useTaskPage(me.orgId, { filters: { project: projectId, sprint: "none", open: "true" }, sort: "priority", limit });
  const tasks = query.data?.groups[0]?.tasks ?? [], left = (query.data?.total ?? 0) - tasks.length;
  const to = open.find((s) => s.id === target) ?? open.find((s) => s.state === "planned") ?? open[0]!;
  return (
    <section className="card p-4" aria-labelledby={id}>
      <header className="flex flex-wrap items-center gap-3"><h2 id={id} className="text-[15px] font-semibold">{t("Backlog")} <span className="font-normal tabular text-mute">{query.data?.total}</span></h2>
        {open.length > 1 && <label className="ml-auto flex items-center gap-2 text-body text-mute">{t("Add to")}<select className="field w-auto text-fg" value={to.id} onChange={(e) => setTarget(e.target.value)}>{open.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}</header>
      <ul className="mt-2">{tasks.map((x) => <TaskLine key={x.id} task={x}><button type="button" className="btn btn-ghost btn-sm" onClick={() => void edit([x], { sprint_id: to.id }, t("Added to {name}", { name: to.name }))}>{t("Add")}<span className="sr-only"> {x.title}</span></button></TaskLine>)}</ul>
      {query.isError ? <QueryError error={query.error} onRetry={() => query.refetch()} compact /> : query.data && !tasks.length && <p className="mt-2 text-body text-mute">{t("Every open task is in a sprint.")}</p>}
      {left > 0 && <button type="button" className="btn btn-quiet btn-sm mt-1" onClick={() => setLimit((n) => n + 50)}>{t("Show {n} more of {total}", { n: Math.min(50, left), total: left })}</button>}
      <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (title.trim()) add.mutate({ title: title.trim(), project_id: projectId }, { onSuccess: () => setTitle("") }); }}>
        <input className="field max-w-md" aria-label={t("New task title")} placeholder={t("Add a task, then Enter")} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></form>
    </section>
  );
}

function Burndown({ sprint: s }: { sprint: Sprint }) {
  const c = useChartTheme();
  const query = useQuery({
    queryKey: ["tasks", s.project_id, "burndown", s.id], // refreshed with the sprint below
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("sprint_events").select("at, tasks, points, done_tasks, done_points").eq("sprint_id", s.id).order("id").limit(1000);
      if (error) throw error;
      return data as SprintEvent[];
    },
  });
  if (!query.data) return query.isError ? <QueryError error={query.error} onRetry={() => query.refetch()} compact /> : <div className="skeleton mt-3 h-44" />;
  const { unit, days } = burndown(query.data, s, todayIso());
  const now = days.filter((d) => d.left !== null).at(-1)?.left ?? 0;
  return (
    <figure className="mt-3">
      <figcaption className="mb-1 text-small text-mute">{unit === "points" ? t("Points left, day by day. Dotted: a steady pace to zero. {n} left.", { n: now }) : t("Tasks left, day by day. Dotted: a steady pace to zero. {n} left.", { n: now })}</figcaption>
      <div className="h-44" aria-hidden>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={days} margin={{ top: 6, right: 8, bottom: 0, left: -20 }}>
            <CartesianGrid stroke={c.grid} vertical={false} />
            <XAxis dataKey="day" tickFormatter={(d: string) => shortDate(d)} tick={{ fill: c.tick, fontSize: 11 }} stroke={c.axis} minTickGap={24} />
            <YAxis allowDecimals={false} tick={{ fill: c.tick, fontSize: 11 }} stroke={c.axis} />
            <Tooltip labelFormatter={(d) => shortDate(String(d))} contentStyle={{ background: c.tipBg, border: `1px solid ${c.tipLine}`, borderRadius: 8, color: c.tipFg, fontSize: 12 }} />
            <Line dataKey="ideal" name={t("Steady pace")} stroke={c.tick} strokeDasharray="4 4" dot={false} isAnimationActive={false} />
            <Line dataKey="left" name={t("Left")} stroke={c.s1} strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

function Past({ closed }: { closed: Sprint[] }) {
  const id = useId();
  const recent = closed.slice(0, 5), points = recent.some((s) => s.done_points);
  const pace = Math.round((recent.reduce((n, s) => n + ((points ? s.done_points : s.done_tasks) ?? 0), 0) / recent.length) * 10) / 10;
  return (
    <section className="card overflow-x-auto p-4" aria-labelledby={id}>
      <h2 id={id} className="text-[15px] font-semibold">{t("Velocity")}</h2>
      <p className="mb-2 text-body text-mute">{points ? t("{n} points finished per sprint on average, over the last {k}.", { n: pace, k: recent.length }) : t("{n} tasks finished per sprint on average, over the last {k}.", { n: pace, k: recent.length })}</p>
      <table className="w-full text-body">
        <thead className="text-left text-small text-mute"><tr>{[t("Sprint"), t("Dates"), t("Committed"), t("Finished")].map((h) => <th key={h} scope="col" className="py-1 pr-4 font-medium">{h}</th>)}</tr></thead>
        <tbody>{closed.map((s) => <tr key={s.id} className="border-t border-line"><th scope="row" className="py-1.5 pr-4 text-left font-medium">{s.name}</th><td className="whitespace-nowrap py-1.5 pr-4 text-mute">{shortDate(s.starts_on)} → {shortDate(s.ends_on, true)}</td>
          <td className="py-1.5 pr-4 tabular">{t("{n} tasks", { n: s.committed_tasks ?? 0 })} · {t("{n} pts", { n: s.committed_points ?? 0 })}</td><td className="py-1.5 tabular">{t("{n} tasks", { n: s.done_tasks ?? 0 })} · {t("{n} pts", { n: s.done_points ?? 0 })}</td></tr>)}</tbody>
      </table>
    </section>
  );
}
