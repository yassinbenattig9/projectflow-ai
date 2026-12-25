import { Avatar, DataState, Page, QueryError, Skeleton, SlaText } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { useMine } from "../approvals/data";
import { availabilityLabel } from "../admin/kit";
import { FirstRunChecklist } from "../onboarding/Checklist";
import { isOverdue, useMyTasks } from "../work/data";
import { todayIso } from "../work/lib";
import { SHOWN, listLink, useDesk, useMyTickets, useNeeds, type Load } from "./data";
import { Greeting } from "./Greeting";
import { Handled, useHandled } from "./Handled";
import { LATER, comingUp, type Later } from "./lib";
import { ApprovalRow, Block, Quiet, ReviewRow, Rows, TaskRow, TicketRow, Tile } from "./parts";

const OVERDUE = "/app/work/list?assignee=me&due=overdue";
const LABEL: Record<Later, () => string> = {
  today: () => t("Today"), week: () => t("This week"), later: () => t("Later"), none: () => t("No date"), waiting: () => t("Waiting for the requester"),
};

export function StaffHome() {
  const me = useMe();
  const needs = useNeeds(), tasks = useMyTasks(me.orgId, me.id), approvals = useMine(me), mine = useMyTickets(), handled = useHandled();
  const today = todayIso();
  const parts = [needs, tasks, approvals];
  // one answer for the three: nothing is counted, and nothing is called clear, until all of them have answered
  const all = {
    data: needs.data && tasks.data && approvals.data ? (() => {
      const overdue = tasks.data.filter((x) => isOverdue(x, today)).sort((a, b) => a.due_date!.localeCompare(b.due_date!)), asks = approvals.data.filter((a) => a.approval_actionable);
      const d = needs.data;
      return { ...d, overdue, asks, total: d.late.n + d.today.n + d.unowned.n + d.reviews.n + overdue.length + asks.length };
    })() : undefined,
    isError: parts.some((p) => p.isError), error: parts.find((p) => p.error)?.error ?? null,
    fetchStatus: parts.some((p) => p.fetchStatus === "paused") ? "paused" : "idle",
    refetch: () => Promise.all(parts.map((p) => p.refetch())),
  };
  const next = {
    data: mine.data && tasks.data ? { groups: comingUp(mine.data.rows, tasks.data, today), more: mine.data.n > mine.data.rows.length } : undefined,
    isError: mine.isError || tasks.isError, error: mine.error ?? tasks.error,
    fetchStatus: mine.fetchStatus === "paused" || tasks.fetchStatus === "paused" ? "paused" : "idle",
    refetch: () => Promise.all([mine.refetch(), tasks.refetch()]),
  };
  const did = handled.data && (handled.data.events.length > 0 || handled.data.routed > 0) ? handled.data : null;
  const side = me.isLead || !!did || handled.isPending || handled.isError; // the column keeps its place while loading

  return (
    <Page wide>
      <Greeting needs={all.isError || all.fetchStatus === "paused" ? undefined : all.data?.total} />
      <FirstRunChecklist />
      <div className={side ? "grid gap-x-8 xl:grid-cols-[minmax(0,1fr)_320px]" : "max-w-[1000px]"}>
        <div className="min-w-0">
          <Block title={t("Needs you")}>
            <DataState query={all} compact skeleton={<Skeleton rows={4} className="h-11" />} empty={null}>
              {(d) => (
                <>
                  {/* only what there is: a row of zeros says nothing the sentence below doesn't */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-5 [&:not(:empty)]:mb-3">
                    {([[d.late.n, t("My late tickets"), listLink("late"), true], [d.unowned.n, t("Late, no owner"), listLink("unowned"), true], [d.overdue.length, t("My overdue tasks"), OVERDUE, true],
                      [d.today.n, t("Due today"), listLink("today")], [d.asks.length, t("To approve"), "/app/approvals"]] as [number, string, string, boolean?][])
                      .filter(([n]) => n > 0).map(([n, label, to, alert]) => <Tile key={to} to={to} n={n} label={label} alert={alert} />)}
                  </div>
                  {d.total === 0 ? <Quiet>{t("Nothing is late, due today or waiting for your approval.")}</Quiet> : (
                    <Rows>
                      {d.late.rows.map((x) => <TicketRow key={x.id} ticket={x} />)}
                      {d.unowned.rows.map((x) => <TicketRow key={x.id} ticket={x} end={<><span className="hidden shrink-0 text-small text-mute sm:inline">{t("No owner")}</span><SlaText ticket={x} /></>} />)}
                      {d.overdue.slice(0, SHOWN).map((x) => <TaskRow key={x.id} task={x} overdue />)}
                      {d.today.rows.map((x) => <TicketRow key={x.id} ticket={x} />)}
                      {d.asks.slice(0, SHOWN).map((x) => <ApprovalRow key={x.id} approval={x} />)}
                      {d.reviews.rows.map((x) => <ReviewRow key={x.id} project={x} />)}
                    </Rows>
                  )}
                </>
              )}
            </DataState>
          </Block>
          <Block title={t("Coming up")} link={{ to: listLink("mine"), label: t("All my tickets") }}>
            <DataState query={next} compact isEmpty={(d) => [...d.groups.values()].every((l) => !l.length)}
              empty={<Quiet>{t("Nothing else is assigned to you.")}</Quiet>}>
              {(d) => (
                <div className="space-y-4">
                  {LATER.map((b) => {
                    const list = d.groups.get(b)!;
                    return list.length > 0 && (
                      <section key={b} aria-label={LABEL[b]()}>
                        <h3 className="mb-1.5 text-small font-medium text-mute">{LABEL[b]()} <span className="tabular">{list.length}</span></h3>
                        <Rows>{list.map((x) => ("ticket" in x ? <TicketRow key={x.ticket.id} ticket={x.ticket} end={b === "waiting" ? <></> : undefined} /> : <TaskRow key={x.task.id} task={x.task} />))}</Rows>
                      </section>
                    );
                  })}
                </div>
              )}
            </DataState>
          </Block>
        </div>
        {side && (
          <div className="min-w-0">
            {me.isLead && <Desk />}
            {did ? <Handled {...did} /> : handled.isPending ? <div className="skeleton h-40" /> : handled.isError && <div className="card"><QueryError error={handled.error} onRetry={() => void handled.refetch()} compact /></div>}
          </div>
        )}
      </div>
    </Page>
  );
}

function Desk() {
  const desk = useDesk();
  return (
    <Block title={t("The team")}>
      <DataState query={desk} compact empty={null} skeleton={<Skeleton rows={4} className="h-11" />}>
        {(d) => (
          <>
            <div className="mb-2 grid grid-cols-3 gap-2">
              <Tile to={listLink("open")} n={d.open} label={t("Open")} />
              <Tile to={listLink("queued")} n={d.queued} label={t("Queued")} />
              <Tile to={listLink("allLate")} n={d.late} label={t("Late")} alert />
            </div>
            {d.agents.length > 0 && <ul className="card space-y-3 p-4">{d.agents.map((a) => <AgentLoad key={a.id} agent={a} />)}</ul>}
          </>
        )}
      </DataState>
    </Block>
  );
}
function AgentLoad({ agent: a }: { agent: Load }) {
  const pct = a.capacity > 0 ? Math.min(1, a.load / a.capacity) : a.load ? 1 : 0;
  return (
    <li className="flex items-center gap-3">
      <Avatar name={a.name} color={a.color} size={24} />
      <div className="min-w-0 flex-1">
        <p className="mb-1 flex justify-between gap-2 text-small"><span className="truncate">{a.name} <span className="text-mute">· {availabilityLabel(a.availability as Parameters<typeof availabilityLabel>[0])}</span></span>
          <span className="shrink-0 tabular text-mute">{a.load}/{a.capacity} {t("pts")}</span></p>
        <div className="h-1 rounded-full bg-fg/[.08]"><div className="h-full rounded-full" style={{ width: `${pct * 100}%`, background: pct > 0.85 ? "var(--color-dot-blocked)" : "var(--color-ink)" }} /></div>
      </div>
    </li>
  );
}
