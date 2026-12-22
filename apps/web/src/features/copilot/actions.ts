import type { Priority, TicketStatus } from "../../lib/types";
import { api, errorText, supabase } from "../../lib/supabase";
import { t } from "../../lib/prefs";
import { STATUS } from "../../lib/data";

/** Shapes the API stores on an assistant message (see apps/api/src/lib/copilot/tools.ts). */
export interface Rec { type: "ticket" | "task" | "project" | "article"; id: string; label: string; to: string }
interface Ref { type: "ticket" | "task"; id: string; label: string }
export type Proposal = { id: string; state: "pending" | "done" | "dismissed"; to?: string } & (
  | { kind: "create_ticket"; title: string; description: string; priority: Priority }
  | { kind: "create_task"; title: string; description: string; priority: Priority; due_date: string | null; project: { id: string; label: string } | null;
      ticket?: Ref | null; assignee?: { id: string; name: string } | null; why?: string | null }
  | { kind: "comment"; target: Ref; body: string; internal: boolean }
  | { kind: "update_ticket"; ticket: Ref; changes: {
      status?: { from: TicketStatus; to: TicketStatus }; priority?: { from: Priority; to: Priority };
      assignee?: { from: { id: string; name: string } | null; to: { id: string; name: string } } } }
  | { kind: "log_time"; target: Ref; minutes: number; date: string; note: string });

export interface Message {
  id: string; role: "user" | "assistant"; content: string; created_at: string;
  tool_results: { source?: "ai" | "fallback"; citations?: Rec[]; proposals?: Proposal[]; caution?: string };
}

const fail = (e: unknown): never => {
  // the one database message with values in it: say it with the app's status names
  const move = (e as { message?: string })?.message?.match(/transition (\w+) → (\w+) not allowed/);
  if (move) throw new Error(t("This ticket can't move from {from} to {to}.", { from: STATUS[move[1] as TicketStatus]?.label ?? move[1]!, to: STATUS[move[2] as TicketStatus]?.label ?? move[2]! }));
  throw new Error(errorText(e));
};
/** An update RLS filtered out changes no row and returns no error: say so instead of claiming success. */
const changed = (r: { data: unknown[] | null; error: unknown }) => { if (r.error) fail(r.error); if (!r.data?.length) throw new Error(t("You can't change this ticket.")); };

/**
 * Performs a confirmed proposal with the user's own session, through the same tables and RPCs as the rest of the
 * app, so every permission, trigger and business rule applies. Returns the page to open afterwards, if any.
 */
export async function perform(p: Proposal, me: { id: string; orgId: string }): Promise<string | undefined> {
  switch (p.kind) {
    case "create_ticket": {
      const { data, error } = await supabase.from("tickets").insert({ org_id: me.orgId, requester_id: me.id, title: p.title, description: p.description, priority: p.priority }).select("id").single();
      if (error) fail(error);
      void api(`/ai/tickets/${data!.id}/estimate`).catch(() => {}); // same background estimate as the request form
      return `/app/tickets/${data!.id}`;
    }
    case "create_task": {
      const row = { org_id: me.orgId, project_id: p.project?.id ?? null, title: p.title, description: p.description, priority: p.priority, due_date: p.due_date, created_by: me.id };
      const insert = (r: Record<string, unknown>) => supabase.from("tasks").insert(r).select("id").single();
      const { data, error } = await insert(p.ticket ? { ...row, ticket_id: p.ticket.id } : row);
      if (error) fail(error);
      // assigned to the speaker as a second insert, as the task drawer does: the creator may always assign
      if (p.assignee) { const { error: e } = await supabase.from("task_assignees").insert({ task_id: data!.id, user_id: p.assignee.id }); if (e) fail(e); }
      return `/app/work/list?task=${data!.id}`;
    }
    case "comment": {
      const { error } = p.target.type === "ticket"
        ? await supabase.from("ticket_comments").insert({ ticket_id: p.target.id, author_id: me.id, body: p.body, is_internal: p.internal })
        : await supabase.from("task_comments").insert({ org_id: me.orgId, task_id: p.target.id, author_id: me.id, body: p.body, mentions: [] });
      if (error) fail(error);
      return p.target.type === "ticket" ? `/app/tickets/${p.target.id}` : `/app/work/list?task=${p.target.id}`;
    }
    case "update_ticket": {
      // one field at a time, assignee and priority before status, as the ticket page does
      const { assignee, priority, status } = p.changes;
      const update = (patch: Record<string, string>) => supabase.from("tickets").update(patch).eq("id", p.ticket.id).select("id");
      if (assignee) changed(await update({ assignee_id: assignee.to.id }));
      if (priority) changed(await update({ priority: priority.to }));
      if (status) changed(await update({ status: status.to }));
      return `/app/tickets/${p.ticket.id}`;
    }
    case "log_time": {
      const { error } = await supabase.from("time_entries").insert({
        org_id: me.orgId, user_id: me.id, [p.target.type === "ticket" ? "ticket_id" : "task_id"]: p.target.id,
        work_date: p.date, started_at: new Date(`${p.date}T09:00`).toISOString(), minutes: p.minutes, note: p.note, billable: true,
      });
      if (error) fail(error);
      return "/app/time";
    }
  }
}

/** Records the outcome on the message so the card stays settled when the conversation is reopened. */
export async function settle(message: Message, proposalId: string, patch: Pick<Proposal, "state" | "to">) {
  const proposals = (message.tool_results.proposals ?? []).map((x) => (x.id === proposalId ? { ...x, ...patch } : x));
  const { error } = await supabase.from("copilot_messages").update({ tool_results: { ...message.tool_results, proposals } }).eq("id", message.id);
  if (error) throw new Error(errorText(error));
}
