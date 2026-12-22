import { COLUMNS, PRIORITY, STATUS } from "../../lib/data";
import { t } from "../../lib/prefs";
import type { Priority, TaskStatus, TicketStatus } from "../../lib/types";

/**
 * The automation vocabulary, mirrored from public.automation_valid (supabase/migrations/…_automations.sql).
 * The database validates every rule; this file only decides what the builder offers and how a rule reads.
 */
export type Family = "ticket" | "task" | "project";
export type TriggerType =
  | "ticket_created" | "ticket_status_changed" | "ticket_priority_changed" | "ticket_assigned" | "ticket_unassigned"
  | "ticket_sla_at_risk" | "ticket_sla_breached" | "ticket_idle" | "comment_added"
  | "task_created" | "task_status_changed" | "task_overdue" | "project_health_changed";
export type Field = "priority" | "status" | "application" | "intervention_type" | "requester" | "assignee" | "team"
  | "title" | "description" | "project" | "label" | "business_hours";
export type Op = "is" | "is_not" | "is_empty" | "is_set" | "contains" | "not_contains";
export type ActionType = "set_priority" | "set_status" | "assign_person" | "assign_team" | "unassign" | "add_note" | "reply"
  | "notify" | "create_task" | "add_label" | "escalate";

export interface Trigger { type: TriggerType; from?: string | null; to?: string | null; percent?: number; hours?: number; by?: string }
export interface Condition { field: Field; op: Op; value?: string[] | string }
export interface Action {
  type: ActionType; value?: string; user?: string; team?: string; label?: string; body?: string; to?: string[]; message?: string;
  title?: string; project?: string | null; assignee?: string | null; due_days?: number | null;
}
export interface Draft { name: string; enabled: boolean; trigger: Trigger; match: "all" | "any"; conditions: Condition[]; actions: Action[] }
export interface Rule extends Draft { id: string; run_count: number; last_run_at: string | null; created_by: string | null; updated_at: string }

/** Names the builder needs to show ids as words. */
export interface Vocab {
  people: { id: string; name: string; role: string }[];
  apps: { id: string; name: string }[];
  types: { id: string; name: string }[];
  teams: { id: string; name: string }[];
  projects: { id: string; name: string }[];
  labels: { id: string; name: string }[];
}
export type Opt = { value: string; label: string };

// ───────────────────────────────────────────── triggers
export const TRIGGERS: { type: TriggerType; family: Family; label: () => string }[] = [
  { type: "ticket_created", family: "ticket", label: () => t("a ticket is created") },
  { type: "ticket_status_changed", family: "ticket", label: () => t("a ticket changes status") },
  { type: "ticket_priority_changed", family: "ticket", label: () => t("a ticket changes priority") },
  { type: "ticket_assigned", family: "ticket", label: () => t("a ticket is assigned") },
  { type: "ticket_unassigned", family: "ticket", label: () => t("a ticket loses its assignee") },
  { type: "comment_added", family: "ticket", label: () => t("a ticket gets a reply") },
  { type: "ticket_sla_at_risk", family: "ticket", label: () => t("a ticket's SLA is at risk") },
  { type: "ticket_sla_breached", family: "ticket", label: () => t("a ticket misses its deadline") },
  { type: "ticket_idle", family: "ticket", label: () => t("a ticket goes quiet") },
  { type: "task_created", family: "task", label: () => t("a task is created") },
  { type: "task_status_changed", family: "task", label: () => t("a task changes status") },
  { type: "task_overdue", family: "task", label: () => t("a task is overdue") },
  { type: "project_health_changed", family: "project", label: () => t("a project's health changes") },
];
export const familyOf = (type: TriggerType): Family => TRIGGERS.find((x) => x.type === type)?.family ?? "ticket";
export const TIMED: TriggerType[] = ["ticket_sla_at_risk", "ticket_sla_breached", "ticket_idle", "task_overdue", "project_health_changed"];
export const familyLabel = (f: Family) => (f === "ticket" ? t("Tickets") : f === "task" ? t("Tasks") : t("Projects"));

