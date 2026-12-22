# UML diagrams

All diagrams are Mermaid and render on GitHub. They are drawn from the code: the state machines come from the Postgres functions that enforce them, the ER diagram from the migrations, the sequences from the API routes and the mobile app.

Contents:

1. [Use cases](#1-use-cases)
2. [Components](#2-components)
3. [Data model (ER)](#3-data-model)
4. [State machines](#4-state-machines): ticket, project, timesheet week, leave request
5. [Sequences](#5-sequences): new request, voice command, email intake, automation
6. [Deployment](#6-deployment)

---

## 1. Use cases

Mermaid has no use-case diagram type, so this is a flowchart drawn in that style: actors on the sides, use cases as rounded nodes inside the system boundary. Managers and admins are both "leads" in the database (`is_lead`); an admin can also read the audit log. The scheduler is pg_cron inside Postgres plus two timers in the API process.

```mermaid
flowchart LR
  requester(["👤 Requester"])
  agent(["👤 Agent"])
  manager(["👤 Manager"])
  admin(["👤 Admin"])
  copilot(["🤖 AI copilot"])
  mcp(["✉️ Email MCP server"])
  scheduler(["⏱ Scheduler<br/>pg_cron + API timers"])

  subgraph PF["ProjectFlow AI"]
    direction TB
    uc1(["Submit a request<br/>with AI triage and KB answer"])
    uc2(["Follow, reply to, rate a ticket"])
    uc3(["Search the knowledge base"])
    uc4(["Ask the copilot<br/>by text or voice"])
    uc5(["Confirm or cancel<br/>a proposed change"])
    uc6(["Work tickets<br/>status, replies, internal notes"])
    uc7(["Plan and track tasks<br/>board, list, calendar, timeline"])
    uc8(["Log time, submit timesheet,<br/>request leave"])
    uc9(["Write and translate KB articles"])
    uc10(["Approve projects,<br/>timesheets and leave"])
    uc11(["Configure catalog, SLA,<br/>teams, automations"])
    uc12(["Review emails turned<br/>into tickets"])
    uc13(["View reports"])
    uc14(["Manage members and invitations"])
    uc15(["Read the audit log"])
    uc16(["Propose actions,<br/>answer with sources"])
    uc17(["Provide new emails"])
    uc18(["Run SLA, automation,<br/>timer and intake sweeps"])
  end

  requester --- uc1
  requester --- uc2
  requester --- uc3
  requester --- uc4
  requester --- uc5
  agent --- uc4
  agent --- uc5
  agent --- uc6
  agent --- uc7
  agent --- uc8
  agent --- uc9
  agent --- uc13
  manager --- uc10
  manager --- uc11
  manager --- uc12
  manager --- uc13
  manager --- uc14
  admin --- uc14
  admin --- uc15
  uc16 --- copilot
  uc17 --- mcp
  uc18 --- scheduler
  uc4 -. include .-> uc16
  uc16 -. include .-> uc5
```

## 2. Components

The web and mobile clients talk to Supabase directly with the user's session for all normal reads and writes. They call the API only for AI and for the two things that need the service role (member sign-in data, email intake). Every arrow into Postgres from a user session passes through RLS.

```mermaid
flowchart TB
  subgraph Clients
    web["Web app<br/>React 19 · Vite<br/>apps/web"]
    mobile["Mobile app<br/>Flutter · speech_to_text · flutter_tts<br/>apps/mobile"]
  end

  subgraph API["API · Node + Hono · apps/api"]
    auth["JWT check<br/>/ai/* and /v1/*"]
    ai["AI routes<br/>triage, estimate, summary, reply,<br/>project clarify/analyze, KB"]
    cop["Copilot<br/>tool loop + propose_* tools"]
    email["Email intake job<br/>MCP client"]
    gc["Storage GC job"]
  end

  subgraph Supabase
    sauth["Auth"]
    db[("Postgres<br/>RLS · triggers · RPCs")]
    cron["pg_cron"]
    storage["Storage<br/>private 'attachments' bucket"]
    rt["Realtime"]
  end

  llm["Groq or Anthropic<br/>LLM APIs"]
  mcpsrv["Email MCP server<br/>Gmail / Outlook / IMAP bridge"]

  web -- "session (anon key + JWT)" --> sauth
  web -- "PostgREST + RPC" --> db
  web -- "upload / signed URLs" --> storage
  rt -- "row changes" --> web
  mobile -- "session" --> sauth
  mobile -- "PostgREST" --> db
  rt -- "notifications" --> mobile
  web -- "Bearer JWT" --> auth
  mobile -- "Bearer JWT" --> auth
  auth --> ai
  auth --> cop
  ai -- "user-bound client (RLS)" --> db
  cop -- "user-bound client (RLS)" --> db
  ai -- "service role: AI result columns only" --> db
  email -- "service role: email_intake_record" --> db
  gc -- "service role" --> storage
  ai --> llm
  cop --> llm
  email --> llm
  email -- "stdio or streamable HTTP" --> mcpsrv
  cron -- "SLA, automations, timers, leave" --> db
```

## 3. Data model

The main tables and their key columns, from `supabase/migrations`. Every business table carries `org_id` (shown on the main tables only, to keep the diagram readable) and has RLS on. Supporting tables not drawn: labels, task labels, checklists, dependencies, task events, KB categories, versions, votes and deflections, time categories, holidays, invitations, notification prefs, report views and pins, project members, automation runs and marks, project doc versions.

```mermaid
erDiagram
  organizations ||--o{ memberships : has
  profiles ||--o{ memberships : "belongs via"
  organizations ||--o{ teams : has
  teams ||--o{ team_members : has
  organizations ||--o{ applications : catalog
  applications ||--o{ intervention_types : offers
  intervention_types ||--o{ user_skills : "rated on"
  profiles ||--o{ user_skills : has
  organizations ||--o{ sla_policies : "one per priority"
  organizations ||--o{ tickets : has
  profiles ||--o{ tickets : "requests / is assigned"
  intervention_types ||--o{ tickets : classifies
  tickets ||--o{ ticket_comments : thread
  tickets ||--o{ ticket_events : history
  organizations ||--o{ projects : has
  projects ||--o{ tasks : contains
  projects ||--o{ milestones : has
  projects ||--o{ project_docs : has
  tickets |o--o{ tasks : "ticket_id (optional)"
  tasks ||--o{ task_assignees : has
  profiles ||--o{ task_assignees : "assigned"
  organizations ||--o{ kb_articles : has
  profiles ||--o{ time_entries : logs
  tickets |o--o{ time_entries : "on"
  tasks |o--o{ time_entries : "on"
  profiles ||--o{ timesheet_weeks : submits
  profiles ||--o{ leave_requests : requests
  organizations ||--o{ automation_rules : has
  organizations ||--o{ attachments : has
  profiles ||--o{ notifications : receives
  profiles ||--o{ copilot_threads : owns
  copilot_threads ||--o{ copilot_messages : contains
  organizations ||--|| email_intake_settings : configures
  organizations ||--o{ email_messages : receives
  email_messages |o--o| tickets : "became / commented on"
  organizations ||--o{ audit_log : records

  organizations {
    uuid id PK
    text name
    text slug
    text timezone
    time work_start
    time work_end
    int default_capacity
  }
  profiles {
    uuid id PK "= auth.users.id"
    text full_name
    text title
    text avatar_color
  }
  memberships {
    uuid org_id PK,FK
    uuid user_id PK,FK
    app_role role "requester|agent|manager|admin"
    availability availability
    int capacity_points
    uuid manager_id FK
    timestamptz last_assigned_at
  }
  teams {
    uuid id PK
    uuid org_id FK
    text name
    uuid lead_id
  }
  team_members {
    uuid team_id PK,FK
    uuid user_id PK,FK
  }
  applications {
    uuid id PK
    uuid org_id FK
    text name
    bool is_active
  }
  intervention_types {
    uuid id PK
    uuid application_id FK
    text name
    int default_minutes
    smallint required_level
  }
  user_skills {
    uuid user_id PK,FK
    uuid intervention_type_id PK,FK
    smallint level "1-5"
  }
  sla_policies {
    uuid org_id PK,FK
    priority priority PK
    int first_response_minutes
    int resolution_minutes
  }
  tickets {
    uuid id PK
    uuid org_id FK
    int number "TCK-0001"
    text title
    ticket_status status
    priority priority
    uuid intervention_type_id FK
    uuid requester_id FK
    uuid assignee_id FK
    int estimated_minutes
    text ai_summary
    timestamptz first_response_due
    timestamptz resolution_due
    timestamptz escalated_at
    smallint rating
  }
  ticket_comments {
    uuid id PK
    uuid ticket_id FK
    uuid author_id FK
    text body
    bool is_internal
  }
  ticket_events {
    bigint id PK
    uuid ticket_id FK
    uuid actor_id FK
    text type
    text from_value
    text to_value
  }
  projects {
    uuid id PK
    uuid org_id FK
    text title
    project_status status
    uuid owner_id FK
    uuid approver_id FK
    jsonb ai_analysis
    date target_date
    text health_override
  }
  tasks {
    uuid id PK
    uuid org_id FK
    uuid project_id FK "nullable"
    uuid ticket_id FK "nullable"
    text title
    task_status status
    priority priority
    date due_date
    real estimate_hours
  }
  task_assignees {
    uuid task_id PK,FK
    uuid user_id PK,FK
  }
  milestones {
    uuid id PK
    uuid project_id FK
    text name
    date due_date
    bool done
  }
  project_docs {
    uuid id PK
    uuid project_id FK
    uuid parent_id FK
    text title
    text body
  }
  kb_articles {
    uuid id PK
    uuid org_id FK
    text slug
    text title
    kb_status status
    kb_audience audience
    text lang "en|fr"
    uuid group_id "translations"
    tsvector search
  }
  time_entries {
    uuid id PK
    uuid user_id FK
    uuid ticket_id FK
    uuid task_id FK
    date work_date
    timestamptz ended_at "null = running"
    int minutes
    bool billable
  }
  timesheet_weeks {
    uuid id PK
    uuid user_id FK
    date week_start
    timesheet_status status
    uuid decided_by FK
  }
  leave_requests {
    uuid id PK
    uuid user_id FK
    leave_type type
    date starts_on
    date ends_on
    leave_status status
  }
  automation_rules {
    uuid id PK
    uuid org_id FK
    text name
    bool enabled
    jsonb trigger
    text match "all|any"
    jsonb conditions
    jsonb actions
  }
  attachments {
    uuid id PK
    uuid org_id FK
    text entity_type
    uuid entity_id
    text storage_path
    bigint size_bytes
  }
  notifications {
    uuid id PK
    uuid user_id FK
    text type
    text title
    text entity_type
    uuid entity_id
    timestamptz read_at
  }
  copilot_threads {
    uuid id PK
    uuid user_id FK
    text title
  }
  copilot_messages {
    uuid id PK
    uuid thread_id FK
    text role "user|assistant"
    text content
    jsonb tool_calls
    jsonb tool_results "proposals + state"
  }
  email_intake_settings {
    uuid org_id PK,FK
    bool enabled
    bool auto_create
    text mailbox "unique label"
    text cursor
    text last_error
  }
  email_messages {
    uuid id PK
    uuid org_id FK
    text message_id "unique per org"
    text from_email
    text verdict
    real confidence
    text status
    uuid ticket_id FK
    uuid sender_id FK
  }
  audit_log {
    bigint id PK
    uuid org_id FK
    uuid actor_id FK
    text action
    text entity
    jsonb before
    jsonb after
  }
```

## 4. State machines

### Ticket

Eight states. The allowed moves are `public.ticket_transition_allowed(from, to, actor)` in `20261220000001_core.sql`, enforced by the `tickets_before_update` trigger. *System* moves come from routing and the SLA sweep. *Staff* means the assignee or a lead; leads may also make requester moves. A closed ticket can be reopened only within 14 days. Setting an assignee on a `new` or `queued` ticket moves it to `assigned`.

```mermaid
stateDiagram-v2
  [*] --> new : requester submits
  new --> assigned : system routing / staff
  new --> queued : system (nobody eligible)
  queued --> assigned : system drain_queue / staff
  assigned --> queued : staff releases
  assigned --> in_progress : staff starts
  in_progress --> queued : staff releases
  in_progress --> pending_user : staff asks requester
  pending_user --> in_progress : requester / staff resumes
  pending_user --> closed : system, 7 days idle
  in_progress --> resolved : staff
  resolved --> closed : requester confirms / system after 72 h
  resolved --> in_progress : requester, still broken
  closed --> in_progress : requester reopens (within 14 days)
  new --> cancelled : requester
  queued --> cancelled : requester
  assigned --> cancelled : requester
  closed --> [*]
  cancelled --> [*]
```

### Project

Before approval the owner and leads move the project through review (`projects_guard`, `20261220000002_hardening.sql`). After approval a lead runs delivery with `set_project_status` (`20261221000020_work.sql`). `start_project` creates the tasks from the AI plan and moves the project to `in_progress`. A plan (`ai_analysis`) is required before submitting.

```mermaid
stateDiagram-v2
  [*] --> draft : owner creates
  draft --> in_review : owner submits
  changes_requested --> in_review : owner resubmits
  in_review --> changes_requested : lead
  in_review --> rejected : lead
  in_review --> approved : lead
  in_review --> in_progress : lead starts directly
  approved --> in_progress : lead starts (tasks created)
  approved --> cancelled : lead
  in_progress --> on_hold : lead
  on_hold --> in_progress : lead
  in_progress --> done : lead
  on_hold --> done : lead
  done --> in_progress : lead reopens
  in_progress --> cancelled : lead
  on_hold --> cancelled : lead
  rejected --> [*]
  cancelled --> [*]
  done --> [*]
```

### Timesheet week

`submit_timesheet`, `withdraw_timesheet` and `decide_timesheet` in `20261221000040_time.sql`. A lead cannot decide their own week; rejecting needs a comment. A week has no row until it is first submitted. A submitted or approved week is read-only.

```mermaid
stateDiagram-v2
  [*] --> submitted : person submits (no running timer)
  draft --> submitted : person resubmits
  rejected --> submitted : person resubmits
  submitted --> draft : person withdraws
  submitted --> approved : another lead approves
  submitted --> rejected : lead returns it with a reason
  approved --> rejected : lead reopens with a reason
  approved --> [*]
```

### Leave request

`request` (insert), `decide_leave` and `cancel_leave` in `20261221000040_time.sql`. Overlapping pending or approved requests are refused. Approved leave sets the person's availability to `on_leave` for those days, which removes them from routing.

```mermaid
stateDiagram-v2
  [*] --> pending : staff member requests
  pending --> approved : another lead approves
  pending --> rejected : lead declines with a reason
  pending --> cancelled : requester withdraws
  approved --> cancelled : requester cancels before it ends
  approved --> [*]
  rejected --> [*]
  cancelled --> [*]
```

## 5. Sequences

### (a) New request: triage, routing, SLA

The web form asks the API for a triage suggestion and the KB for an answer while the user types. Submitting is a plain insert with the user's session; everything after it happens in Postgres triggers within the same transaction.

```mermaid
sequenceDiagram
  autonumber
  actor R as Requester
  participant W as Web app
  participant A as API
  participant L as LLM (Groq/Claude)
  participant DB as Postgres (RLS + triggers)
  participant C as pg_cron

  R->>W: types the problem
  W->>A: POST /ai/triage {orgId, text, lang}
  A->>DB: read catalog as the user (RLS)
  A->>L: forced tool call, text fenced as untrusted
  L-->>A: type id, priority, title, confidence
  A-->>W: suggestion (invented ids dropped) or heuristic
  W->>A: POST /ai/kb/answer
  A-->>W: grounded answer with citations, or nothing
  R->>W: submits
  W->>DB: insert into tickets (user session)
  Note over DB: tickets_before_insert: number, SLA due dates from sla_policies
  Note over DB: tickets_after_insert: event, notify requester, assign_ticket()
  DB->>DB: routing_scores(): skill, free capacity, speed, idle time
  alt an eligible agent exists
    DB->>DB: status = assigned, notify the agent
  else nobody eligible
    DB->>DB: status = queued (drained when capacity frees up)
  end
  W->>A: POST /ai/tickets/:id/estimate (first estimate)
  A->>DB: service role writes estimated_minutes, ai_confidence
  loop every minute
    C->>DB: run_sla_monitor()
    DB->>DB: escalate unassigned urgent / breached tickets, notify leads
    DB->>DB: auto-close resolved > 72 h, pending_user idle > 7 days
  end
```

### (b) Voice: "add check the VPN logs to my ticket" on mobile

The copilot never writes business data. It returns a proposal; the phone performs it with the user's own session after a spoken or tapped confirmation, so RLS and triggers decide. With no `GROQ_API_KEY`, a deterministic parser (`lib/copilot/command.ts`) handles the same "add … to my ticket / my tasks" shapes through the same propose tools.

```mermaid
sequenceDiagram
  autonumber
  actor U as User
  participant M as Mobile app
  participant A as API /ai/copilot/chat
  participant G as Groq (tool loop)
  participant DB as Postgres (RLS)

  U->>M: taps mic (or hands-free) and speaks
  M->>M: speech_to_text in the app language
  M->>A: POST {orgId, threadId, message, lang} + Bearer JWT
  A->>A: verify JWT, check membership, rate limits
  A->>DB: save user message (user-bound client)
  A->>G: system prompt + history + tool specs
  G->>A: call propose_create_task {title, ticket: "VPN"}
  A->>DB: look up the ticket as the user (RLS)
  A->>A: judge(): priority from words, raised by ticket priority and deadline, then due date
  A-->>G: proposal summary (untrusted-fenced data)
  G-->>A: short answer text
  A->>A: strip links to unseen ids, attach proposals
  A->>DB: save assistant message with tool_results.proposals
  A-->>M: message + proposal card
  M->>U: shows card, reads answer aloud (flutter_tts)
  U->>M: "confirm"
  M->>M: classify(): short yes/no while a card waits
  M->>DB: insert into tasks (ticket_id) with user session
  Note over DB: RLS + tasks_check_ticket: same org, ticket readable
  M->>DB: insert into task_assignees
  M->>DB: update copilot_messages: proposal state = done
  M->>U: "Done" spoken, card settled
```

### (c) Email intake run via MCP

Runs every `EMAIL_INTAKE_INTERVAL_MIN` minutes for each organisation with intake on, or when a lead clicks **Check now** (`POST /v1/email/check`). The MCP server holds the mail credentials; ProjectFlow only lists and reads.

```mermaid
sequenceDiagram
  autonumber
  participant J as API intake job
  participant DB as Postgres
  participant S as Email MCP server
  participant L as LLM
  actor Lead

  J->>DB: settings (enabled, mailbox label, cursor)
  J->>S: connect (stdio or streamable HTTP)
  J->>S: tools/call list tool {label, since, limit}
  S-->>J: messages
  J->>DB: which message ids are already recorded
  loop each new message, oldest first
    opt body not in the listing
      J->>S: tools/call read tool {id}
    end
    J->>J: strip quotes and signature, fence as untrusted
    J->>L: classify: request?, title, priority, type, confidence
    L-->>J: verdict (or keyword heuristic without a key)
    J->>DB: rpc email_intake_record (service role)
    alt reply in a thread that became a ticket
      DB->>DB: public comment on that ticket
    else known member, confidence ≥ 0.7, auto-create on
      DB->>DB: ticket filed as the member (routing, SLA, automations run)
      DB->>DB: notify requester and leads
    else unknown sender or uncertain
      DB->>DB: status needs_review, notify leads
    else not a request
      DB->>DB: status ignored
    end
  end
  J->>DB: save cursor, last_checked_at, last_error
  Lead->>DB: rpc email_intake_decide(id, create) for needs_review items
```

### (d) Automation rule firing

Event triggers fire inside the writing transaction; time-based triggers (SLA at risk or breached, idle, overdue, project health) fire from the `pf-automations` pg_cron job every 5 minutes. Rules act as the system, through the same triggers and transition rules as people.

```mermaid
sequenceDiagram
  autonumber
  actor S as Staff
  participant DB as Postgres
  participant T as Ticket triggers
  participant E as Automation engine
  participant C as pg_cron

  S->>DB: update tickets set priority = 'critical'
  DB->>T: after update trigger
  T->>E: automation_fire(rule, 'ticket', id, 'ticket_priority_changed')
  E->>E: skip if rule is already on the chain, depth > 3 or > 50 runs
  E->>E: evaluate conditions (all / any)
  alt matched
    E->>DB: actions as system: set status (legal moves only), assign, add note, notify, create task...
  end
  E->>DB: insert automation_runs (matched, actions, error)
  loop every 5 minutes
    C->>E: run_automations()
    E->>E: time-based triggers, once per entity (automation_marks)
  end
```

## 6. Deployment

Nothing in the repo deploys automatically. CI (GitHub Actions) runs typecheck, tests and the web build. The mobile app is built locally with Flutter; store publishing is not set up.

```mermaid
flowchart LR
  subgraph Browser
    spa["Web SPA"]
  end
  subgraph Phone["iOS / Android"]
    app["Flutter app"]
  end
  subgraph Static["Vercel or any static host"]
    dist["apps/web/dist<br/>vercel.json: SPA rewrites,<br/>security headers, asset caching"]
  end
  subgraph Container["Container host"]
    api["projectflow-api<br/>node:22-slim, port 8787<br/>GET /health"]
    mcp["Email MCP server<br/>(stdio child process)"]
  end
  subgraph SB["Supabase (hosted)"]
    pg[("Postgres + pg_cron")]
    au["Auth"]
    st["Storage"]
    rt["Realtime"]
  end
  extmcp["Email MCP server<br/>(remote, HTTP)"]
  llm["Groq / Anthropic"]
  mail["Mail provider<br/>Gmail · Microsoft 365 · IMAP"]
  gh["GitHub Actions CI"]

  dist --> spa
  spa --> SB
  spa --> api
  app --> SB
  app --> api
  api --> SB
  api --> llm
  api --> mcp
  api -. or .-> extmcp
  mcp --> mail
  extmcp --> mail
  gh -. "typecheck, test, build" .-> dist
```
