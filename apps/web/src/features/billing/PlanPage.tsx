import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { Check } from "../../components/icons";
import { ErrorNote, QueryError, Spinner, useToast } from "../../components/ui";
import { getLang, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api, supabase } from "../../lib/supabase";
import { Modal, SaveButton, Section, must, plural, useConfirm } from "../admin/kit";
import { FEATURE_LABELS, count, day, daysLeft, euros, gigabytes, planName } from "./labels";
import { PLANS, quote, type Period, type PlanKey } from "./plans";

interface Use { used: number; limit: number | null }
interface Overview {
  plan: PlanKey; chosen_plan: PlanKey; status: "trialing" | "active" | "past_due" | "paused"; period: Period | null; seats: number | null;
  trial_ends_at: string | null; period_end: string | null; cancel_at_period_end: boolean; ends_at: string | null; provider: "stripe" | null; has_customer: boolean;
  ai_cap: number | null; ai_included: number; resets_at: string;
  people?: Use | null; // trial only
  usage: Record<"seats" | "projects" | "automation_runs" | "ai_actions" | "storage_bytes", Use>;
  request: { id: string; plan: PlanKey; seats: number; period: Period; quoted_cents: number; created_at: string; created_by: string | null } | null;
}

/** Admins: the plan, what is used of it, what another one costs, and how to leave. Postgres and the API decide; this only shows and asks. */
export default function PlanPage() {
  const me = useMe();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const paid = params.has("paid");
  const plan = useQuery({
    queryKey: ["billing", "overview", me.orgId],
    queryFn: async () => {
      const [o, sub, members] = await Promise.all([
        must(supabase.rpc("billing_overview", { p_org: me.orgId })) as Promise<Overview>,
        must(supabase.from("subscriptions").select("people_cap").eq("org_id", me.orgId).single()) as Promise<{ people_cap: number | null }>,
        supabase.from("memberships").select("user_id", { count: "exact", head: true }).eq("org_id", me.orgId),
      ]);
      const trial = o.status === "trialing" && !!o.trial_ends_at && Date.parse(o.trial_ends_at) > Date.now();
      return { ...o, people: trial && sub.people_cap ? { used: members.count ?? 0, limit: sub.people_cap } : null };
    },
    refetchInterval: (q) => (paid && q.state.data?.provider !== "stripe" ? 3000 : false),
  });
  const card = useQuery({ queryKey: ["billing", "stripe"], staleTime: Infinity, queryFn: () => api<{ stripe: boolean }>("/v1/billing/status", undefined, "GET") });
  const refresh = () => qc.invalidateQueries({ queryKey: ["billing"] });
  const o = plan.data;
  const confirmed = paid && o?.provider === "stripe";
  useEffect(() => { if (confirmed) void qc.invalidateQueries({ queryKey: ["billing", "chip"] }); }, [confirmed, qc]);

  if (plan.error || card.error) return <QueryError error={plan.error ?? card.error} onRetry={() => { void plan.refetch(); void card.refetch(); }} />;
  if (!o || !card.data) return <div className="skeleton h-96" />;
  return (
    <div className="space-y-6">
      {paid && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface px-4 py-3 text-[14px]">
          {confirmed ? <span className="text-ok">{t("Payment confirmed. Thank you!")}</span>
            : <span className="flex items-center gap-2"><Spinner /> {t("Waiting for the payment to be confirmed. This usually takes a few seconds; you can leave this page.")}</span>}
          <button className="btn btn-quiet btn-sm" onClick={() => setParams({}, { replace: true })}>{t("Dismiss")}</button>
        </div>
      )}
      <Current o={o} refresh={refresh} />
      <Usage o={o} />
      <Change key={`${o.chosen_plan}${o.period}${o.seats}`} o={o} card={card.data.stripe} refresh={refresh} />
      <Compare current={o.plan} />
      <AiCap key={o.ai_cap} o={o} refresh={refresh} />
    </div>
  );
}

/** Runs one action at a time and keeps its error on screen. */
function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return { busy, error, run };
}

const seatsText = (n: number) => plural(n, t("{n} seat", { n: count(n) }), t("{n} seats", { n: count(n) }));
const perPeriod = (cents: number, p: Period) => (p === "month" ? t("{price} per month", { price: euros(cents) }) : t("{price} per year", { price: euros(cents) }));

