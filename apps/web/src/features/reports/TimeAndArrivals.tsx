import { useState } from "react";
import { Link } from "react-router-dom";
import { Avatar } from "../../components/ui";
import type { Person } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { Bars, InsightLine, Kpi, ReportSection, TimeChart, useChartTheme } from "./charts";
import type { HeatReport, TimeReport } from "./data";
import { xFmt } from "./Desk";
import { csvName, deltaOf, fmtHoursNum, fmtNum, fmtPct, insight } from "./lib";

const h = (min: number) => Math.round((Number(min) / 60) * 10) / 10;
const share = (b: number, m: number) => (Number(m) > 0 ? (Number(b) / Number(m)) * 100 : null);

export function TimeView({ r, range, lead, people }: { r: TimeReport; range: { from: string; to: string }; lead: boolean; people?: Map<string, Person> }) {
  const c = useChartTheme();
  const file = (s: string) => csvName(s, range.from, range.to);
  const cur = share(r.current.billable, r.current.minutes), prev = share(r.previous.billable, r.previous.minutes);
  const weekly = r.weekly.map((w) => ({ d: w.d, billable: h(w.billable), other: h(Number(w.minutes) - Number(w.billable)), share: share(w.billable, w.minutes) }));
  const kindName = (k: TimeReport["by_kind"][number]) =>
    k.kind === "ticket" ? t("Service desk tickets") : k.kind === "project" ? t("Project tasks") : k.kind === "task" ? t("Tasks outside a project") : k.name ?? t("Other");
  const who = (id: string) => people?.get(id)?.full_name ?? t("Former member");

  return (
    <div className="space-y-3">
      <div className="card flex flex-wrap items-end justify-between gap-3 p-5">
        <div>
          <InsightLine big insight={insight(t("Billable share"), cur, prev, "up", { points: true })} />
          <p className="mt-1 pl-5 text-[12.5px] text-dim">{lead ? t("Everyone's logged time.") : t("Your own logged time: managers see the whole team.")}</p>
        </div>
        {lead && <Link to="/app/time?tab=capacity" className="btn btn-ghost btn-sm no-print">{t("Capacity vs booked time")} →</Link>}
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Kpi label={t("Hours logged")} value={fmtHoursNum(h(r.current.minutes))} delta={deltaOf(r.current.minutes, r.previous.minutes, "up")} />
        <Kpi label={t("Billable hours")} value={fmtHoursNum(h(r.current.billable))} delta={deltaOf(r.current.billable, r.previous.billable, "up")} />
        <Kpi label={t("Billable share")} value={fmtPct(cur)} delta={deltaOf(cur, prev, "up", true)} />
      </div>

      <ReportSection title={t("Hours per week")} sub={t("Billable and non-billable hours, by the week they count in.")}
        csv={{ name: file("hours-per-week"), rows: [[t("Week of"), t("Billable hours"), t("Non-billable hours"), t("Billable share %")], ...weekly.map((w) => [w.d, w.billable, w.other, w.share == null ? null : Math.round(w.share)])] }}
        columns={[{ label: t("Week of") }, { label: t("Billable"), num: true }, { label: t("Non-billable"), num: true }, { label: t("Billable share"), num: true }]}
        rows={weekly.map((w) => [xFmt("day")(w.d), fmtHoursNum(w.billable), fmtHoursNum(w.other), fmtPct(w.share)])}>
        <TimeChart data={weekly} xFmt={xFmt("week")} yLabel={t("Hours")} yFmt={(n) => fmtNum(n, 1)} series={[
          { key: "billable", name: t("Billable"), color: c.s1, kind: "bar" },
          { key: "other", name: t("Non-billable"), color: c.s2, kind: "bar" },
        ]} />
        <div className="mt-5">
          <TimeChart height={160} data={weekly} xFmt={xFmt("week")} yLabel={t("Billable share")} domainMax={100} yFmt={(n) => fmtPct(n)}
            series={[{ key: "share", name: t("Billable share"), color: c.s3, kind: "line" }]} />
        </div>
      </ReportSection>

      <div className="grid gap-3 xl:grid-cols-2">
        <ReportSection title={t("By project")} sub={t("Time logged on each project's tasks.")}
          csv={{ name: file("hours-by-project"), rows: [[t("Project"), t("Hours"), t("Billable hours")], ...r.by_project.map((p) => [p.name, h(p.minutes), h(p.billable)])] }}
          columns={[{ label: t("Project") }, { label: t("Hours"), num: true }, { label: t("Billable share"), num: true }]}
          rows={r.by_project.map((p) => [p.name, fmtHoursNum(h(p.minutes)), fmtPct(share(p.billable, p.minutes))])}>
          <Bars label={t("Hours by project")} rows={r.by_project.slice(0, 10).map((p) => ({ key: p.key, label: p.name, value: Number(p.minutes), text: fmtHoursNum(h(p.minutes)) }))} />
        </ReportSection>
        <ReportSection title={t("By kind of work")} sub={t("Tickets, project tasks and each time category.")}
          csv={{ name: file("hours-by-kind"), rows: [[t("Kind"), t("Hours"), t("Billable hours")], ...r.by_kind.map((k) => [kindName(k), h(k.minutes), h(k.billable)])] }}
          columns={[{ label: t("Kind") }, { label: t("Hours"), num: true }, { label: t("Billable share"), num: true }]}
          rows={r.by_kind.map((k) => [kindName(k), fmtHoursNum(h(k.minutes)), fmtPct(share(k.billable, k.minutes))])}>
          <Bars label={t("Hours by kind of work")} rows={r.by_kind.map((k) => ({ key: `${k.kind}:${k.key}`, label: kindName(k), value: Number(k.minutes), text: fmtHoursNum(h(k.minutes)) }))} />
        </ReportSection>
      </div>

      {lead && (
        <ReportSection title={t("By person")} sub={t("Hours logged and the billable share for each person.")}
          csv={{ name: file("hours-by-person"), rows: [[t("Person"), t("Hours"), t("Billable hours")], ...r.by_person.map((p) => [who(p.key), h(p.minutes), h(p.billable)])] }}
          columns={[{ label: t("Person") }, { label: t("Hours"), num: true }, { label: t("Billable share"), num: true }]}
          rows={r.by_person.map((p) => [who(p.key), fmtHoursNum(h(p.minutes)), fmtPct(share(p.billable, p.minutes))])}>
          <Bars label={t("Hours by person")} rows={r.by_person.map((p) => ({
            key: p.key, value: Number(p.minutes), text: fmtHoursNum(h(p.minutes)), sub: t("· {x} billable", { x: fmtPct(share(p.billable, p.minutes)) }),
            label: <span className="flex items-center gap-2"><Avatar name={who(p.key)} color={people?.get(p.key)?.avatar_color} size={20} />{who(p.key)}</span>,
          }))} />
        </ReportSection>
      )}
    </div>
  );
}

