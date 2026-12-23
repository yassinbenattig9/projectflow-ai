/** Approvals inside a ticket: the chain step by step, the current user's decision, and (for staff) a request form. */
import clsx from "clsx";
import { useId, useState } from "react";
import { Check, Plus, X } from "../../components/icons";
import { Avatar, ErrorNote, Spinner } from "../../components/ui";
import { ago, usePeople, type Person } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import type { PanelProps } from "../registry";
import { OPEN, useChain, useDecide, useRequest, type Approval } from "./data";
import { lastRejection, pickable } from "./lib";

export const STATE = {
  waiting: { label: () => t("Waiting for earlier steps"), cls: "border-line-strong text-mute" },
  pending: { label: () => t("To decide"), cls: "border-rose/40 bg-rose/[.08] text-rose-ink" },
  approved: { label: () => t("Approved"), cls: "border-ok/30 bg-ok/10 text-ok" },
  rejected: { label: () => t("Rejected"), cls: "border-bad/30 bg-bad/10 text-bad" },
};
export const stateOf = (a: Approval) => (a.decision === "pending" ? (a.approval_actionable ? "pending" : "waiting") : a.decision);

export function StateTag({ a }: { a: Approval }) {
  const s = STATE[stateOf(a)];
  return <span className={clsx("inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[12px] font-medium", s.cls)}>{s.label()}</span>;
}

/** Approve, or reject with a reason (required). The comment goes to the requester and the assignee. */
export function DecisionForm({ a, onDone }: { a: Approval; onDone?: () => void }) {
  const id = useId();
  const [comment, setComment] = useState("");
  const [rejecting, setRejecting] = useState(false);
  const decide = useDecide(() => { setComment(""); setRejecting(false); onDone?.(); });
  return (
    <form className="mt-2 space-y-2" onSubmit={(e) => {
      e.preventDefault();
      if (!rejecting || comment.trim()) decide.mutate({ id: a.id, approve: !rejecting, comment });
    }}>
      <label className="label !text-[12.5px]" htmlFor={id}>
        {rejecting ? t("Why do you reject it?") : t("Your comment")} {!rejecting && <span className="font-normal text-dim">{t("(optional)")}</span>}
      </label>
      <textarea id={id} className="field min-h-[4.5rem] text-[14px]" maxLength={2000} required={rejecting} value={comment}
        onChange={(e) => setComment(e.target.value)} />
      <div className="flex flex-wrap gap-1.5">
        {rejecting ? (
          <>
            <button className="btn btn-solid btn-sm" disabled={decide.isPending || !comment.trim()}>{decide.isPending ? <Spinner size={12} /> : <X size={13} />}{t("Reject request")}</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRejecting(false)}>{t("Back")}</button>
          </>
        ) : (
          <>
            <button className="btn btn-solid btn-sm" disabled={decide.isPending}>{decide.isPending ? <Spinner size={12} /> : <Check size={13} />}{t("Approve")}</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRejecting(true)}>{t("Reject")}</button>
          </>
        )}
      </div>
    </form>
  );
}

