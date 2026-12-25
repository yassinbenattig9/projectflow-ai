import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Lock, Plus } from "../../components/icons";
import { Avatar, ErrorNote, Spinner, useNow, useToast } from "../../components/ui";
import { usePeople } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe, useSession } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { useConfirm } from "../admin/kit";
import { useSwitchWorkspace } from "../workspaces/lib";
import { Pencil, Play, Stop, Trash } from "./icons";
import { ENTRY_COLS, clock, hm, isoDay, itemLabel, itemLink, itemRef, parseDuration, useElsewhere, useLockedWeeks, useRunning, useTimeLive, useTimer, weekOf, type Entry } from "./lib";

/** Live elapsed time, derived from the server's start time on every tick (survives reloads, never drifts). */
export function Elapsed({ since, className }: { since: string; className?: string }) {
  const now = useNow(1000);
  return <span role="timer" className={clsx("tabular", className)}>{clock(now - Date.parse(since))}</span>;
}

interface Draft { minutes: string; day: string; note: string; billable: boolean }

/** Duration, day, note and billable: used to add time and to edit an entry. */
function EntryForm({ initial, submitLabel, onSubmit, onCancel, busy }: {
  initial: Draft; submitLabel: string; busy: boolean;
  onSubmit: (v: { minutes: number; day: string; note: string; billable: boolean }) => void; onCancel: () => void;
}) {
  const [d, setD] = useState(initial);
  const [touched, setTouched] = useState(false);
  const id = useId();
  const minutes = parseDuration(d.minutes);
  const bad = touched && (minutes == null || minutes < 1);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (minutes != null && minutes >= 1) onSubmit({ minutes, day: d.day, note: d.note.trim(), billable: d.billable });
  };
  return (
    <form onSubmit={submit} className="mt-3 space-y-2.5" noValidate>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="label !text-[12.5px]" htmlFor={`${id}-d`}>{t("Duration")}</label>
          <input id={`${id}-d`} className="field !py-2 text-[14px]" autoFocus inputMode="text" placeholder="1h30" value={d.minutes}
            aria-invalid={bad} aria-describedby={`${id}-dh`} onBlur={() => setTouched(true)}
            onChange={(e) => setD({ ...d, minutes: e.target.value })} />
        </div>
        <div>
          <label className="label !text-[12.5px]" htmlFor={`${id}-w`}>{t("Day")}</label>
          <input id={`${id}-w`} type="date" className="field !py-2 text-[14px]" value={d.day} max={isoDay()} required
            onChange={(e) => e.target.value && setD({ ...d, day: e.target.value })} />
        </div>
      </div>
      <p id={`${id}-dh`} className={clsx("text-[12px]", bad ? "text-bad" : "text-dim")}>
        {bad ? t("Type a duration like 1h30, 45m or 1:15 (up to 24h).") : minutes ? t("{x} will be logged", { x: hm(minutes) }) : t("Like 1h30, 45m or 1:15")}
      </p>
      <div>
        <label className="label !text-[12.5px]" htmlFor={`${id}-n`}>{t("Note")} <span className="font-normal text-dim">{t("(optional)")}</span></label>
        <input id={`${id}-n`} className="field !py-2 text-[14px]" maxLength={500} value={d.note} onChange={(e) => setD({ ...d, note: e.target.value })} />
      </div>
      <label className="flex items-center gap-2 text-[13.5px]">
        <input type="checkbox" className="size-4 accent-[var(--color-rose)]" checked={d.billable} onChange={(e) => setD({ ...d, billable: e.target.checked })} />
        {t("Billable")}
      </label>
      <div className="flex gap-2 pt-1">
        <button className="btn btn-solid btn-sm" disabled={busy}>{busy && <Spinner size={12} />}{submitLabel}</button>
        <button type="button" className="btn btn-quiet btn-sm" onClick={onCancel}>{t("Cancel")}</button>
      </div>
    </form>
  );
}

/**
 * Compact timer and logged-time summary for one task or ticket. Fits the 340px navy rail and a light drawer:
 * colours come from tokens, which `.navy` redefines.
 */
export function TimeTracker({ entity, id, orgId }: { entity: "task" | "ticket"; id: string; orgId: string }) {
  const me = useMe();
  if (!me.isStaff) return null; // requesters don't log time
  return <Tracker entity={entity} id={id} orgId={orgId} userId={me.id} />;
}

