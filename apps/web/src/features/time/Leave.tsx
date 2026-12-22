import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useId, useState, type FormEvent } from "react";
import { Check, Plus } from "../../components/icons";
import { Avatar, Empty, ErrorNote, Spinner, useToast } from "../../components/ui";
import { useLive, usePeople } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { useConfirm } from "../admin/kit";
import { dayName } from "./Week";
import { ChevronLeft, ChevronRight } from "./icons";
import { addDays, isWeekend, isoDay, leaveDays, parseDay, useHolidays, weekDays, weekOf } from "./lib";

type LeaveType = "vacation" | "sick" | "personal" | "other";
type LeaveStatus = "pending" | "approved" | "rejected" | "cancelled";
interface Leave {
  id: string; user_id: string; type: LeaveType; starts_on: string; ends_on: string; half_start: boolean; half_end: boolean;
  note: string; status: LeaveStatus; decided_by: string | null; decision_comment: string | null; created_at: string;
}
const TYPES: Record<LeaveType, () => string> = { vacation: () => t("Vacation"), sick: () => t("Sick leave"), personal: () => t("Personal"), other: () => t("Other") };
const STATUS: Record<LeaveStatus, { label: () => string; tone: string }> = {
  pending: { label: () => t("Pending"), tone: "#e0a13a" },
  approved: { label: () => t("Approved"), tone: "#1fa86b" },
  rejected: { label: () => t("Declined"), tone: "#ff4f6d" },
  cancelled: { label: () => t("Cancelled"), tone: "#8a94a6" },
};
const fmt = (iso: string) => parseDay(iso).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
const range = (l: Pick<Leave, "starts_on" | "ends_on">) => (l.starts_on === l.ends_on ? fmt(l.starts_on) : `${fmt(l.starts_on)} – ${fmt(l.ends_on)}`);
const daysText = (n: number) => t(n === 1 ? "{n} day" : "{n} days", { n: n.toLocaleString(locale()) });

function Pill({ status }: { status: LeaveStatus }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12px] font-medium">
      <span className="size-1.5 rounded-full" style={{ background: STATUS[status].tone }} aria-hidden />{STATUS[status].label()}
    </span>
  );
}

function RequestForm({ onDone }: { onDone: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const id = useId();
  const today = isoDay();
  const [f, setF] = useState({ type: "vacation" as LeaveType, from: today, to: today, halfStart: false, halfEnd: false, note: "" });
  const single = f.from === f.to;
  const holidays = useHolidays(me.orgId, f.from, f.to >= f.from ? f.to : f.from);
  const n = leaveDays(f.from, f.to, f.halfStart, single ? false : f.halfEnd, holidays.data);
  const bad = f.to < f.from;
  const send = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("leave_requests").insert({
        org_id: me.orgId, user_id: me.id, type: f.type, starts_on: f.from, ends_on: f.to,
        half_start: f.halfStart, half_end: single ? false : f.halfEnd, note: f.note.trim(),
      });
      if (error) throw error;
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["time"] }); toast(t("Leave requested: your lead has been notified")); onDone(); },
    onError: (e) => toast(errorText(e), "bad"),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (!bad && n > 0) send.mutate(); };
  return (
    <form onSubmit={submit} className="card animate-rise space-y-4 p-5" aria-labelledby={`${id}-h`} noValidate>
      <h3 id={`${id}-h`} className="text-[16px] font-medium">{t("Request leave")}</h3>
      <div className="grid gap-3 sm:grid-cols-3">
        <div>
          <label className="label" htmlFor={`${id}-t`}>{t("Type")}</label>
          <select id={`${id}-t`} className="field" value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as LeaveType })}>
            {(Object.keys(TYPES) as LeaveType[]).map((k) => <option key={k} value={k}>{TYPES[k]()}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor={`${id}-f`}>{t("From")}</label>
          <input id={`${id}-f`} type="date" className="field" value={f.from} required
            onChange={(e) => e.target.value && setF({ ...f, from: e.target.value, to: f.to < e.target.value ? e.target.value : f.to })} />
        </div>
        <div>
          <label className="label" htmlFor={`${id}-to`}>{t("To (included)")}</label>
          <input id={`${id}-to`} type="date" className="field" value={f.to} min={f.from} required aria-invalid={bad}
            onChange={(e) => e.target.value && setF({ ...f, to: e.target.value })} />
        </div>
      </div>
      <fieldset className="flex flex-wrap gap-x-6 gap-y-2 text-[14px]">
        <legend className="sr-only">{t("Half days")}</legend>
        <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-[var(--color-rose)]" checked={f.halfStart} onChange={(e) => setF({ ...f, halfStart: e.target.checked })} />
          {single ? t("Half day") : t("First day starts at midday")}</label>
        {!single && <label className="flex items-center gap-2"><input type="checkbox" className="size-4 accent-[var(--color-rose)]" checked={f.halfEnd} onChange={(e) => setF({ ...f, halfEnd: e.target.checked })} />
          {t("Last day ends at midday")}</label>}
      </fieldset>
      <div>
        <label className="label" htmlFor={`${id}-n`}>{t("Note for your lead")} <span className="font-normal text-dim">{t("(optional)")}</span></label>
        <input id={`${id}-n`} className="field" maxLength={500} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn btn-solid" disabled={bad || n === 0 || send.isPending}>{send.isPending && <Spinner />}{t("Send request")}</button>
        <button type="button" className="btn btn-quiet" onClick={onDone}>{t("Cancel")}</button>
        <p className={clsx("text-[13.5px]", bad || n === 0 ? "text-bad" : "text-mute")} aria-live="polite">
          {bad ? t("The end date is before the start date.") : n === 0 ? t("These dates are all weekend days.") : t("{x} of working time", { x: daysText(n) })}
        </p>
      </div>
    </form>
  );
}