export const HEALTH: Opt[] = [
  { value: "on_track", get label() { return t("on track"); } },
  { value: "at_risk", get label() { return t("at risk"); } },
  { value: "off_track", get label() { return t("off track"); } },
];
export const COMMENTERS: Opt[] = [
  { value: "anyone", get label() { return t("anyone"); } },
  { value: "requester", get label() { return t("the requester"); } },
  { value: "staff", get label() { return t("support staff"); } },
];

export const priorityOpts = (): Opt[] => (Object.keys(PRIORITY) as Priority[]).map((p) => ({ value: p, label: PRIORITY[p].label }));
export const statusOpts = (f: Family): Opt[] => f === "task"
  ? COLUMNS.map((c) => ({ value: c.id, label: c.label }))
  : (Object.keys(STATUS) as TicketStatus[]).map((s) => ({ value: s, label: s === "pending_user" ? t("Waiting on requester") : STATUS[s].label }));

/** A trigger with its parameters reset to sensible defaults. */
export function defaultTrigger(type: TriggerType): Trigger {
  if (type === "ticket_sla_at_risk") return { type, percent: 75 };
  if (type === "ticket_idle") return { type, hours: 24 };
  if (type === "comment_added") return { type, by: "anyone" };
  return { type };
}

// ───────────────────────────────────────────── conditions
export const FIELDS: { field: Field; families: Family[]; label: () => string; kind: "enum" | "ref" | "text" | "hours" }[] = [
  { field: "priority", families: ["ticket", "task"], label: () => t("the priority"), kind: "enum" },
  { field: "status", families: ["ticket", "task"], label: () => t("the status"), kind: "enum" },
  { field: "application", families: ["ticket"], label: () => t("the application"), kind: "ref" },
  { field: "intervention_type", families: ["ticket"], label: () => t("the request type"), kind: "ref" },
  { field: "requester", families: ["ticket"], label: () => t("the requester"), kind: "ref" },
  { field: "assignee", families: ["ticket", "task"], label: () => t("the assignee"), kind: "ref" },
  { field: "team", families: ["ticket", "task"], label: () => t("the assignee's team"), kind: "ref" },
  { field: "project", families: ["task", "project"], label: () => t("the project"), kind: "ref" },
  { field: "label", families: ["task"], label: () => t("the labels"), kind: "ref" },
  { field: "title", families: ["ticket", "task", "project"], label: () => t("the title"), kind: "text" },
  { field: "description", families: ["ticket", "task", "project"], label: () => t("the description"), kind: "text" },
  { field: "business_hours", families: ["ticket", "task", "project"], label: () => t("the time"), kind: "hours" },
];
const NULLABLE: Field[] = ["application", "intervention_type", "assignee", "project"];

export function opsFor(field: Field): Opt[] {
  const kind = FIELDS.find((x) => x.field === field)?.kind;
  if (kind === "text") return [{ value: "contains", label: t("contains") }, { value: "not_contains", label: t("does not contain") }];
  if (kind === "hours") return [{ value: "is", label: t("is") }];
  const base: Opt[] = field === "label"
    ? [{ value: "is", label: t("include") }, { value: "is_not", label: t("do not include") }]
    : [{ value: "is", label: t("is") }, { value: "is_not", label: t("is not") }];
  return NULLABLE.includes(field) ? [...base, { value: "is_set", label: t("is set") }, { value: "is_empty", label: t("is not set") }] : base;
}

export const HOURS: Opt[] = [
  { value: "inside", get label() { return t("within working hours"); } },
  { value: "outside", get label() { return t("outside working hours"); } },
];

/** The choices for a condition's value. */
export function valueOpts(field: Field, family: Family, v: Vocab): Opt[] {
  const named = (xs: { id: string; name: string }[]) => xs.map((x) => ({ value: x.id, label: x.name }));
  switch (field) {
    case "priority": return priorityOpts();
    case "status": return statusOpts(family);
    case "application": return named(v.apps);
    case "intervention_type": return named(v.types);
    case "requester": return named(v.people);
    case "assignee": return named(v.people.filter((p) => family === "task" || p.role !== "requester"));
    case "team": return named(v.teams);
    case "project": return named(v.projects);
    case "label": return named(v.labels);
    case "business_hours": return HOURS;
    default: return [];
  }
}

