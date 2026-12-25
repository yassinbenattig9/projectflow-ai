/** Filters shared by every task view, stored in the URL so a filtered view can be bookmarked or sent. */
import clsx from "clsx";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { NavLink, useSearchParams } from "react-router-dom";
import { Columns, Search } from "../../components/icons";
import { FilterMenu } from "../../components/ui";
import { COLUMNS, PRIORITY, usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { PRIORITIES, TASK_STATUSES, useLabels, useProjectsLite } from "./data";
import { CalendarIcon, ListIcon, TimelineIcon } from "./icons";
import { COLS, DEFAULT_COLS, FILTER_KEYS, GROUPS, activeFilterCount, readFilters, readView, type Col, type Filters, type Group, type ViewState } from "./lib";
import { Popover } from "./ui";

export function useFilters(): [Filters, (patch: Partial<Record<keyof Filters, string | undefined>>) => void, () => void] {
  const [sp, setSp] = useSearchParams();
  const f = useMemo(() => readFilters(sp), [sp]);
  const set = (patch: Partial<Record<keyof Filters, string | undefined>>) => setSp((p) => {
    const n = new URLSearchParams(p);
    for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k); }
    return n;
  }, { replace: true });
  const clear = () => setSp((p) => { const n = new URLSearchParams(p); for (const k of FILTER_KEYS) n.delete(k); return n; }, { replace: true });
  return [f, set, clear];
}

/** How the list is shown (grouping, sort, columns), in the URL next to the filters. */
export function useView(): [ViewState, (patch: Record<string, string | undefined>) => void] {
  const [sp, setSp] = useSearchParams();
  return [useMemo(() => readView(sp), [sp]), (patch) => setSp((p) => {
    const n = new URLSearchParams(p);
    for (const [k, v] of Object.entries(patch)) { if (v !== undefined) n.set(k, v); else n.delete(k); }
    return n;
  }, { replace: true })];
}

/** The filters a view sends to the database: the page's own, inside `projectId` when the view belongs to a project. */
export function useTaskFilters(projectId?: string, hide: (keyof Filters)[] = []) {
  const [f, , clear] = useFilters();
  const [view] = useView();
  const mine = Object.fromEntries(Object.entries(f).filter(([k]) => !hide.includes(k as keyof Filters))) as Filters;
  return { filters: { ...mine, ...(projectId && { project: projectId }), ...(view.hideSubs && { subs: "hide" }) }, active: activeFilterCount({ ...mine, ...(projectId && { project: undefined }) }) > 0 || view.hideSubs, clear };
}

const GROUP_NAME: Record<Group, () => string> = {
  status: () => t("Status"), assignee: () => t("Assignee"), priority: () => t("Priority"), project: () => t("Project"), label: () => t("Label"), sprint: () => t("Sprint"),
};
export const COL_NAME: Record<Col, () => string> = {
  status: () => t("Status"), priority: () => t("Priority"), assignees: () => t("Assignees"), due: () => t("Due"), project: () => t("Project"), labels: () => t("Labels"),
  start: () => t("Start date"), estimate: () => t("Estimate (h)"), points: () => t("Points"), created: () => t("Created"),
};

/** "Display": grouping and columns of the list, and sub-tasks on or off everywhere. */
export function DisplayMenu({ list, inProject }: { list: boolean; inProject?: boolean }) {
  const [view, set] = useView();
  const id = useId();
  const toggle = (c: Col, on: boolean) => {
    const next = COLS.filter((x) => (x === c ? on : view.cols.includes(x)));
    set({ cols: next.join() === DEFAULT_COLS.join() ? undefined : next.join() });
  };
  return (
    <Popover label={t("Display options")} className="btn btn-ghost btn-sm" button={t("Display")} align="right">
      {() => (
        <div className="space-y-3 p-1 text-body">
          {list && (
            <div><label htmlFor={`${id}-g`} className="label">{t("Group by")}</label>
              <select id={`${id}-g`} className="field" value={view.group ?? ""} onChange={(e) => set({ group: e.target.value || undefined })}>
                <option value="">{t("No grouping")}</option>
                {GROUPS.filter((g) => !(inProject && g === "project") && (inProject || g !== "sprint" || view.group === "sprint")).map((g) => <option key={g} value={g}>{GROUP_NAME[g]()}</option>)}
              </select></div>
          )}
          {list && (
            <fieldset><legend className="label">{t("Columns")}</legend>
              <div className="grid grid-cols-2">
                {COLS.filter((c) => !(inProject && c === "project")).map((c) => (
                  <label key={c} className="flex min-h-8 items-center gap-2"><input type="checkbox" className="accent-[var(--color-ink)]" checked={view.cols.includes(c)} onChange={(e) => toggle(c, e.target.checked)} />{COL_NAME[c]()}</label>
                ))}
              </div>
            </fieldset>
          )}
          <label className="flex min-h-8 items-center gap-2"><input type="checkbox" className="accent-[var(--color-ink)]" checked={!view.hideSubs} onChange={(e) => set({ subs: e.target.checked ? undefined : "hide" })} />{t("Show sub-tasks")}</label>
        </div>
      )}
    </Popover>
  );
}

