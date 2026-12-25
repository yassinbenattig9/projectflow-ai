import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Lock } from "../../components/icons";
import { ErrorNote, Spinner, useToast } from "../../components/ui";
import { usePeople } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { Elapsed } from "./TimeTracker";
import { ChevronLeft, ChevronRight, Stop } from "./icons";
import { ItemPicker } from "./Picker";
import { ENTRY_COLS, WEEK_STATUS, addDays, fmtPct, hm, isWeekend, isoDay, isoWeekday, itemFromKey, itemKey, itemLabel, itemLink, parseDay, parseDuration, useLeaveDays,
  useElsewhere, useHolidays, useOrgWork, useRunning, useTimeLive, useTimer, weekDays, weekOf, type Entry, type Item, type OrgWork, type Week } from "./lib";

export const dayName = (iso: string, style: "short" | "long" = "short") => parseDay(iso).toLocaleDateString(locale(), { weekday: style });
export const dayNum = (iso: string) => parseDay(iso).toLocaleDateString(locale(), { day: "numeric", month: "short" });

export function WeekStatusPill({ status }: { status: Week["status"] | undefined }) {
  const s = WEEK_STATUS[status ?? "draft"];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12px] font-medium">
      <span className="size-1.5 rounded-full" style={{ background: s.tone }} aria-hidden />{s.label()}
    </span>
  );
}

export function WeekNav({ week, setWeek }: { week: string; setWeek: (w: string) => void }) {
  const current = weekOf(isoDay());
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <button className="btn btn-ghost btn-sm !px-2" onClick={() => setWeek(addDays(week, -7))} aria-label={t("Previous week")} title={t("Previous week")}><ChevronLeft size={15} /></button>
      <button className="btn btn-ghost btn-sm !px-2" onClick={() => setWeek(addDays(week, 7))} aria-label={t("Next week")} title={t("Next week")}><ChevronRight size={15} /></button>
      <h2 className="mx-1.5 text-[16px] font-medium tabular" aria-live="polite">{dayNum(week)} – {dayNum(addDays(week, 6))}</h2>
      {week !== current && <button className="btn btn-quiet btn-sm" onClick={() => setWeek(current)}>{t("This week")}</button>}
    </div>
  );
}

interface Row { key: string; item: Item; label: string; to?: string; billable: boolean | "mixed" }

/** "Leave" / "½ leave" under a day, for the person's approved leave. */
export function LeaveMark({ half }: { half: boolean | undefined }) {
  if (half === undefined) return null;
  return <span className="block text-[11px] font-medium text-warn">{half ? t("½ leave") : t("Leave")}</span>;
}

/** A public holiday's name under a day. */
export function HolidayMark({ name }: { name: string | undefined }) {
  if (!name) return null;
  return <span className="block max-w-[5rem] truncate text-[11px] font-medium text-mute" title={name}>{name}</span>;
}

/** Working-time target for a week: the person's contracted hours on working days, minus holidays and approved leave. */
export function weekTarget(days: string[], work: OrgWork | undefined, userId: string, leave: (d: string) => boolean | undefined, holidays: Map<string, string> | undefined) {
  if (!work) return null;
  const day = work.minutesFor(userId);
  return days.reduce((s, d) => {
    if (!work.days.has(isoWeekday(d)) || holidays?.has(d)) return s;
    const l = leave(d);
    return s + (l === undefined ? day : l ? day / 2 : 0);
  }, 0);
}

/** One editable day cell: type 1.5, 1:30 or 1h30 (bare numbers are hours); commits on blur or Enter. */
function Cell({ value, label, disabled, onCommit, onBad, errorId }: {
  value: number; label: string; disabled: boolean; errorId: string; onCommit: (m: number) => void; onBad: (bad: boolean) => void;
}) {
  const shown = value ? hm(value) : "";
  const [v, setV] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => setV(shown), [shown]);
  const flag = (b: boolean) => { setBad(b); onBad(b); };
  const commit = () => {
    if (v === shown) return bad && flag(false);
    const m = v.trim() === "" ? 0 : parseDuration(v, "h");
    if (m == null) return flag(true);
    if (bad) flag(false);
    if (m !== value) onCommit(m);
  };
  return (
    <input aria-label={label} aria-invalid={bad} aria-describedby={bad ? errorId : undefined}
      className={clsx("tabular h-9 w-full min-w-[3.4rem] rounded-lg border bg-transparent px-1 text-center text-[14px] outline-none transition-colors",
        "focus:border-focus focus:bg-surface focus:shadow-[0_0_0_3px_rgb(255_79_109/.18)] disabled:cursor-not-allowed",
        bad ? "border-bad text-bad" : "border-transparent hover:border-line-strong")}
      disabled={disabled} inputMode="decimal" value={v} placeholder={disabled ? "" : "–"}
      onChange={(e) => setV(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { setV(shown); if (bad) flag(false); } }} />
  );
}

