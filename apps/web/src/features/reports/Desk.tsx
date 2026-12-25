import { useState } from "react";
import { Link } from "react-router-dom";
import { Avatar, PriorityTag } from "../../components/ui";
import { PRIORITY, STATUS, ticketRef, type Person } from "../../lib/data";
import { t } from "../../lib/prefs";
import type { Priority, TicketStatus } from "../../lib/types";
import { Bars, InsightLine, Kpi, ReportSection, Segmented, TimeChart, useChartTheme } from "./charts";
import type { AgentRow, DeskReport } from "./data";
import { csvName, deltaOf, fmtDateTime, fmtDay, fmtMin, fmtNum, fmtPct, headline, insight } from "./lib";

export const xFmt = (unit: "day" | "week") => (d: string) => (unit === "week" ? t("Week of {d}", { d: fmtDay(d) }) : fmtDay(d));
const name = (people: Map<string, Person> | undefined, id: string | null) => (id ? people?.get(id)?.full_name ?? t("Former member") : t("Unassigned"));

type Dim = DeskReport["breakdown"][number]["dim"];
const DIMS: { id: Dim; label: () => string }[] = [
  { id: "application", label: () => t("Application") }, { id: "type", label: () => t("Intervention type") },
  { id: "priority", label: () => t("Priority") }, { id: "team", label: () => t("Team") },
];
const dimName = (dim: Dim, key: string | null, n: string | null) =>
  dim === "priority" && key ? PRIORITY[key as Priority].label : n ?? (dim === "team" ? t("No team") : t("Not set"));