export function defaultCondition(field: Field, family: Family, v: Vocab): Condition {
  const kind = FIELDS.find((x) => x.field === field)?.kind;
  if (kind === "text") return { field, op: "contains", value: "" };
  if (kind === "hours") return { field, op: "is", value: "outside" };
  const first = valueOpts(field, family, v)[0]?.value;
  return { field, op: "is", value: first ? [first] : [] };
}

// ───────────────────────────────────────────── actions
export const ACTIONS: { type: ActionType; families: Family[]; label: (f: Family) => string }[] = [
  { type: "notify", families: ["ticket", "task", "project"], label: () => t("notify") },
  { type: "assign_team", families: ["ticket", "task"], label: () => t("assign to a team") },
  { type: "assign_person", families: ["ticket", "task"], label: () => t("assign to a person") },
  { type: "set_priority", families: ["ticket", "task"], label: () => t("set the priority") },
  { type: "set_status", families: ["ticket", "task"], label: (f) => (f === "ticket" ? t("close the ticket") : t("set the status")) },
  { type: "reply", families: ["ticket"], label: () => t("reply to the requester") },
  { type: "add_note", families: ["ticket", "task"], label: (f) => (f === "ticket" ? t("add an internal note") : t("add a comment")) },
  { type: "create_task", families: ["ticket", "task", "project"], label: () => t("create a task") },
  { type: "add_label", families: ["task"], label: () => t("add a label") },
  { type: "unassign", families: ["ticket"], label: () => t("send it back to the queue") },
  { type: "escalate", families: ["ticket"], label: () => t("escalate to managers") },
];

export const RECIPIENTS: { value: string; families: Family[]; label: () => string }[] = [
  { value: "assignee", families: ["ticket", "task"], label: () => t("the assignee") },
  { value: "requester", families: ["ticket"], label: () => t("the requester") },
  { value: "project_owner", families: ["task", "project"], label: () => t("the project owner") },
  { value: "managers", families: ["ticket", "task", "project"], label: () => t("managers") },
  { value: "agents", families: ["ticket", "task", "project"], label: () => t("all agents") },
];

export const PLACEHOLDERS: Record<Family, string[]> = {
  ticket: ["{requester}", "{ref}", "{title}", "{assignee}", "{status}", "{priority}", "{rule}"],
  task: ["{title}", "{assignee}", "{project}", "{status}", "{priority}", "{rule}"],
  project: ["{title}", "{rule}"],
};

export function defaultAction(type: ActionType, family: Family, v: Vocab): Action {
  switch (type) {
    case "set_priority": return { type, value: "high" };
    case "set_status": return { type, value: family === "ticket" ? "closed" : "done" };
    case "assign_person": return { type, user: v.people.find((p) => p.role !== "requester")?.id ?? "" };
    case "assign_team": return { type, team: v.teams[0]?.id ?? "" };
    case "add_label": return { type, label: v.labels[0]?.id ?? "" };
    case "add_note": return { type, body: "" };
    case "reply": return { type, body: t("Hello {requester}, ") };
    case "notify": return { type, to: [family === "project" ? "project_owner" : "assignee"] };
    case "create_task": return { type, title: family === "ticket" ? t("Follow up on {ref}") : t("Follow up on {title}"), project: family === "ticket" ? null : "this", assignee: null, due_days: 3 };
    default: return { type };
  }
}

// ───────────────────────────────────────────── completeness (the database has the final word)
export function problems(d: Draft): string[] {
  const out: string[] = [];
  if (d.name.trim().length < 2) out.push(t("Give the automation a name."));
  if (!d.actions.length) out.push(t("Add at least one action."));
  d.conditions.forEach((c) => {
    if ((c.op === "is" || c.op === "is_not") && Array.isArray(c.value) && !c.value.length) out.push(t("Pick a value for every condition."));
    if ((c.op === "contains" || c.op === "not_contains") && !String(c.value ?? "").trim()) out.push(t("Type the words to look for."));
  });
  d.actions.forEach((a) => {
    if ((a.type === "assign_person" && !a.user) || (a.type === "assign_team" && !a.team) || (a.type === "add_label" && !a.label)) out.push(t("Finish every action: one is missing its choice."));
    if ((a.type === "reply" || a.type === "add_note") && !a.body?.trim()) out.push(t("Write the message to send."));
    if (a.type === "notify" && !a.to?.length) out.push(t("Choose who to notify."));
    if (a.type === "create_task" && !a.title?.trim()) out.push(t("Give the new task a title."));
  });
  return [...new Set(out)];
}

