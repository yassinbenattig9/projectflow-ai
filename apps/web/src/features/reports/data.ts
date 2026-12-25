import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import type { Priority } from "../../lib/types";
import { rangeOf, type Filters, type ReportKind } from "./lib";

// ─── shapes returned by the report_* functions (numbers may arrive as numeric strings: wrap in Number())
export interface DeskKpis {
  created: number; resolved: number; backlog: number;
  frt_median: number | null; frt_p90: number | null; frt_sla_pct: number | null;
  res_median: number | null; res_p90: number | null; sla_pct: number | null; sla_total: number;
  reopened: number; reopen_rate: number | null; csat_avg: number | null; csat_n: number; breaches: number; deflections: number;
}
export interface DeskReport {
  timezone: string; unit: "day" | "week";
  current: DeskKpis; previous: DeskKpis;
  series: { d: string; created: number; resolved: number; backlog: number; csat: number | null; csat_n: number; deflections: number }[];
  breakdown: { dim: "application" | "type" | "priority" | "team"; key: string | null; name: string | null; created: number; resolved: number;
    frt_median: number | null; res_median: number | null; res_p90: number | null; sla_pct: number | null }[];
  targets: { priority: Priority; frt: number; res: number }[];
  csat_dist: { rating: number; n: number }[];
  breaches: { id: string; number: number; title: string; priority: Priority; status: string; assignee_id: string | null;
    resolution_due: string; resolved_at: string | null; overdue_min: number }[];
}
export interface AgentRow { user_id: string; resolved: number; res_median: number | null; sla_pct: number | null; csat: number | null; csat_n: number }
export interface HeatReport { timezone: string; total: number; work_start: number | null; work_end: number | null; cells: { dow: number; hour: number; n: number }[] }
export interface ProjKpis { created: number; done: number; cycle_median: number | null; cycle_p90: number | null; cycle_n: number }
export interface ProjectsReport {
  timezone: string; current: ProjKpis; previous: ProjKpis;
  status: { status: string; n: number }[];
  health: { health: "on_track" | "at_risk" | "off_track"; n: number }[];
  projects: { id: string; title: string; status: string; health: string | null; planned_hours: number; logged_hours: number; total_tasks: number; done_tasks: number }[];
  milestones: { id: string; project_id: string; project: string; name: string; due_date: string; done: boolean; done_on: string | null; slip_days: number | null }[];
  throughput: { d: string; created: number; done: number; cycle_median: number | null }[];
  slowest: { task_id: string; title: string; project_id: string | null; project: string | null; days: number; done_at: string }[];
}
export interface TimeReport {
  current: { minutes: number; billable: number }; previous: { minutes: number; billable: number };
  by_project: { key: string; name: string; minutes: number; billable: number }[];
  by_kind: { kind: "ticket" | "category" | "project" | "task"; key: string | null; name: string | null; minutes: number; billable: number }[];
  by_person: { key: string; minutes: number; billable: number }[];
  weekly: { d: string; minutes: number; billable: number }[];
}
type ReportData = { desk: DeskReport; agents: AgentRow[]; heatmap: HeatReport; projects: ProjectsReport; time: TimeReport };

const nul = (v: string | undefined) => v || null;

/** Call the report function for `kind` with the filters it understands. Previous data stays on screen while refetching. */
export function useReport<K extends ReportKind>(kind: K, orgId: string, f: Filters, enabled = true) {
  const { from, to } = rangeOf(f);
  const ticketArgs = { p_application: nul(f.application), p_type: nul(f.type), p_priority: nul(f.priority), p_team: nul(f.team) };
  const args: Record<string, unknown> = { p_org: orgId, p_from: from, p_to: to,
    ...(kind === "projects" ? { p_project: nul(f.project) } : kind === "time" ? { p_project: nul(f.project), p_user: nul(f.user) } : ticketArgs) };
  return useQuery({
    queryKey: ["report", kind, args],
    enabled,
    staleTime: 60_000,
    // only of the same report: each one has its own shape, and drawing Projects from the Agents answer crashed the screen
    placeholderData: (previous, query) => (query?.queryKey[1] === kind ? previous : undefined),
    queryFn: async () => {
      const { data, error } = await supabase.rpc(`report_${kind}`, args);
      if (error) throw error;
      return data as ReportData[K] | null;
    },
  });
}

/** Names for the filter menus. */
export function useFilterOptions(orgId: string) {
  return useQuery({
    queryKey: ["report-options", orgId],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const [apps, types, teams, projects] = await Promise.all([
        supabase.from("applications").select("id, name").eq("org_id", orgId).order("name"),
        supabase.from("intervention_types").select("id, name").eq("org_id", orgId).order("name"),
        supabase.from("teams").select("id, name").eq("org_id", orgId).order("name"),
        supabase.from("projects").select("id, title").eq("org_id", orgId).order("title"),
      ]);
      for (const r of [apps, types, teams, projects]) if (r.error) throw r.error;
      return { apps: apps.data!, types: types.data!, teams: teams.data!, projects: projects.data! };
    },
  });
}

// ─── saved views and pins
export interface SavedView { id: string; org_id: string; owner_id: string; name: string; report: ReportKind; filters: Filters; shared: boolean; updated_at: string }

export function useViews(orgId: string, userId: string) {
  return useQuery({
    queryKey: ["report-views", orgId, userId],
    queryFn: async () => {
      const [views, pins] = await Promise.all([
        supabase.from("report_views").select("id, org_id, owner_id, name, report, filters, shared, updated_at").eq("org_id", orgId).order("name"),
        supabase.from("report_pins").select("view_id, created_at").eq("org_id", orgId).order("created_at"),
      ]);
      if (views.error) throw views.error;
      if (pins.error) throw pins.error;
      const list = views.data as SavedView[];
      const byId = new Map(list.map((v) => [v.id, v]));
      return { views: list, pinned: pins.data.map((p) => byId.get(p.view_id)).filter((v): v is SavedView => !!v) };
    },
  });
}

export function useViewActions(orgId: string, userId: string) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ["report-views", orgId, userId] });
  const run = async (p: PromiseLike<{ error: unknown }>) => { const { error } = await p; if (error) throw error; };
  return {
    save: useMutation({
      mutationFn: async (v: { id?: string; name: string; report: ReportKind; filters: Filters; shared: boolean }) => {
        if (v.id) return run(supabase.from("report_views").update({ name: v.name, filters: v.filters, shared: v.shared }).eq("id", v.id));
        return run(supabase.from("report_views").insert({ org_id: orgId, name: v.name, report: v.report, filters: v.filters, shared: v.shared }));
      },
      onSuccess: done,
    }),
    remove: useMutation({ mutationFn: (id: string) => run(supabase.from("report_views").delete().eq("id", id)), onSuccess: done }),
    pin: useMutation({
      mutationFn: ({ id, on }: { id: string; on: boolean }) =>
        run(on ? supabase.from("report_pins").insert({ org_id: orgId, view_id: id }) : supabase.from("report_pins").delete().eq("view_id", id).eq("user_id", userId)),
      onSuccess: done,
    }),
  };
}