function Current({ o, refresh }: { o: Overview; refresh: () => unknown }) {
  const me = useMe();
  const { busy, error, run } = useAction();
  const [confirm, dialog] = useConfirm();
  const running = o.status === "active" && !!o.period_end && Date.parse(o.period_end) > Date.now();
  const canCancel = o.chosen_plan !== "free" && (o.provider === "stripe" || running);
  const setCancel = async (cancel: boolean) => {
    if (o.provider === "stripe") await api("/v1/billing/cancel", { orgId: me.orgId, cancel });
    else await must(supabase.from("subscriptions").update({ cancel_at_period_end: cancel }).eq("org_id", me.orgId).select("org_id").single());
    await refresh();
  };
  const cancel = async () => {
    const until = o.period_end ? day(o.period_end) : "";
    if (await confirm({ title: t("Cancel the {plan} plan?", { plan: planName(o.chosen_plan) }), action: t("Cancel the plan"), danger: true,
      body: t("You keep everything until {date} and pay nothing after that. Then the workspace moves to Free: nothing is deleted, and you can still read and export all of it.", { date: until }) })) await run(() => setCancel(true));
  };
  const trial = o.status === "trialing" && o.trial_ends_at;
  const left = trial ? daysLeft(trial) : 0;
  const price = o.seats && o.period ? quote(PLANS.find((p) => p.key === o.chosen_plan)!, o.seats, o.period) : null;

  return (
    <Section title={t("Your plan")} actions={<>
      {o.has_customer && <button className="btn btn-ghost" disabled={busy} onClick={() => void run(async () => {
        window.location.assign((await api<{ url: string }>("/v1/billing/portal", { orgId: me.orgId, lang: getLang() })).url);
      })}>{t("Invoices and payment method")}</button>}
      {canCancel && (o.cancel_at_period_end
        ? <button className="btn btn-solid" disabled={busy} onClick={() => void run(() => setCancel(false))}>{t("Keep the plan")}</button>
        : <button className="btn btn-ghost" disabled={busy} onClick={() => void cancel()}>{t("Cancel the plan")}</button>)}
    </>}>
      {dialog}
      <p className="text-[22px] font-medium tracking-[-0.02em]">{planName(o.plan)}</p>
      <div className="mt-1 space-y-1 text-[14px] text-mute">
        {trial && left > 0 && <p>{plural(left, t("Trial: {n} day left", { n: left }), t("Trial: {n} days left", { n: left }))}. {t("On {date} the workspace moves to Free. Nothing is deleted.", { date: day(trial) })}</p>}
        {trial && !left && <p>{t("The Business trial has ended. Nothing was deleted: choose a plan below to add more.")}</p>}
        {price != null && <p>{seatsText(o.seats!)}, {perPeriod(price, o.period!)} {t("excl. VAT")}</p>}
        {running && <p>{o.cancel_at_period_end ? t("Cancelled: the plan ends on {date}.", { date: day(o.period_end!) }) : t("Renews on {date}.", { date: day(o.period_end!) })}</p>}
      </div>
      {o.status === "past_due" && <Notice>{o.plan === "free"
        ? t("The last payment failed and the 14 days to fix it are over, so Free limits apply. Update the payment method to get your plan back.")
        : t("The last payment failed. Your plan keeps working until {date}: update the payment method before then.", { date: o.ends_at ? day(o.ends_at) : "" })}</Notice>}
      {o.status === "paused" && <Notice>{t("The plan is paused because an invoice is unpaid, so Free limits apply. Pay it to get your plan back.")}</Notice>}
      {!!error && <div className="mt-4"><ErrorNote error={error} /></div>}
    </Section>
  );
}
const Notice = ({ children }: { children: ReactNode }) => <p role="alert" className="mt-4 rounded-[10px] bg-bad-soft px-4 py-3 text-[14px] text-bad">{children}</p>;