/** The JSON the database stores: empty optional keys dropped. */
export function toRow(d: Draft) {
  const trig: Trigger = { type: d.trigger.type };
  if (d.trigger.from) trig.from = d.trigger.from;
  if (d.trigger.to) trig.to = d.trigger.to;
  if (d.trigger.type === "ticket_sla_at_risk") trig.percent = Math.round(Number(d.trigger.percent ?? 75));
  if (d.trigger.type === "ticket_idle") trig.hours = Math.round(Number(d.trigger.hours ?? 24));
  if (d.trigger.type === "comment_added") trig.by = d.trigger.by ?? "anyone";
  const actions = d.actions.map((a) => {
    const x: Record<string, unknown> = { ...a };
    if (a.type === "notify" && !a.message?.trim()) delete x.message;
    for (const k of Object.keys(x)) if (typeof x[k] === "string" && k !== "type") x[k] = (x[k] as string).trim();
    return x;
  });
  const conditions = d.conditions.map((c) => (c.op === "is_set" || c.op === "is_empty" ? { field: c.field, op: c.op } : { ...c, value: typeof c.value === "string" ? c.value.trim() : c.value }));
  return { name: d.name.trim(), enabled: d.enabled, trigger: trig, match: d.match, conditions, actions };
}

// ───────────────────────────────────────────── reading a rule as a sentence
export const quote = (x: string) => t("“{x}”", { x });
const nameIn = (xs: { id: string; name: string }[], id?: string | null) => xs.find((x) => x.id === id)?.name ?? t("someone or something removed");

export function describeTrigger(tr: Trigger): string {
  const base = TRIGGERS.find((x) => x.type === tr.type)?.label() ?? tr.type;
  const st = (v: string) => statusOpts(familyOf(tr.type)).find((o) => o.value === v)?.label.toLowerCase() ?? v;
  switch (tr.type) {
    case "ticket_status_changed": case "task_status_changed":
      return tr.from && tr.to ? t("{what} from {a} to {b}", { what: base, a: st(tr.from), b: st(tr.to) })
        : tr.to ? t("{what} to {b}", { what: base, b: st(tr.to) }) : tr.from ? t("{what} from {a}", { what: base, a: st(tr.from) }) : base;
    case "ticket_priority_changed": return tr.to ? t("{what} to {b}", { what: base, b: PRIORITY[tr.to as Priority]?.label.toLowerCase() ?? tr.to }) : base;
    case "project_health_changed": return tr.to ? t("{what} to {b}", { what: base, b: HEALTH.find((h) => h.value === tr.to)?.label ?? tr.to }) : base;
    case "ticket_sla_at_risk": return t("a ticket has used {n}% of its resolution time", { n: tr.percent ?? 75 });
    case "ticket_idle": return t("a ticket has had no reply for {n} hours", { n: tr.hours ?? 24 });
    case "comment_added": return tr.by && tr.by !== "anyone" ? t("{who} replies to a ticket", { who: COMMENTERS.find((c) => c.value === tr.by)!.label }) : base;
    default: return base;
  }
}

export function describeValue(field: Field, family: Family, value: unknown, v: Vocab): string {
  const list = Array.isArray(value) ? value.map(String) : value == null ? [] : [String(value)];
  if (!list.length) return t("not set");
  const opts = valueOpts(field, family, v);
  return list.map((x) => opts.find((o) => o.value === x)?.label ?? (field === "title" || field === "description" ? quote(x) : t("someone or something removed"))).join(t(" or "));
}

export function describeCondition(c: Condition, family: Family, v: Vocab): string {
  const f = FIELDS.find((x) => x.field === c.field);
  const field = f?.label() ?? c.field;
  const op = opsFor(c.field).find((o) => o.value === c.op)?.label ?? c.op;
  if (c.field === "business_hours") return t("it is {when}", { when: HOURS.find((h) => h.value === c.value)?.label ?? "" });
  if (c.op === "is_set" || c.op === "is_empty") return `${field} ${op}`;
  if (f?.kind === "text") return `${field} ${op} ${quote(String(c.value ?? ""))}`;
  return `${field} ${op} ${describeValue(c.field, family, c.value, v)}`;
}