/** Searches once the typing pauses: every change is a question to the database. */
function SearchBox({ value, onChange, id }: { value: string; onChange: (v: string) => void; id: string }) {
  const [text, setText] = useState(value);
  const sent = useRef(value);
  useEffect(() => { if (value !== sent.current) { sent.current = value; setText(value); } }, [value]); // cleared, or another view opened
  useEffect(() => {
    if (text.trim() === sent.current) return;
    const h = setTimeout(() => { sent.current = text.trim(); onChange(sent.current); }, 250);
    return () => clearTimeout(h);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  return <input id={id} type="search" className={clsx(sel, "!pl-8 sm:w-52")} placeholder={t("Search tasks")} value={text} maxLength={100} onChange={(e) => setText(e.target.value)} />;
}

const sel = "field";

/** `fixed` hides filters the page already decides (e.g. the project on a project page). */
export function FilterBar({ hide = [], children }: { hide?: (keyof Filters)[]; children?: ReactNode }) {
  const me = useMe();
  const [f, set, clear] = useFilters();
  const { data: people } = usePeople(me.orgId);
  const { data: labels = [] } = useLabels(me.orgId);
  const { data: projects = [] } = useProjectsLite(me.orgId);
  const id = useId();
  const show = (k: keyof Filters) => !hide.includes(k);
  const n = activeFilterCount(Object.fromEntries(Object.entries(f).filter(([k]) => show(k as keyof Filters))) as Filters);
  const peopleList = [...(people?.values() ?? [])].sort((a, b) => a.full_name.localeCompare(b.full_name));
  const [open, setOpen] = useState(false); // phones: the selects fold behind a "Filters" button
  const folded = n - (show("q") && f.q ? 1 : 0);

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2" role="search" aria-label={t("Filter tasks")}>
      {show("q") && (
        <div className="relative min-w-0 flex-1 sm:flex-none">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
          <label htmlFor={`${id}-q`} className="sr-only">{t("Search tasks")}</label>
          <SearchBox id={`${id}-q`} value={f.q ?? ""} onChange={(q) => set({ q: q || undefined })} />
        </div>
      )}
      <button type="button" className="btn btn-ghost btn-sm sm:hidden" aria-expanded={open} aria-controls={`${id}-more`} onClick={() => setOpen((o) => !o)}>
        {t("Filters")}
        {folded > 0 && <span className="grid min-w-5 place-items-center rounded-full bg-ink px-1 text-[11px] tabular text-on-ink" aria-label={t("Active filters: {n}", { n: folded })}>{folded}</span>}
      </button>
      <div id={`${id}-more`} className={clsx("w-full flex-wrap items-center gap-2 sm:contents", open ? "flex" : "hidden")}>
      {show("project") && <FilterMenu label={t("Project")} value={f.project} onSelect={(project) => set({ project })}
        items={[{ id: "none", label: t("No project") }, ...projects.map((p) => ({ id: p.id, label: p.title }))]} />}
      {show("assignee") && <FilterMenu label={t("Assignee")} value={f.assignee} onSelect={(assignee) => set({ assignee })}
        items={[{ id: "me", label: t("Assigned to me") }, { id: "none", label: t("Unassigned") }, ...peopleList.map((p) => ({ id: p.id, label: p.full_name }))]} />}
      {show("label") && labels.length > 0 && <FilterMenu label={t("Label")} value={f.label} onSelect={(label) => set({ label })} items={labels.map((l) => ({ id: l.id, label: l.name }))} />}
      {show("priority") && <FilterMenu label={t("Priority")} value={f.priority} onSelect={(priority) => set({ priority })} items={PRIORITIES.map((p) => ({ id: p, label: PRIORITY[p].label }))} />}
      {show("status") && <FilterMenu label={t("Status")} value={f.status} onSelect={(status) => set({ status })} items={TASK_STATUSES.map((x) => ({ id: x, label: COLUMNS.find((c) => c.id === x)!.label }))} />}
      {show("due") && <FilterMenu label={t("Due")} value={f.due} onSelect={(due) => set({ due, ...(due !== "range" ? { from: undefined, to: undefined } : {}) })}
        items={[{ id: "overdue", label: t("Overdue") }, { id: "today", label: t("Due today") }, { id: "week", label: t("Due this week") }, { id: "month", label: t("Next 30 days") },
          { id: "none", label: t("No due date") }, { id: "range", label: t("Custom range…") }]} />}
      {show("due") && f.due === "range" && (
        <span className="flex items-center gap-1.5 text-[13px] text-mute">
          <label htmlFor={`${id}-from`} className="sr-only">{t("Due from")}</label>
          <input id={`${id}-from`} type="date" className={clsx(sel, "w-auto")} value={f.from ?? ""} max={f.to} onChange={(e) => set({ from: e.target.value })} />
          <span aria-hidden>→</span>
          <label htmlFor={`${id}-to`} className="sr-only">{t("Due until")}</label>
          <input id={`${id}-to`} type="date" className={clsx(sel, "w-auto")} value={f.to ?? ""} min={f.from} onChange={(e) => set({ to: e.target.value })} />
        </span>
      )}
      </div>
      {n > 0 && <button type="button" className="btn btn-quiet btn-sm" onClick={clear}>{t("Clear filters ({n})", { n })}</button>}
      {children && <div className="ml-auto flex items-center gap-2">{children}</div>}
    </div>
  );
}

/** Board · List · Calendar · Timeline, keeping the filters when switching. */
export function ViewSwitch() {
  const [sp] = useSearchParams();
  const qs = new URLSearchParams(sp);
  qs.delete("task");
  const suffix = qs.toString() ? `?${qs}` : "";
  const views = [
    { to: "/app/board", label: t("Board"), icon: <Columns size={14} /> },
    { to: "/app/work/list", label: t("List"), icon: <ListIcon size={14} /> },
    { to: "/app/work/calendar", label: t("Calendar"), icon: <CalendarIcon size={14} /> },
    { to: "/app/work/timeline", label: t("Timeline"), icon: <TimelineIcon size={14} /> },
  ];
  return (
    <nav className="seg" aria-label={t("Task views")}>
      {views.map((v) => (
        <NavLink key={v.to} to={`${v.to}${suffix}`} state={{ picked: true }}>
          {v.icon}<span className="hidden sm:inline">{v.label}</span><span className="sr-only sm:hidden">{v.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
