import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Check } from "../../components/icons";
import { Spinner } from "../../components/ui";
import { PRIORITY, STATUS, duration } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { perform, settle, type Message, type Proposal } from "./actions";

const TITLE: Record<Proposal["kind"], () => string> = {
  create_ticket: () => t("Create a request"),
  create_task: () => t("Create a task"),
  comment: () => t("Post a comment"),
  update_ticket: () => t("Update a ticket"),
  log_time: () => t("Log time"),
};
const title = (p: Proposal) => p.kind === "comment" ? (p.internal ? t("Add an internal note") : p.target.type === "ticket" ? t("Post a reply") : t("Post a comment")) : TITLE[p.kind]();
/** The confirm button names the action, never a bare "OK". */
const verb = (p: Proposal) => ({
  create_ticket: () => t("Create request"), create_task: () => t("Create task"), update_ticket: () => t("Apply changes"), log_time: () => t("Log time"),
  comment: () => (p.kind === "comment" && p.internal ? t("Add note") : t("Post")),
})[p.kind]();
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(locale(), { weekday: "short", day: "numeric", month: "short" });

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 py-1">
      <dt className="text-mute">{label}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}
const Change = ({ from, to }: { from: ReactNode; to: ReactNode }) => (
  <span><span className="text-mute line-through decoration-line-strong">{from}</span> <span aria-hidden className="text-dim">→</span><span className="sr-only">{t("to##change")}</span> <span className="font-medium">{to}</span></span>
);

/** Exactly what will happen, then the user decides. Nothing runs until they confirm, and it runs as them. */
function Details({ p }: { p: Proposal }) {
  switch (p.kind) {
    case "create_ticket": return <>
      <Row label={t("Title")}>{p.title}</Row>
      <Row label={t("Priority")}>{PRIORITY[p.priority].label}</Row>
      {p.description && <Row label={t("Details")}><span className="whitespace-pre-wrap">{p.description}</span></Row>}
    </>;
    case "create_task": return <>
      <Row label={t("Title")}>{p.title}</Row>
      {p.ticket && <Row label={t("Ticket")}>{p.ticket.label}</Row>}
      {(p.project || !p.ticket) && <Row label={t("Project")}>{p.project?.label ?? t("No project")}</Row>}
      {p.assignee && <Row label={t("Assignee")}>{t("You")}</Row>}
      <Row label={t("Priority")}>{PRIORITY[p.priority].label}</Row>
      {p.due_date && <Row label={t("Due")}>{day(p.due_date)}</Row>}
      {p.why && <Row label={t("Why")}><span className="text-mute">{p.why}</span></Row>}
      {p.description && <Row label={t("Details")}><span className="whitespace-pre-wrap">{p.description}</span></Row>}
    </>;
    case "comment": return <>
      <Row label={t("On##target")}>{p.target.label}</Row>
      <Row label={t("Visible to")}>{p.internal ? t("Support staff only") : p.target.type === "ticket" ? t("The requester and support staff") : t("Everyone who can see the task")}</Row>
      <blockquote className="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap rounded-lg bg-fg/[.04] px-3 py-2.5 text-[13.5px] leading-relaxed">{p.body}</blockquote>
    </>;
    case "update_ticket": return <>
      <Row label={t("Ticket")}>{p.ticket.label}</Row>
      {p.changes.status && <Row label={t("Status")}><Change from={STATUS[p.changes.status.from]?.label ?? p.changes.status.from} to={STATUS[p.changes.status.to]?.label ?? p.changes.status.to} /></Row>}
      {p.changes.priority && <Row label={t("Priority")}><Change from={PRIORITY[p.changes.priority.from].label} to={PRIORITY[p.changes.priority.to].label} /></Row>}
      {p.changes.assignee && <Row label={t("Assignee")}><Change from={p.changes.assignee.from?.name ?? t("Unassigned")} to={p.changes.assignee.to.name} /></Row>}
    </>;
    case "log_time": return <>
      <Row label={t("On##target")}>{p.target.label}</Row>
      <Row label={t("Time")}>{duration(p.minutes)}</Row>
      <Row label={t("Day")}>{day(p.date)}</Row>
      {p.note && <Row label={t("Note")}>{p.note}</Row>}
    </>;
  }
}

export function ProposalCard({ proposal: p, message }: { proposal: Proposal; message: Message }) {
  const me = useMe();
  const qc = useQueryClient();
  const [state, setState] = useState(p.state);
  const [to, setTo] = useState(p.to);
  const run = useMutation({
    mutationFn: async (confirm: boolean) => {
      const dest = confirm ? await perform(p, me) : undefined;
      setState(confirm ? "done" : "dismissed"); setTo(dest);
      // the action itself succeeded: a failure to record it on the message must not hide that
      await settle(message, p.id, { state: confirm ? "done" : "dismissed", to: dest }).catch(() => {});
      if (confirm) await qc.invalidateQueries(); // the change may show anywhere: tickets, tasks, timesheet
      else qc.invalidateQueries({ queryKey: ["copilot", "messages"] });
    },
  });
  const settled = state !== "pending";

  return (
    <section aria-label={title(p)} className="mt-3 overflow-hidden rounded-xl border border-line-strong bg-surface">
      <div className="flex items-center justify-between gap-3 border-b border-line px-3.5 py-2.5">
        <p className="text-[13px] font-medium">{title(p)}</p>
        {state === "pending" && <span className="text-[11.5px] text-dim">{t("Needs your confirmation")}</span>}
        {state === "done" && <span className="flex items-center gap-1 text-[12px] font-medium text-ok"><Check size={13} />{t("Done##action")}</span>}
        {state === "dismissed" && <span className="text-[12px] text-dim">{t("Dismissed")}</span>}
      </div>
      <dl className={settled ? "px-3.5 py-2.5 text-[13px] opacity-70" : "px-3.5 py-2.5 text-[13px]"}><Details p={p} /></dl>
      {run.error && <p role="alert" className="mx-3.5 mb-2.5 rounded-lg bg-bad/10 px-3 py-2 text-[12.5px] text-bad first-letter:uppercase">{run.error.message}</p>}
      {!settled && (
        <div className="flex items-center justify-end gap-2 border-t border-line px-3.5 py-2.5">
          <button className="btn btn-quiet btn-sm" disabled={run.isPending} onClick={() => run.mutate(false)}>{t("Dismiss##proposal")}</button>
          <button className="btn btn-solid btn-sm" disabled={run.isPending} onClick={() => run.mutate(true)}>
            {run.isPending && <Spinner size={12} />}{verb(p)}
          </button>
        </div>
      )}
      {state === "done" && to && (
        <div className="border-t border-line px-3.5 py-2 text-right"><Link to={to} className="text-[12.5px] font-medium text-mute hover:text-fg">{t("Open##verb")} →</Link></div>
      )}
    </section>
  );
}
