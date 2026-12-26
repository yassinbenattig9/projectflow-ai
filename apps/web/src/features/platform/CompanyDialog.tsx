import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button, Dialog, ErrorNote, QueryError, Segmented, Select, useConfirm, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { supabase } from "../../lib/supabase";
import { Toggle, must, plural } from "../admin/kit";
import { count, day, gigabytes, planName } from "../billing/labels";
import { PLANS, TRIAL_DAYS, TRIAL_PEOPLE, type PlanKey } from "../billing/plans";
import { MODULES } from "../modules";
import { useCompany, type Company, type Detail } from "./data";
import { planText } from "./Platform";

/** The end of the chosen day where I am, as an instant. */
const endOf = (d: string) => new Date(`${d}T23:59:59`).toISOString();
const isoDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const inDays = (n: number) => { const d = new Date(); d.setDate(d.getDate() + n); return isoDay(d); };

export function CompanyDialog({ company: c, onClose }: { company: Company; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const detail = useCompany(c.id);
  const act = useMutation({
    mutationFn: async ({ fn, args }: { fn: string; args: object; done: string }) => { const { error } = await supabase.rpc(fn, { p_org: c.id, ...args }); if (error) await must(Promise.resolve({ data: null, error })); },
    onSuccess: async (_d, v) => { await qc.invalidateQueries({ queryKey: ["platform"] }); toast(v.done); },
  });
  const busy = act.isPending;
  return (
    <Dialog open onClose={onClose} title={c.name} wide>
      <div className="space-y-8">
        <p className="text-mute">{planText(c)} · {t("since {date}", { date: day(c.created_at) })}
          {c.admins.map((a) => <span key={a.email} className="block break-words">{a.name}, <a className="underline" href={`mailto:${a.email}`}>{a.email}</a></span>)}</p>
        <ErrorNote error={act.error} />
        {detail.error ? <QueryError error={detail.error} onRetry={() => void detail.refetch()} compact /> : <Usage c={c} d={detail.data} />}
        <PlanForm key={`${c.chosen_plan}${c.status}${c.seats}${c.trial_ends_at}${c.period_end}${c.people_cap}`} c={c} busy={busy} save={(fn, args, done) => act.mutate({ fn, args, done })} />
        <Modules key={c.modules_off.join()} c={c} busy={busy} save={(off) => act.mutate({ fn: "platform_set_modules", args: { p_off: off }, done: t("Modules saved") })} />
        <Access key={c.suspended_at} c={c} busy={busy} save={(on, reason) => act.mutate({ fn: "platform_suspend", args: { p_on: on, p_reason: reason }, done: on ? t("Company suspended") : t("Company reopened") })} />
        {detail.data && <History log={detail.data.log} />}
      </div>
    </Dialog>
  );
}
const Part = ({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) => (
  <section aria-label={title}><h3 className="text-reading font-semibold">{title}</h3>{hint && <p className="mt-0.5 text-body text-mute">{hint}</p>}<div className="mt-3">{children}</div></section>
);

function Usage({ c, d }: { c: Company; d?: Detail }) {
  if (!d) return <div className="skeleton h-16" />;
  const cap = c.status === "trialing" ? c.people_cap : null;
  const rows: [string, { used: number; limit: number | null }, (n: number) => string][] = [
    [t("People"), { used: c.people, limit: cap }, count], [t("Seats"), d.usage.seats, count], [t("AI actions this month"), d.usage.ai_actions, count],
    [t("Automation runs this month"), d.usage.automation_runs, count], [t("File storage"), d.usage.storage_bytes, gigabytes],
  ];
  return (
    <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
      {rows.map(([label, u, f]) => <div key={label}><dt className="text-small text-mute">{label}</dt><dd className="tabular font-medium">{u.limit == null ? f(u.used) : t("{x} of {y}", { x: f(u.used), y: f(u.limit) })}</dd></div>)}
    </dl>
  );
}

function PlanForm({ c, busy, save }: { c: Company; busy: boolean; save: (fn: string, args: object, done: string) => void }) {
  const [kind, setKind] = useState<"trial" | "plan">(c.status === "trialing" ? "trial" : "plan");
  const running = c.status === "trialing" && !!c.trial_ends_at && Date.parse(c.trial_ends_at) > Date.now();
  const [until, setUntil] = useState(running ? isoDay(new Date(c.trial_ends_at!)) : inDays(TRIAL_DAYS));
  const [people, setPeople] = useState(String(c.people_cap ?? TRIAL_PEOPLE));
  const [plan, setPlan] = useState<PlanKey>(c.status === "trialing" ? "team" : c.chosen_plan);
  const [seats, setSeats] = useState(String(c.seats ?? Math.max(1, c.staff)));
  const [end, setEnd] = useState(c.status !== "trialing" && c.period_end ? isoDay(new Date(c.period_end)) : "");
  if (c.paid_by_card) return <Part title={t("Plan")}><p className="text-mute">{t("This company pays by card. Change or cancel its plan in Stripe, and it follows here.")}</p></Part>;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (kind === "trial") save("platform_set_trial", { p_until: endOf(until), p_people: people ? Number(people) : null }, t("Trial saved"));
    else save("platform_set_plan", { p_plan: plan, p_seats: plan === "free" ? null : Number(seats), p_until: plan === "free" || !end ? null : endOf(end) }, t("Plan saved"));
  };
  return (
    <Part title={t("Plan")}>
      <form onSubmit={submit} className="space-y-4">
        <Segmented label={t("Trial or plan")} value={kind} onChange={setKind} options={[{ id: "trial", label: t("Trial") }, { id: "plan", label: t("Plan") }]} />
        <div className="grid gap-4 sm:grid-cols-3">
          {kind === "trial" ? <>
            <Field label={t("Ends on")}><input type="date" required className="field" min={inDays(0)} max={inDays(364)} value={until} onChange={(e) => setUntil(e.target.value)} /></Field>
            <Field label={t("People at most")} hint={t("Everyone counts. Empty: no limit.")}><input type="number" inputMode="numeric" className="field" min={1} max={10000} value={people} onChange={(e) => setPeople(e.target.value)} /></Field>
          </> : <>
            <Field label={t("Plan")}><Select value={plan} onChange={(e) => setPlan(e.target.value as PlanKey)}>{PLANS.map((p) => <option key={p.key} value={p.key}>{planName(p.key)}</option>)}</Select></Field>
            {plan !== "free" && <>
              <Field label={t("Seats")}><input type="number" inputMode="numeric" required className="field" min={1} max={10000} value={seats} onChange={(e) => setSeats(e.target.value)} /></Field>
              <Field label={t("Ends on")} hint={t("Empty: no end date.")}><input type="date" className="field" min={inDays(0)} value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
            </>}
          </>}
        </div>
        <Button type="submit" loading={busy}>{kind === "trial" ? (running ? t("Save the trial") : t("Start a trial")) : t("Save the plan")}</Button>
        <p className="text-small text-mute">{kind === "trial" ? t("A trial has everything in Business. When it ends the workspace moves to Free and nothing is deleted.") : t("Given by you, not billed by ProjectFlow. The company's admins are told about the change.")}</p>
      </form>
    </Part>
  );
}
const Field = ({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) => (
  <label className="block"><span className="mb-1 block font-medium">{label}</span>{children}{hint && <span className="mt-1 block text-small text-mute">{hint}</span>}</label>
);

function Modules({ c, busy, save }: { c: Company; busy: boolean; save: (off: string[]) => void }) {
  const [off, setOff] = useState<string[]>(c.modules_off);
  const same = off.length === c.modules_off.length && off.every((k) => (c.modules_off as string[]).includes(k));
  return (
    <Part title={t("Modules")} hint={t("Tickets, tasks and projects are always on. Switching a module off hides its data, also from the company's own export. Nothing is deleted.")}>
      <div className="grid gap-x-8 divide-y divide-line sm:grid-cols-2 sm:divide-y-0">
        {MODULES.map((m) => <Toggle key={m.key} label={m.label()} hint={m.hint()} checked={!off.includes(m.key)} onChange={(on) => setOff(on ? off.filter((k) => k !== m.key) : [...off, m.key])} />)}
      </div>
      <Button className="mt-3" loading={busy} disabled={same} onClick={() => save(off)}>{t("Save modules")}</Button>
    </Part>
  );
}

function Access({ c, busy, save }: { c: Company; busy: boolean; save: (on: boolean, reason: string | null) => void }) {
  const [reason, setReason] = useState("");
  const [confirm, dialog] = useConfirm();
  if (c.suspended_at) {
    return (
      <Part title={t("Access")}>
        <p className="mb-3 text-bad">{t("Suspended on {date}.", { date: day(c.suspended_at) })} {c.suspended_reason}</p>
        <Button loading={busy} onClick={() => save(false, null)}>{t("Reopen the company")}</Button>
      </Part>
    );
  }
  const suspend = async () => {
    if (await confirm({ title: t("Suspend {org}?", { org: c.name }), danger: true, action: t("Suspend the company"),
      body: plural(c.people, t("{n} person is locked out at once, along with API keys and the portal. Nothing is deleted. A card subscription keeps running in Stripe.", { n: count(c.people) }),
        t("{n} people are locked out at once, along with API keys and the portal. Nothing is deleted. A card subscription keeps running in Stripe.", { n: count(c.people) })) })) save(true, reason);
  };
  return (
    <Part title={t("Access")}>
      {dialog}
      <Field label={t("Reason (optional)")} hint={t("The company's people read it when they sign in.")}><input className="field" maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <Button variant="ghost" className="mt-3 text-bad" loading={busy} onClick={() => void suspend()}>{t("Suspend the company")}</Button>
    </Part>
  );
}

function logText({ action, detail: d }: Detail["log"][number]) {
  const off = MODULES.filter((m) => d.off?.includes(m.key)).map((m) => m.label());
  switch (action) {
    case "trial": return [t("Trial until {date}", { date: day(d.until!) }), d.people ? t("{n} people at most", { n: count(d.people) }) : t("no limit on people")].join(", ");
    case "plan": return [t("{plan} plan", { plan: planName(d.plan!) }), d.seats && plural(d.seats, t("{n} seat", { n: count(d.seats) }), t("{n} seats", { n: count(d.seats) })), d.until && t("until {date}", { date: day(d.until) })].filter(Boolean).join(", ");
    case "modules": return off.length ? t("Modules off: {list}", { list: off.join(", ") }) : t("All modules on");
    case "suspended": return d.reason ? t("Suspended: {reason}", { reason: d.reason }) : t("Suspended");
    case "reopened": return t("Reopened");
  }
}
const History = ({ log }: { log: Detail["log"] }) => (
  <Part title={t("What super admins did")}>
    {!log.length ? <p className="text-mute">{t("Nothing yet.")}</p> : (
      <ul className="space-y-2">{log.map((l) => <li key={l.id}>{logText(l)}<span className="block text-small text-mute">{day(l.at)}{l.actor && `, ${l.actor}`}</span></li>)}</ul>
    )}
  </Part>
);
