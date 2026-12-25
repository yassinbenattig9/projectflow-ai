import clsx from "clsx";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Arrow, Check, Folder, Inbox } from "../../components/icons";
import { SlaText, StatusPill, useToast } from "../../components/ui";
import { ticketRef } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import type { Ticket } from "../../lib/types";
import type { MyApproval } from "../approvals/data";
import { useOpenTask, usePatchTasks, type WorkTask } from "../work/data";
import { DueTag } from "../work/ui";

const ROW = "flex min-h-11 items-center gap-3 px-4 py-2 text-body hover:bg-fg/[.03]";
const Icon = ({ children }: { children: ReactNode }) => <span className="grid size-5 shrink-0 place-items-center text-mute" aria-hidden>{children}</span>;

export function TicketRow({ ticket, end, status }: { ticket: Ticket; end?: ReactNode; status?: boolean }) {
  return (
    <li>
      <Link to={`/app/tickets/${ticket.id}`} className={ROW}>
        <Icon><Inbox size={15} /></Icon>
        <span className="hidden w-20 shrink-0 text-small tabular text-mute sm:block">{ticketRef(ticket.number)}</span>
        <span className="min-w-0 flex-1 truncate">{ticket.title}</span>
        {status && <span className="shrink-0"><StatusPill status={ticket.status} /></span>}
        {end ?? <SlaText ticket={ticket} />}
      </Link>
    </li>
  );
}
export function ApprovalRow({ approval }: { approval: MyApproval }) {
  return (
    <li>
      <Link to="/app/approvals" className={ROW}>
        <Icon><Check size={15} /></Icon>
        <span className="hidden w-20 shrink-0 text-small tabular text-mute sm:block">{approval.tickets && ticketRef(approval.tickets.number)}</span>
        <span className="min-w-0 flex-1 truncate">{approval.tickets?.title}</span><span className="shrink-0 text-small text-mute">{t("Your approval")}</span>
      </Link>
    </li>
  );
}
export function ReviewRow({ project }: { project: { id: string; title: string } }) {
  return (
    <li>
      <Link to={`/app/projects/${project.id}`} className={ROW}>
        <Icon><Folder size={15} /></Icon><span className="hidden w-20 shrink-0 text-small text-mute sm:block">{t("Project")}</span>
        <span className="min-w-0 flex-1 truncate">{project.title}</span><span className="shrink-0 text-small text-mute">{t("Plan to review")}</span>
      </Link>
    </li>
  );
}
export function TaskRow({ task, overdue }: { task: WorkTask; overdue?: boolean }) {
  const me = useMe();
  const open = useOpenTask();
  const patch = usePatchTasks(me.orgId);
  const toast = useToast();
  const complete = () => patch.mutate({ ids: [task.id], patch: { status: "done" } }, {
    onSuccess: () => toast(t("“{title}” done", { title: task.title })), onError: (e) => toast(e.message, "bad"),
  });
  return (
    <li className={ROW}>
      <button type="button" onClick={complete} aria-label={t("Mark “{title}” as done", { title: task.title })} title={t("Mark as done")}
        className="relative grid size-5 shrink-0 place-items-center rounded-full border border-line-strong text-transparent after:absolute after:-inset-3 hover:border-ok hover:text-ok focus-visible:text-ok"><Check size={12} /></button>
      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => open(task.id)}>
        <span className="flex items-center gap-3"><span className="hidden w-20 shrink-0 text-small text-mute sm:block">{t("Task")}</span><span className="min-w-0 truncate">{task.title}</span></span>
      </button>
      <DueTag due={task.due_date} overdue={overdue} />
    </li>
  );
}

/** A count that opens the list it counts. */
export function Tile({ to, n, label, alert }: { to: string; n: number; label: string; alert?: boolean }) {
  return (
    <Link to={to} className="card flex min-h-16 flex-col justify-center px-4 py-2.5 hover:border-line-strong">
      <span className={clsx("text-title tabular", n === 0 ? "text-mute" : alert && "text-bad")}>{n}</span>
      <span className="text-small text-mute">{label}</span>
    </Link>
  );
}
export function Block({ title, count, link, children }: { title: string; count?: number; link?: { to: string; label: string }; children: ReactNode }) {
  return (
    <section aria-label={title} className="mb-6">
      <div className="mb-2 flex min-h-7 items-center gap-2">
        <h2 className="text-body font-semibold">{title}</h2>{count != null && <span className="text-small tabular text-mute">{count}</span>}
        {link && <Link to={link.to} className="ml-auto flex items-center gap-1 text-small text-mute hover:text-fg">{link.label} <Arrow size={12} /></Link>}
      </div>
      {children}
    </section>
  );
}
export const Rows = ({ children }: { children: ReactNode }) => <ul className="card divide-y divide-line overflow-hidden">{children}</ul>;
export const Quiet = ({ children }: { children: ReactNode }) => <p className="card px-4 py-6 text-center text-body text-mute">{children}</p>;
