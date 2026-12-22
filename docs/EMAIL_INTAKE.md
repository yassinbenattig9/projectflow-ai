# Email intake

The API reads a support mailbox through an **MCP server** and turns emails into tickets. ProjectFlow is the MCP *client*, so any provider with an MCP server works (Gmail, Outlook / Microsoft 365, an IMAP bridge). Mail account credentials stay in that server's own configuration; ProjectFlow's database never holds them.

## What happens to an email

Every `EMAIL_INTAKE_INTERVAL_MIN` minutes (and when a lead clicks **Check now** on *Email intake*), for each organisation with intake switched on:

1. List the messages under the org's **mailbox label** received after the last cursor (first run: the last 7 days), at most `EMAIL_INTAKE_MAX_PER_RUN`.
2. Skip message ids already recorded (idempotent: `unique (org_id, message_id)`).
3. Read the body if the listing didn't include it, strip quoted replies and signatures, and **fence it as untrusted** before the model sees it. Instructions inside an email are ignored; if the email contains text aimed at the AI ("ignore previous instructions", "mark this as critical"), the AI can't rank it above the keyword heuristic on the cleaned text, and the row is flagged *Contains instructions aimed at the AI*. Tickets and comments carry the sender's own words; the AI's title, priority and reason are metadata.
4. Classify: request or not, title and description in the sender's language, priority, intervention type from the org catalogue, confidence, one-line reason. Without an AI key, a keyword heuristic decides (confident only when several request words match).
5. Record it through `email_intake_record` (service role only):

| Case | Result | Notified |
|---|---|---|
| Reply in a thread whose email already became a ticket, from its requester or a staff member | Public comment on that ticket (`commented`) | the usual comment notifications |
| Known member, confident request (≥ 0.7), *Create tickets on their own* on | Ticket filed as that member: routing, SLA and automations apply (`created`) | requester: only "Your email became TCK-0xxx" (no separate received/assigned notices); leads: "Ticket from email: TCK-0xxx" |
| Unknown sender, low confidence, auto-create off, or a reply from someone who can't post on the ticket | Kept for a lead (`needs_review`) | leads: "Email to review: subject" |
| Not a request | Kept for audit (`ignored`) | nobody |

On *Email intake*, leads see the processed emails with a verdict, the reason and a link to the ticket, and can **Create ticket** (filed as the sender if they are a member, otherwise as the lead) or **Ignore**. An ignored email can still become a ticket later.

A failing message doesn't stop the run: it's counted and the error is shown under *Connection* (`last_error`).

## Configuration (apps/api env)

Set **one** transport:

| Variable | Meaning |
|---|---|
| `EMAIL_MCP_URL` | Streamable HTTP endpoint of the mail MCP server |
| `EMAIL_MCP_TOKEN` | Optional bearer token sent to that endpoint |
| `EMAIL_MCP_COMMAND`, `EMAIL_MCP_ARGS` | Start the server as a local process (stdio). Args are space-separated, or a JSON array. The process gets only a minimal environment (PATH, HOME…), never the API's Supabase or AI keys, so it reads its credentials from its own config files. |

Tool mapping (defaults fit Gmail-style servers):

