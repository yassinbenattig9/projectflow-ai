import { t } from "../../lib/prefs";
import { supabase } from "../../lib/supabase";
import type { Feature } from "../registry";
import { lazyPage } from "../../lib/lazyPage";
import { ListIcon } from "./icons";

const MyWork = lazyPage(() => import("./MyWork"));
const WorkViews = lazyPage(() => import("./WorkViews"));
const Portfolio = lazyPage(() => import("./Portfolio"));
const Workload = lazyPage(() => import("./Workload"));

export const feature: Feature = {
  routes: [
    { path: "my-work", element: <MyWork /> },
    { path: "work/:view", element: <WorkViews /> },
    { path: "portfolio", element: <Portfolio /> },
    { path: "workload", element: <Workload /> },
  ],
  nav: [
    { to: "/app/work/list", label: () => t("Tasks"), icon: <ListIcon size={16} />, order: 35 },
  ],
  // Row-level security already limits requesters to the tasks that concern them.
  search: async (orgId, q) => {
    const like = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
    const [tasks, projects] = await Promise.all([
      supabase.from("tasks").select("id, title, status").eq("org_id", orgId).ilike("title", like).order("updated_at", { ascending: false }).limit(5),
      supabase.from("projects").select("id, title").eq("org_id", orgId).ilike("title", like).order("updated_at", { ascending: false }).limit(3),
    ]);
    const p = (projects.data ?? []).map((x) => ({ label: x.title as string, hint: t("Project"), to: `/app/projects/${x.id}` }));
    const k = (tasks.data ?? []).map((x) => ({ label: x.title as string, hint: t("Task"), to: `/app/work/list?task=${x.id}` }));
    return [...p.slice(0, 2), ...k, ...p.slice(2)].slice(0, 5);
  },
  commands: [
    { label: () => t("Task list"), to: "/app/work/list" },
    { label: () => t("Calendar"), to: "/app/work/calendar" },
    { label: () => t("Timeline"), to: "/app/work/timeline" },
    { label: () => t("My overdue tasks"), to: "/app/work/list?assignee=me&due=overdue" },
    { label: () => t("New project"), to: "/app/projects/new" },
    { label: () => t("Portfolio"), to: "/app/portfolio", show: (me) => me.isStaff },
    { label: () => t("Workload"), to: "/app/workload", show: (me) => me.isStaff },
  ],
};
