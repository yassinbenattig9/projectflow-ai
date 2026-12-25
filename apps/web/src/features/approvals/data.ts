import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLive } from "../../lib/data";
import { errorText, supabase } from "../../lib/supabase";
import type { TicketStatus } from "../../lib/types";
import type { Gate } from "./lib";
import { useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { TICKET_CONTACT, type ContactName } from "../contacts/name";

export type Decision = "pending" | "approved" | "rejected";
export interface Approval {
  id: string; ticket_id: string; step: number; approver_id: string; requested_by: string | null;
  decision: Decision; comment: string | null; requested_at: string; decided_at: string | null;
  /** computed by public.approval_actionable(): pending and every earlier step approved */
  approval_actionable: boolean;
}
export interface MyApproval extends Approval {
  tickets: {
    number: number; title: string; description: string; status: TicketStatus; requester_id: string | null; assignee_id: string | null; released_by: string | null; contacts: ContactName | null;
    ticket_approvals: Pick<Approval, "id" | "step" | "approver_id" | "decision" | "comment" | "decided_at">[];
  } | null;
}

const COLS = "id, ticket_id, step, approver_id, requested_by, decision, comment, requested_at, decided_at, approval_actionable";
export const OPEN: TicketStatus[] = ["new", "queued", "assigned", "in_progress", "pending_user"];

/** The chain of one ticket, plus the ticket's status (approvals can only be asked on open tickets). */
export function useChain(ticketId: string, enabled = true) {
  useLive("ticket_approvals", [["approvals"]], `ticket_id=eq.${ticketId}`);
  useLive("tickets", [["approvals", "ticket", ticketId]], `id=eq.${ticketId}`);
  return useQuery({
    queryKey: ["approvals", "ticket", ticketId],
    enabled,
    queryFn: async () => {
      const [chain, tk] = await Promise.all([
        supabase.from("ticket_approvals").select(COLS).eq("ticket_id", ticketId).order("step").order("requested_at"),
        supabase.from("tickets").select(`status, requester_id, assignee_id, released_by, approval_gate, ${TICKET_CONTACT}`).eq("id", ticketId).maybeSingle(),
      ]);
      if (chain.error) throw chain.error;
      if (tk.error) throw tk.error;
      return { chain: chain.data as Approval[], ticket: tk.data as unknown as { status: TicketStatus; requester_id: string | null; assignee_id: string | null; released_by: string | null; approval_gate: Gate; contacts: ContactName | null } | null };
    },
  });
}

/** Everything I'm named on, newest first. */
export function useMine(me: { id: string; orgId: string }) {
  useLive("ticket_approvals", [["approvals"]], `approver_id=eq.${me.id}`);
  return useQuery({
    queryKey: ["approvals", "mine", me.id, me.orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from("ticket_approvals")
        .select(`${COLS}, tickets(number, title, description, status, requester_id, assignee_id, released_by, ${TICKET_CONTACT}, ticket_approvals(id, step, approver_id, decision, comment, decided_at))`)
        .eq("org_id", me.orgId).eq("approver_id", me.id).order("requested_at", { ascending: false }).limit(200);
      if (error) throw error;
      return data as unknown as MyApproval[];
    },
  });
}

/** How many approvals wait for me right now (nav badge). Shares the realtime refresh of useMine. */
export function useWaitingCount(me: { id: string; orgId: string }) {
  useLive("ticket_approvals", [["approvals", "count"]], `approver_id=eq.${me.id}`);
  return useQuery({
    queryKey: ["approvals", "count", me.id, me.orgId],
    staleTime: 30_000,
    queryFn: async () => {
      const { count, error } = await supabase.from("ticket_approvals").select("id", { count: "exact", head: true })
        .eq("org_id", me.orgId).eq("approver_id", me.id).eq("decision", "pending").eq("approval_actionable", true);
      if (error) throw error;
      return count ?? 0;
    },
  });
}

export function useRequest(ticketId: string, onDone: () => void) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: async (v: { approvers: string[]; step: number | null }) => {
      const { error } = await supabase.rpc("request_approval", { p_ticket: ticketId, p_approvers: v.approvers, p_step: v.step });
      if (error) throw error;
    },
    onSuccess: () => { toast(t("Approval requested")); onDone(); void qc.invalidateQueries({ queryKey: ["approvals"] }); },
    onError: (e) => toast(errorText(e), "bad"),
  });
}

export function useDecide(onDone: () => void) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: async (v: { id: string; approve: boolean; comment: string }) => {
      const { error } = await supabase.rpc("decide_approval", { p_id: v.id, p_approve: v.approve, p_comment: v.comment.trim() || null });
      if (error) throw error;
      return v.approve;
    },
    onSuccess: (ok) => {
      toast(ok ? t("Approved") : t("Rejected"));
      onDone();
      void qc.invalidateQueries({ queryKey: ["approvals"] }); // the rejection comment reaches the ticket page over realtime
    },
    onError: (e) => toast(errorText(e), "bad"),
  });
}

/** Pass an approval on (`to`), or withdraw it (`to` null). Who may: reassign_approval() and withdraw_approval() in Postgres. */
export function useMove(onDone: () => void) {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: async (v: { id: string; to: string | null }) => {
      const { error } = v.to ? await supabase.rpc("reassign_approval", { p_id: v.id, p_to: v.to }) : await supabase.rpc("withdraw_approval", { p_id: v.id });
      if (error) throw error;
      return v.to;
    },
    onSuccess: (to) => { toast(to ? t("Approval passed on") : t("Approval withdrawn")); onDone(); void qc.invalidateQueries({ queryKey: ["approvals"] }); },
    onError: (e) => toast(errorText(e), "bad"),
  });
}