export function describeRecipients(to: string[] = [], v: Vocab): string {
  return to.map((x) => RECIPIENTS.find((r) => r.value === x)?.label() ?? nameIn(v.people, x)).join(t(" and "));
}

export function describeAction(a: Action, family: Family, v: Vocab): string {
  switch (a.type) {
    case "set_priority": return t("set the priority to {x}", { x: PRIORITY[a.value as Priority]?.label ?? "" });
    case "set_status": return family === "ticket" ? t("close the ticket") : t("set the status to {x}", { x: COLUMNS.find((c) => c.id === (a.value as TaskStatus))?.label ?? "" });
    case "assign_person": return t("assign it to {x}", { x: nameIn(v.people, a.user) });
    case "assign_team": return t("assign it to the least busy member of {x}", { x: nameIn(v.teams, a.team) });
    case "unassign": return t("send it back to the queue");
    case "add_note": return family === "ticket" ? t("add an internal note") : t("add a comment");
    case "reply": return t("reply to the requester");
    case "notify": return t("notify {who}", { who: describeRecipients(a.to, v) });
    case "create_task": return t("create the task “{x}”", { x: a.title ?? "" });
    case "add_label": return t("add the label {x}", { x: nameIn(v.labels, a.label) });
    case "escalate": return t("escalate to managers");
  }
}

/** One line for lists: "When … if … then …". */
export function describeRule(d: Pick<Draft, "trigger" | "match" | "conditions" | "actions">, v: Vocab) {
  const family = familyOf(d.trigger.type);
  return {
    when: describeTrigger(d.trigger),
    when_: d.conditions.map((c) => describeCondition(c, family, v)).join(d.match === "any" ? t(" or ") : t(" and ")),
    then: d.actions.map((a) => describeAction(a, family, v)).join(t(", then ")),
  };
}

// ───────────────────────────────────────────── outcomes (run log and dry run share them)
export interface Outcome { type: ActionType; ok: boolean; reason?: string; error?: string; from?: string; to?: string; user?: string; users?: string[]; body?: string; title?: string; due?: string }

export function describeOutcome(o: Outcome, family: Family, v: Vocab): string {
  const st = (x?: string) => statusOpts(family).find((s) => s.value === x)?.label ?? x ?? "";
  if (o.ok) {
    switch (o.type) {
      case "assign_person": case "assign_team": return t("assign it to {x}", { x: nameIn(v.people, o.user) });
      case "notify": case "escalate": return t("notify {who}", { who: (o.users ?? []).map((u) => nameIn(v.people, u)).join(", ") });
      case "set_status": return family === "ticket" ? t("close the ticket") : t("set the status to {x}", { x: st(o.to) });
      case "set_priority": return t("set the priority to {x}", { x: PRIORITY[o.to as Priority]?.label ?? "" });
      case "create_task": return t("create the task “{x}”", { x: o.title ?? "" });
      default: return describeAction({ type: o.type }, family, v);
    }
  }
  switch (o.reason) {
    case "unchanged": return o.user ? t("nothing to do: {x} already has it", { x: nameIn(v.people, o.user) }) : t("nothing to do: it is already the case");
    case "closed": return t("skipped: the ticket is already resolved or closed");
    case "transition": return t("skipped: an automation can't move a ticket from {a} to {b}", { a: st(o.from), b: st(o.to) });
    case "nobody_available": return t("skipped: nobody in this team is available");
    case "not_member": return t("skipped: this person is no longer a member");
    case "no_recipients": return t("skipped: nobody to notify");
    case "no_author": return t("skipped: nobody left to write in the name of");
    case "missing": return t("skipped: this label no longer exists");
    default: return t("failed: {x}", { x: o.error ?? o.reason ?? "" });
  }
}

