import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Plus, Search } from "../../components/icons";
import { Button, DataState, Page, QueryError } from "../../components/ui";
import { ago } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import type { Ticket } from "../../lib/types";
import { useMine } from "../approvals/data";
import { useMyTasks } from "../work/data";
import { todayIso } from "../work/lib";
import { useMyRequests } from "./data";
import { Greeting } from "./Greeting";
import { ApprovalRow, Block, Rows, TaskRow, TicketRow } from "./parts";
import { hasModule } from "../modules";

/** For someone who asks for help: find the answer, see where my requests stand, ask. */
export function RequesterHome() {
  const me = useMe();
  const nav = useNavigate();
  const [q, setQ] = useState("");
  const requests = useMyRequests(), approvals = useMine(me), tasks = useMyTasks(me.orgId, me.id);
  const asks = approvals.data?.filter((a) => a.approval_actionable) ?? [], todo = tasks.data?.filter((x) => x.status !== "done") ?? [];
  const today = todayIso();
  const end = (x: Ticket) => <span className="hidden w-20 shrink-0 text-right text-small text-mute sm:block">{ago(x.updated_at)}</span>;
  return (
    <Page>
      <Greeting />
      {hasModule(me, "kb") ? <form role="search" className="card mb-6 p-4 sm:p-5" onSubmit={(e) => { e.preventDefault(); if (q.trim()) nav(`/app/kb?q=${encodeURIComponent(q.trim())}`); }}>
        <label htmlFor="home-q" className="text-reading font-semibold">{t("How can we help?")}</label>
        <div className="mt-2 flex gap-2">
          <span className="relative min-w-0 flex-1">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
            <input id="home-q" type="search" autoComplete="off" className="field h-11 !pl-9 text-reading" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("Search the help articles")} />
          </span>
          <Button type="submit" className="h-11">{t("Search")}</Button>
        </div>
        <p className="mt-3 flex flex-wrap items-center gap-x-2 text-body text-mute">{t("Nothing that helps?")}
          <Link to="/app/tickets/new" className="inline-flex items-center gap-1 font-medium text-fg underline underline-offset-2"><Plus size={13} />{t("Send a new request")}</Link></p>
      </form>
        : <Link to="/app/tickets/new" className="btn btn-solid mb-6 h-11"><Plus size={15} />{t("Send a new request")}</Link>}
      {approvals.isError && <div className="card mb-6"><QueryError error={approvals.error} onRetry={() => void approvals.refetch()} compact /></div>}
      {asks.length > 0 && <Block title={t("Waiting for your approval")} count={asks.length}><Rows>{asks.map((a) => <ApprovalRow key={a.id} approval={a} />)}</Rows></Block>}
      <Block title={t("My open requests")} link={{ to: "/app/tickets?view=mine", label: t("All my requests") }}>
        <DataState query={requests} compact isEmpty={(d) => !d.rows.length}
          empty={<div className="card px-4 py-8 text-center"><p className="text-body text-mute">{t("You have no open request.")}</p></div>}>
          {(d) => <Rows>{d.rows.map((x) => <TicketRow key={x.id} ticket={x} status end={end(x)} />)}</Rows>}
        </DataState>
      </Block>
      {tasks.isError && !tasks.data ? <div className="card"><QueryError error={tasks.error} onRetry={() => void tasks.refetch()} compact /></div>
        : todo.length > 0 && <Block title={t("My tasks")} count={todo.length}><Rows>{todo.map((x) => <TaskRow key={x.id} task={x} overdue={!!x.due_date && x.due_date < today} />)}</Rows></Block>}
    </Page>
  );
}