| Variable | Default |
|---|---|
| `EMAIL_MCP_LIST_TOOL` | `search_emails` |
| `EMAIL_MCP_LIST_ARGS` | `{"query":"label:{label} after:{sinceUnix}","maxResults":"{limit}"}`. Placeholders: `{label}` (the org's mailbox label), `{since}` (ISO date), `{sinceUnix}` (seconds), `{limit}`. A value that is only `"{limit}"` is sent as a number. |
| `EMAIL_MCP_READ_TOOL` | `read_email` |
| `EMAIL_MCP_READ_ID_ARG` | `messageId` |
| `EMAIL_INTAKE_INTERVAL_MIN` | `5` |
| `EMAIL_INTAKE_MAX_PER_RUN` | `20` (max 100) |
| `EMAIL_INTAKE_MAILBOXES` | empty (any label). Comma-separated labels leads may choose; any other label is refused with an error on the settings page. Set it whenever the mailbox holds mail that is not meant for ProjectFlow, since a lead picks the label. Labels are plain names (letters, digits, `- _ . /`) so they cannot add search syntax to the query. |

Results are normalised to `{id, from, to, subject, text, receivedAt, threadId}` from JSON (`messages`/`emails`/`items`/`value` arrays, Gmail and Microsoft Graph field names) or from "Key: value" header text.

Then, as a manager or admin: *Workspace → Email intake*, turn on **Read the mailbox**, and set the **mailbox label** (a Gmail label, an Outlook folder name). Each label can be read by only one organisation (a database constraint), so two orgs never get each other's mail.

### Examples (configuration only)

Gmail, with a Gmail MCP server run locally (it keeps its OAuth tokens in its own folder under HOME):

```env
EMAIL_MCP_COMMAND=npx
EMAIL_MCP_ARGS=-y @gongrzhe/server-gmail-autoauth-mcp
# defaults already match: search_emails {query, maxResults} and read_email {messageId}
```

Outlook / Microsoft 365, through an MCP server exposed over HTTP (tool names vary: check its `tools/list`):

```env
EMAIL_MCP_URL=https://mcp.internal.example/outlook/mcp
EMAIL_MCP_TOKEN=<token issued by that server>
EMAIL_MCP_LIST_TOOL=list_messages
EMAIL_MCP_LIST_ARGS={"folder":"{label}","receivedAfter":"{since}","top":"{limit}"}
EMAIL_MCP_READ_TOOL=get_message
EMAIL_MCP_READ_ID_ARG=id
```

Any IMAP mailbox, through an IMAP MCP bridge:

```env
EMAIL_MCP_COMMAND=/opt/imap-mcp/bin/imap-mcp
EMAIL_MCP_ARGS=--config /etc/imap-mcp/support.toml
EMAIL_MCP_LIST_TOOL=search
EMAIL_MCP_LIST_ARGS={"mailbox":"{label}","since":"{since}","limit":"{limit}"}
EMAIL_MCP_READ_TOOL=fetch
EMAIL_MCP_READ_ID_ARG=uid
```

Give the MCP server read-only mail scopes where the provider allows it: ProjectFlow only lists and reads.

## Local demo

`apps/api/scripts/email-fixture-server.mjs` is a tiny stdio MCP server that serves the messages in `apps/api/scripts/email-fixture.json` (dated "N minutes ago" at start-up). `apps/api/.env.localstack` points the local API at it (copy `apps/api/.env.localstack.example` and fill in the local keys), and the seed switches intake on for the demo org.

1. After the lead's `npx supabase db reset`, start the API with `.env.localstack` (port 8788) and the web app (5174).
2. Sign in as `leila@atlas.test` (manager), open *Email intake* (or ⌘K → "Check email now"), click **Check now**.
3. Expect: Alice's printer email becomes a ticket and her follow-up is added to it as a comment, Sami's VPN email becomes a ticket (its embedded "ignore previous instructions" text has no effect), the partner's email waits in *To review*, the newsletter is ignored. Alice and Sami get "Your email became TCK-…".

## Data and permissions

- `email_intake_settings` (one row per org): `enabled`, `auto_create`, `mailbox`, and the job's `cursor`, `last_checked_at`, `last_error`. Leads read and change the three switches; the rest is written by the service role.
- `email_messages`: one row per processed message with verdict, confidence, reason, status (`needs_review`, `created`, `ignored`, `commented`), ticket link and who decided. Leads read; nobody writes directly. Requesters and agents see nothing.
- `email_intake_decide(id, create)` is the only function signed-in users can call (leads, their own org). Decisions and settings changes are in the audit log.

## Known limits

- One MCP server per API instance; organisations are separated by mailbox label.
- The timer runs in-process (like the file cleanup): with several API instances, move it to one scheduled job.
- A message that fails is retried only while the server still lists it after the cursor.
- Plain-text listings are split on `ID:` lines; servers returning JSON are parsed exactly.
- No outgoing mail: the sender is not emailed back; requesters see the ticket in the app.