const HOURS = Array.from({ length: 24 }, (_, i) => i);
export const weekdayName = (dow: number, style: "short" | "long" = "short") => new Date(2024, 0, dow).toLocaleDateString(locale(), { weekday: style }); // 1 Jan 2024 was a Monday

/** Arrivals by weekday × hour, darker = more (sequential, one hue), every cell's count readable as text. */
export function HeatmapView({ r, range }: { r: HeatReport; range: { from: string; to: string } }) {
  const c = useChartTheme();
  const [all, setAll] = useState(false);
  // open on the working day ±2 hours, like the dashboard; the rest is one click away (and always in the CSV)
  const [lo, hi] = [Math.max(0, Math.floor(Number(r.work_start ?? 9)) - 2), Math.min(23, Math.ceil(Number(r.work_end ?? 18)) - 1 + 2)];
  const shown = all ? HOURS : HOURS.filter((x) => x >= lo && x <= hi);
  const outside = r.cells.filter((x) => x.hour < lo || x.hour > hi).reduce((s, x) => s + x.n, 0);
  const get = (d: number, hr: number) => r.cells.find((x) => x.dow === d && x.hour === hr)?.n ?? 0;
  const max = Math.max(1, ...r.cells.map((x) => x.n));
  const top = [...r.cells].sort((a, b) => b.n - a.n)[0];
  const fill = (n: number) => (n ? `color-mix(in oklab, ${c.s1} ${Math.round(14 + (n / max) * 86)}%, var(--color-surface))` : c.track);
  const total = Number(r.total);
  return (
    <ReportSection title={t("When tickets arrive")} sub={t("Tickets created by weekday and hour, in the organization's time zone ({tz}).", { tz: r.timezone })}
      insight={top ? { tone: "none", text: t(top.n === 1 ? "Busiest hour: {d} {h}:00–{h2}:00, {n} ticket ({p} of arrivals)" : "Busiest hour: {d} {h}:00–{h2}:00, {n} tickets ({p} of arrivals)", {
        d: weekdayName(top.dow, "long"), h: top.hour, h2: top.hour + 1, n: top.n, p: fmtPct((top.n / total) * 100) }) } : undefined}
      csv={{ name: csvName("ticket-arrivals", range.from, range.to), rows: [[t("Weekday"), ...HOURS.map((x) => `${x}:00`)], ...[1, 2, 3, 4, 5, 6, 7].map((d) => [weekdayName(d, "long"), ...HOURS.map((x) => get(d, x))])] }}>
      {total === 0 ? <p className="py-6 text-center text-[13px] text-mute">{t("Nothing in this period.")}</p> : <>
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t("Tickets by weekday and hour")}>
          <table className={`w-full border-separate border-spacing-[2px] text-[11px] text-mute ${all ? "min-w-[640px]" : "min-w-[300px]"}`}>
            <caption className="sr-only">{t("Tickets by weekday and hour")}</caption>
            <thead><tr><td />{shown.map((x) => <th key={x} scope="col" className="font-normal tabular">{all ? (x % 3 === 0 ? x : <span className="sr-only">{x}</span>) : x}</th>)}</tr></thead>
            <tbody>
              {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                <tr key={d}>
                  <th scope="row" className="whitespace-nowrap pr-2 text-left font-normal">{weekdayName(d)}</th>
                  {shown.map((x) => {
                    const n = get(d, x);
                    return (
                      <td key={x} title={t(n === 1 ? "{d} {h}:00 — {n} ticket" : "{d} {h}:00 — {n} tickets", { d: weekdayName(d, "long"), h: x, n })}
                        className="heat-cell h-7 min-w-5 rounded-[3px] text-center align-middle" style={{ background: fill(n) }}>
                        <span className="sr-only">{n}</span>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p className="text-[12px] text-dim">
            <button className="btn btn-quiet btn-sm no-print mr-2" aria-pressed={all} onClick={() => setAll(!all)}>{all ? t("Working hours only") : t("Show all hours")}</button>
            {!all && outside > 0 && t(outside === 1 ? "{n} ticket arrived outside {a}:00–{b}:00" : "{n} tickets arrived outside {a}:00–{b}:00", { n: fmtNum(outside), a: lo, b: hi + 1 })}
          </p>
        <div className="flex items-center gap-2 text-[11.5px] text-mute" aria-hidden>
          {t("Fewer")}{[0, 0.25, 0.5, 0.75, 1].map((f) => <span key={f} className="heat-cell size-3.5 rounded-[3px]" style={{ background: f ? fill(f * max) : c.track }} />)}{t("More")}
          <span className="ml-2 tabular">{t("max {n} per hour", { n: max })}</span>
        </div>
        </div>
      </>}
    </ReportSection>
  );
}
