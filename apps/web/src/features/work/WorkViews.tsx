/** /app/work/:view — the List, Calendar and Timeline views over the same filtered tasks as the Board. */
import { useMemo } from "react";
import { Navigate, useParams } from "react-router-dom";
import { Empty, Page, PageHeader } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { CalendarView } from "./CalendarView";
import { useTasks } from "./data";
import { FilterBar, ViewSwitch, useFilters } from "./Filters";
import { applyFilters } from "./lib";
import { ListView } from "./ListView";
import { TaskDrawerHost } from "./TaskDrawer";
import { TimelineView } from "./TimelineView";

const VIEWS = ["list", "calendar", "timeline"] as const;

export default function WorkViews() {
  const { view = "list" } = useParams();
  const me = useMe();
  const [filters, , clear] = useFilters();
  const { data: tasks, isPending, error } = useTasks(me.orgId);
  const shown = useMemo(() => applyFilters(tasks ?? [], filters, me.id), [tasks, filters, me.id]);
  if (!(VIEWS as readonly string[]).includes(view)) return <Navigate to="/app/work/list" replace />;
  const heading = { list: [t("Every task,"), t("in order.")], calendar: [t("Work by"), t("due date.")], timeline: [t("Plans over"), t("time.")] }[view as (typeof VIEWS)[number]];

  return (
    <Page wide>
      <PageHeader eyebrow={t("Tasks")} title={heading[0]} accent={heading[1]} actions={<ViewSwitch />} />
      <FilterBar />
      {error ? <Empty title={t("We couldn't load the tasks")}>{t("Check your connection and reload the page.")}</Empty>
        : isPending ? <div className="space-y-2"><div className="skeleton h-10" /><div className="skeleton h-[420px]" /></div>
        : (tasks?.length ?? 0) > 0 && shown.length === 0 ? <Empty title={t("No task matches these filters")} action={<button className="btn btn-ghost" onClick={clear}>{t("Clear filters")}</button>}>{t("Try a wider due range or another assignee.")}</Empty>
        : view === "list" ? <ListView tasks={shown} />
        : view === "calendar" ? <CalendarView tasks={shown} />
        : <TimelineView tasks={shown} />}
      <TaskDrawerHost />
    </Page>
  );
}
