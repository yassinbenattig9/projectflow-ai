/** Sortable task table; staff get multi-select bulk edit (status, priority, assignee, due date, project). */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { Plus } from "../../components/icons";
import { PriorityTag, useToast } from "../../components/ui";
import { COLUMNS, PRIORITY, usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import type { Priority, TaskStatus } from "../../lib/types";
import { PRIORITIES, TASK_STATUSES, canAddTo, isOverdue, useDeps, useLabels, useMoveTasks, useOpenTask, usePatchTasks, useProjectsLite, useTasks, type Label, type WorkTask } from "./data";
import { ChevronDown, ChevronUp, Warning } from "./icons";
import { blockedIds, progress, rankBetween, sortTasks, todayIso, type SortKey } from "./lib";
import { Assignees, DueTag, LabelChip, TaskStatusTag } from "./ui";

export function ListView({ tasks, projectId, showProject = true }: { tasks: WorkTask[]; projectId?: string; showProject?: boolean }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const openTask = useOpenTask();
  const { data: people } = usePeople(me.orgId);
  const { data: labelList = [] } = useLabels(me.orgId);
  const { data: projects = [] } = useProjectsLite(me.orgId);
  const labels = useMemo(() => new Map(labelList.map((l) => [l.id, l])), [labelList]);
  const projectName = (id: string | null) => projects.find((p) => p.id === id)?.title ?? "";
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "due", dir: 1 });
  const rows = useMemo(() => sortTasks(tasks, sort.key, sort.dir, projectName), [tasks, sort, projects]); // eslint-disable-line react-hooks/exhaustive-deps
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const patch = usePatchTasks(me.orgId);
  const move = useMoveTasks(me.orgId);
  const { data: deps = [] } = useDeps(me.orgId);
  const { data: everyTask } = useTasks(me.orgId); // blockers may sit outside the filtered rows
  const blocked = useMemo(() => blockedIds(deps, everyTask ?? tasks), [deps, everyTask, tasks]);
  const bulkEdit = me.isStaff; // requesters edit their own tasks one at a time, in the drawer
  const today = todayIso();
  const id = useId();
  const all = useRef<HTMLInputElement>(null);

  // drop selections that left the view (filters changed, task deleted)
  useEffect(() => setSelected((s) => { const ids = new Set(tasks.map((x) => x.id)); const n = new Set([...s].filter((x) => ids.has(x))); return n.size === s.size ? s : n; }), [tasks]);
  const allOn = rows.length > 0 && selected.size === rows.length;
  useEffect(() => { if (all.current) all.current.indeterminate = selected.size > 0 && !allOn; }, [selected, allOn]);
  const toggle = (tid: string, on: boolean) => setSelected((s) => { const n = new Set(s); if (on) n.add(tid); else n.delete(tid); return n; });
  const ids = [...selected];

  const bulk = (p: Parameters<typeof patch.mutate>[0]["patch"], msg: string) =>
    patch.mutate({ ids, patch: p }, { onSuccess: () => toast(msg), onError: (e) => toast(e.message, "bad") });
  const assignAll = useMutation({
    mutationFn: async (user: string) => {
      const { error } = await supabase.from("task_assignees").upsert(ids.map((task_id) => ({ task_id, user_id: user })), { onConflict: "task_id,user_id", ignoreDuplicates: true });
      if (error) throw new Error(errorText(error));
    },
    onSuccess: () => toast(t("Assigned {n} tasks", { n: ids.length })),
    onError: (e) => toast(e.message, "bad"),
    onSettled: () => qc.invalidateQueries({ queryKey: ["tasks", me.orgId] }),
  });

  const [title, setTitle] = useState("");
  const add = useMutation({
    mutationFn: async (v: string) => {
      const { error } = await supabase.from("tasks").insert({ org_id: me.orgId, project_id: projectId ?? null, title: v, created_by: me.id, rank: rankBetween(tasks.filter((x) => x.status === "todo").at(-1)?.rank) });
      if (error) throw new Error(errorText(error));
    },
    onSuccess: () => { setTitle(""); qc.invalidateQueries({ queryKey: ["tasks", me.orgId] }); toast(t("Task added")); },
    onError: (e) => toast(e.message, "bad"),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (title.trim()) add.mutate(title.trim()); };

  const head = (key: SortKey, label: string, className?: string) => {
    const on = sort.key === key;
    return (
      <th scope="col" className={clsx("px-3 py-2.5 text-left font-medium", className)} aria-sort={on ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
        <button type="button" className={clsx("inline-flex items-center gap-1 hover:text-fg", on && "text-fg")} onClick={() => setSort((s) => ({ key, dir: s.key === key ? (-s.dir as 1 | -1) : 1 }))}>
          {label}{on ? (sort.dir === 1 ? <ChevronUp size={12} /> : <ChevronDown size={12} />) : <span className="w-3" />}
        </button>
      </th>
    );
  };
  const bulkSel = "h-8 rounded-full border border-line bg-surface px-3 text-[13px]";

  return (
    <div>
      {/* requesters ask for work through tickets, not quick tasks */}
      {me.isStaff && <form onSubmit={submit} className="mb-3 flex gap-2">
        <label htmlFor={`${id}-new`} className="sr-only">{t("New task title")}</label>
        <input id={`${id}-new`} className="field max-w-md !py-2 text-[13.5px]" placeholder={t("Add a task, then Enter")} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        <button className="btn btn-ghost btn-sm h-auto" disabled={!title.trim() || add.isPending}><Plus size={14} /> {t("Add")}</button>
      </form>}

      {/* the bar keeps its height so selecting rows never shifts the table */}
      {bulkEdit && <div className={clsx("mb-2 flex min-h-10 flex-wrap items-center gap-2 rounded-xl px-3 py-1.5 transition-colors", selected.size ? "navy" : "")} aria-live="polite">
        {selected.size > 0 ? (
          <>
            <span className="mr-1 text-[13px] font-medium">{selected.size === 1 ? t("1 selected") : t("{n} selected", { n: selected.size })}</span>
            <label className="sr-only" htmlFor={`${id}-bs`}>{t("Set status")}</label>
            <select id={`${id}-bs`} className={bulkSel} value="" onChange={(e) => e.target.value && bulk({ status: e.target.value as TaskStatus }, t("Status updated"))}>
              <option value="">{t("Status…")}</option>
              {TASK_STATUSES.map((s) => <option key={s} value={s}>{COLUMNS.find((c) => c.id === s)!.label}</option>)}
            </select>
            <label className="sr-only" htmlFor={`${id}-bp`}>{t("Set priority")}</label>
            <select id={`${id}-bp`} className={bulkSel} value="" onChange={(e) => e.target.value && bulk({ priority: e.target.value as Priority }, t("Priority updated"))}>
              <option value="">{t("Priority…")}</option>
              {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}
            </select>
            <label className="sr-only" htmlFor={`${id}-ba`}>{t("Add assignee")}</label>
            <select id={`${id}-ba`} className={bulkSel} value="" onChange={(e) => e.target.value && assignAll.mutate(e.target.value)}>
              <option value="">{t("Assign…")}</option>
              {[...(people?.values() ?? [])].sort((a, b) => a.full_name.localeCompare(b.full_name)).map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
            </select>
            <label className="sr-only" htmlFor={`${id}-bj`}>{t("Move to project")}</label>
            <select id={`${id}-bj`} className={clsx(bulkSel, "max-w-48")} value="" onChange={(e) => e.target.value && move.mutate(
              { ids, project: e.target.value === "none" ? null : e.target.value },
              { onSuccess: () => toast(t("Moved {n} tasks", { n: ids.length })), onError: (err) => toast(err.message, "bad") })}>
              <option value="">{t("Project…")}</option>
              <option value="none">{t("No project")}</option>
              {projects.filter((p) => canAddTo(p, me)).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
            <label className="flex items-center gap-1.5 text-[13px]">
              <span className="text-mute">{t("Due")}</span>
              <input type="date" className={bulkSel} onChange={(e) => bulk({ due_date: e.target.value || null }, e.target.value ? t("Due date updated") : t("Due date cleared"))} />
            </label>
            <button className="btn btn-quiet btn-sm ml-auto" onClick={() => setSelected(new Set())}>{t("Clear selection")}</button>
          </>
        ) : <span className="text-[12.5px] text-dim">{t("Select tasks to change several at once.")}</span>}
      </div>}

      <div className="card relative overflow-x-auto">
        <table className="w-full min-w-[760px] text-[13.5px]">
          <thead className="border-b border-line text-[12.5px] text-mute">
            <tr>
              {bulkEdit && <th scope="col" className="w-10 px-3 py-2.5"><input ref={all} type="checkbox" className="accent-[var(--color-ink)]" aria-label={t("Select all tasks")} checked={allOn} onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())} /></th>}
              {head("title", t("Task"))}
              {head("status", t("Status"), "w-32")}
              {head("priority", t("Priority"), "w-28")}
              <th scope="col" className="w-28 px-3 py-2.5 text-left font-medium">{t("Assignees")}</th>
              {head("due", t("Due"), "w-28")}
              {showProject && head("project", t("Project"), "w-48")}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const check = progress(r.task_checklist_items);
              const tags = (r.task_labels ?? []).map((l) => labels.get(l.label_id)).filter((l): l is Label => !!l);
              return (
                <tr key={r.id} className={clsx("border-b border-line last:border-0 hover:bg-fg/[.02]", selected.has(r.id) && "bg-fg/[.04]")}>
                  {bulkEdit && <td className="px-3 py-2"><input type="checkbox" className="accent-[var(--color-ink)]" checked={selected.has(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} aria-label={t("Select {title}", { title: r.title })} /></td>}
                  <td className="px-3 py-2">
                    <button className={clsx("text-left hover:underline", r.status === "done" && "text-mute line-through")} onClick={() => openTask(r.id)}>{r.title}</button>
                    {(tags.length > 0 || check.total > 0 || blocked.has(r.id)) && (
                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {blocked.has(r.id) && <BlockedTag />}
                        {tags.map((l) => <LabelChip key={l.id} label={l} />)}
                        {check.total > 0 && <span className="text-[11.5px] tabular text-mute">{check.total === 1 ? t("{done}/1 item", { done: check.done }) : t("{done}/{n} items", { done: check.done, n: check.total })}</span>}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2"><TaskStatusTag status={r.status} /></td>
                  <td className="px-3 py-2"><PriorityTag priority={r.priority} /></td>
                  <td className="px-3 py-2"><Assignees ids={r.task_assignees?.map((a) => a.user_id) ?? []} people={people} /></td>
                  <td className="px-3 py-2">{r.due_date ? <DueTag due={r.due_date} overdue={isOverdue(r, today)} /> : <span className="text-dim">—</span>}</td>
                  {showProject && <td className="max-w-48 truncate px-3 py-2 text-mute">{projectName(r.project_id) || "—"}</td>}
                </tr>
              );
            })}
            {rows.length === 0 && <tr><td colSpan={8} className="px-3 py-12 text-center text-mute">{t("No tasks here yet.")}</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function BlockedTag() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-warn/10 px-1.5 py-0.5 text-[11px] font-medium text-warn" title={t("Waiting on a task that isn't done")}>
      <Warning size={11} aria-hidden /> {t("Blocked")}
    </span>
  );
}
