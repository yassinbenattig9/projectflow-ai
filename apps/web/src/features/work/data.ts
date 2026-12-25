/** Work data: types, queries (with realtime refresh) and the task mutations every view shares. */
import { keepPreviousData, useMutation, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { allRows, useLive } from "../../lib/data";
import { t } from "../../lib/prefs";
import { errorText, supabase } from "../../lib/supabase";
import type { Priority, ProjectStatus, Task, TaskStatus } from "../../lib/types";
import { useToast } from "../../components/ui";
import { patchPage, priorValues, rankBetween, todayIso, withoutTasks, type Filters, type Group, type SortKey, type TaskPage } from "./lib";
import { hideTasks, offer, unhideTasks, useHiddenTasks } from "./undo";

export type WorkProjectStatus = ProjectStatus | "on_hold" | "cancelled";
export type Health = "on_track" | "at_risk" | "off_track";

export interface WorkTask extends Task {
  start_date: string | null; parent_id: string | null; sprint_id: string | null; estimate_points: number | null;
  task_labels?: { label_id: string }[];
  task_checklist_items?: { done: boolean }[];
}
/** A row of a list or a card: what task_page() sends, without the long texts. `checks` and `subs` are [done, total]. */
export type PageTask = Omit<WorkTask, "description" | "task_checklist_items"> & {
  parent: string | null; repeats: boolean; blocked: boolean; checks: [number, number]; subs: [number, number];
};
export interface Label { id: string; org_id: string; name: string; color: LabelColor }
export interface Milestone { id: string; org_id: string; project_id: string; name: string; due_date: string; done: boolean; done_at: string | null }
export interface Dep { task_id: string; blocked_by: string }
export interface ProjectLite {
  id: string; title: string; status: WorkProjectStatus; owner_id: string; start_date: string | null; target_date: string | null;
  domain: string | null; health_override: Health | null; health_note: string | null; created_at: string;
}
export interface Overview {
  project_id: string; total_tasks: number; done_tasks: number; overdue_tasks: number; planned_hours: number; estimate_hours: number;
  milestones: number; milestones_done: number; slipped_milestones: number; next_milestone: string | null; next_milestone_date: string | null;
  health_auto: Health | null; health: Health | null;
}

// A muted palette: a dot of colour next to the name, never colour alone.
export const LABEL_COLORS = {
  slate: "#8a94a6", blue: "#6f8fc9", teal: "#4fa3a5", green: "#5fa77d", amber: "#c99a3e", orange: "#cf7f4f", rose: "#cf6b80", violet: "#9480c4",
} as const;
export type LabelColor = keyof typeof LABEL_COLORS;
export const LABEL_COLOR_NAMES: Record<LabelColor, () => string> = {
  slate: () => t("Slate"), blue: () => t("Blue"), teal: () => t("Teal"), green: () => t("Green"),
  amber: () => t("Amber"), orange: () => t("Orange"), rose: () => t("Rose"), violet: () => t("Violet"),
};

export const HEALTH: Record<Health, { label: () => string; tone: string }> = {
  on_track: { label: () => t("On track"), tone: "var(--color-dot-done)" },
  at_risk: { label: () => t("At risk"), tone: "var(--color-dot-queued)" },
  off_track: { label: () => t("Off track"), tone: "var(--color-dot-blocked)" },
};

export const TASK_STATUSES: TaskStatus[] = ["todo", "in_progress", "blocked", "done"];
export const PRIORITIES: Priority[] = ["low", "normal", "high", "critical"];

const LIVE_TABLES = ["tasks", "task_assignees", "task_labels", "task_checklist_items", "task_dependencies"];
/** Refresh the task lists on screen when anybody changes a task: at most every 1.5 s, however busy the workspace. */
function useLiveTasks(orgId: string) {
  const qc = useQueryClient();
  const id = useId();
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const soon = () => { timer ??= setTimeout(() => { timer = undefined; void qc.invalidateQueries({ queryKey: ["tasks", orgId] }); }, 1500); };
    let channel = supabase.channel(`live-tasks-${id}-${orgId}`);
    for (const table of LIVE_TABLES) channel = channel.on("postgres_changes", { event: "*", schema: "public", table, filter: `org_id=eq.${orgId}` }, soon);
    channel.subscribe();
    return () => { clearTimeout(timer); void supabase.removeChannel(channel); };
  }, [orgId, qc, id]);
}