export function MyWeek({ week, setWeek }: { week: string; setWeek: (w: string) => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  useTimeLive(me.id);
  const { data: people } = usePeople(me.orgId);
  const days = weekDays(week);
  const today = isoDay();
  const work = useOrgWork(me.orgId);
  const leaveDays = useLeaveDays(me.orgId, week, days[6]!);
  const leave = (d: string) => leaveDays.data?.get(`${me.id}|${d}`);
  const holidays = useHolidays(me.orgId, week, days[6]!);

  const entries = useQuery({
    queryKey: ["time", "week", me.orgId, me.id, week],
    queryFn: async () => {
      const { data, error } = await supabase.from("time_entries").select(ENTRY_COLS).eq("org_id", me.orgId).eq("user_id", me.id).gte("work_date", week).lte("work_date", days[6]!);
      if (error) throw error;
      return data as Entry[];
    },
  });
  const status = useQuery({
    queryKey: ["time", "weekrow", me.orgId, me.id, week],
    queryFn: async () => {
      const { data, error } = await supabase.from("timesheet_weeks").select("*").eq("org_id", me.orgId).eq("user_id", me.id).eq("week_start", week).maybeSingle();
      if (error) throw error;
      return data as Week | null;
    },
  });
  const running = useRunning(me.id);
  const elsewhere = useElsewhere();
  const { stop } = useTimer(me.orgId);
  const [extra, setExtra] = useState<Row[]>([]);
  const [badCells, setBadCells] = useState<string[]>([]);
  const [confirmPartial, setConfirmPartial] = useState(false);
  useEffect(() => { setExtra([]); setConfirmPartial(false); }, [week]);

  const { rows, cells, runningKey } = useMemo(() => {
    const rows = new Map<string, Row>();
    const cells = new Map<string, number>();
    let runningKey: string | null = null;
    for (const e of entries.data ?? []) {
      const key = itemKey(e);
      const r = rows.get(key);
      if (!r) rows.set(key, { key, item: itemFromKey(key), label: itemLabel(e), to: itemLink(e), billable: e.billable });
      else if (r.billable !== e.billable) r.billable = "mixed";
      cells.set(`${key}|${e.work_date}`, (cells.get(`${key}|${e.work_date}`) ?? 0) + (e.minutes ?? 0));
      if (e.ended_at == null) runningKey = `${key}|${e.work_date}`;
    }
    for (const r of extra) if (!rows.has(r.key)) rows.set(r.key, r);
    return { rows: [...rows.values()], cells, runningKey };
  }, [entries.data, extra]);

  const refresh = () => qc.invalidateQueries({ queryKey: ["time"] });
  const setCell = useMutation({
    mutationFn: async ({ row, day, minutes }: { row: Row; day: string; minutes: number }) => {
      const { error } = await supabase.rpc("set_time_cell", {
        p_org: me.orgId, p_day: day, p_minutes: minutes, p_task: row.item.task_id, p_ticket: row.item.ticket_id, p_category: row.item.category_id,
        p_billable: row.billable !== false,
      });
      if (error) throw error;
    },
    onSettled: refresh,
    onError: (e) => toast(errorText(e), "bad"),
  });
  const setBillable = useMutation({
    mutationFn: async ({ row, billable }: { row: Row; billable: boolean }) => {
      setExtra((x) => x.map((r) => (r.key === row.key ? { ...r, billable } : r)));
      const col = row.item.task_id ? "task_id" : row.item.ticket_id ? "ticket_id" : "category_id";
      const { error } = await supabase.from("time_entries").update({ billable }).eq("org_id", me.orgId).eq("user_id", me.id).eq(col, row.item[col]!)
        .gte("work_date", week).lte("work_date", days[6]!);
      if (error) throw error;
    },
    onSettled: refresh,
    onError: (e) => toast(errorText(e), "bad"),
  });
  const submit = useMutation({
    mutationFn: async (action: "submit" | "withdraw") => {
      const { error } = await supabase.rpc(action === "submit" ? "submit_timesheet" : "withdraw_timesheet", { p_org: me.orgId, p_week: week });
      if (error) throw error;
      return action;
    },
    onSuccess: (a) => { setConfirmPartial(false); refresh(); toast(a === "submit" ? t("Week submitted for approval") : t("Week withdrawn: you can edit it again")); },
    onError: (e) => toast(errorText(e), "bad"),
  });

  const st = status.data?.status ?? "draft";
  const locked = st === "submitted" || st === "approved";
  const dayTotal = (d: string) => rows.reduce((s, r) => s + (cells.get(`${r.key}|${d}`) ?? 0), 0);
  const rowTotal = (r: Row) => days.reduce((s, d) => s + (cells.get(`${r.key}|${d}`) ?? 0), 0);
  const total = days.reduce((s, d) => s + dayTotal(d), 0);
  const billable = (entries.data ?? []).filter((e) => e.billable).reduce((s, e) => s + (e.minutes ?? 0), 0);
  const target = weekTarget(days, work.data, me.id, leave, holidays.data);
  const decider = status.data?.decided_by ? people?.get(status.data.decided_by)?.full_name : null;
  // working days still ahead in this week: submitting now is allowed, but worth a second look
  const ahead = days.filter((d) => d > today && work.data?.days.has(isoWeekday(d)) && !holidays.data?.has(d) && leave(d) !== false);
  const errorId = "time-cell-error";

  const trySubmit = () => (ahead.length && !confirmPartial ? setConfirmPartial(true) : submit.mutate("submit"));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <WeekNav week={week} setWeek={setWeek} />
        <div className="flex items-center gap-2">
          <WeekStatusPill status={st} />
          {st === "submitted" ? (
            <button className="btn btn-ghost btn-sm" onClick={() => submit.mutate("withdraw")} disabled={submit.isPending}>{t("Withdraw")}</button>
          ) : st !== "approved" && (
            <button className="btn btn-solid btn-sm" onClick={trySubmit} disabled={submit.isPending || runningKey != null} aria-describedby={runningKey ? "time-run-note" : undefined}>
              {submit.isPending && <Spinner size={12} />}{st === "rejected" ? t("Resubmit week") : t("Submit week")}
            </button>
          )}
        </div>
      </div>

      {confirmPartial && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-warn/40 bg-warn/10 px-4 py-3 text-[14px]">
          <p className="min-w-0 flex-1">{t(ahead.length > 1 ? "{n} working days of this week are still ahead. Submit it now anyway?" : "{n} working day of this week is still ahead. Submit it now anyway?", { n: ahead.length })}</p>
          <button className="btn btn-solid btn-sm" onClick={() => submit.mutate("submit")} disabled={submit.isPending}>{t("Submit anyway")}</button>
          <button className="btn btn-quiet btn-sm" onClick={() => setConfirmPartial(false)}>{t("Keep editing")}</button>
        </div>
      )}
      {st === "rejected" && status.data?.comment && (
        <p role="status" className="rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-[14px]">
          <span className="font-medium">{t("Returned by {name}:", { name: decider ?? t("a lead") })}</span> {status.data.comment}
        </p>
      )}
      {locked && (
        <p className="flex items-center gap-2 text-[13.5px] text-mute"><Lock size={14} />
          {st === "approved" ? t("Approved by {name}. This week is read-only.", { name: decider ?? t("a lead") }) : t("Waiting for approval. Withdraw the week to change it.")}
        </p>
      )}

      {running.data && (
        <div className="navy flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3">
          <span className="size-2 rounded-full bg-ok" aria-hidden />
          <span id="time-run-note" className="min-w-0 flex-1 truncate text-[14px]">{t("Timer running on {x}", { x: itemLabel(running.data) })}{elsewhere(running.data) && ` (${elsewhere(running.data)})`}</span>
          <Elapsed since={running.data.started_at} className="text-[18px] font-medium" />
          <button className="btn btn-solid btn-sm" onClick={() => stop.mutate()} disabled={stop.isPending}><Stop size={12} />{t("Stop")}</button>
        </div>
      )}

      <ErrorNote error={entries.error ?? status.error} />
      {badCells.length > 0 && (
        <p id={errorId} role="alert" className="rounded-xl border border-bad/30 bg-bad/10 px-4 py-2.5 text-[14px] text-bad">
          {t("{cell}: type hours like 1.5, 1:30 or 1h30.", { cell: badCells[badCells.length - 1]! })}
        </p>
      )}
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[820px] border-collapse text-[14px]">
          <caption className="sr-only">{t("Hours per item and day")}</caption>
          <thead>
            <tr className="border-b border-line text-[12.5px] text-mute">
              <th scope="col" className="sticky left-0 z-10 bg-surface px-3 py-3 text-left font-medium sm:px-4">{t("Item")}</th>
              <th scope="col" className="w-[4.5rem] px-1 py-3 text-center font-medium">{t("Billable")}</th>
              {days.map((d) => (
                <th key={d} scope="col" className={clsx("w-[4.4rem] px-1 py-3 text-center font-medium", isWeekend(d) && "text-dim", d === today && "text-fg")}>
                  <span className="block">{dayName(d)}</span><span className={clsx("block text-[11.5px]", d === today ? "text-rose-ink" : "text-dim")}>{dayNum(d)}</span>
                  <LeaveMark half={leave(d)} /><HolidayMark name={holidays.data?.get(d)} />
                </th>
              ))}
              <th scope="col" className="w-[5rem] px-4 py-3 text-right font-medium">{t("Total")}</th>
            </tr>
          </thead>
          <tbody>
            {entries.isPending ? (
              <tr><td colSpan={10} className="p-4"><div className="skeleton h-24" /></td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={10} className="py-10 text-mute">
                <p className="sticky left-0 w-[min(100%,calc(100vw-3rem))] px-4 text-center">{locked ? t("Nothing was logged this week.") : t("Nothing logged this week yet. Add a row, or start a timer from a ticket.")}</p>
              </td></tr>
            ) : rows.map((r) => (
              <tr key={r.key} className="border-b border-line last:border-0">
                <th scope="row" className="sticky left-0 z-10 max-w-[11rem] bg-surface px-3 py-1.5 text-left font-normal sm:max-w-[18rem] sm:px-4">
                  {r.to ? <Link to={r.to} className="block truncate hover:underline" title={r.label}>{r.label}</Link> : <span className="block truncate" title={r.label}>{r.label}</span>}
                </th>
                <td className="px-1 text-center">
                  <input type="checkbox" className="size-4 accent-[var(--color-rose)]" aria-label={t("{item} is billable", { item: r.label })}
                    checked={r.billable === true} ref={(el) => { if (el) el.indeterminate = r.billable === "mixed"; }}
                    disabled={locked || setBillable.isPending} onChange={(e) => setBillable.mutate({ row: r, billable: e.target.checked })} />
                </td>
                {days.map((d) => {
                  const k = `${r.key}|${d}`;
                  const label = t("{item}, {day}", { item: r.label, day: `${dayName(d, "long")} ${dayNum(d)}` });
                  return (
                    <td key={d} className={clsx("px-0.5 py-1", (isWeekend(d) || holidays.data?.has(d)) && "bg-fg/[.025]")}>
                      {runningKey === k ? (
                        <span className="flex h-9 items-center justify-center gap-1.5 text-[14px] font-medium tabular" title={t("A timer is running here")}>
                          <span className="size-1.5 animate-pulse rounded-full bg-ok motion-reduce:animate-none" aria-hidden />
                          {cells.get(k) ? hm(cells.get(k)!) : ""}<span className="sr-only">{t("A timer is running here")}</span>
                        </span>
                      ) : (
                        <Cell value={cells.get(k) ?? 0} disabled={locked} label={label} errorId={errorId}
                          onBad={(b) => setBadCells((x) => (b ? [...x.filter((y) => y !== label), label] : x.filter((y) => y !== label)))}
                          onCommit={(minutes) => setCell.mutate({ row: r, day: d, minutes })} />
                      )}
                    </td>
                  );
                })}
                <td className="px-4 text-right font-medium tabular">{hm(rowTotal(r))}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-line-strong text-[13px]">
              <th scope="row" className="sticky left-0 z-10 bg-surface px-3 py-3 text-left font-medium sm:px-4">{t("Day total")}</th>
              <td />
              {days.map((d) => <td key={d} className={clsx("py-3 text-center tabular", dayTotal(d) > 600 ? "font-semibold text-warn" : "text-mute")}>{dayTotal(d) ? hm(dayTotal(d)) : "–"}</td>)}
              <td className="px-4 py-3 text-right text-[15px] font-semibold tabular">{hm(total)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        {!locked ? (
          <ItemPicker exclude={new Set(rows.map((r) => r.key))}
            onPick={(p) => setExtra((x) => [...x, { key: p.key, item: p.item, label: p.label, to: itemLink(p.item), billable: p.billable }])} />
        ) : <span />}
        <p className="text-[13px] text-mute">
          {target != null && t("{x} of {target} expected", { x: hm(total), target: hm(target) })}
          {total > 0 && <> · {t("{b} billable", { b: fmtPct(billable, total) })}</>}
        </p>
      </div>
    </div>
  );
}