/** The service desk report. `range` is for file names; `lead` shows the self-service comparison. */
export function DeskView({ r, range, lead, people }: { r: DeskReport; range: { from: string; to: string }; lead: boolean; people?: Map<string, Person> }) {
  const c = useChartTheme();
  const [dim, setDim] = useState<Dim>("application");
  const cur = r.current, prev = r.previous;
  const file = (s: string) => csvName(s, range.from, range.to);
  const fx = xFmt(r.unit);
  const head = headline([
    insight(t("Resolution time"), cur.res_median, prev.res_median, "down", { steady: 5 }),
    insight(t("SLA compliance"), cur.sla_pct, prev.sla_pct, "up", { points: true }),
    insight(t("First response time"), cur.frt_median, prev.frt_median, "down", { steady: 5 }),
    insight(t("Satisfaction"), cur.csat_avg, prev.csat_avg, "up", { steady: 2 }),
    insight(t("Backlog"), cur.backlog, prev.backlog, "down", { steady: 5 }),
  ]);
  const rows = r.breakdown.filter((b) => b.dim === dim);
  const csatTotal = r.csat_dist.reduce((s, x) => s + Number(x.n), 0);
  const target = (p: Priority) => r.targets.find((x) => x.priority === p);
  const prio = (["critical", "high", "normal", "low"] as Priority[]).filter((p) => target(p) || r.breakdown.some((b) => b.dim === "priority" && b.key === p));

  return (
    <div className="space-y-3">
      <div className="card p-5"><InsightLine insight={head} big /><p className="mt-1 pl-5 text-[12.5px] text-dim">{t("Compared with the previous {n} days. Times are wall-clock, like the SLA clocks.", { n: Math.round((Date.parse(range.to) - Date.parse(range.from)) / 864e5) + 1 })}</p></div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi label={t("Tickets created")} value={fmtNum(cur.created)} delta={deltaOf(cur.created, prev.created, "none")} />
        <Kpi label={t("Tickets resolved")} value={fmtNum(cur.resolved)} delta={deltaOf(cur.resolved, prev.resolved, "none")} />
        <Kpi label={t("Backlog at period end")} value={fmtNum(cur.backlog)} delta={deltaOf(cur.backlog, prev.backlog, "down")} />
        <Kpi label={t("SLA met")} value={fmtPct(cur.sla_pct, 1)} delta={deltaOf(cur.sla_pct, prev.sla_pct, "up", true)} hint={t(cur.breaches === 1 ? "{n} breach" : "{n} breaches", { n: fmtNum(cur.breaches) })} />
        <Kpi label={t("First response · median")} value={fmtMin(cur.frt_median)} delta={deltaOf(cur.frt_median, prev.frt_median, "down")} hint={t("p90 {x}", { x: fmtMin(cur.frt_p90) })} />
        <Kpi label={t("Resolution · median")} value={fmtMin(cur.res_median)} delta={deltaOf(cur.res_median, prev.res_median, "down")} hint={t("p90 {x}", { x: fmtMin(cur.res_p90) })} />
        <Kpi label={t("Reopen rate")} value={fmtPct(cur.reopen_rate, 1)} delta={deltaOf(cur.reopen_rate, prev.reopen_rate, "down", true)} hint={t(cur.reopened === 1 ? "{n} ticket reopened" : "{n} tickets reopened", { n: fmtNum(cur.reopened) })} />
        <Kpi label={t("Satisfaction")} value={cur.csat_avg == null ? "—" : `${fmtNum(cur.csat_avg, 2)}/5`} delta={deltaOf(cur.csat_avg, prev.csat_avg, "up")} hint={t(cur.csat_n === 1 ? "{n} rating" : "{n} ratings", { n: fmtNum(cur.csat_n) })} />
      </div>

      <ReportSection title={t("Volume over time")} sub={t("Tickets created and resolved per {unit}; the line is the open backlog at the end of each {unit}.", { unit: r.unit === "week" ? t("week") : t("day") })}
        insight={insight(t("Tickets created"), cur.created, prev.created, "none", { steady: 5 })}
        csv={{ name: file("ticket-volume"), rows: [[t("Date"), t("Created##count"), t("Resolved##count"), t("Backlog")], ...r.series.map((s) => [s.d, s.created, s.resolved, s.backlog])] }}
        columns={[{ label: r.unit === "week" ? t("Week of") : t("Date") }, { label: t("Created##count"), num: true }, { label: t("Resolved##count"), num: true }, { label: t("Backlog"), num: true }]}
        rows={r.series.map((s) => [fmtDay(s.d, { day: "numeric", month: "short", year: "numeric" }), fmtNum(s.created), fmtNum(s.resolved), fmtNum(s.backlog)])}>
        <TimeChart data={r.series} xFmt={fx} yLabel={t("Tickets")} series={[
          { key: "created", name: t("Created##count"), color: c.s1, kind: "bar" },
          { key: "resolved", name: t("Resolved##count"), color: c.s2, kind: "bar" },
          { key: "backlog", name: t("Backlog"), color: c.s3, kind: "line" },
        ]} />
      </ReportSection>

      <ReportSection title={t("Where tickets come from")} sub={t("Created in the period, with resolution time and SLA compliance for each group. A person in two teams counts in both.")}
        csv={{ name: file(`tickets-by-${dim}`), rows: [[t("Group"), t("Created##count"), t("Resolved##count"), t("First response · median (min)"), t("Resolution · median (min)"), t("Resolution · p90 (min)"), t("SLA met %")],
          ...rows.map((b) => [dimName(dim, b.key, b.name), b.created, b.resolved, b.frt_median, b.res_median, b.res_p90, b.sla_pct])] }}
        columns={[{ label: t("Group") }, { label: t("Created##count"), num: true }, { label: t("Resolved##count"), num: true }, { label: t("First response · median"), num: true },
          { label: t("Resolution · median"), num: true }, { label: t("Resolution · p90"), num: true }, { label: t("SLA met"), num: true }]}
        rows={rows.map((b) => [dimName(dim, b.key, b.name), fmtNum(b.created), fmtNum(b.resolved), fmtMin(b.frt_median), fmtMin(b.res_median), fmtMin(b.res_p90), fmtPct(b.sla_pct, 1)])}>
        <div className="mb-4"><Segmented label={t("Break down by")} value={dim} onChange={setDim} options={DIMS.map((d) => ({ id: d.id, label: d.label() }))} /></div>
        <Bars label={t("Tickets created by group")} rows={rows.filter((b) => b.created > 0).sort((a, b) => b.created - a.created).slice(0, 12).map((b) => ({
          key: b.key ?? "none", label: dimName(dim, b.key, b.name), value: b.created, text: fmtNum(b.created),
          sub: t("· median {x}", { x: fmtMin(b.res_median) }),
        }))} />
      </ReportSection>

      <ReportSection title={t("Response and resolution vs SLA targets")} sub={t("Median and 90th percentile by priority. The tick marks the target.")}
        insight={insight(t("SLA compliance"), cur.sla_pct, prev.sla_pct, "up", { points: true })}
        csv={{ name: file("sla-by-priority"), rows: [[t("Priority"), t("First response target (min)"), t("First response · median (min)"), t("Resolution target (min)"), t("Resolution · median (min)"), t("Resolution · p90 (min)"), t("SLA met %")],
          ...prio.map((p) => { const b = r.breakdown.find((x) => x.dim === "priority" && x.key === p); return [PRIORITY[p].label, target(p)?.frt ?? null, b?.frt_median ?? null, target(p)?.res ?? null, b?.res_median ?? null, b?.res_p90 ?? null, b?.sla_pct ?? null]; })] }}
        columns={[{ label: t("Priority") }, { label: t("First response target"), num: true }, { label: t("First response · median"), num: true }, { label: t("Resolution target"), num: true },
          { label: t("Resolution · median"), num: true }, { label: t("Resolution · p90"), num: true }, { label: t("SLA met"), num: true }]}
        rows={prio.map((p) => { const b = r.breakdown.find((x) => x.dim === "priority" && x.key === p); return [<PriorityTag key={p} priority={p} />, fmtMin(target(p)?.frt), fmtMin(b?.frt_median), fmtMin(target(p)?.res), fmtMin(b?.res_median), fmtMin(b?.res_p90), fmtPct(b?.sla_pct, 1)]; })}
        tableOpen>
        <ul className="grid gap-4 sm:grid-cols-2" aria-label={t("Resolution time against target by priority")}>
          {prio.map((p) => {
            const b = r.breakdown.find((x) => x.dim === "priority" && x.key === p);
            const tg = target(p)?.res;
            const med = b?.res_median == null ? null : Number(b.res_median), p90 = b?.res_p90 == null ? null : Number(b.res_p90);
            const top = Math.max(tg ?? 0, p90 ?? 0, med ?? 0, 1) * 1.08;
            return (
              <li key={p}>
                <div className="mb-1.5 flex items-baseline justify-between gap-2 text-[13px]">
                  <span>{PRIORITY[p].label}</span>
                  <span className="tabular text-mute">{t("median {a} · p90 {b}", { a: fmtMin(med), b: fmtMin(p90) })}</span>
                </div>
                <div className="relative h-3 rounded-[4px]" style={{ background: c.track }}>
                  {p90 != null && <div className="absolute inset-y-0 left-0 rounded-[4px] opacity-35" style={{ width: `${(p90 / top) * 100}%`, background: c.s1 }} />}
                  {med != null && <div className="absolute inset-y-0 left-0 rounded-[4px]" style={{ width: `${(med / top) * 100}%`, background: c.s1 }} />}
                  {tg != null && <div className="absolute -inset-y-1 w-0.5 rounded bg-fg" style={{ left: `${(tg / top) * 100}%` }} />}
                </div>
                <p className="mt-1 text-[11.5px] text-dim">{tg != null ? t("Target {x}", { x: fmtMin(tg) }) : t("No SLA target")}</p>
              </li>
            );
          })}
        </ul>
      </ReportSection>

      <div className="grid gap-3 xl:grid-cols-2">
        <ReportSection title={t("Satisfaction ratings")} sub={t("Ratings left on tickets resolved in the period.")}
          insight={insight(t("Satisfaction"), cur.csat_avg, prev.csat_avg, "up", { steady: 2 })}
          csv={{ name: file("csat"), rows: [[t("Rating"), t("Count")], ...r.csat_dist.map((x) => [x.rating, Number(x.n)]), [], [t("Date"), t("Average rating"), t("Ratings")], ...r.series.map((s) => [s.d, s.csat, s.csat_n])] }}
          columns={[{ label: r.unit === "week" ? t("Week of") : t("Date") }, { label: t("Average rating"), num: true }, { label: t("Ratings"), num: true }]}
          rows={r.series.filter((s) => s.csat_n > 0).map((s) => [fmtDay(s.d), fmtNum(s.csat, 2), fmtNum(s.csat_n)])}>
          <Bars label={t("Ratings by score")} max={Math.max(1, ...r.csat_dist.map((x) => Number(x.n)))} rows={[...r.csat_dist].reverse().map((x) => ({
            key: String(x.rating), label: t("{n} out of 5", { n: x.rating }), value: Number(x.n),
            text: fmtNum(Number(x.n)), sub: csatTotal ? fmtPct((Number(x.n) / csatTotal) * 100) : undefined,
          }))} />
          {r.series.some((s) => s.csat_n > 0) && <div className="mt-5"><TimeChart height={170} data={r.series} xFmt={fx} yLabel={t("Average")} domainMax={5}
            yFmt={(n) => fmtNum(n, 2)} series={[{ key: "csat", name: t("Average rating"), color: c.s1, kind: "line" }]} /></div>}
        </ReportSection>

        {lead ? (
          <ReportSection title={t("Self-service deflections")} sub={t("Times someone found an answer in the knowledge base instead of opening a ticket, next to tickets created.")}
            insight={{ text: t("Answered by the knowledge base: {a} · tickets created: {b}", { a: fmtNum(cur.deflections), b: fmtNum(cur.created) }), tone: "none" }}
            csv={{ name: file("deflections"), rows: [[t("Date"), t("Deflections"), t("Created##count")], ...r.series.map((s) => [s.d, s.deflections, s.created])] }}
            columns={[{ label: r.unit === "week" ? t("Week of") : t("Date") }, { label: t("Deflections"), num: true }, { label: t("Created##count"), num: true }]}
            rows={r.series.map((s) => [fmtDay(s.d), fmtNum(s.deflections), fmtNum(s.created)])}>
            <TimeChart height={220} data={r.series} xFmt={fx} yLabel={t("Count")} series={[
              { key: "created", name: t("Tickets created"), color: c.s1, kind: "line" },
              { key: "deflections", name: t("Deflections"), color: c.s3, kind: "line" },
            ]} />
          </ReportSection>
        ) : (
          <ReportSection title={t("Reopened tickets")} sub={t("Share of tickets created in the period that came back after being resolved.")}>
            <p className="text-[32px] font-medium tracking-[-0.03em]">{fmtPct(cur.reopen_rate, 1)}</p>
            <InsightLine insight={insight(t("Reopen rate"), cur.reopen_rate, prev.reopen_rate, "down", { points: true })} />
          </ReportSection>
        )}
      </div>

      <ReportSection title={t("SLA breaches")} sub={t("Tickets whose resolution deadline fell in the period and was missed, most overdue first ({n} total).", { n: cur.breaches })}
        csv={{ name: file("sla-breaches"), rows: [[t("Ticket"), t("Title"), t("Priority"), t("Status"), t("Assignee"), t("Due"), t("Resolved##count"), t("Overdue (min)")],
          ...r.breaches.map((b) => [ticketRef(b.number), b.title, b.priority, b.status, name(people, b.assignee_id), b.resolution_due, b.resolved_at, b.overdue_min])] }}
        columns={[{ label: t("Ticket") }, { label: t("Priority") }, { label: t("Assignee") }, { label: t("Due") }, { label: t("Resolved on") }, { label: t("Overdue by"), num: true }]}
        rows={r.breaches.map((b) => [
          <Link key={b.id} to={`/app/tickets/${b.id}`} className="block max-w-[340px] truncate hover:underline"><span className="mr-2 text-[11.5px] text-dim">{ticketRef(b.number)}</span>{b.title}</Link>,
          <PriorityTag key="p" priority={b.priority} />,
          <span key="a" className="flex items-center gap-2 whitespace-nowrap">{b.assignee_id && <Avatar name={name(people, b.assignee_id)} color={people?.get(b.assignee_id)?.avatar_color} size={20} />}{name(people, b.assignee_id)}</span>,
          fmtDateTime(b.resolution_due), b.resolved_at ? fmtDateTime(b.resolved_at) : (STATUS[b.status as TicketStatus]?.label ?? b.status), fmtMin(b.overdue_min),
        ])}
        tableOpen />
    </div>
  );
}