export interface PageQuery {
  /** `open`, `dated` ("true") and `subs` ("hide") on top of the page's own filters. */
  filters?: Filters & { open?: string; dated?: string; subs?: string; parent?: string };
  group?: Group; sort?: SortKey; desc?: boolean;
  /** Tasks per group; `more` raises it for groups opened further. */
  limit?: number; more?: Record<string, number>;
}
/** Tasks as a screen shows them: counts for every group, rows for the part on screen. The database filters, sorts and pages. */
export function useTaskPage(orgId: string, { filters = {}, group, sort = "rank", desc = false, limit = 50, more = {} }: PageQuery, enabled = true) {
  useLiveTasks(orgId);
  const hidden = useHiddenTasks();
  const args = { filters: { ...filters, today: todayIso() }, group, sort, desc, limit, more };
  const q = useQuery({
    queryKey: ["tasks", orgId, "page", args], enabled, placeholderData: keepPreviousData,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("task_page", { p_org: orgId, p_filters: args.filters, p_group: group ?? null, p_sort: sort, p_desc: desc, p_limit: limit, p_more: more });
      if (error) throw error;
      return data as TaskPage<PageTask>;
    },
  });
  const data = useMemo(() => q.data && withoutTasks(q.data, hidden), [q.data, hidden]);
  return { ...q, data };
}

export const TASK_SELECT = "*, task_assignees(user_id), task_labels(label_id), task_checklist_items(done)";

/** One task in full; null when it is gone or not mine to see. */
export function useTask(orgId: string, id: string) {
  useLiveTasks(orgId);
  return useQuery({
    queryKey: ["tasks", orgId, "one", id],
    queryFn: async () => {
      const { data, error } = await supabase.from("tasks").select(TASK_SELECT).eq("org_id", orgId).eq("id", id).maybeSingle();
      if (error) throw error;
      return data as WorkTask | null;
    },
  });
}

/** Tasks assigned to `userId` only, with every assignee still listed. */
export function useMyTasks(orgId: string, userId: string) {
  useLiveTasks(orgId);
  return useQuery({
    queryKey: ["tasks", orgId, "mine", userId],
    queryFn: () => allRows<WorkTask>((a, b) => supabase.from("tasks").select(`${TASK_SELECT}, mine:task_assignees!inner(user_id)`)
      .eq("org_id", orgId).eq("mine.user_id", userId).order("rank").order("id").range(a, b)),
  });
}

export function useLabels(orgId: string) {
  useLive("labels", [["labels", orgId]], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: ["labels", orgId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("labels").select("*").eq("org_id", orgId).order("name");
      if (error) throw error;
      return data as Label[];
    },
  });
}

export function useProjectsLite(orgId: string) {
  useLive("projects", [["projects-lite", orgId]], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: ["projects-lite", orgId],
    queryFn: () => allRows<ProjectLite>((a, b) => supabase.from("projects")
      .select("id, title, status, owner_id, start_date, target_date, domain, health_override, health_note, created_at")
      .eq("org_id", orgId).order("created_at", { ascending: false }).order("id").range(a, b)),
  });
}

export function useMilestones(orgId: string) {
  useLive("milestones", [["milestones", orgId]], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: ["milestones", orgId],
    queryFn: () => allRows<Milestone>((a, b) => supabase.from("milestones").select("*").eq("org_id", orgId).order("due_date").order("id").range(a, b)),
  });
}

export interface Sprint {
  id: string; project_id: string; name: string; goal: string; starts_on: string; ends_on: string; state: "planned" | "active" | "closed"; started_at: string | null; closed_at: string | null;
  committed_points: number | null; committed_tasks: number | null; done_points: number | null; done_tasks: number | null;
}
export function useSprints(orgId: string, enabled = true) {
  useLive("sprints", [["sprints", orgId]], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: ["sprints", orgId], enabled, staleTime: 30_000,
    queryFn: () => allRows<Sprint>((a, b) => supabase.from("sprints").select("*").eq("org_id", orgId).order("starts_on").order("id").range(a, b)),
  });
}

/** Who waits on whom. Only the timeline asks for all of it: lists get a `blocked` mark with each task. */
export function useDeps(orgId: string) {
  useLive("task_dependencies", [["deps", orgId]], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: ["deps", orgId],
    queryFn: () => allRows<Dep>((a, b) => supabase.from("task_dependencies").select("task_id, blocked_by").eq("org_id", orgId)
      .order("task_id").order("blocked_by").range(a, b)),
  });
}

export function useOverview(orgId: string) {
  useLive("milestones", [["overview", orgId]], `org_id=eq.${orgId}`);
  useLive("tasks", [["overview", orgId]], `org_id=eq.${orgId}`);
  useLive("projects", [["overview", orgId]], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: ["overview", orgId],
    queryFn: async () => new Map((await allRows<Overview>((a, b) => supabase.rpc("project_overview", { p_org: orgId }).order("project_id").range(a, b)))
      .map((o) => [o.project_id, o])),
  });
}

