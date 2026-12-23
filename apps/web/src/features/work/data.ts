/** Work data: types, queries (with realtime refresh) and the task mutations every view shares. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useId } from "react";
import { useSearchParams } from "react-router-dom";
import { useLive } from "../../lib/data";
import { mergeRow } from "../../lib/lists";
import { t } from "../../lib/prefs";
import { errorText, supabase } from "../../lib/supabase";
import type { Priority, ProjectStatus, Task, TaskStatus } from "../../lib/types";

export type WorkProjectStatus = ProjectStatus | "on_hold" | "cancelled";
export type Health = "on_track" | "at_risk" | "off_track";

export interface WorkTask extends Task {
  start_date: string | null;
  updated_at?: string;
  task_labels?: { label_id: string }[];
  task_checklist_items?: { done: boolean }[];
}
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
  on_track: { label: () => t("On track"), tone: "#1fa86b" },
  at_risk: { label: () => t("At risk"), tone: "#e0a13a" },
  off_track: { label: () => t("Off track"), tone: "#ff4f6d" },
};

export const TASK_SELECT = "*, task_assignees(user_id), task_labels(label_id), task_checklist_items(done)";
export const TASK_STATUSES: TaskStatus[] = ["todo", "in_progress", "blocked", "done"];
export const PRIORITIES: Priority[] = ["low", "normal", "high", "critical"];

/**
 * Keep the cached task list `key` current from realtime task rows. An update is merged into every cached list of the org
 * that holds the row (no refetch of the whole list); `refetchUnheld`: a row the list doesn't hold yet means a refetch.
 * Related tables (assignees, labels, checklist) still refetch, filtered by org.
 */