/** Month grid of who is away; leave types stay private to the person and leads (the server decides). */
function TeamCalendar({ orgId }: { orgId: string }) {
  const { data: people } = usePeople(orgId);
  const [month, setMonth] = useState(() => isoDay().slice(0, 8) + "01");
  const first = parseDay(month);
  const gridStart = weekOf(month);
  const days = Array.from({ length: 6 }, (_, w) => weekDays(addDays(gridStart, w * 7))).flat();
  const shift = (n: number) => { const d = new Date(first.getFullYear(), first.getMonth() + n, 1); setMonth(isoDay(d)); };
  const abs = useQuery({
    queryKey: ["time", "absences", orgId, month],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("team_absences", { p_org: orgId, p_from: days[0], p_to: days[41] });
      if (error) throw error;
      return data as (Pick<Leave, "id" | "user_id" | "starts_on" | "ends_on" | "half_start" | "half_end" | "status"> & { type: LeaveType | null })[];
    },
  });
  const holidays = useHolidays(orgId, days[0]!, days[41]!);
  const today = isoDay();
  const [picked, setPicked] = useState<string | null>(null);
  const sel = picked && picked.slice(0, 7) === month.slice(0, 7) ? picked : today.slice(0, 7) === month.slice(0, 7) ? today : null;
  const on = (d: string) => (abs.data ?? []).filter((a) => !isWeekend(d) && !holidays.data?.has(d) && d >= a.starts_on && d <= a.ends_on);
  const half = (a: { starts_on: string; ends_on: string; half_start: boolean; half_end: boolean }, d: string) => (d === a.starts_on && a.half_start) || (d === a.ends_on && a.half_end);

  return (
    <section className="card p-4 sm:p-5" aria-labelledby="cal-h">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 id="cal-h" className="text-[16px] font-medium first-letter:uppercase" aria-live="polite">{first.toLocaleDateString(locale(), { month: "long", year: "numeric" })}</h3>
        <div className="flex gap-1.5">
          <button className="btn btn-ghost btn-sm !px-2" onClick={() => shift(-1)} aria-label={t("Previous month")} title={t("Previous month")}><ChevronLeft size={15} /></button>
          <button className="btn btn-ghost btn-sm !px-2" onClick={() => shift(1)} aria-label={t("Next month")} title={t("Next month")}><ChevronRight size={15} /></button>
        </div>
      </div>
      <ErrorNote error={abs.error} />
      <div className="grid grid-cols-7 gap-px overflow-hidden rounded-xl border border-line bg-line">
        {days.slice(0, 7).map((d) => <div key={d} aria-hidden className="bg-surface px-1.5 py-1.5 text-center text-[11.5px] text-mute">{dayName(d)}</div>)}
        {days.map((d) => {
          const list = on(d);
          const inMonth = d.slice(0, 7) === month.slice(0, 7);
          const long = parseDay(d).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" });
          return (
            <button key={d} type="button" disabled={!inMonth} aria-pressed={sel === d} onClick={() => setPicked(d)}
              aria-label={list.length ? t(list.length > 1 ? "{day}: {n} people away" : "{day}: {n} person away", { day: long, n: list.length }) : t("{day}: everyone in", { day: long })}
              className={clsx("flex min-h-[4.2rem] flex-col items-start bg-surface p-1 text-left sm:min-h-[5.2rem] sm:p-1.5", !inMonth && "opacity-45",
                (isWeekend(d) || holidays.data?.has(d)) && "bg-[color-mix(in_oklab,var(--color-surface)_92%,var(--color-fg))]", sel === d && "relative z-[1] outline outline-2 -outline-offset-2 outline-[var(--color-ink)]")}>
              <span className={clsx("mb-1 grid size-6 place-items-center rounded-full text-[12px] tabular", d === today ? "bg-ink font-semibold text-on-ink" : "text-mute")}>{parseDay(d).getDate()}</span>
              {holidays.data?.has(d) && <span className="mb-0.5 block w-full truncate text-[10.5px] font-medium text-mute sm:text-[11px]">{holidays.data.get(d)}</span>}
              <div className="flex flex-wrap gap-0.5" aria-hidden>
                {list.slice(0, 4).map((a) => {
                  const p = people?.get(a.user_id);
                  const label = `${p?.full_name ?? ""}${a.type ? ` · ${TYPES[a.type]()}` : ""}${half(a, d) ? ` · ${t("half day")}` : ""}${a.status === "pending" ? ` · ${t("pending")}` : ""}`;
                  return (
                    <span key={a.id} title={label} className={clsx("rounded-full", a.status === "pending" && "opacity-60 outline-dashed outline-1 outline-offset-1 outline-[var(--color-line-strong)]", half(a, d) && "[clip-path:inset(0_50%_0_0)]")}>
                      <Avatar name={p?.full_name} color={p?.avatar_color} size={20} />
                    </span>
                  );
                })}
                {list.length > 4 && <span className="text-[11px] text-mute">+{list.length - 4}</span>}
              </div>
            </button>
          );
        })}
      </div>
      {sel && (
        <div className="mt-3 rounded-xl bg-fg/[.04] px-4 py-3 text-[14px]" aria-live="polite">
          <p className="font-medium first-letter:uppercase">{parseDay(sel).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" })}</p>
          {holidays.data?.has(sel) ? <p className="text-mute">{t("Public holiday: {name}", { name: holidays.data.get(sel)! })}</p>
            : on(sel).length === 0 ? <p className="text-mute">{t("Everyone is in.")}</p> : (
            <ul className="mt-1.5 space-y-1">
              {on(sel).map((a) => {
                const p = people?.get(a.user_id);
                return (
                  <li key={a.id} className="flex items-center gap-2">
                    <Avatar name={p?.full_name} color={p?.avatar_color} size={20} />
                    <span>{p?.full_name}</span>
                    <span className="text-mute">{[a.type && TYPES[a.type](), half(a, sel) && t("half day"), a.status === "pending" && t("pending"), range(a)].filter(Boolean).join(" · ")}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
      <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-mute">
        <span>{t("Select a day to see who is away.")}</span>
        <span className="flex items-center gap-1.5"><span className="size-3 rounded-full border border-dashed border-line-strong" aria-hidden />{t("Dashed: waiting for approval")}</span>
        <span className="flex items-center gap-1.5"><span className="size-3 rounded-full bg-fg/20 [clip-path:inset(0_50%_0_0)]" aria-hidden />{t("Half: half day")}</span>
      </p>
    </section>
  );
}

export function LeaveTab({ startOpen }: { startOpen: boolean }) {
  const [ask, dialog] = useConfirm();
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: people } = usePeople(me.orgId);
  const [open, setOpen] = useState(startOpen);
  useLive("leave_requests", [["time", "leave"], ["time", "absences"]], me.isLead ? `org_id=eq.${me.orgId}` : `user_id=eq.${me.id}`);

  const list = useQuery({
    queryKey: ["time", "leave", me.id],
    queryFn: async () => {
      const q = supabase.from("leave_requests").select("*").eq("org_id", me.orgId).order("starts_on", { ascending: false }).limit(200);
      const { data, error } = await (me.isLead ? q : q.eq("user_id", me.id));
      if (error) throw error;
      return data as Leave[];
    },
  });
  const [declining, setDeclining] = useState<string | null>(null);
  const [comment, setComment] = useState("");
  const act = useMutation({
    mutationFn: async (a: { kind: "approve" | "decline" | "cancel"; id: string }) => {
      const { error } = a.kind === "cancel"
        ? await supabase.rpc("cancel_leave", { p_id: a.id })
        : await supabase.rpc("decide_leave", { p_id: a.id, p_approve: a.kind === "approve", p_comment: a.kind === "decline" ? comment.trim() || null : null });
      if (error) throw error;
      return a.kind;
    },
    onSuccess: (k) => {
      qc.invalidateQueries({ queryKey: ["time"] });
      qc.invalidateQueries({ queryKey: ["people"] }); // availability may have changed
      setDeclining(null); setComment("");
      toast(k === "approve" ? t("Leave approved") : k === "decline" ? t("Leave declined") : t("Leave cancelled"));
    },
    onError: (e) => toast(errorText(e), "bad"),
  });

  const today = isoDay();
  const mine = (list.data ?? []).filter((l) => l.user_id === me.id);
  const toDecide = (list.data ?? []).filter((l) => l.user_id !== me.id && l.status === "pending").sort((a, b) => a.starts_on.localeCompare(b.starts_on));
  const allHolidays = useHolidays(me.orgId, "2000-01-01", "2100-12-31");
  const days = (l: Leave) => leaveDays(l.starts_on, l.ends_on, l.half_start, l.half_end, allHolidays.data);

  return (
    <div className="space-y-6">
      {dialog}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-[14px] text-mute">{t("Approved leave marks you as on leave for the day, so routing stops sending you tickets.")}</p>
        {!open && <button className="btn btn-solid" onClick={() => setOpen(true)}><Plus size={15} />{t("Request leave")}</button>}
      </div>
      {open && <RequestForm onDone={() => setOpen(false)} />}
      <ErrorNote error={list.error} />

      {me.isLead && toDecide.length > 0 && (
        <section aria-labelledby="dec-h" className="card p-5">
          <h3 id="dec-h" className="mb-2 text-[16px] font-medium">{t("Waiting for your decision")}</h3>
          <ul className="divide-y divide-line">
            {toDecide.map((l) => {
              const p = people?.get(l.user_id);
              return (
                <li key={l.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <Avatar name={p?.full_name} color={p?.avatar_color} size={30} />
                    <div className="min-w-[12rem] flex-1">
                      <p className="font-medium">{p?.full_name} <span className="font-normal text-mute">· {TYPES[l.type]()} · {daysText(days(l))}</span></p>
                      <p className="text-[13.5px] text-mute">{range(l)}{l.note && <> · “{l.note}”</>}</p>
                    </div>
                    <div className="flex gap-1.5">
                      <button className="btn btn-solid btn-sm" disabled={act.isPending} onClick={() => act.mutate({ kind: "approve", id: l.id })}><Check size={13} />{t("Approve")}</button>
                      <button className="btn btn-ghost btn-sm" aria-expanded={declining === l.id} onClick={() => { setDeclining(declining === l.id ? null : l.id); setComment(""); }}>{t("Decline")}</button>
                    </div>
                  </div>
                  {declining === l.id && (
                    <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (comment.trim()) act.mutate({ kind: "decline", id: l.id }); }}>
                      <label className="min-w-[14rem] flex-1">
                        <span className="label !text-[12.5px]">{t("Reason for {name}", { name: p?.full_name.split(" ")[0] ?? "" })}</span>
                        <input className="field !py-2 text-[14px]" autoFocus required maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
                      </label>
                      <button className="btn btn-solid btn-sm" disabled={act.isPending || !comment.trim()}>{t("Decline request")}</button>
                    </form>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <TeamCalendar orgId={me.orgId} />

      <section aria-labelledby="mine-h">
        <h3 id="mine-h" className="mb-3 text-[16px] font-medium">{t("Your requests")}</h3>
        {list.isPending ? <div className="skeleton h-24" /> : mine.length === 0 ? (
          <Empty title={t("No leave requested yet")}>{t("Plan time off ahead and your lead can approve it in one click.")}</Empty>
        ) : (
          <ul className="card divide-y divide-line">
            {mine.map((l) => {
              const cancellable = l.status === "pending" || (l.status === "approved" && l.ends_on >= today);
              return (
                <li key={l.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium">{range(l)} <span className="font-normal text-mute">· {TYPES[l.type]()} · {daysText(days(l))}</span></p>
                    {(l.note || l.decision_comment) && <p className="text-[13.5px] text-mute">{l.decision_comment ? t("Lead: {x}", { x: l.decision_comment }) : l.note}</p>}
                  </div>
                  <Pill status={l.status} />
                  {cancellable && (
                    <button className="btn btn-quiet btn-sm" disabled={act.isPending}
                      onClick={async () => { if (await ask({ title: t("Cancel your leave on {x}?", { x: range(l) }), action: t("Cancel leave"), danger: true })) act.mutate({ kind: "cancel", id: l.id }); }}>{t("Cancel leave")}</button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