function Usage({ o }: { o: Overview }) {
  const rows: [string, Use, (n: number) => string, string?][] = [
    ...(o.people ? [[t("People during the trial"), o.people, count, t("Everyone counts, requesters too. A plan lifts this limit.")] as [string, Use, typeof count, string]] : []),
    [t("Seats"), o.usage.seats, count, t("Agents, managers and admins. Requesters are free.")],
    [t("Open projects"), o.usage.projects, count],
    [t("AI actions this month"), o.usage.ai_actions, count, t("At the limit AI pauses until {date}. There is never an extra charge.", { date: day(o.resets_at) })],
    [t("Automation runs this month"), o.usage.automation_runs, count, t("At the limit rules pause until {date}, except SLA rules.", { date: day(o.resets_at) })],
    [t("File storage"), o.usage.storage_bytes, gigabytes],
  ];
  return (
    <Section title={t("Usage")}>
      <ul className="grid gap-x-10 gap-y-5 sm:grid-cols-2">
        {rows.map(([label, u, fmt, hint]) => {
          const share = u.limit == null ? 0 : u.limit ? Math.min(1, u.used / u.limit) : 1;
          return (
            <li key={label}>
              <div className="flex justify-between gap-3 text-[14px]">
                <span>{label}</span>
                <span className="text-right tabular text-mute">{u.limit == null ? t("{x}, no limit", { x: fmt(u.used) }) : t("{x} of {y}", { x: fmt(u.used), y: fmt(u.limit) })}</span>
              </div>
              {u.limit != null && (
                <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-fg/10">
                  <div className={clsx("h-full rounded-full", share >= 1 ? "bg-bad" : share >= 0.8 ? "bg-warn" : "bg-ink")} style={{ width: `${share * 100}%` }} />
                </div>
              )}
              {hint && <p className="mt-1 text-[12.5px] text-mute">{hint}</p>}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

interface Preview { at: number; total_cents: number; tax_cents: number; due_cents: number }
const PAID = PLANS.filter((p) => p.key !== "free");

/** Another plan, period or number of seats. By card when Stripe is connected; otherwise, and for Enterprise, a request to us. */
function Change({ o, card, refresh }: { o: Overview; card: boolean; refresh: () => unknown }) {
  const me = useMe();
  const toast = useToast();
  const { busy, error, run } = useAction();
  const used = Math.max(1, o.usage.seats.used);
  const subscribed = o.provider === "stripe";
  const [key, setKey] = useState<PlanKey>(o.period && o.chosen_plan !== "free" ? o.chosen_plan : "team");
  const [wanted, setPeriod] = useState<Period>(o.period ?? "year");
  const [text, setText] = useState(String(Math.max(used, o.seats ?? 0)));
  const [preview, setPreview] = useState<Preview | null>(null);
  const plan = PLANS.find((p) => p.key === key)!;
  const period: Period = plan.monthly_cents == null ? "year" : wanted;
  const seats = Number(text);
  const valid = Number.isInteger(seats) && seats >= used && seats <= 1000;
  const total = valid ? quote(plan, seats, period) : null;
  const same = o.period === period && o.chosen_plan === key && o.seats === seats;
  const byCard = card && key !== "enterprise";
  const choice = { orgId: me.orgId, plan: key, period, seats };

  const submit = () => run(async () => {
    if (!byCard) {
      await must(supabase.from("billing_requests").insert({ org_id: me.orgId, plan: key, seats, period }).select("id").single());
      await refresh();
    } else if (subscribed) setPreview(await api<Preview>("/v1/billing/preview", choice));
    else window.location.assign((await api<{ url: string }>("/v1/billing/checkout", { ...choice, lang: getLang() })).url);
  });
  const change = () => run(async () => {
    const at = preview!.at;
    setPreview(null);
    const { pay_url } = await api<{ pay_url: string | null }>("/v1/billing/change", { ...choice, at });
    if (pay_url) { window.location.assign(pay_url); return; } // the bank wants a confirmation: the old plan stays until then
    await refresh();
    toast(t("Plan changed"));
  });

  if (o.request) {
    const r = o.request;
    return (
      <Section title={t("Your request")} hint={t("We'll contact you to set it up. Nothing changes and nothing is charged until then.")}
        actions={<button className="btn btn-ghost" disabled={busy} onClick={() => void run(async () => {
          await must(supabase.from("billing_requests").update({ status: "cancelled" }).eq("id", r.id).select("id").single());
          await refresh();
        })}>{t("Withdraw the request")}</button>}>
        <p className="text-[14px]">{planName(r.plan)}, {seatsText(r.seats)}, {perPeriod(r.quoted_cents, r.period)} {t("excl. VAT")}</p>
        <p className="mt-1 text-[13px] text-mute">{r.created_by ? t("Sent by {name} on {date}", { name: r.created_by, date: day(r.created_at) }) : t("Sent on {date}", { date: day(r.created_at) })}</p>
        {!!error && <div className="mt-4"><ErrorNote error={error} /></div>}
      </Section>
    );
  }
  return (
    <Section title={o.period ? t("Change the plan or the seats") : t("Choose a plan")} hint={t("Prices are in euros, excluding VAT (HT). You only pay for agents, managers and admins.")}>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <fieldset className="grid gap-3 sm:grid-cols-3">
          <legend className="label">{t("Plan")}</legend>
          {PAID.map((p) => {
            const m = p.key !== "enterprise" && wanted === "month" ? p.monthly_cents! : p.annual_cents / 12;
            return (
              <label key={p.key} className="flex cursor-pointer items-start gap-3 rounded-[10px] border border-line-strong p-4 has-checked:border-ink has-checked:bg-fg/[.03]">
                <input type="radio" name="plan" className="mt-1" checked={key === p.key} onChange={() => setKey(p.key)} />
                <span>
                  <span className="block font-medium">{planName(p.key)}</span>
                  <span className="block text-[13px] text-mute">{t("{price} per seat per month", { price: euros(m) })}</span>
                  {p.monthly_cents == null && <span className="block text-[13px] text-mute">{t("Billed once a year")}</span>}
                </span>
              </label>
            );
          })}
        </fieldset>
        <div className="mt-4 grid items-start gap-4 sm:grid-cols-2">
          <label><span className="label">{t("Billing period")}</span>
            <select className="field" value={period} disabled={plan.monthly_cents == null} onChange={(e) => setPeriod(e.target.value as Period)}>
              <option value="year">{t("Yearly, cheaper")}</option>
              <option value="month">{t("Monthly")}</option>
            </select>
          </label>
          <label><span className="label">{t("Seats")}</span>
            <input className="field" type="number" inputMode="numeric" min={used} max={1000} step={1} required value={text} onChange={(e) => setText(e.target.value)} aria-invalid={!valid} aria-describedby="seats-hint" />
            <span id="seats-hint" className={clsx("mt-1 block text-[12.5px]", valid ? "text-mute" : "text-bad")}>
              {seats > 1000 ? t("For more than 1,000 seats, write to us.") : t("At least {n}: that many people hold a seat now. To go lower, make someone a requester first.", { n: used })}
            </span>
          </label>
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-t border-line pt-5">
          <div aria-live="polite">
            <p className="text-[20px] font-medium tabular">{total == null ? "—" : perPeriod(total, period)} <span className="text-[13px] font-normal text-mute">{t("excl. VAT")}</span></p>
            <p className="mt-1 max-w-md text-[13px] text-mute">
              {!byCard ? t("We'll contact you to set it up. Nothing changes and nothing is charged until then.")
                : subscribed ? t("You'll see the exact amount, VAT included, before anything is charged.")
                  : t("Paid in advance, from today. VAT is added on the payment page, before you confirm. It renews until you cancel, which you can do here at any time.")}
            </p>
          </div>
          <SaveButton busy={busy} disabled={!valid || same}>{!byCard ? t("Request this plan") : subscribed ? t("See the exact amount") : t("Go to payment")}</SaveButton>
        </div>
        {!!error && <div className="mt-4"><ErrorNote error={error} /></div>}
      </form>
      <Modal open={!!preview} onClose={() => setPreview(null)} title={t("Confirm the change")} footer={<>
        <button className="btn btn-ghost" onClick={() => setPreview(null)}>{t("Back")}</button>
        <button className="btn btn-solid" onClick={() => void change()}>{preview && preview.due_cents > 0 ? t("Pay {price} now", { price: euros(preview.due_cents) }) : t("Change the plan")}</button>
      </>}>
        {preview && total != null && (
          <div className="space-y-2 text-[14.5px]">
            <p>{planName(key)}, {seatsText(seats)}, {perPeriod(total, period)} {t("excl. VAT")}</p>
            {preview.due_cents > 0 && <p>{t("Due now: {price}, including {vat} VAT, for the time left in the current period.", { price: euros(preview.due_cents), vat: euros(preview.tax_cents) })}</p>}
            {preview.total_cents < 0 && <p>{t("Nothing to pay now. {price} is credited to your next invoices.", { price: euros(-preview.total_cents) })}</p>}
            {preview.due_cents <= 0 && preview.total_cents >= 0 && <p>{t("Nothing to pay now.")}</p>}
          </div>
        )}
      </Modal>
    </Section>
  );
}

function Compare({ current }: { current: PlanKey }) {
  const none = t("No limit");
  const rows: [string, (p: (typeof PLANS)[number]) => ReactNode][] = [
    [t("Per seat per month, paid monthly"), (p) => (p.monthly_cents == null ? "—" : euros(p.monthly_cents))],
    [t("Per seat per month, paid yearly"), (p) => euros(p.annual_cents / 12)],
    [t("Seats"), (p) => (p.limits.seats ? count(p.limits.seats) : none)],
    [t("Open projects"), (p) => (p.limits.projects ? count(p.limits.projects) : none)],
    [t("AI actions per month"), (p) => (p.limits.ai_actions_per_seat ? t("{n} per seat, shared", { n: count(p.limits.ai_actions_per_seat) }) : count(p.limits.ai_actions ?? 0))],
    [t("Automation runs per month"), (p) => count(p.limits.automation_runs)],
    [t("File storage"), (p) => gigabytes(p.limits.storage_bytes)],
    ...FEATURE_LABELS.map(([f, label]): [string, (p: (typeof PLANS)[number]) => ReactNode] => [label(), (p) => (p.features.includes(f)
      ? <><Check size={14} className="inline" /><span className="sr-only">{t("Included")}</span></> : <><span aria-hidden>—</span><span className="sr-only">{t("Not included")}</span></>)]),
  ];
  return (
    <Section title={t("Compare plans")} hint={t("Requesters are free and unlimited on every plan. Prices exclude VAT (HT).")}>
      <div tabIndex={0} role="group" aria-label={t("Compare plans")} className="relative -mx-5 overflow-x-auto md:-mx-6">
        <table className="w-full min-w-[640px] text-left text-[13.5px]">
          <thead className="border-y border-line">
            <tr>
              <td className="px-5 md:px-6" />
              {PLANS.map((p) => <th key={p.key} scope="col" className="px-3 py-2.5 font-medium">{planName(p.key)}{p.key === current && <span className="block text-[12px] font-normal text-mute">{t("Your plan")}</span>}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, cell]) => (
              <tr key={label} className="border-b border-line last:border-0">
                <th scope="row" className="px-5 py-2.5 font-normal text-mute md:px-6">{label}</th>
                {PLANS.map((p) => <td key={p.key} className="px-3 py-2.5 tabular">{cell(p)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}

function AiCap({ o, refresh }: { o: Overview; refresh: () => unknown }) {
  const me = useMe();
  const toast = useToast();
  const { busy, error, run } = useAction();
  const [text, setText] = useState(o.ai_cap == null ? "" : String(o.ai_cap));
  const value = text.trim() === "" ? null : Number(text);
  const valid = value == null || (Number.isInteger(value) && value >= 0 && value <= 1_000_000);
  return (
    <Section title={t("AI limit")} hint={t("Set a lower monthly limit for this workspace, or 0 to switch AI off. Leave it empty to use everything the plan includes: {n} actions a month.", { n: count(o.ai_included) })}>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void run(async () => {
        await must(supabase.from("subscriptions").update({ ai_cap: value }).eq("org_id", me.orgId).select("org_id").single());
        await refresh();
        toast(t("AI limit saved"));
      }); }}>
        <label className="w-full max-w-60"><span className="label">{t("AI actions per month")}</span>
          <input className="field" type="number" inputMode="numeric" min={0} max={1_000_000} step={1} value={text} onChange={(e) => setText(e.target.value)} aria-invalid={!valid} /></label>
        <SaveButton busy={busy} disabled={!valid || value === o.ai_cap}>{t("Save")}</SaveButton>
      </form>
      {!!error && <div className="mt-4"><ErrorNote error={error} /></div>}
    </Section>
  );
}