function useLiveTasks(orgId: string, key: unknown[], { refetchUnheld, assignees }: { refetchUnheld: boolean; assignees: string }) {
  const qc = useQueryClient();
  const id = useId();
  const keyStr = JSON.stringify(key);
  useEffect(() => {
    const own = JSON.parse(keyStr) as unknown[];
    const all = { queryKey: ["tasks", orgId] };
    const channel = supabase.channel(`live-task-rows-${id}-${orgId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "tasks", filter: `org_id=eq.${orgId}` }, (p) => {
        if (p.eventType === "DELETE") return void qc.setQueriesData<WorkTask[]>(all, (old) => old?.filter((x) => x.id !== (p.old as { id: string }).id));
        if (p.eventType === "UPDATE") {
          const row = p.new as WorkTask;
          qc.setQueriesData<WorkTask[]>(all, (old) => (old?.some((x) => x.id === row.id) ? mergeRow(old, row) : old));
          // shortcut: a requester losing sight of a task gets no event (RLS), so it stays until the next refetch.
          if (!refetchUnheld || qc.getQueryData<WorkTask[]>(own)?.some((x) => x.id === row.id)) return;
        }
        qc.invalidateQueries({ queryKey: own, exact: true });
      })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [orgId, keyStr, qc, id, refetchUnheld]);
  useLive("task_labels", [key], `org_id=eq.${orgId}`);
  useLive("task_checklist_items", [key], `org_id=eq.${orgId}`);
  useLive("task_assignees", [key], assignees);
}

/** Every task in the org, with assignees, labels and checklist counts. Shared by the board and every view. */
export function useTasks(orgId: string) {
  const key = ["tasks", orgId];
  useLiveTasks(orgId, key, { refetchUnheld: true, assignees: `org_id=eq.${orgId}` }); // an unheld row just became visible
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await supabase.from("tasks").select(TASK_SELECT).eq("org_id", orgId).order("rank");
      if (error) throw error;
      return data as WorkTask[];
    },
  });
}

/** Tasks assigned to `userId` only (My work), with every assignee still listed. Done ones stay so a reopen is a merge. */
export function useMyTasks(orgId: string, userId: string) {
  const key = ["tasks", orgId, "mine", userId];
  // a task joins this list only by being assigned to me: that arrives as a task_assignees event
  useLiveTasks(orgId, key, { refetchUnheld: false, assignees: `user_id=eq.${userId}` });
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      const { data, error } = await supabase.from("tasks").select(`${TASK_SELECT}, mine:task_assignees!inner(user_id)`)
        .eq("org_id", orgId).eq("mine.user_id", userId).order("rank");
      if (error) throw error;
      return data as WorkTask[];
    },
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
    queryFn: async () => {
      const { data, error } = await supabase.from("projects")
        .select("id, title, status, owner_id, start_date, target_date, domain, health_override, health_note, created_at")
        .eq("org_id", orgId).order("created_at", { ascending: false });
      if (error) throw error;
      return data as ProjectLite[];
    },
  });
}

export function useMilestones(orgId: string) {
  useLive("milestones", [["milestones", orgId]], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: ["milestones", orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from("milestones").select("*").eq("org_id", orgId).order("due_date");
      if (error) throw error;
      return data as Milestone[];
    },
  });
}

export function useDeps(orgId: string) {
  useLive("task_dependencies", [["deps", orgId]], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: ["deps", orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from("task_dependencies").select("task_id, blocked_by").eq("org_id", orgId);
      if (error) throw error;
      return data as Dep[];
    },
  });
}

export function useOverview(orgId: string) {
  useLive("milestones", [["overview", orgId]], `org_id=eq.${orgId}`);
  useLive("tasks", [["overview", orgId]], `org_id=eq.${orgId}`);
  useLive("projects", [["overview", orgId]], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: ["overview", orgId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("project_overview", { p_org: orgId });
      if (error) throw error;
      return new Map((data as Overview[]).map((o) => [o.project_id, o]));
    },
  });
}

export type TaskPatch = Partial<Pick<WorkTask, "title" | "description" | "status" | "priority" | "estimate_hours" | "due_date" | "start_date" | "rank">>;

/** Update one or many tasks, optimistically in the shared cache. RLS silently skips rows you can't edit, so count them. */
export function usePatchTasks(orgId: string) {
  const qc = useQueryClient();
  const key = ["tasks", orgId];
  return useMutation({
    mutationFn: async ({ ids, patch }: { ids: string[]; patch: TaskPatch }) => {
      const { data, error } = await supabase.from("tasks").update(patch).in("id", ids).select("id");
      if (error) throw new Error(errorText(error));
      if (data.length < ids.length) throw new Error(ids.length === 1 ? t("You can't edit this task") : t("{n} of the tasks couldn't be changed: you can't edit them", { n: ids.length - data.length }));
    },
    onMutate: async ({ ids, patch }) => {
      await qc.cancelQueries({ queryKey: key });
      qc.setQueriesData<WorkTask[]>({ queryKey: key }, (old) => old?.map((x) => (ids.includes(x.id) ? { ...x, ...patch } : x)));
    },
    onSettled: (_d, _e, { ids }) => {
      qc.invalidateQueries({ queryKey: key });
      qc.invalidateQueries({ queryKey: ["overview", orgId] });
      for (const id of ids) qc.invalidateQueries({ queryKey: ["task", id] });
    },
  });
}

/** Move tasks to another project (or none). Only through the RPC, which checks the same rights as adding a task. */
export function useMoveTasks(orgId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ ids, project }: { ids: string[]; project: string | null }) => {
      const { error } = await supabase.rpc("set_task_project", { p_tasks: ids, p_project: project });
      if (error) throw new Error(errorText(error));
    },
    onMutate: ({ ids, project }) => qc.setQueriesData<WorkTask[]>({ queryKey: ["tasks", orgId] }, (old) => old?.map((x) => (ids.includes(x.id) ? { ...x, project_id: project } : x))),
    onSettled: () => { qc.invalidateQueries({ queryKey: ["tasks", orgId] }); qc.invalidateQueries({ queryKey: ["overview", orgId] }); },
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
      const { data, error } = await supabase.rpc("project_logged_minutes", { p_org: orgId });
      if (error) return new Map<string, number>(); // the time feature may not be installed: show no actuals rather than fail
      return new Map((data as { project_id: string; minutes: number }[]).map((r) => [r.project_id, Number(r.minutes)]));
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
