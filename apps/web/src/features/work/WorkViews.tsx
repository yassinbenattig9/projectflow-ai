/** /app/work/:view — the List, Calendar and Timeline views over the same filtered tasks as the Board. */
import { Navigate, useParams } from "react-router-dom";
import { Page, PageHeader } from "../../components/ui";
import { t } from "../../lib/prefs";
import { CalendarView } from "./CalendarView";
import { DisplayMenu, FilterBar, ViewSwitch } from "./Filters";
import { ListView } from "./ListView";
import { ViewsMenu, useDefaultView } from "./SavedViews";
import { TaskDrawerHost } from "./TaskDrawer";
import { TimelineView } from "./TimelineView";

const VIEWS = ["list", "calendar", "timeline"];

export default function WorkViews() {
  const { view = "list" } = useParams();
  useDefaultView();
  if (!VIEWS.includes(view)) return <Navigate to="/app/work/list" replace />;
  return (
    <Page wide>
      <PageHeader title={t("Tasks")} tabs={<ViewSwitch />} actions={<ViewsMenu />} />
      <FilterBar hide={view === "calendar" ? ["due"] : []}><DisplayMenu list={view === "list"} /></FilterBar>
      {view === "list" ? <ListView /> : view === "calendar" ? <CalendarView /> : <TimelineView />}
      <TaskDrawerHost />
    </Page>
  );
}