export type TaskPatch = Partial<Pick<WorkTask, "title" | "description" | "status" | "priority" | "estimate_hours" | "estimate_points" | "due_date" | "start_date" | "rank" | "sprint_id">>;

/** Show a change at once in every cached list, before the database answers. */
function patchCaches(qc: QueryClient, orgId: string, ids: string[], patch: Partial<WorkTask>) {
  for (const [key, data] of qc.getQueriesData<unknown>({ queryKey: ["tasks", orgId] })) {
    if (!data) continue;
    const kind = key[2], args = key[3] as { group?: Group; sort?: string };
    if (kind === "page") qc.setQueryData(key, patchPage(data as TaskPage<PageTask>, ids, patch as Partial<PageTask>, args.group, args.sort === "rank"));
    else if (kind === "mine") qc.setQueryData(key, (data as WorkTask[]).map((x) => (ids.includes(x.id) ? { ...x, ...patch } : x)));
    else if (kind === "one" && ids.includes(key[3] as string)) qc.setQueryData(key, { ...(data as WorkTask), ...patch });
  }
}
const refreshTasks = (qc: QueryClient, orgId: string) => Promise.all([qc.invalidateQueries({ queryKey: ["tasks", orgId] }), qc.invalidateQueries({ queryKey: ["overview", orgId] })]);
export function useRefreshTasks(orgId: string) {
  const qc = useQueryClient();
  return useCallback(() => refreshTasks(qc, orgId), [qc, orgId]);
}

/** Update one or many tasks, optimistically in the shared cache. RLS silently skips rows you can't edit, so count them. */
export function usePatchTasks(orgId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ ids, patch }: { ids: string[]; patch: TaskPatch }) => {
      let changed = 0;
      for (let i = 0; i < ids.length; i += 100) { // the ids travel in the URL: 100 at a time keeps it under the server's length limit
        const { data, error } = await supabase.from("tasks").update(patch).in("id", ids.slice(i, i + 100)).select("id");
        if (error) throw new Error(errorText(error));
        changed += data.length;
      }
      if (changed < ids.length) throw new Error(ids.length === 1 ? t("You can't edit this task") : t("{n} of the tasks couldn't be changed: you can't edit them", { n: ids.length - changed }));
    },
    onMutate: async ({ ids, patch }) => {
      await qc.cancelQueries({ queryKey: ["tasks", orgId] });
      patchCaches(qc, orgId, ids, patch);
    },
    onSettled: () => { void refreshTasks(qc, orgId); },
  });
}

/** Change tasks and offer to undo it. `rows` are the tasks as they are now: they hold what an undo puts back. */
export function useTaskEdit(orgId: string) {
  const { mutateAsync } = usePatchTasks(orgId);
  const toast = useToast();
  return useCallback(<R extends { id: string }>(rows: R[], patch: TaskPatch, text: string) =>
    mutateAsync({ ids: rows.map((r) => r.id), patch }).then(
      () => offer({ text, run: async () => { for (const p of priorValues(rows as (R & WorkTask)[], Object.keys(patch) as (keyof TaskPatch)[])) await mutateAsync(p as { ids: string[]; patch: TaskPatch }); } }),
      (e: Error) => toast(e.message, "bad")), [mutateAsync, toast]);
}

const rpc = async <T = void>(name: string, args: object) => {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw new Error(errorText(error));
  return data as T;
};

