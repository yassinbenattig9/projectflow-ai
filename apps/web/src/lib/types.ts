export type Role = "requester" | "agent" | "manager" | "admin";
export type Availability = "available" | "busy" | "away" | "on_leave" | "offline";
export type Priority = "low" | "normal" | "high" | "critical";
export type TicketStatus = "new" | "queued" | "assigned" | "in_progress" | "pending_user" | "resolved" | "closed" | "cancelled";
export type TaskStatus = "todo" | "in_progress" | "blocked" | "done";
export type ProjectStatus = "draft" | "in_review" | "changes_requested" | "approved" | "rejected" | "in_progress" | "on_hold" | "done" | "cancelled";

export interface Profile { id: string; full_name: string; title: string | null; avatar_color: string }
export interface Membership { org_id: string; user_id: string; role: Role; availability: Availability; capacity_points: number }

export interface Ticket {
  id: string; org_id: string; number: number; title: string; description: string;
  status: TicketStatus; priority: Priority; application_id: string | null; intervention_type_id: string | null;
  requester_id: string | null; contact_id: string | null; // exactly one is set: a member, or a contact outside the workspace
  assignee_id: string | null; estimated_minutes: number | null; ai_confidence: number | null;
  ai_reasoning: string | null; ai_summary: string | null; first_response_due: string | null; resolution_due: string | null;
  first_response_at: string | null; resolved_at: string | null; closed_at: string | null; rating: number | null;
  reopen_count: number; created_at: string; updated_at: string;
  status_id?: string | null; merged_into?: string | null; rating_comment?: string | null;
}

export interface Task {
  id: string; org_id: string; project_id: string | null; title: string; description: string; status: TaskStatus;
  priority: Priority; estimate_hours: number | null; due_date: string | null; rank: number; created_at: string; created_by: string | null;
  task_assignees?: { user_id: string }[];
}

export interface Analysis {
  summary: string;
  modules: { name: string; description: string }[];
  risks: { title: string; mitigation: string }[];
  tasks: { title: string; description?: string; estimate_hours: number; priority: Priority }[];
  uml: string;
  confidence: number;
  estimated_days?: number;
  source?: "ai" | "fallback";
}

export interface Project {
  id: string; org_id: string; title: string; description: string; domain: string | null; status: ProjectStatus;
  owner_id: string; approver_id: string | null; ai_analysis: Analysis | null; estimated_days: number | null;
  decision_comment: string | null; created_at: string;
}

export interface Notification { id: string; org_id: string; type: string; title: string; body: string | null; entity_type: string | null; entity_id: string | null; read_at: string | null; created_at: string }
