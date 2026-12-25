import { Link } from "react-router-dom";
import { t } from "../../lib/prefs";
import { HEALTH } from "../work/data";
import { Bars, InsightLine, Kpi, Legend, ReportSection, TimeChart, useChartTheme } from "./charts";
import type { ProjectsReport } from "./data";
import { xFmt } from "./Desk";
import { csvName, deltaOf, fmtDay, fmtDays, fmtHoursNum, fmtNum, headline, insight } from "./lib";

const STATUS_LABEL: Record<string, () => string> = {
  draft: () => t("Draft"), in_review: () => t("In review"), changes_requested: () => t("Changes requested"), approved: () => t("Approved"),
  rejected: () => t("Rejected"), in_progress: () => t("In progress"), on_hold: () => t("On hold"), done: () => t("Done"), cancelled: () => t("Cancelled"),
};
const statusLabel = (s: string) => STATUS_LABEL[s]?.() ?? s;
const healthLabel = (h: string | null) => (h && h in HEALTH ? HEALTH[h as keyof typeof HEALTH].label() : "—");

export function ProjectsView({ r, range }: { r: ProjectsReport; range: { from: string; to: string } }) {
  const c = useChartTheme();
  const cur = r.current, prev = r.previous;
  const file = (s: string) => csvName(s, range.from, range.to);
  const slipped = r.milestones.filter((m) => (m.slip_days ?? 0) > 0);
  const topHours = Math.max(1, ...r.projects.map((p) => Math.max(Number(p.planned_hours), Number(p.logged_hours))));

  return (
    <div className="space-y-3">
      <div className="card p-5">
        <InsightLine big insight={headline([
          insight(t("Cycle time"), cur.cycle_median, prev.cycle_median, "down", { steady: 5 }),
          insight(t("Tasks completed"), cur.done, prev.done, "up", { steady: 5 }),
        ])} />
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label={t("Tasks created")} value={fmtNum(cur.created)} delta={deltaOf(cur.created, prev.created, "none")} />
        <Kpi label={t("Tasks completed")} value={fmtNum(cur.done)} delta={deltaOf(cur.done, prev.done, "up")} />
        <Kpi label={t("Cycle time · median")} value={fmtDays(cur.cycle_median)} delta={deltaOf(cur.cycle_median, prev.cycle_median, "down")} hint={t("p90 {x}", { x: fmtDays(cur.cycle_p90) })} />
        <Kpi label={t("Milestones slipped")} value={fmtNum(slipped.length)} hint={t(r.milestones.length === 1 ? "of {n} milestone due in the period" : "of {n} milestones due in the period", { n: fmtNum(r.milestones.length) })} />
      </div>

      <div className="grid gap-3 xl:grid-cols-2">
        <ReportSection title={t("Portfolio status")} sub={t("Every project you can see, by stage.")}
          csv={{ name: file("portfolio-status"), rows: [[t("Status"), t("Projects")], ...r.status.map((s) => [statusLabel(s.status), s.n])] }}
          columns={[{ label: t("Status") }, { label: t("Projects"), num: true }]} rows={r.status.map((s) => [statusLabel(s.status), fmtNum(s.n)])}>
          <Bars label={t("Projects by status")} rows={r.status.map((s) => ({ key: s.status, label: statusLabel(s.status), value: s.n, text: fmtNum(s.n) }))} />
        </ReportSection>
        <ReportSection title={t("Health of active projects")} sub={t("From overdue tasks, slipped milestones and the target date, unless the owner set it.")}
          csv={{ name: file("portfolio-health"), rows: [[t("Health"), t("Projects")], ...r.health.map((h) => [healthLabel(h.health), h.n])] }}
          columns={[{ label: t("Health") }, { label: t("Projects"), num: true }]} rows={r.health.map((h) => [healthLabel(h.health), fmtNum(h.n)])}>
          <Bars label={t("Active projects by health")} rows={(["on_track", "at_risk", "off_track"] as const).map((h) => {
            const n = r.health.find((x) => x.health === h)?.n ?? 0;
            return { key: h, label: <span className="flex items-center gap-2"><span aria-hidden className="size-2 rounded-full" style={{ background: HEALTH[h].tone }} />{HEALTH[h].label()}</span>, value: n, text: fmtNum(n) };
          })} />
        </ReportSection>
      </div>

      <ReportSection title={t("Planned vs logged hours")} sub={t("Planned = the sum of task estimates; logged = all time tracked on the project's tasks so far, not just this period.")}
        csv={{ name: file("planned-vs-logged"), rows: [[t("Project"), t("Status"), t("Health"), t("Planned hours"), t("Logged hours"), t("Tasks done"), t("Tasks")],
          ...r.projects.map((p) => [p.title, statusLabel(p.status), healthLabel(p.health), Number(p.planned_hours), Number(p.logged_hours), p.done_tasks, p.total_tasks])] }}
        columns={[{ label: t("Project") }, { label: t("Health") }, { label: t("Planned"), num: true }, { label: t("Logged"), num: true }, { label: t("Logged / planned"), num: true }, { label: t("Tasks done"), num: true }]}
        rows={r.projects.map((p) => [
          <Link key={p.id} to={`/app/projects/${p.id}`} className="hover:underline">{p.title}</Link>, healthLabel(p.health),
          fmtHoursNum(p.planned_hours), fmtHoursNum(p.logged_hours),
          Number(p.planned_hours) > 0 ? `${fmtNum((Number(p.logged_hours) / Number(p.planned_hours)) * 100)} %` : "—", `${p.done_tasks}/${p.total_tasks}`,
        ])}>
        <Legend items={[{ name: t("Planned"), color: c.s1, kind: "bar" }, { name: t("Logged"), color: c.s2, kind: "bar" }]} />
        {r.projects.length === 0 ? <p className="py-6 text-center text-[13px] text-mute">{t("No active projects.")}</p> : (
          <ul className="space-y-3.5" aria-label={t("Planned and logged hours by project")}>
            {r.projects.slice(0, 12).map((p) => (
              <li key={p.id}>
                <div className="mb-1 flex items-baseline justify-between gap-3 text-[13px]">
                  <span className="min-w-0 truncate">{p.title}</span>
                  <span className="tabular shrink-0 text-mute">{t("{a} planned · {b} logged", { a: fmtHoursNum(p.planned_hours), b: fmtHoursNum(p.logged_hours) })}</span>
                </div>
                {[{ v: Number(p.planned_hours), col: c.s1 }, { v: Number(p.logged_hours), col: c.s2 }].map((b, i) => (
                  <div key={i} className="mt-0.5 h-1.5 rounded-[4px]" style={{ background: c.track }}>
                    <div className="h-full rounded-[4px] print-ink" style={{ width: `${(b.v / topHours) * 100}%`, background: b.col }} />
                  </div>
                ))}
              </li>
            ))}
          </ul>
        )}
      </ReportSection>

      <ReportSection title={t("Task throughput")} sub={t("Tasks created and completed each week, in the organization's time zone.")}
        insight={insight(t("Tasks completed"), cur.done, prev.done, "up", { steady: 5 })}
        csv={{ name: file("task-throughput"), rows: [[t("Week of"), t("Created##count"), t("Completed"), t("Cycle time · median (days)")], ...r.throughput.map((w) => [w.d, w.created, w.done, w.cycle_median])] }}
        columns={[{ label: t("Week of") }, { label: t("Created##count"), num: true }, { label: t("Completed"), num: true }, { label: t("Cycle time · median"), num: true }]}
        rows={r.throughput.map((w) => [fmtDay(w.d, { day: "numeric", month: "short", year: "numeric" }), fmtNum(w.created), fmtNum(w.done), fmtDays(w.cycle_median)])}>
        <TimeChart data={r.throughput} xFmt={xFmt("week")} yLabel={t("Tasks")} series={[
          { key: "created", name: t("Tasks created"), color: c.s1, kind: "bar" },
          { key: "done", name: t("Tasks completed"), color: c.s2, kind: "bar" },
        ]} />
      </ReportSection>

      <div className="grid gap-3 xl:grid-cols-2">
        <ReportSection title={t("Slowest tasks")} sub={t(cur.cycle_n === 1 ? "Cycle time = first move to In progress → done. {n} task completed with a start in its history." : "Cycle time = first move to In progress → done. {n} tasks completed with a start in their history.", { n: fmtNum(cur.cycle_n) })}
          insight={insight(t("Cycle time"), cur.cycle_median, prev.cycle_median, "down", { steady: 5 })}
          csv={{ name: file("cycle-time"), rows: [[t("Task"), t("Project"), t("Cycle time (days)"), t("Completed")], ...r.slowest.map((s) => [s.title, s.project, Number(s.days), s.done_at])] }}
          columns={[{ label: t("Task") }, { label: t("Project") }, { label: t("Cycle time"), num: true }]}
          rows={r.slowest.map((s) => [s.title, s.project ?? "—", fmtDays(s.days)])} tableOpen />
        <ReportSection title={t("Milestone slip")} sub={t("Milestones due in the period: days late when completed, or overdue so far.")}
          csv={{ name: file("milestone-slip"), rows: [[t("Project"), t("Milestone"), t("Due"), t("Completed"), t("Days late")], ...r.milestones.map((m) => [m.project, m.name, m.due_date, m.done_on, m.slip_days])] }}
          columns={[{ label: t("Milestone") }, { label: t("Due") }, { label: t("Completed") }, { label: t("Days late"), num: true }]}
          rows={r.milestones.map((m) => [
            <span key="m"><span className="block">{m.name}</span><span className="text-[11.5px] text-dim">{m.project}</span></span>,
            fmtDay(m.due_date), m.done_on ? fmtDay(m.done_on) : t("Open##one"),
            m.slip_days == null ? "—" : m.slip_days > 0 ? (m.done ? t(m.slip_days === 1 ? "{n} day late" : "{n} days late", { n: m.slip_days }) : t(m.slip_days === 1 ? "{n} day overdue" : "{n} days overdue", { n: m.slip_days })) : t("On time"),
          ])} tableOpen />
      </div>
    </div>
  );
}
