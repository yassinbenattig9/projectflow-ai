/** "My approvals": what waits for my decision, what comes next, and what I decided. */
import { Link } from "react-router-dom";
import { Empty, ErrorNote, Page, PageHeader, StatusPill } from "../../components/ui";
import { ago, ticketRef, usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { useMine, type MyApproval } from "./data";
import { requesterName } from "../contacts/name";
import { DecisionForm, MoveApproval, StateTag } from "./Panel";

export default function MyApprovals() {
  const me = useMe();
  const q = useMine(me);
  const { data: people } = usePeople(me.orgId);
  const all = q.data ?? [];
  const now = all.filter((a) => a.approval_actionable);
  const later = all.filter((a) => a.decision === "pending" && !a.approval_actionable);
  const done = all.filter((a) => a.decision !== "pending").slice(0, 50);

  const row = (a: MyApproval, decide = false) => {
    const tk = a.tickets;
    const who = (id: string | null) => (id && people?.get(id)?.full_name) || t("former member");
    const earlier = (tk?.ticket_approvals ?? []).filter((x) => x.step < a.step).sort((x, y) => x.step - y.step);
    return (
      <li key={a.id} className="px-4 py-3 sm:px-5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-[12rem] flex-1">
            <Link to={`/app/tickets/${a.ticket_id}`} className="font-medium hover:underline">
              {tk ? <><span className="text-mute">{ticketRef(tk.number)}</span> · {tk.title}</> : t("Ticket")}
            </Link>
            <p className="text-[13px] text-mute">
              {t("Approval asked by {name}", { name: who(a.requested_by) })}
              {tk && <> · {t("Opened by {name}", { name: requesterName(tk, people) })}</>} · {t("Step {n}", { n: a.step })} · {ago(a.decided_at ?? a.requested_at)}
            </p>
            {a.comment && <p className="mt-1 text-[13.5px] text-fg/80">“{a.comment}”</p>}
          </div>
          {tk && <StatusPill status={tk.status} />}
          <StateTag a={a} />
        </div>
        {decide && tk && (
          <div className="mt-2 max-w-2xl space-y-2">
            {tk.description && <p className="line-clamp-6 whitespace-pre-line rounded-xl bg-fg/[.03] px-3 py-2 text-[14px] text-fg/80">{tk.description}</p>}
            {earlier.length > 0 && (
              <div>
                <p className="eyebrow mb-1">{t("Earlier steps")}</p>
                <ul className="space-y-0.5 text-[13px]">
                  {earlier.map((x) => (
                    <li key={x.id}>
                      <span className="text-mute">{t("Step {n}", { n: x.step })}</span> · {who(x.approver_id)} · {x.decision === "approved" ? t("Approved") : t("Rejected")}
                      {x.comment && <span className="text-mute"> · “{x.comment}”</span>}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <DecisionForm a={a} />
            <MoveApproval a={a} ticket={tk} chain={tk.ticket_approvals} />
          </div>
        )}
      </li>
    );
  };

  return (
    <Page>
      <PageHeader eyebrow={t("Approvals")} title={t("Requests waiting")} accent={t("on you")}>
        {t("Tickets that need your go-ahead before the team can work on them. Earlier steps decide first.")}
      </PageHeader>
      <ErrorNote error={q.error} />
      {q.isPending ? <div className="skeleton h-32" /> : (
        <div className="space-y-8">
          <section aria-labelledby="ap-now">
            <h2 id="ap-now" className="mb-3 text-[16px] font-medium">{t("To decide")} <span className="text-mute">· {now.length}</span></h2>
            {now.length === 0 ? <Empty title={t("Nothing waits for your approval")}>{t("When a ticket needs your go-ahead, it shows up here and in your notifications.")}</Empty>
              : <ul className="card divide-y divide-line">{now.map((a) => row(a, true))}</ul>}
          </section>
          {later.length > 0 && (
            <section aria-labelledby="ap-later">
              <h2 id="ap-later" className="mb-1 text-[16px] font-medium">{t("Coming up")}</h2>
              <p className="mb-3 text-[13.5px] text-mute">{t("You'll be asked once the earlier steps are approved.")}</p>
              <ul className="card divide-y divide-line">{later.map((a) => row(a))}</ul>
            </section>
          )}
          {done.length > 0 && (
            <section aria-labelledby="ap-done">
              <h2 id="ap-done" className="mb-3 text-[16px] font-medium">{t("Decided")}</h2>
              <ul className="card divide-y divide-line">{done.map((a) => row(a))}</ul>
            </section>
          )}
        </div>
      )}
    </Page>
  );
}