function Tracker({ entity, id, orgId, userId }: { entity: "task" | "ticket"; id: string; orgId: string; userId: string }) {
  const [ask, dialog] = useConfirm();
  const qc = useQueryClient();
  const toast = useToast();
  const col = entity === "task" ? "task_id" : "ticket_id";
  const item = { task_id: entity === "task" ? id : null, ticket_id: entity === "ticket" ? id : null, category_id: null };
  const { data: people } = usePeople(orgId);
  useTimeLive(userId);

  const running = useRunning(userId);
  const elsewhere = useElsewhere();
  const locked = useLockedWeeks(orgId, userId);
  const totals = useQuery({
    queryKey: ["time", "totals", entity, id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("item_time_totals", { p_task: item.task_id, p_ticket: item.ticket_id });
      if (error) throw error;
      return data as { user_id: string; minutes: number; running: boolean }[];
    },
  });
  const mine = useQuery({
    queryKey: ["time", "item", entity, id, userId],
    queryFn: async () => {
      const { data, error } = await supabase.from("time_entries").select(ENTRY_COLS).eq(col, id).eq("user_id", userId)
        .not("ended_at", "is", null).order("work_date", { ascending: false }).order("started_at", { ascending: false }).limit(5);
      if (error) throw error;
      return data as Entry[];
    },
  });
  const { start, stop, busy } = useTimer(orgId);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  const done = () => { qc.invalidateQueries({ queryKey: ["time"] }); setAdding(false); setEditing(null); };
  const add = useMutation({
    mutationFn: async (v: { minutes: number; day: string; note: string; billable: boolean }) => {
      const { error } = await supabase.from("time_entries").insert({
        org_id: orgId, user_id: userId, ...item, work_date: v.day, started_at: new Date(`${v.day}T09:00`).toISOString(),
        minutes: v.minutes, note: v.note, billable: v.billable,
      });
      if (error) throw error;
    },
    onSuccess: () => { done(); toast(t("Time logged")); },
    onError: (e) => toast(errorText(e), "bad"),
  });
  const edit = useMutation({
    mutationFn: async ({ entry, v }: { entry: Entry; v: { minutes: number; day: string; note: string; billable: boolean } }) => {
      const moved = v.day !== entry.work_date;
      const { error } = await supabase.from("time_entries").update({
        minutes: v.minutes, note: v.note, billable: v.billable, work_date: v.day,
        ...(moved ? { started_at: new Date(`${v.day}T09:00`).toISOString() } : {}),
      }).eq("id", entry.id);
      if (error) throw error;
    },
    onSuccess: () => { done(); toast(t("Entry updated")); },
    onError: (e) => toast(errorText(e), "bad"),
  });
  const remove = useMutation({
    mutationFn: async (entryId: string) => {
      const { error } = await supabase.from("time_entries").delete().eq("id", entryId);
      if (error) throw error;
    },
    onSuccess: () => { done(); toast(t("Entry deleted")); },
    onError: (e) => toast(errorText(e), "bad"),
  });

  const run = running.data;
  const here = run && (run.task_id === id || run.ticket_id === id);
  // billable defaults to what I chose last time on this item (tickets and tasks start billable)
  const lastBillable = mine.data?.[0]?.billable ?? true;
  const [billable, setBillable] = useState(lastBillable);
  useEffect(() => setBillable(here ? run!.billable : lastBillable), [here, run?.billable, lastBillable]);
  const toggleBillable = useMutation({
    mutationFn: async (v: boolean) => {
      setBillable(v);
      if (!here) return;
      const { error } = await supabase.from("time_entries").update({ billable: v }).eq("id", run!.id);
      if (error) throw error;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ["time", "running"] }),
    onError: (e) => toast(errorText(e), "bad"),
  });
  const total = (totals.data ?? []).reduce((s, x) => s + x.minutes, 0);
  const isLocked = (e: Entry) => locked.data?.has(weekOf(e.work_date)) ?? false;

  return (
    <section aria-label={t("Time tracking")} className="text-[14px]">
      {dialog}
      <div className="flex items-baseline justify-between gap-3">
        <p className="eyebrow">{t("Time")}</p>
        <p className="text-[12.5px] text-mute">{totals.isPending ? <Spinner size={11} /> : total ? t("{x} logged", { x: hm(total) }) : t("Nothing logged yet")}</p>
      </div>

      <div className={clsx("mt-2 flex items-center gap-3 rounded-xl border px-3 py-2.5", here ? "border-line-strong bg-fg/[.05]" : "border-line")}>
        {here ? (
          <>
            <span className="relative flex size-2.5 shrink-0" aria-hidden>
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-ok opacity-60 motion-reduce:hidden" />
              <span className="relative inline-flex size-2.5 rounded-full bg-ok" />
            </span>
            <span className="min-w-0 flex-1">
              <Elapsed since={run!.started_at} className="block text-[20px] font-medium leading-none tracking-[-0.02em]" />
              <span className="text-[12px] text-mute">{t("Running since {x}", { x: new Date(run!.started_at).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) })}</span>
            </span>
            <button className="btn btn-solid btn-sm" onClick={() => stop.mutate()} disabled={busy} aria-label={t("Stop timer")}>
              {busy ? <Spinner size={12} /> : <Stop size={12} />}{t("Stop")}
            </button>
          </>
        ) : (
          <>
            <span className="min-w-0 flex-1">
              <span className="block text-[20px] font-medium leading-none tracking-[-0.02em] text-dim tabular">0:00:00</span>
              {run && <span className="mt-1 block truncate text-[12px] text-mute" title={itemLabel(run)}>{t("Starting here stops {x}", { x: itemLabel(run) })}{elsewhere(run) && ` (${elsewhere(run)})`}</span>}
            </span>
            <button className="btn btn-solid btn-sm" onClick={() => start.mutate({ item, billable })} disabled={busy || running.isPending} aria-label={t("Start timer")}>
              {busy ? <Spinner size={12} /> : <Play size={12} />}{t("Start")}
            </button>
          </>
        )}
      </div>

      <label className="mt-2 flex w-fit items-center gap-2 text-[13px] text-mute">
        <input type="checkbox" className="size-4 accent-[var(--color-rose)]" checked={billable} disabled={toggleBillable.isPending}
          onChange={(e) => toggleBillable.mutate(e.target.checked)} />
        {here ? t("This timer is billable") : t("Billable when started")}
      </label>

      {(totals.data?.length ?? 0) > 0 && (
        <ul className="mt-3 space-y-1.5" aria-label={t("Logged by")}>
          {totals.data!.slice(0, 4).map((x) => {
            const p = people?.get(x.user_id);
            return (
              <li key={x.user_id} className="flex items-center gap-2 text-[13px]">
                <Avatar name={p?.full_name} color={p?.avatar_color} size={20} />
                <span className="min-w-0 flex-1 truncate">{x.user_id === userId ? t("You") : p?.full_name ?? t("Former member")}</span>
                {x.running && <span className="text-[11.5px] text-ok">{t("running")}</span>}
                <span className="tabular text-mute">{hm(x.minutes)}</span>
              </li>
            );
          })}
          {totals.data!.length > 4 && <li className="text-[12px] text-dim">{t("+{n} more", { n: totals.data!.length - 4 })}</li>}
        </ul>
      )}

      {adding ? (
        <EntryForm initial={{ minutes: "", day: isoDay(), note: "", billable: lastBillable }} submitLabel={t("Log time")} busy={add.isPending}
          onSubmit={(v) => add.mutate(v)} onCancel={() => setAdding(false)} />
      ) : (
        <button className="btn btn-quiet btn-sm mt-2 !px-2" onClick={() => { setAdding(true); setEditing(null); }}><Plus size={14} />{t("Add time")}</button>
      )}

      <ErrorNote error={mine.error ?? totals.error} />
      {(mine.data?.length ?? 0) > 0 && (
        <div className="mt-3 border-t border-line pt-3">
          <p className="mb-1 text-[12px] text-mute">{t("Your recent entries")}</p>
          <ul className="divide-y divide-line">
            {mine.data!.map((e) => editing === e.id ? (
              <li key={e.id} className="py-2">
                <EntryForm initial={{ minutes: hm(e.minutes ?? 0), day: e.work_date, note: e.note, billable: e.billable }} submitLabel={t("Save")}
                  busy={edit.isPending} onSubmit={(v) => edit.mutate({ entry: e, v })} onCancel={() => setEditing(null)} />
              </li>
            ) : (
              <li key={e.id} className="group flex items-center gap-2 py-1.5 text-[13px]">
                <span className="w-[4.5em] shrink-0 text-mute">{new Date(`${e.work_date}T12:00`).toLocaleDateString(locale(), { day: "numeric", month: "short" })}</span>
                <span className="tabular w-[3.2em] shrink-0 font-medium">{hm(e.minutes ?? 0)}</span>
                <span className="min-w-0 flex-1 truncate text-mute" title={e.note}>
                  {e.auto_stopped ? <span className="font-medium text-warn">{t("Stopped at 10h: check it")}</span> : e.note || (e.billable ? "" : t("Non-billable"))}
                </span>
                {(e.note || e.auto_stopped) && !e.billable && <span className="sr-only">{t("Non-billable")}</span>}
                {isLocked(e) ? (
                  <span className="text-dim" title={t("In a submitted or approved week")}><Lock size={13} /><span className="sr-only">{t("In a submitted or approved week")}</span></span>
                ) : (
                  <span className="flex shrink-0">
                    <button className="btn btn-quiet btn-sm !h-7 !px-1.5" aria-label={t("Edit entry")} title={t("Edit entry")} onClick={() => { setEditing(e.id); setAdding(false); }}><Pencil size={13} /></button>
                    <button className="btn btn-quiet btn-sm !h-7 !px-1.5" aria-label={t("Delete entry")} title={t("Delete entry")} disabled={remove.isPending}
                      onClick={async () => { if (await ask({ title: t("Delete {x} logged on {d}?", { x: hm(e.minutes ?? 0), d: e.work_date }), action: t("Delete entry"), danger: true })) remove.mutate(e.id); }}><Trash size={13} /></button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/**
 * Top-bar reminder that a timer is running: live time, the item it runs on (from sm up), Stop.
 * Renders nothing when idle or for people who only file requests. Turns amber after 8 hours (the database stops it at 10).
 * One timer runs across all my workspaces: when it is in another one, the chip names it and opens it there.
 */
export function RunningTimerChip() {
  const me = useMe();
  const { workspaces } = useSession();
  if (!workspaces.some((w) => w.role !== "requester")) return null;
  return <Chip userId={me.id} orgId={me.orgId} />;
}

function Chip({ userId, orgId }: { userId: string; orgId: string }) {
  useTimeLive(userId);
  const running = useRunning(userId);
  const { stop } = useTimer(orgId);
  const elsewhere = useElsewhere();
  const go = useSwitchWorkspace();
  const now = useNow(60_000);
  const run = running.data;
  if (!run) return null;
  const long = now - Date.parse(run.started_at) > 8 * 3600_000;
  const to = itemLink(run) ?? "/app/time";
  const other = elsewhere(run);
  const label = other ? `${itemLabel(run)} (${other})` : itemLabel(run);
  return (
    <div className={clsx("flex h-8 items-center gap-1 rounded-full border pl-2.5 pr-1 text-[13px]", long ? "border-warn/50 bg-warn/10" : "border-line bg-surface")}
      role="group" aria-label={t("Running timer")}>
      <Link to={to} onClick={(e) => { if (other) { e.preventDefault(); go(run.org_id, to); } }}
        className="flex min-w-0 items-center gap-2 rounded-full" title={long ? t("Running for over 8 hours: it stops by itself at 10") : label}>
        <span className="relative flex size-2 shrink-0" aria-hidden>
          <span className={clsx("absolute inline-flex size-full animate-ping rounded-full opacity-60 motion-reduce:hidden", long ? "bg-warn" : "bg-ok")} />
          <span className={clsx("relative inline-flex size-2 rounded-full", long ? "bg-warn" : "bg-ok")} />
        </span>
        <Elapsed since={run.started_at} className={clsx("font-medium", long && "text-warn")} />
        <span className="hidden max-w-[11rem] truncate text-mute sm:inline">{other ?? itemRef(run)}</span>
        <span className="sr-only">{t("on {x}", { x: label })}</span>
      </Link>
      <button className="grid size-6 place-items-center rounded-full text-fg hover:bg-fg/10" onClick={() => stop.mutate()} disabled={stop.isPending}
        aria-label={t("Stop timer")} title={t("Stop timer")}>
        {stop.isPending ? <Spinner size={10} /> : <Stop size={10} />}
      </button>
    </div>
  );
}
