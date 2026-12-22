import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Fragment, useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Check, Plus } from "../../components/icons";
import { Avatar, ErrorNote, Spinner, useToast } from "../../components/ui";
import { useLive, usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { HolidayMark, LeaveMark, WeekNav, WeekStatusPill, dayName, dayNum, weekTarget } from "./Week";
import { ENTRY_COLS, fmtPct, hm, isWeekend, itemLabel, itemLink, parseDay, useCategories, useHolidays, useLeaveDays, useOrgWork, weekDays, type Entry, type Week } from "./lib";
import { locale } from "../../lib/prefs";

/** Leads: every week waiting for a decision, everyone's week at a glance, the entries behind it, approve or return. */
export function TeamWeek({ week, setWeek }: { week: string; setWeek: (w: string) => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: people } = usePeople(me.orgId);
  const days = weekDays(week);
  const work = useOrgWork(me.orgId);
  const leave = useLeaveDays(me.orgId, week, days[6]!);
  const holidays = useHolidays(me.orgId, week, days[6]!);
  useLive("timesheet_weeks", [["time", "team"], ["time", "waiting"]], `org_id=eq.${me.orgId}`);
  useLive("time_entries", [["time", "team"]], `org_id=eq.${me.orgId}`);

  const data = useQuery({
    queryKey: ["time", "team", me.orgId, week],
    queryFn: async () => {
      const [e, w] = await Promise.all([
        supabase.from("time_entries").select(ENTRY_COLS).eq("org_id", me.orgId).gte("work_date", week).lte("work_date", days[6]!).order("work_date").order("started_at"),
        supabase.from("timesheet_weeks").select("*").eq("org_id", me.orgId).eq("week_start", week),
      ]);
      if (e.error) throw e.error;
      if (w.error) throw w.error;
      return { entries: e.data as Entry[], weeks: w.data as Week[] };
    },
  });
  const waiting = useQuery({
    queryKey: ["time", "waiting", me.orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from("timesheet_weeks").select("id, user_id, week_start").eq("org_id", me.orgId).eq("status", "submitted")
        .neq("user_id", me.id).order("week_start");
      if (error) throw error;
      return data as Pick<Week, "id" | "user_id" | "week_start">[];
    },
  });
  const [open, setOpen] = useState<string | null>(null);
  const [returning, setReturning] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const decide = useMutation({
    mutationFn: async ({ id, approve }: { id: string; approve: boolean }) => {
      const { error } = await supabase.rpc("decide_timesheet", { p_id: id, p_approve: approve, p_comment: approve ? null : comment });
      if (error) throw error;
      return approve;
    },
    onSuccess: (approve) => { qc.invalidateQueries({ queryKey: ["time"] }); setReturning(null); setComment(""); toast(approve ? t("Week approved") : t("Week returned with your comment")); },
    onError: (e) => toast(errorText(e), "bad"),
  });
  const formId = useId();

  const staff = [...(people?.values() ?? [])].filter((p) => p.role !== "requester").sort((a, b) => a.full_name.localeCompare(b.full_name));
  const of = (uid: string, d?: string, billableOnly = false) => (data.data?.entries ?? [])
    .filter((e) => e.user_id === uid && (!d || e.work_date === d) && (!billableOnly || e.billable)).reduce((s, e) => s + (e.minutes ?? 0), 0);
  const submitReturn = (e: FormEvent, id: string) => { e.preventDefault(); if (comment.trim()) decide.mutate({ id, approve: false }); };
  const cols = days.length + 6;

  return (
    <div className="space-y-4">
      <section aria-labelledby={`${formId}-w`} className="card p-4 sm:p-5">
        <h3 id={`${formId}-w`} className="text-[15px] font-medium">
          {waiting.data?.length ? t(waiting.data.length > 1 ? "{n} weeks waiting for you" : "{n} week waiting for you", { n: waiting.data.length }) : t("Nothing waiting for approval")}
        </h3>
        {(waiting.data?.length ?? 0) > 0 && (
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {waiting.data!.map((w) => (
              <li key={w.id}>
                <button onClick={() => { setWeek(w.week_start); setOpen(w.user_id); }} aria-current={w.week_start === week ? "true" : undefined}
                  className={clsx("flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-[13px]", w.week_start === week ? "border-ink" : "border-line hover:border-line-strong")}>
                  <Avatar name={people?.get(w.user_id)?.full_name} color={people?.get(w.user_id)?.avatar_color} size={22} />
                  {t("{name} · week of {d}", { name: people?.get(w.user_id)?.full_name.split(" ")[0] ?? "", d: dayNum(w.week_start) })}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <WeekNav week={week} setWeek={setWeek} />
      <ErrorNote error={data.error ?? waiting.error} />
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[900px] border-collapse text-[14px]">
          <caption className="sr-only">{t("Team timesheets")}</caption>
          <thead>
            <tr className="border-b border-line text-[12.5px] text-mute">
              <th scope="col" className="sticky left-0 z-10 bg-surface px-3 py-3 text-left font-medium sm:px-4">{t("Person")}</th>
              <th scope="col" className="px-2 py-3 text-left font-medium">{t("Status")}</th>
              {days.map((d) => <th key={d} scope="col" className={clsx("px-1 py-3 text-center font-medium", isWeekend(d) && "text-dim")} title={dayNum(d)}>{dayName(d)}<HolidayMark name={holidays.data?.get(d)} /></th>)}
              <th scope="col" className="px-2 py-3 text-right font-medium">{t("Total")}</th>
              <th scope="col" className="px-2 py-3 text-right font-medium">{t("Billable")}</th>
              <th scope="col" className="px-3 py-3 text-right font-medium sm:px-4"><span className="sr-only">{t("Actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {data.isPending ? <tr><td colSpan={cols} className="p-4"><div className="skeleton h-32" /></td></tr> : staff.map((p) => {
              const w = data.data?.weeks.find((x) => x.user_id === p.id);
              const total = of(p.id);
              const target = weekTarget(days, work.data, p.id, (d) => leave.data?.get(`${p.id}|${d}`), holidays.data);
              const own = p.id === me.id;
              const mine = (data.data?.entries ?? []).filter((e) => e.user_id === p.id);
              const expanded = open === p.id;
              return (
                <Fragment key={p.id}>
                  <tr className="border-b border-line">
                    <th scope="row" className="sticky left-0 z-10 bg-surface px-3 py-2 text-left font-normal sm:px-4">
                      <button className="flex max-w-[12rem] items-center gap-2.5 rounded-lg text-left disabled:cursor-default" disabled={!mine.length}
                        aria-expanded={expanded} aria-controls={`${formId}-d-${p.id}`} onClick={() => setOpen(expanded ? null : p.id)}
                        title={mine.length ? t("Show entries") : undefined}>
                        <Avatar name={p.full_name} color={p.avatar_color} size={26} />
                        <span className="min-w-0">
                          <span className="block truncate">{p.full_name}</span>
                          {mine.length > 0 && <span className="block text-[11.5px] text-mute">{expanded ? t("Hide entries") : t(mine.length > 1 ? "{n} entries" : "{n} entry", { n: mine.length })}</span>}
                        </span>
                      </button>
                    </th>
                    <td className="px-2"><WeekStatusPill status={w?.status} /></td>
                    {days.map((d) => (
                      <td key={d} className={clsx("px-1 text-center tabular text-mute", isWeekend(d) && "bg-fg/[.025]")}>
                        {of(p.id, d) ? hm(of(p.id, d)) : "–"}<LeaveMark half={leave.data?.get(`${p.id}|${d}`)} />
                      </td>
                    ))}
                    <td className="px-2 text-right tabular">
                      <span className="font-medium">{hm(total)}</span>
                      {target != null && <span className="block text-[11.5px] text-dim">{t("of {x}", { x: hm(target) })}</span>}
                    </td>
                    <td className="px-2 text-right tabular text-mute">{total ? fmtPct(of(p.id, undefined, true), total) : "–"}</td>
                    <td className="px-3 py-2 text-right sm:px-4">
                      {w && !own && (w.status === "submitted" || w.status === "approved") && (
                        <span className="flex justify-end gap-1.5">
                          {w.status === "submitted" && (
                            <button className="btn btn-solid btn-sm" disabled={decide.isPending} onClick={() => decide.mutate({ id: w.id, approve: true })}>
                              <Check size={13} />{t("Approve")}
                            </button>
                          )}
                          <button className="btn btn-ghost btn-sm" aria-expanded={returning === w.id} aria-controls={`${formId}-${w.id}`}
                            onClick={() => { setReturning(returning === w.id ? null : w.id); setComment(""); }}>
                            {w.status === "approved" ? t("Reopen") : t("Return")}
                          </button>
                        </span>
                      )}
                      {own && w?.status === "submitted" && <span className="text-[12.5px] text-dim">{t("Another lead approves yours")}</span>}
                    </td>
                  </tr>
                  {expanded && (
                    <tr id={`${formId}-d-${p.id}`} className="border-b border-line bg-fg/[.025]">
                      <td colSpan={cols} className="px-3 py-3 sm:px-4">
                        <table className="w-full text-[13.5px]">
                          <caption className="sr-only">{t("Entries of {name}", { name: p.full_name })}</caption>
                          <thead><tr className="text-left text-[12px] text-mute">
                            <th scope="col" className="py-1 pr-3 font-medium">{t("Day")}</th>
                            <th scope="col" className="py-1 pr-3 font-medium">{t("Item")}</th>
                            <th scope="col" className="py-1 pr-3 text-right font-medium">{t("Duration")}</th>
                            <th scope="col" className="py-1 pr-3 font-medium">{t("Billable")}</th>
                            <th scope="col" className="py-1 font-medium">{t("Note")}</th>
                          </tr></thead>
                          <tbody>
                            {mine.map((e) => {
                              const to = itemLink(e);
                              return (
                                <tr key={e.id} className="border-t border-line align-top">
                                  <td className="whitespace-nowrap py-1.5 pr-3 text-mute">{dayName(e.work_date)} {dayNum(e.work_date)}</td>
                                  <td className="max-w-[20rem] py-1.5 pr-3">{to ? <Link to={to} className="hover:underline">{itemLabel(e)}</Link> : itemLabel(e)}</td>
                                  <td className="py-1.5 pr-3 text-right font-medium tabular">{e.minutes == null ? t("running") : hm(e.minutes)}</td>
                                  <td className="py-1.5 pr-3">{e.billable ? t("Yes") : t("No")}</td>
                                  <td className="py-1.5 text-mute">{e.auto_stopped && <span className="mr-1.5 font-medium text-warn">{t("Stopped at 10h")}</span>}{e.note}</td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                  {returning === w?.id && w && (
                    <tr className="border-b border-line bg-fg/[.025]">
                      <td colSpan={cols} className="px-3 py-3 sm:px-4">
                        <form id={`${formId}-${w.id}`} onSubmit={(e) => submitReturn(e, w.id)} className="flex flex-wrap items-end gap-2">
                          <label className="min-w-[14rem] flex-1">
                            <span className="label !text-[12.5px]">{t("What should {name} fix?", { name: p.full_name.split(" ")[0]! })}</span>
                            <input className="field !py-2 text-[14px]" autoFocus required maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
                          </label>
                          <button className="btn btn-solid btn-sm" disabled={!comment.trim() || decide.isPending}>{decide.isPending && <Spinner size={12} />}{t("Return the week")}</button>
                          <button type="button" className="btn btn-quiet btn-sm" onClick={() => setReturning(null)}>{t("Cancel")}</button>
                        </form>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Categories orgId={me.orgId} />
        <WorkingTime orgId={me.orgId} />
      </div>
      <Holidays orgId={me.orgId} />
    </div>
  );
}

/** Leads manage the kinds of non-ticket time (meetings, training…). Used categories are retired, not deleted. */
function Categories({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const id = useId();
  const cats = useCategories(orgId);
  const [name, setName] = useState("");
  const [billable, setBillable] = useState(false);
  const save = useMutation({
    mutationFn: async (op: { kind: "add" } | { kind: "patch"; id: string; patch: { billable?: boolean; is_active?: boolean } }) => {
      const { error } = op.kind === "add"
        ? await supabase.from("time_categories").insert({ org_id: orgId, name: name.trim(), billable })
        : await supabase.from("time_categories").update(op.patch).eq("id", op.id);
      if (error) throw error;
      return op.kind;
    },
    onSuccess: (k) => { qc.invalidateQueries({ queryKey: ["time", "categories"] }); if (k === "add") { setName(""); setBillable(false); toast(t("Category added")); } },
    onError: (e) => toast(errorText(e), "bad"),
  });
  return (
    <section aria-labelledby={`${id}-h`} className="card p-4 sm:p-5">
      <h3 id={`${id}-h`} className="text-[15px] font-medium">{t("Kinds of other time")}</h3>
      <p className="mt-0.5 text-[13px] text-mute">{t("Time that isn't a ticket or a task. People pick these in “Add a row”.")}</p>
      <ErrorNote error={cats.error} />
      <ul className="mt-3 divide-y divide-line">
        {(cats.data ?? []).map((c) => (
          <li key={c.id} className={clsx("flex flex-wrap items-center gap-3 py-2 text-[14px]", !c.is_active && "text-dim")}>
            <span className="min-w-0 flex-1 truncate">{c.name}{!c.is_active && <span className="ml-2 text-[12px]">({t("retired")})</span>}</span>
            <label className="flex items-center gap-1.5 text-[13px]">
              <input type="checkbox" className="size-4 accent-[var(--color-rose)]" checked={c.billable} disabled={save.isPending}
                onChange={(e) => save.mutate({ kind: "patch", id: c.id, patch: { billable: e.target.checked } })} />
              {t("Billable by default")}
            </label>
            <button className="btn btn-quiet btn-sm" disabled={save.isPending} onClick={() => save.mutate({ kind: "patch", id: c.id, patch: { is_active: !c.is_active } })}>
              {c.is_active ? t("Retire") : t("Restore")}
            </button>
          </li>
        ))}
      </ul>
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim().length >= 2) save.mutate({ kind: "add" }); }}>
        <label className="min-w-[12rem] flex-1">
          <span className="label !text-[12.5px]">{t("New category")}</span>
          <input className="field !py-2 text-[14px]" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("e.g. Training")} />
        </label>
        <label className="flex h-10 items-center gap-1.5 text-[13px]">
          <input type="checkbox" className="size-4 accent-[var(--color-rose)]" checked={billable} onChange={(e) => setBillable(e.target.checked)} />{t("Billable")}
        </label>
        <button className="btn btn-solid btn-sm" disabled={name.trim().length < 2 || save.isPending}><Plus size={13} />{t("Add category")}</button>
      </form>
    </section>
  );
}

/** Leads: contracted hours per day (org default, per-person override for part time). Opening hours are not working time. */
function WorkingTime({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const id = useId();
  const work = useOrgWork(orgId);
  const { data: people } = usePeople(orgId);
  const save = useMutation({
    mutationFn: async (op: { user?: string; hours: number | null }) => {
      const { error } = op.user
        ? await supabase.from("memberships").update({ daily_hours: op.hours }).eq("org_id", orgId).eq("user_id", op.user)
        : await supabase.from("organizations").update({ daily_hours: op.hours }).eq("id", orgId);
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["time"] }); toast(t("Working time saved")); },
    onError: (e) => toast(errorText(e), "bad"),
  });
  const parse = (v: string) => { const n = Number(v.replace(",", ".")); return v.trim() && n > 0 && n <= 24 ? Math.round(n * 100) / 100 : null; };
  const staff = [...(people?.values() ?? [])].filter((p) => p.role !== "requester").sort((a, b) => a.full_name.localeCompare(b.full_name));
  const fmt = (n: number) => n.toLocaleString(locale(), { maximumFractionDigits: 2 });
  return (
    <section aria-labelledby={`${id}-h`} className="card p-4 sm:p-5">
      <h3 id={`${id}-h`} className="text-[15px] font-medium">{t("Working time")}</h3>
      <p className="mt-0.5 text-[13px] text-mute">{t("Contracted hours per working day. Targets and capacity use them, not opening hours.")}</p>
      {work.data && (
        <>
          <label className="mt-3 flex items-center gap-2 text-[14px]">
            <span className="min-w-0 flex-1">{t("Everyone, by default")}</span>
            <input key={work.data.dailyHours} className="field !w-20 !py-1.5 text-right text-[14px]" inputMode="decimal" defaultValue={fmt(work.data.dailyHours)}
              onBlur={(e) => { const n = parse(e.target.value); if (n == null) e.target.value = fmt(work.data!.dailyHours); else if (n !== work.data!.dailyHours) save.mutate({ hours: n }); }} />
            <span className="w-4 text-mute">{t("h")}</span>
          </label>
          <ul className="mt-2 divide-y divide-line">
            {staff.map((p) => {
              const own = work.data!.own.get(p.id);
              return (
                <li key={p.id} className="flex items-center gap-2 py-1.5 text-[14px]">
                  <Avatar name={p.full_name} color={p.avatar_color} size={22} />
                  <label htmlFor={`${id}-${p.id}`} className="min-w-0 flex-1 truncate">{p.full_name}</label>
                  <input id={`${id}-${p.id}`} key={own ?? "none"} className="field !w-20 !py-1.5 text-right text-[14px]" inputMode="decimal"
                    placeholder={fmt(work.data!.dailyHours)} defaultValue={own != null ? fmt(own / 60) : ""}
                    aria-describedby={`${id}-hint`}
                    onBlur={(e) => {
                      const v = e.target.value.trim(); const n = parse(v);
                      if (!v) { if (own != null) save.mutate({ user: p.id, hours: null }); return; }
                      if (n == null) { e.target.value = own != null ? fmt(own / 60) : ""; return; }
                      if (own == null || n * 60 !== own) save.mutate({ user: p.id, hours: n });
                    }} />
                  <span className="w-4 text-mute">{t("h")}</span>
                </li>
              );
            })}
          </ul>
          <p id={`${id}-hint`} className="mt-2 text-[12px] text-dim">{t("Leave a person empty to use the default.")}</p>
        </>
      )}
    </section>
  );
}

/** Leads: public holidays (not working days for targets, capacity and leave). */
function Holidays({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const id = useId();
  const year = new Date().getFullYear();
  const list = useHolidays(orgId, `${year}-01-01`, `${year + 1}-12-31`);
  const [day, setDay] = useState("");
  const [name, setName] = useState("");
  const save = useMutation({
    mutationFn: async (op: { kind: "add" } | { kind: "remove"; day: string }) => {
      const { error } = op.kind === "add"
        ? await supabase.from("holidays").insert({ org_id: orgId, day, name: name.trim() })
        : await supabase.from("holidays").delete().eq("org_id", orgId).eq("day", op.day);
      if (error) throw error;
      return op.kind;
    },
    onSuccess: (k) => { qc.invalidateQueries({ queryKey: ["time"] }); if (k === "add") { setDay(""); setName(""); } toast(k === "add" ? t("Holiday added") : t("Holiday removed")); },
    onError: (e) => toast(errorText(e), "bad"),
  });
  const rows = [...(list.data ?? [])].sort(([a], [b]) => a.localeCompare(b));
  return (
    <section aria-labelledby={`${id}-h`} className="card p-4 sm:p-5">
      <h3 id={`${id}-h`} className="text-[15px] font-medium">{t("Public holidays")}</h3>
      <p className="mt-0.5 text-[13px] text-mute">{t("Not working days: they don't count in targets, capacity or leave.")}</p>
      <ErrorNote error={list.error} />
      <ul className="mt-3 grid grid-cols-1 gap-x-6 sm:grid-cols-2">
        {rows.map(([d, n]) => (
          <li key={d} className="flex items-center gap-3 border-b border-line py-1.5 text-[14px]">
            <span className="w-[8.5rem] shrink-0 tabular text-mute">{parseDay(d).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</span>
            <span className="min-w-0 flex-1 truncate">{n}</span>
            <button className="btn btn-quiet btn-sm !h-7" disabled={save.isPending} onClick={() => save.mutate({ kind: "remove", day: d })}
              aria-label={t("Remove {name}", { name: `${n} (${d})` })}>{t("Remove")}</button>
          </li>
        ))}
      </ul>
      <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (day && name.trim().length >= 2) save.mutate({ kind: "add" }); }}>
        <label>
          <span className="label !text-[12.5px]">{t("Date")}</span>
          <input type="date" className="field !py-2 text-[14px]" value={day} required onChange={(e) => setDay(e.target.value)} />
        </label>
        <label className="min-w-[12rem] flex-1">
          <span className="label !text-[12.5px]">{t("Name")}</span>
          <input className="field !py-2 text-[14px]" maxLength={80} required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <button className="btn btn-solid btn-sm" disabled={!day || name.trim().length < 2 || save.isPending}><Plus size={13} />{t("Add holiday")}</button>
      </form>
    </section>
  );
}
