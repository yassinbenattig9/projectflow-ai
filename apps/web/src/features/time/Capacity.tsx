import { useMutation, useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useId, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Avatar, ErrorNote, Spinner, useToast } from "../../components/ui";
import { ticketRef, usePeople } from "../../lib/data";
import { locale, t, usePrefs } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { dayNum } from "./Week";
import { Download } from "./icons";
import { ENTRY_COLS, addDays, fmtHours, fmtPct, isoDay, itemLink, toCsv, weekOf, type Entry, type Week } from "./lib";

interface CapRow { user_id: string; week_start: string; capacity_minutes: number; logged_minutes: number; billable_minutes: number }
const h = (min: number) => Math.round(min / 6) / 10; // hours, one decimal
const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);
const num = (n: number) => n.toLocaleString(locale(), { maximumFractionDigits: 1 });

/** Leads: capacity (8h per working day minus approved leave) against logged and billable time, per person and week. */
export function CapacityTab() {
  const me = useMe();
  const toast = useToast();
  const id = useId();
  const { data: people } = usePeople(me.orgId);
  const { theme } = usePrefs();
  const c = theme === "dark"
    ? { cap: "rgba(255,255,255,.14)", logged: "#e8ecf2", billable: "#7f9ccf", grid: "rgba(255,255,255,.06)", tick: "#9aa6ba", tipBg: "#111b2a", tipLine: "rgba(255,255,255,.12)", tipFg: "#e8ecf2" }
    : { cap: "rgba(14,26,43,.12)", logged: "#0e1a2b", billable: "#3e6fd8", grid: "rgba(14,26,43,.06)", tick: "#5b6576", tipBg: "#fff", tipLine: "rgba(14,26,43,.12)", tipFg: "#0e1a2b" };

  const thisWeek = weekOf(isoDay());
  const [from, setFrom] = useState(addDays(thisWeek, -21));
  const [to, setTo] = useState(addDays(thisWeek, 6));
  const bad = to < from;

  const report = useQuery({
    queryKey: ["time", "capacity", me.orgId, from, to],
    enabled: !bad,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("capacity_report", { p_org: me.orgId, p_from: from, p_to: to });
      if (error) throw error;
      return data as CapRow[];
    },
  });

  const weeks = [...new Set((report.data ?? []).map((r) => r.week_start))].sort();
  const users = [...new Set((report.data ?? []).map((r) => r.user_id))]
    .sort((a, b) => (people?.get(a)?.full_name ?? "").localeCompare(people?.get(b)?.full_name ?? ""));
  const cell = (u: string, w: string) => report.data?.find((r) => r.user_id === u && r.week_start === w);
  const sumBy = (rows: CapRow[], k: keyof Omit<CapRow, "user_id" | "week_start">) => rows.reduce((s, r) => s + r[k], 0);
  const chart = weeks.map((w) => {
    const rows = (report.data ?? []).filter((r) => r.week_start === w);
    return { week: w, capacity: h(sumBy(rows, "capacity_minutes")), logged: h(sumBy(rows, "logged_minutes")), billable: h(sumBy(rows, "billable_minutes")) };
  });
  const team = { cap: sumBy(report.data ?? [], "capacity_minutes"), logged: sumBy(report.data ?? [], "logged_minutes"), bill: sumBy(report.data ?? [], "billable_minutes") };

  const exportCsv = useMutation({
    mutationFn: async () => {
      const all: Entry[] = [];
      for (let page = 0; ; page++) { // PostgREST caps a response at 1000 rows
        const { data, error } = await supabase.from("time_entries").select(ENTRY_COLS).eq("org_id", me.orgId)
          .gte("work_date", from).lte("work_date", to).not("ended_at", "is", null)
          .order("work_date").order("started_at").range(page * 1000, page * 1000 + 999);
        if (error) throw error;
        all.push(...(data as Entry[]));
        if (data.length < 1000) break;
      }
      const weeks = await supabase.from("timesheet_weeks").select("user_id, week_start, status").eq("org_id", me.orgId)
        .gte("week_start", weekOf(from)).lte("week_start", to);
      if (weeks.error) throw weeks.error;
      const status = new Map((weeks.data as Pick<Week, "user_id" | "week_start" | "status">[]).map((w) => [`${w.user_id}|${w.week_start}`, w.status]));
      const csv = toCsv([
        ["date", "week_start", "week_status", "person", "item_type", "reference", "title", "project", "category", "minutes", "hours", "billable", "auto_stopped", "note", "started_at", "ended_at", "link"],
        ...all.map((e) => [e.work_date, weekOf(e.work_date), status.get(`${e.user_id}|${weekOf(e.work_date)}`) ?? "draft",
          people?.get(e.user_id)?.full_name ?? e.user_id, e.ticket_id ? "ticket" : e.task_id ? "task" : "category",
          e.tickets ? ticketRef(e.tickets.number) : "", e.tickets?.title ?? e.tasks?.title ?? "", e.tasks?.projects?.title ?? "", e.time_categories?.name ?? "",
          e.minutes, h(e.minutes ?? 0), e.billable, e.auto_stopped, e.note, e.started_at, e.ended_at, itemLink(e) ? `${location.origin}${itemLink(e)}` : ""]),
      ]);
      const url = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
      const a = Object.assign(document.createElement("a"), { href: url, download: `time-${from}-to-${to}.csv` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000); // some browsers read the blob after click() returns
      return all.length;
    },
    onSuccess: (n) => toast(t(n === 1 ? "Exported {n} entry" : "Exported {n} entries", { n })),
    onError: (e) => toast(errorText(e), "bad"),
  });

  const util = fmtPct;
  const tone = (logged: number, cap: number) => { const p = pct(logged, cap); return p == null ? "text-dim" : p > 110 ? "text-warn font-semibold" : p < 60 ? "text-mute" : "text-fg"; };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="label !text-[12.5px]" htmlFor={`${id}-f`}>{t("From")}</label>
            <input id={`${id}-f`} type="date" className="field !py-2 text-[14px]" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
          </div>
          <div>
            <label className="label !text-[12.5px]" htmlFor={`${id}-t`}>{t("To")}</label>
            <input id={`${id}-t`} type="date" className="field !py-2 text-[14px]" value={to} min={from} aria-invalid={bad} onChange={(e) => e.target.value && setTo(e.target.value)} />
          </div>
        </div>
        <button className="btn btn-ghost" onClick={() => exportCsv.mutate()} disabled={bad || exportCsv.isPending}>
          {exportCsv.isPending ? <Spinner /> : <Download size={15} />}{t("Export entries (CSV)")}
        </button>
      </div>
      {bad && <p role="alert" className="text-[13.5px] text-bad">{t("The end date is before the start date.")}</p>}
      <ErrorNote error={report.error} />

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        {[
          { label: t("Team utilisation"), value: util(team.logged, team.cap), hint: t("{a} logged of {b} capacity", { a: fmtHours(team.logged), b: fmtHours(team.cap) }) },
          { label: t("Billable share"), value: fmtPct(team.bill, team.logged), hint: t("{a} billable", { a: fmtHours(team.bill) }) },
          { label: t("Free capacity"), value: fmtHours(Math.max(0, team.cap - team.logged)), hint: t("Capacity not yet logged in this range") },
        ].map((k) => (
          <div key={k.label} className="card p-5">
            <p className="eyebrow">{k.label}</p>
            {report.isPending ? <div className="skeleton mt-2 h-9 w-24" /> : <p className="mt-1 text-[30px] font-medium tracking-[-0.03em] tabular">{k.value}</p>}
            <p className="text-[13px] text-mute">{k.hint}</p>
          </div>
        ))}
      </div>

      <section className="card p-5" aria-labelledby={`${id}-ch`}>
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
          <h3 id={`${id}-ch`} className="text-[16px] font-medium">{t("Team hours per week")}</h3>
          <span className="flex gap-4 text-[12px] text-mute">
            {([["cap", t("Capacity")], ["logged", t("Logged")], ["billable", t("Billable")]] as const).map(([k, label]) => (
              <span key={k} className="flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: c[k] }} aria-hidden />{label}</span>
            ))}
          </span>
        </div>
        <div className="h-[220px]" role="img" aria-label={chart.map((x) => t("Week of {w}: {l} logged of {c}", { w: dayNum(x.week), l: fmtHours(x.logged * 60), c: fmtHours(x.capacity * 60) })).join(". ")}>
          {chart.length > 0 && (
            <ResponsiveContainer>
              <BarChart data={chart} margin={{ left: -20, right: 4, top: 4 }} barGap={2}>
                <CartesianGrid stroke={c.grid} vertical={false} />
                <XAxis dataKey="week" tickFormatter={(w: string) => dayNum(w)} tick={{ fill: c.tick, fontSize: 11 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: c.tick, fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => num(v)} />
                <Tooltip cursor={{ fill: c.grid }} contentStyle={{ background: c.tipBg, border: `1px solid ${c.tipLine}`, borderRadius: 12, fontSize: 12, color: c.tipFg }}
                  labelFormatter={(w) => t("Week of {w}", { w: dayNum(String(w)) })} formatter={(v) => fmtHours(Number(v) * 60)} />
                <Bar dataKey="capacity" name={t("Capacity")} fill={c.cap} radius={[4, 4, 0, 0]} />
                <Bar dataKey="logged" name={t("Logged")} fill={c.logged} radius={[4, 4, 0, 0]} />
                <Bar dataKey="billable" name={t("Billable")} fill={c.billable} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </div>
      </section>

      <div className="card overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-[14px]">
          <caption className="sr-only">{t("Utilisation per person and week")}</caption>
          <thead>
            <tr className="border-b border-line text-[12.5px] text-mute">
              <th scope="col" className="px-4 py-3 text-left font-medium">{t("Person")}</th>
              {weeks.map((w) => <th key={w} scope="col" className="px-2 py-3 text-right font-medium">{dayNum(w)}</th>)}
              <th scope="col" className="px-2 py-3 text-right font-medium">{t("Logged / capacity")}</th>
              <th scope="col" className="px-4 py-3 text-right font-medium">{t("Billable")}</th>
            </tr>
          </thead>
          <tbody>
            {report.isPending ? <tr><td colSpan={weeks.length + 3} className="p-4"><div className="skeleton h-28" /></td></tr> : users.map((u) => {
              const rows = (report.data ?? []).filter((r) => r.user_id === u);
              const cap = sumBy(rows, "capacity_minutes"), logged = sumBy(rows, "logged_minutes"), bill = sumBy(rows, "billable_minutes");
              const p = people?.get(u);
              return (
                <tr key={u} className="border-b border-line last:border-0">
                  <th scope="row" className="px-4 py-2.5 text-left font-normal">
                    <span className="flex items-center gap-2.5"><Avatar name={p?.full_name} color={p?.avatar_color} size={24} /><span className="truncate">{p?.full_name ?? t("Former member")}</span></span>
                  </th>
                  {weeks.map((w) => {
                    const x = cell(u, w);
                    return (
                      <td key={w} className="px-2 text-right tabular" title={x ? t("{a} logged of {b} capacity", { a: fmtHours(x.logged_minutes), b: fmtHours(x.capacity_minutes) }) : undefined}>
                        <span className={clsx("block", x && tone(x.logged_minutes, x.capacity_minutes))}>{x ? util(x.logged_minutes, x.capacity_minutes) : "–"}</span>
                        <span className="block whitespace-nowrap text-[11.5px] text-dim">{x ? `${num(h(x.logged_minutes))} / ${fmtHours(x.capacity_minutes)}` : ""}</span>
                      </td>
                    );
                  })}
                  <td className="px-2 text-right tabular"><span className={clsx("font-medium", tone(logged, cap))}>{util(logged, cap)}</span> <span className="whitespace-nowrap text-[12px] text-dim">{num(h(logged))} / {fmtHours(cap)}</span></td>
                  <td className="px-4 text-right tabular text-mute">{fmtPct(bill, logged)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[12.5px] text-dim">{t("Capacity counts each person's contracted hours on working days, up to today, minus public holidays and approved leave. Only people who keep timesheets are listed. Over 110% is in bold.")}</p>
    </div>
  );
}