export function ApprovalsPanel({ id, orgId }: PanelProps) {
  const me = useMe();
  const q = useChain(id);
  const { data: people } = usePeople(orgId);
  const [asking, setAsking] = useState(false);
  if (q.isPending) return null;
  if (q.error) return <ErrorNote error={q.error} />;
  const { chain, ticket } = q.data;
  const canAsk = me.isStaff && !!ticket && OPEN.includes(ticket.status);
  if (chain.length === 0 && !canAsk) return null;

  const steps = [...new Set(chain.map((a) => a.step))].sort((x, y) => x - y);
  const name = (uid: string | null) => (uid && people?.get(uid)?.full_name) || t("former member");
  return (
    <section aria-labelledby={`appr-${id}`}>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 id={`appr-${id}`} className="text-[14px] font-medium">{t("Approvals")}</h2>
        {canAsk && !asking && <button className="btn btn-ghost btn-sm" onClick={() => setAsking(true)}><Plus size={13} />{t("Request approval")}</button>}
      </div>
      {ticket?.approval_gate === "rejected" && !asking && (() => {
        const r = lastRejection(chain);
        return (
          <div role="status" className="mb-3 rounded-xl border border-bad/30 bg-bad/[.06] px-3 py-2.5 text-[13.5px]">
            <p className="font-medium text-bad">{t("Rejected by {name}", { name: name(r?.approver_id ?? null) })}{r?.comment && <span className="font-normal text-fg/80"> · “{r.comment}”</span>}</p>
            {me.isStaff ? (
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <p className="min-w-0 flex-1 text-mute">{t("Work stays blocked. Request a new approval, or ask the requester whether to cancel the ticket.")}</p>
                {canAsk && <button className="btn btn-solid btn-sm" onClick={() => setAsking(true)}><Plus size={13} />{t("Request a new approval")}</button>}
              </div>
            ) : <p className="mt-1 text-mute">{t("This request wasn't approved. You can cancel it, or reply to explain.")}</p>}
          </div>
        );
      })()}
      {chain.length === 0 && !asking && <p className="text-[13.5px] text-mute">{t("Ask HR, finance or an owner to approve this request before work starts.")}</p>}
      {steps.length > 0 && (
        <ol className="space-y-3">
          {steps.map((s) => (
            <li key={s}>
              <p className="eyebrow mb-1.5">{t("Step {n}", { n: s })}</p>
              <ul className="space-y-2">
                {chain.filter((a) => a.step === s).map((a) => {
                  const p = people?.get(a.approver_id);
                  const mine = a.approver_id === me.id && a.approval_actionable;
                  return (
                    <li key={a.id} className={clsx("rounded-xl border border-line px-3 py-2.5", mine && "border-rose/40")}>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <Avatar name={p?.full_name} color={p?.avatar_color} size={26} />
                        <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{name(a.approver_id)}</span>
                        <StateTag a={a} />
                        <span className="text-[12px] text-dim">{ago(a.decided_at ?? a.requested_at)}</span>
                      </div>
                      {a.comment && <p className="mt-1.5 whitespace-pre-line text-[13.5px] text-fg/80">“{a.comment}”</p>}
                      {mine && <DecisionForm a={a} />}
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {asking && ticket && <RequestForm ticketId={id} chain={chain} people={people} requester={ticket.requester_id} onClose={() => setAsking(false)} />}
    </section>
  );
}

function RequestForm({ ticketId, chain, people, requester, onClose }: {
  ticketId: string; chain: Approval[]; people: Map<string, Person> | undefined; requester: string; onClose: () => void;
}) {
  const id = useId();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const current = Math.min(...chain.filter((a) => a.decision === "pending").map((a) => a.step)); // Infinity when none
  const next = Math.max(0, ...chain.map((a) => a.step)) + 1;
  const [parallel, setParallel] = useState(false);
  const step = Number.isFinite(current) && parallel ? current : next;
  const request = useRequest(ticketId, onClose);

  const needle = q.trim().toLowerCase();
  const options = pickable([...(people?.values() ?? [])], chain, requester)
    .filter((p) => (!needle || p.full_name.toLowerCase().includes(needle) || (p.title ?? "").toLowerCase().includes(needle)))
    .sort((a, b) => Number(picked.includes(b.id)) - Number(picked.includes(a.id)) || a.full_name.localeCompare(b.full_name))
    .slice(0, 8);
  const toggle = (uid: string) => setPicked((x) => (x.includes(uid) ? x.filter((y) => y !== uid) : x.length < 10 ? [...x, uid] : x));

  return (
    <form className="mt-3 space-y-3 rounded-xl border border-line p-3" onSubmit={(e) => {
      e.preventDefault();
      if (picked.length) request.mutate({ approvers: picked, step });
    }}>
      <div>
        <label className="label !text-[12.5px]" htmlFor={`${id}-q`}>{t("Approvers")}</label>
        <input id={`${id}-q`} className="field !py-2 text-[14px]" type="search" autoFocus placeholder={t("Search people")} value={q} onChange={(e) => setQ(e.target.value)} />
        <fieldset className="mt-2">
          <legend className="sr-only">{t("Choose approvers")}</legend>
          {options.length === 0 ? <p className="px-1 py-2 text-[13px] text-mute">{t("No one matches.")}</p> : (
            <ul className="max-h-60 space-y-0.5 overflow-y-auto">
              {options.map((p) => (
                <li key={p.id}>
                  <label className="flex cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-fg/[.04]">
                    <input type="checkbox" className="size-4 accent-[var(--color-rose)]" checked={picked.includes(p.id)} onChange={() => toggle(p.id)} />
                    <Avatar name={p.full_name} color={p.avatar_color} size={22} />
                    <span className="min-w-0 flex-1 truncate text-[14px]">{p.full_name}{p.title && <span className="text-mute"> · {p.title}</span>}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </fieldset>
        <p className="mt-1 px-1 text-[12.5px] text-mute">
          {t("{name} opened this ticket, so they can't approve it. People already in the chain aren't listed.", { name: people?.get(requester)?.full_name ?? t("The requester") })}
        </p>
      </div>
      {Number.isFinite(current) && (
        <fieldset className="space-y-1 text-[13.5px]">
          <legend className="label !text-[12.5px]">{t("When")}</legend>
          <label className="flex items-center gap-2"><input type="radio" name={`${id}-step`} className="accent-[var(--color-rose)]" checked={!parallel} onChange={() => setParallel(false)} />
            {t("After the current approvers (step {n})", { n: next })}</label>
          <label className="flex items-center gap-2"><input type="radio" name={`${id}-step`} className="accent-[var(--color-rose)]" checked={parallel} onChange={() => setParallel(true)} />
            {t("Alongside them (step {n}, all must approve)", { n: current })}</label>
        </fieldset>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <button className="btn btn-solid btn-sm" disabled={request.isPending || picked.length === 0}>
          {request.isPending && <Spinner size={12} />}{picked.length > 1 ? t("Ask {n} people", { n: picked.length }) : t("Ask for approval")}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>{t("Cancel")}</button>
      </div>
    </form>
  );
}
