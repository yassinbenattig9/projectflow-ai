/** Filters shared by every task view, stored in the URL so a filtered view can be bookmarked or sent. */
import clsx from "clsx";
import { useId, useMemo, useState } from "react";
import { NavLink, useSearchParams } from "react-router-dom";
import { Columns, Search } from "../../components/icons";
import { COLUMNS, PRIORITY, usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { PRIORITIES, TASK_STATUSES, useLabels, useProjectsLite } from "./data";
import { CalendarIcon, ListIcon, TimelineIcon } from "./icons";
import { FILTER_KEYS, activeFilterCount, readFilters, type Filters } from "./lib";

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

const sel = "h-8 rounded-full border border-line bg-surface pl-3 pr-7 text-[13px] text-fg hover:border-line-strong focus:border-rose focus:outline-none focus:ring-2 focus:ring-rose/20";

/** `fixed` hides filters the page already decides (e.g. the project on a project page). */
export function FilterBar({ hide = [] }: { hide?: (keyof Filters)[] }) {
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
    <div className="mb-5 flex flex-wrap items-center gap-2" role="search" aria-label={t("Filter tasks")}>
      {show("q") && (
        <div className="relative min-w-0 flex-1 sm:flex-none">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
          <label htmlFor={`${id}-q`} className="sr-only">{t("Search tasks")}</label>
          <input id={`${id}-q`} type="search" className={clsx(sel, "w-full pl-8 sm:w-52")} placeholder={t("Search tasks")} defaultValue={f.q ?? ""} maxLength={100}
            onChange={(e) => set({ q: e.target.value.trim() || undefined })} />
        </div>
      )}
      <button type="button" className="btn btn-ghost btn-sm sm:hidden" aria-expanded={open} aria-controls={`${id}-more`} onClick={() => setOpen((o) => !o)}>
        {t("Filters")}
        {folded > 0 && <span className="grid min-w-5 place-items-center rounded-full bg-ink px-1 text-[11px] tabular text-on-ink" aria-label={t("Active filters: {n}", { n: folded })}>{folded}</span>}
      </button>
      <div id={`${id}-more`} className={clsx("w-full flex-wrap items-center gap-2 sm:contents", open ? "flex" : "hidden")}>
      {show("project") && (
        <><label htmlFor={`${id}-p`} className="sr-only">{t("Project")}</label>
        <select id={`${id}-p`} className={clsx(sel, "max-w-48")} value={f.project ?? ""} onChange={(e) => set({ project: e.target.value })}>
          <option value="">{t("All projects")}</option>
          <option value="none">{t("No project")}</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
        </select></>
      )}
      {show("assignee") && (
        <><label htmlFor={`${id}-a`} className="sr-only">{t("Assignee")}</label>
        <select id={`${id}-a`} className={clsx(sel, "max-w-44")} value={f.assignee ?? ""} onChange={(e) => set({ assignee: e.target.value })}>
          <option value="">{t("Anyone")}</option>
          <option value="me">{t("Assigned to me")}</option>
          <option value="none">{t("Unassigned")}</option>
          {peopleList.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
        </select></>
      )}
      {show("label") && labels.length > 0 && (
        <><label htmlFor={`${id}-l`} className="sr-only">{t("Label")}</label>
        <select id={`${id}-l`} className={clsx(sel, "max-w-40")} value={f.label ?? ""} onChange={(e) => set({ label: e.target.value })}>
          <option value="">{t("Any label")}</option>
          {labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select></>
      )}
      {show("priority") && (
        <><label htmlFor={`${id}-pr`} className="sr-only">{t("Priority")}</label>
        <select id={`${id}-pr`} className={sel} value={f.priority ?? ""} onChange={(e) => set({ priority: e.target.value })}>
          <option value="">{t("Any priority")}</option>
          {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY[p].label}</option>)}
        </select></>
      )}
      {show("status") && (
        <><label htmlFor={`${id}-s`} className="sr-only">{t("Status")}</label>
        <select id={`${id}-s`} className={sel} value={f.status ?? ""} onChange={(e) => set({ status: e.target.value })}>
          <option value="">{t("Any status")}</option>
          {TASK_STATUSES.map((s) => <option key={s} value={s}>{COLUMNS.find((c) => c.id === s)!.label}</option>)}
        </select></>
      )}
      {show("due") && (
        <><label htmlFor={`${id}-d`} className="sr-only">{t("Due")}</label>
        <select id={`${id}-d`} className={sel} value={f.due ?? ""} onChange={(e) => set({ due: e.target.value, ...(e.target.value !== "range" ? { from: undefined, to: undefined } : {}) })}>
          <option value="">{t("Any due date")}</option>
          <option value="overdue">{t("Overdue")}</option>
          <option value="today">{t("Due today")}</option>
          <option value="week">{t("Due this week")}</option>
          <option value="month">{t("Next 30 days")}</option>
          <option value="none">{t("No due date")}</option>
          <option value="range">{t("Custom range…")}</option>
        </select></>
      )}
      {show("due") && f.due === "range" && (
        <span className="flex items-center gap-1.5 text-[13px] text-mute">
          <label htmlFor={`${id}-from`} className="sr-only">{t("Due from")}</label>
          <input id={`${id}-from`} type="date" className={clsx(sel, "pr-3")} value={f.from ?? ""} max={f.to} onChange={(e) => set({ from: e.target.value })} />
          <span aria-hidden>→</span>
          <label htmlFor={`${id}-to`} className="sr-only">{t("Due until")}</label>
          <input id={`${id}-to`} type="date" className={clsx(sel, "pr-3")} value={f.to ?? ""} min={f.from} onChange={(e) => set({ to: e.target.value })} />
        </span>
      )}
      </div>
      {n > 0 && <button type="button" className="btn btn-quiet btn-sm" onClick={clear}>{t("Clear filters ({n})", { n })}</button>}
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
    <nav className="flex rounded-full border border-line bg-surface p-0.5" aria-label={t("Task views")}>
      {views.map((v) => (
        <NavLink key={v.to} to={`${v.to}${suffix}`} className={({ isActive }) => clsx("flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[13px] font-medium", isActive ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
          {v.icon}<span className="hidden sm:inline">{v.label}</span><span className="sr-only sm:hidden">{v.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