/** Lead-only: who resolved what, how fast, how well rated. Zero is shown too. */
export function AgentsView({ rows, range, people }: { rows: AgentRow[]; range: { from: string; to: string }; people?: Map<string, Person> }) {
  const c = useChartTheme();
  const sorted = [...rows].sort((a, b) => b.resolved - a.resolved);
  return (
    <ReportSection title={t("Agent leaderboard")} sub={t("Tickets resolved in the period by their assignee, with median resolution time, SLA compliance and satisfaction. Volume depends on the work routed to each person: read it with the medians.")}
      csv={{ name: csvName("agent-leaderboard", range.from, range.to), rows: [[t("Agent"), t("Resolved##count"), t("Resolution · median (min)"), t("SLA met %"), t("Satisfaction"), t("Ratings")],
        ...sorted.map((a) => [name(people, a.user_id), a.resolved, a.res_median, a.sla_pct, a.csat, a.csat_n])] }}
      columns={[{ label: t("Agent") }, { label: t("Resolved##count"), num: true }, { label: t("Resolution · median"), num: true }, { label: t("SLA met"), num: true }, { label: t("Satisfaction"), num: true }]}
      rows={sorted.map((a) => [
        <span key="a" className="flex items-center gap-2 whitespace-nowrap"><Avatar name={name(people, a.user_id)} color={people?.get(a.user_id)?.avatar_color} size={22} />{name(people, a.user_id)}</span>,
        fmtNum(a.resolved), fmtMin(a.res_median), fmtPct(a.sla_pct, 1), a.csat == null ? "—" : t("{x}/5 ({n})", { x: fmtNum(a.csat, 2), n: a.csat_n }),
      ])}
      tableOpen>
      <Bars label={t("Tickets resolved by agent")} color={c.s1} rows={sorted.map((a) => ({
        key: a.user_id, value: a.resolved, text: fmtNum(a.resolved),
        label: <span className="flex items-center gap-2"><Avatar name={name(people, a.user_id)} color={people?.get(a.user_id)?.avatar_color} size={20} />{name(people, a.user_id)}</span>,
        sub: t("· median {x}", { x: fmtMin(a.res_median) }),
      }))} />
    </ReportSection>
  );
}