/** The other changes that can be undone: project, people, parent, deletion. Each says what happened and offers the way back. */
export function useTaskActions(orgId: string) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMemo(() => {
    const refresh = () => refreshTasks(qc, orgId);
    const act = async (go: () => Promise<unknown>, text: string, back: () => Promise<unknown>) => {
      try { await go(); offer({ text, run: async () => { await back(); await refresh(); } }); }
      catch (e) { toast((e as Error).message, "bad"); }
      await refresh();
    };
    type Row = Pick<WorkTask, "id" | "project_id" | "parent_id">;
    return {
      /** To another project, or none. The database checks the same rights as adding a task there. */
      move: (rows: Row[], project: string | null, text: string) => {
        patchCaches(qc, orgId, rows.map((r) => r.id), { project_id: project });
        return act(() => rpc("set_task_project", { p_tasks: rows.map((r) => r.id), p_project: project }), text, async () => {
          for (const p of priorValues(rows, ["project_id"])) await rpc("set_task_project", { p_tasks: p.ids, p_project: p.patch.project_id });
          for (const r of rows) if (r.parent_id) await rpc("set_task_parent", { p_task: r.id, p_parent: r.parent_id }); // a sub-task moved alone had left its parent
        });
      },
      setParent: (row: Row, parent: string | null, text: string) =>
        act(() => rpc("set_task_parent", { p_task: row.id, p_parent: parent }), text, async () => {
          await rpc("set_task_parent", { p_task: row.id, p_parent: row.parent_id });
          if (!row.parent_id) await rpc("set_task_project", { p_tasks: [row.id], p_project: row.project_id }); // it had followed the parent's project
        }),
      /** Add somebody to tasks, or take them off. */
      assign: (rows: { id: string; task_assignees?: { user_id: string }[] }[], user: string, on: boolean, text: string) => {
        const ids = rows.filter((r) => !!r.task_assignees?.some((a) => a.user_id === user) !== on).map((r) => r.id);
        if (!ids.length) return Promise.resolve();
        return act(() => rpc("assign_tasks", { p_tasks: ids, p_user: user, p_on: on }), text, () => rpc("assign_tasks", { p_tasks: ids, p_user: user, p_on: !on }));
      },
      /** From one person (or nobody) to another. */
      reassign: (row: { id: string; task_assignees: { user_id: string }[] }, from: string | null, to: string, text: string) => {
        const added = row.task_assignees.some((a) => a.user_id === to) ? null : to; // undo must not take off somebody who was already there
        const swap = async (off: string | null, on: string | null) => {
          if (on) await rpc("assign_tasks", { p_tasks: [row.id], p_user: on });
          if (off) await rpc("assign_tasks", { p_tasks: [row.id], p_user: off, p_on: false });
        };
        return act(() => swap(from, added), text, () => swap(added, from));
      },
      /** Gone from the screen now, from the database when the undo offer ends: nothing has to be rebuilt to bring it back. */
      remove: (row: { id: string }, text: string) => {
        hideTasks([row.id]);
        offer({
          text, run: () => unhideTasks([row.id]),
          commit: async () => {
            const { data, error } = await supabase.from("tasks").delete().eq("id", row.id).select("id");
            if (error || !data.length) toast(error ? errorText(error) : t("You can't delete this task"), "bad");
            await refresh();
            unhideTasks([row.id]);
          },
        });
      },
    };
  }, [qc, orgId, toast]);
}

export interface NewTask { title: string; project_id?: string | null; parent_id?: string | null; sprint_id?: string | null; status?: TaskStatus; rank?: number; assignee?: string }
/** Add a task, at the end of its column unless `rank` says where. Answers its id. */
export function useAddTask(orgId: string) {
  const refresh = useRefreshTasks(orgId);
  const toast = useToast();
  return useMutation({
    mutationFn: async ({ assignee, rank, status = "todo", ...row }: NewTask) => {
      const { data: { session } } = await supabase.auth.getSession();
      if (rank === undefined) {
        const { data } = await supabase.from("tasks").select("rank").eq("org_id", orgId).eq("status", status).order("rank", { ascending: false }).limit(1);
        rank = rankBetween((data as { rank: number }[] | null)?.[0]?.rank);
      }
      const { data, error } = await supabase.from("tasks").insert({ org_id: orgId, created_by: session?.user.id, status, rank, ...row }).select("id").single();
      if (error) throw new Error(errorText(error));
      if (assignee) await rpc("assign_tasks", { p_tasks: [data.id], p_user: assignee });
      return data.id as string;
    },
    onError: (e) => toast(e.message, "bad"),
    onSettled: () => { void refresh(); },
  });
}

/** Projects you may add tasks to, as the database decides it (managers of the project, or staff and members once it runs). */
export const canAddTo = (p: ProjectLite, me: { id: string; isStaff: boolean; isLead: boolean }) =>
  p.owner_id === me.id || me.isLead || (me.isStaff && (p.status === "approved" || p.status === "in_progress" || p.status === "on_hold"));

/** Minutes logged per project (totals only: entries stay private to their author and leads). */
export function useLoggedMinutes(orgId: string) {
  return useQuery({
    queryKey: ["logged-minutes", orgId],
    staleTime: 30_000,
    queryFn: async () => {
      const rows = await allRows<{ project_id: string; minutes: number }>((a, b) => supabase.rpc("project_logged_minutes", { p_org: orgId }).order("project_id").range(a, b))
        .catch(() => []); // the time feature may not be installed: show no actuals rather than fail
      return new Map(rows.map((r) => [r.project_id, Number(r.minutes)]));
    },
  });
}

/** Open a task in the drawer: `?task=<id>` on the current page, so the link can be shared. */
export function useOpenTask() {
  const [, setSp] = useSearchParams();
  return useCallback((id: string) => setSp((p) => { const n = new URLSearchParams(p); n.set("task", id); return n; }), [setSp]);
}

/** Today's date compared to a due date, as the views show it. */
export const isOverdue = (x: { due_date: string | null; status: TaskStatus }, today: string) => !!x.due_date && x.due_date < today && x.status !== "done";