// ───────────────────────────────────────────── templates
export interface Template { key: string; name: () => string; hint: () => string; draft: () => Omit<Draft, "enabled"> }
export const TEMPLATES: Template[] = [
  {
    key: "critical", name: () => t("Critical tickets: alert the managers"), hint: () => t("Nobody learns about an outage from a customer."),
    draft: () => ({ name: t("Critical tickets: alert the managers"), trigger: { type: "ticket_created" }, match: "all",
      conditions: [{ field: "priority", op: "is", value: ["critical"] }], actions: [{ type: "notify", to: ["managers"], message: t("{ref} was opened as critical: {title}") }] }),
  },
  {
    key: "waiting", name: () => t("Nudge requesters who haven't answered in 3 days"), hint: () => t("A polite reminder before the ticket closes on its own."),
    draft: () => ({ name: t("Nudge requesters who haven't answered in 3 days"), trigger: { type: "ticket_idle", hours: 72 }, match: "all",
      conditions: [{ field: "status", op: "is", value: ["pending_user"] }],
      actions: [{ type: "reply", body: t("Hello {requester}, we are still waiting for your answer on {ref} so we can move forward. Without news, the ticket will close on its own in a few days.") }] }),
  },
  {
    key: "overdue", name: () => t("Overdue task: tell the assignee and the project owner"), hint: () => t("Checked every 5 minutes, sent once per due date."),
    draft: () => ({ name: t("Overdue task: tell the assignee and the project owner"), trigger: { type: "task_overdue" }, match: "all", conditions: [],
      actions: [{ type: "notify", to: ["assignee", "project_owner"], message: t("“{title}” is past its due date") }] }),
  },
  {
    key: "sla-risk", name: () => t("Warn the owner at 75% of the SLA"), hint: () => t("Time to act while the deadline can still be met."),
    draft: () => ({ name: t("Warn the owner at 75% of the SLA"), trigger: { type: "ticket_sla_at_risk", percent: 75 }, match: "all", conditions: [],
      actions: [{ type: "notify", to: ["assignee"], message: t("{ref} has used 75% of its resolution time: {title}") }] }),
  },
  {
    key: "breach", name: () => t("Missed deadline: escalate and raise the priority"), hint: () => t("Managers hear about it and the ticket moves up the queue."),
    draft: () => ({ name: t("Missed deadline: escalate and raise the priority"), trigger: { type: "ticket_sla_breached" }, match: "all", conditions: [],
      actions: [{ type: "escalate" }, { type: "set_priority", value: "critical" }] }),
  },
  {
    key: "after-hours", name: () => t("Acknowledge requests sent after hours"), hint: () => t("Sets expectations when nobody is in the office."),
    draft: () => ({ name: t("Acknowledge requests sent after hours"), trigger: { type: "ticket_created" }, match: "all",
      conditions: [{ field: "business_hours", op: "is", value: "outside" }],
      actions: [{ type: "reply", body: t("Thanks {requester}, we received {ref} outside working hours. The team will pick it up first thing on the next working day.") }] }),
  },
  {
    key: "network", name: () => t("Network issues go to a team"), hint: () => t("Words in the title send the ticket to the right people."),
    draft: () => ({ name: t("Network issues go to a team"), trigger: { type: "ticket_created" }, match: "any",
      conditions: [{ field: "title", op: "contains", value: "VPN" }, { field: "title", op: "contains", value: t("network") }],
      actions: [{ type: "assign_team", team: "" }, { type: "add_note", body: t("Routed by the automation “{rule}”.") }] }),
  },
  {
    key: "off-track", name: () => t("Project off track: plan a recovery"), hint: () => t("The owner gets a task and managers are told."),
    draft: () => ({ name: t("Project off track: plan a recovery"), trigger: { type: "project_health_changed", to: "off_track" }, match: "all", conditions: [],
      actions: [{ type: "create_task", title: t("Recovery plan for {title}"), project: "this", assignee: "project_owner", due_days: 3 }, { type: "notify", to: ["managers"] }] }),
  },
];

/** A rule still named after a template (seeds, untouched templates) reads in the viewer's language. */
const TEMPLATE_NAMES = new Set([
  "Critical tickets: alert the managers", "Nudge requesters who haven't answered in 3 days", "Overdue task: tell the assignee and the project owner",
  "Warn the owner at 75% of the SLA", "Missed deadline: escalate and raise the priority", "Acknowledge requests sent after hours",
  "Network issues go to a team", "Project off track: plan a recovery",
]);
export const ruleName = (name: string) => (TEMPLATE_NAMES.has(name) ? t(name) : name);

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const blankDraft = (): Draft => ({ name: "", enabled: true, trigger: { type: "ticket_created" }, match: "all", conditions: [], actions: [{ type: "notify", to: ["assignee"] }] });
