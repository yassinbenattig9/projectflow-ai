# Email intake

This page is about reading an existing mailbox through an MCP server (self-hosting). For the hosted setup, with one address per workspace, see [EMAIL.md](EMAIL.md).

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
| Automatic reply (out of office, bounce), even in a known thread | Kept for audit (`ignored`, "Automatic reply, not processed.") | nobody |
| Reply in a thread whose email already became a ticket, from its requester or a staff member, **verified sender** | Public comment on that ticket (`commented`) | the usual comment notifications |
| Known member, confident request (≥ 0.7), *Create tickets on their own* on, **verified sender** | Ticket filed as that member: routing, SLA and automations apply (`created`) | requester: only "Your email became TCK-0xxx" (no separate received/assigned notices); leads: "Ticket from email: TCK-0xxx" |
| Unknown sender, low confidence, auto-create off, a reply from someone who can't post on the ticket, or a member's address that could not be verified ("Sender could not be verified") | Kept for a lead (`needs_review`) | leads: "Email to review: subject" |
| Not a request | Kept for audit (`ignored`) | nobody |

On *Email intake*, leads see the processed emails with a verdict, the reason and a link to the ticket, and can **Create ticket** (filed as the sender if they are a member, otherwise as a contact) or **Ignore**. An ignored email can still become a ticket later.

Messages our outbox sent, and mail from the server's own sending address (`EMAIL_MCP_<NAME>_FROM`), are never read back (see *Loop safety*).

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
| `EMAIL_MCP_SEND_TOOL` | `send_email` when the list tool is the default `search_emails` (Gmail-style), otherwise none. `none` turns sending off. |
| `EMAIL_MCP_SEND_ARGS` | `{"to":["{to}"],"subject":"{subject}","body":"{body}","threadId":"{threadId}","inReplyTo":"{inReplyTo}"}`. Placeholders are filled once (text in the body is never read as a placeholder); optional values left empty are dropped. |
| `EMAIL_MCP_FROM` | Optional: the address this server sends from. Mail from it is never read as a request. |
| `EMAIL_INTAKE_INTERVAL_MIN` | `5` |
| `EMAIL_INTAKE_MAX_PER_RUN` | `20` (max 100) |
| `EMAIL_INTAKE_MAILBOXES` | empty (any label). Comma-separated labels leads may choose; any other label is refused with an error on the settings page. Set it whenever the mailbox holds mail that is not meant for ProjectFlow, since a lead picks the label. Labels are plain names (letters, digits, `- _ . /`) so they cannot add search syntax to the query. |

Results are normalised to `{id, from, to, subject, text, receivedAt, threadId, auth, autoReply, rfcMessageId}` from JSON (`messages`/`emails`/`items`/`value` arrays, Gmail and Microsoft Graph field names) or from "Key: value" header text.

Then, as a manager or admin: *Workspace → Email intake*, turn on **Read the mailbox**, and set the **mailbox label** (a Gmail label, an Outlook folder name). Each label can be read by only one organisation (a database constraint), so two orgs never get each other's mail.

### Examples (configuration only)

A single Gmail server, the simplest setup (defaults already match its `search_emails {query, maxResults}` and `read_email {messageId}`):

```env
EMAIL_MCP_COMMAND=npx
EMAIL_MCP_ARGS=-y @gongrzhe/server-gmail-autoauth-mcp@1.1.11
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

Give the MCP server the narrowest mail scopes the provider allows: ProjectFlow lists and reads, and sends only when a send tool is configured (see *Replies by email*).

## Gmail and Outlook

Several servers can run side by side. List their names in `EMAIL_MCP_SOURCES`, and give each one the same variables with its name in the prefix (`EMAIL_MCP_GMAIL_COMMAND`, `EMAIL_MCP_OUTLOOK_LIST_TOOL`…). Each server keeps its own read position, and a failure on one is reported by name without stopping the other. The org's mailbox label is read on every server; `EMAIL_MCP_<NAME>_MAILBOXES` overrides `EMAIL_INTAKE_MAILBOXES` for one server, and `EMAIL_MCP_<NAME>_LABEL_MAP` translates a label into that server's own folder name or id.

The ready-made block is in `apps/api/.env.example` (commented out). It uses:

- **Gmail:** `@gongrzhe/server-gmail-autoauth-mcp` 1.1.11. It works, but its repository was archived in March 2026, so it gets no fixes.
- **Outlook / Microsoft 365:** `@softeria/ms-365-mcp-server` 0.207.2, started read-only with only `list-mail-folders`, `list-mail-folder-messages` and `get-mail-message` enabled. It returns Microsoft Graph JSON, including the conversation id used to match replies to tickets.

Both are pinned to exact versions; raise them deliberately.

### One-time sign-in, on the machine that runs the API

**Gmail**
1. In [Google Cloud Console](https://console.cloud.google.com/): create a project, enable the **Gmail API**, configure the OAuth consent screen, and create an **OAuth client ID** of type **Desktop app**. Download its JSON.
2. Save it as `~/.gmail-mcp/gcp-oauth.keys.json`, then sign in (it opens a browser and needs port 3000 free):
   ```bash
   npx -y @gongrzhe/server-gmail-autoauth-mcp@1.1.11 auth
   ```
   Tokens are stored in `~/.gmail-mcp/credentials.json`.
3. Publish the consent screen to **In production** (an unverified app is fine for your own account). In **Testing**, Google expires the sign-in after 7 days.
4. The server asks for Gmail's `gmail.modify` scope (it has no read-only mode); ProjectFlow calls `search_emails`, `read_email` and, for replies, `send_email`. Set `EMAIL_MCP_GMAIL_SEND_TOOL=none` to keep it read-only.
5. Its `read_email` output carries no authentication headers, so every Gmail sender is *unverified* (see *Sender verification*).

**Outlook / Microsoft 365**
1. Sign in with a device code (personal accounts need no Azure app registration; add `--org-mode` here and in `EMAIL_MCP_OUTLOOK_ARGS` for a work or school account):
   ```bash
   npx -y @softeria/ms-365-mcp-server@0.207.2 --login
   ```
   Tokens are stored encrypted under `~/Library/Application Support/ms-365-mcp-server/` (macOS), with the key in the Keychain.
2. The label `inbox` works as is. For a custom folder, run `pnpm --filter @pf/api email:tools outlook` to confirm the connection, find the folder's id with `list-mail-folders`, and map it: `EMAIL_MCP_OUTLOOK_LABEL_MAP={"support":"<folder id>"}`.

**Then**, in the app as a manager or admin: *Workspace → Email intake*, turn on **Read the mailbox**, and set the label (for example `inbox`, or `support` with a Gmail label of that name and the Outlook mapping above). The page shows "Connected: Gmail, Outlook".

`pnpm --filter @pf/api email:tools <name>` lists any configured server's tools and their arguments, which is the way to set up another provider.

**Where this runs:** both servers start as local processes and keep their sign-in in your home folder, so they work with the API on your machine or a server you control (Docker, a VM). The Vercel deployment can't start local processes; there, use `EMAIL_MCP_<NAME>_URL` with a mail MCP server you host over HTTPS.

## Replies by email

When an agent, manager or admin adds a **public** comment to a ticket that came from email, a database trigger queues it in `email_outbox`: to the original sender, subject `Re: [TCK-0042] <original subject>`, in the same thread (`threadId`, and `In-Reply-To` when the server exposed the Message-ID). Internal notes, the requester's own comments, and replies that themselves arrived by email are never queued.

The API drains the queue every minute (and on `/cron/jobs`) through the server the email came from, using its send tool. A failed send is retried after 2, 4, 8 and 16 minutes, then marked `failed`; a lead can **Send again** from *Email intake → Sent replies*, which shows the last 20. A server with no send tool (Outlook as shipped: it is started read-only) marks the row `skipped` with the reason. Rows are claimed with `FOR UPDATE SKIP LOCKED`, so several API instances never send one twice.

## Loop safety

- The id the server returns for a sent message is stored (`sent_message_id`); intake skips that id, and `email_intake_record` refuses it too.
- Mail from `EMAIL_MCP_<NAME>_FROM` is skipped.
- Automatic replies are recorded as `ignored` before any thread matching, so an out-of-office answer to our reply never becomes a comment (and never triggers another reply): `Auto-Submitted` other than `no`, `Precedence: bulk/junk/list`, `X-Autoreply`, `mailer-daemon@`/`postmaster@`, or a subject such as "Automatic reply", "Réponse automatique", "Out of office", "Undeliverable".

## Sender verification (security S-3)

The `From` header can be forged. Each email gets a verdict, `pass`, `fail` or `unknown`, from the headers the MCP server exposes as a header list (`headers`, Graph `internetMessageHeaders`, Gmail API `payload.headers`):

- `Authentication-Results`: DMARC pass for the From domain, or a DKIM (`header.d`) or SPF (`smtp.mailfrom`) pass aligned with it (same domain or a parent of it); DMARC fail or a failed check with no pass is `fail`.
- Otherwise `Received-SPF` pass with an aligned `envelope-from`.
- Only the first header counts: the receiving provider puts its own on top, a sender can add others below. "Key: value" lines parsed from plain-text output are never used (a crafted subject could add lines there).

A sender is matched to a member account (ticket filed as them, reply added as staff) only on `pass`, or when a lead turns on **Trust unverified senders** (off by default; the page warns what it allows). Otherwise the email waits in *To review* with "Sender could not be verified" and an *Unverified sender* badge; a lead who files it still files it as the member.

Server support: Gmail's `read_email` (gongrzhe 1.1.11) returns no authentication headers, so Gmail senders are always `unknown`. Microsoft Graph returns `internetMessageHeaders` only when the server asks for them. For a self-hosted IMAP bridge, make sure your MTA adds its own `Authentication-Results` and strips incoming ones. The local fixture server adds a DMARC pass header to each message (unless the message sets its own `headers`), so the demo still files tickets.

## Local demo

`apps/api/scripts/email-fixture-server.mjs` is a tiny stdio MCP server that serves the messages in `apps/api/scripts/email-fixture.json` (dated "N minutes ago" at start-up). `apps/api/.env.localstack` points the local API at it (copy `apps/api/.env.localstack.example` and fill in the local keys), and the seed switches intake on for the demo org.

1. After the lead's `npx supabase db reset`, start the API with `.env.localstack` (port 8788) and the web app (5174).
2. Sign in as `leila@atlas.test` (manager), open *Email intake* (or ⌘K → "Check email now"), click **Check now**.
3. Expect: Alice's printer email becomes a ticket and her follow-up is added to it as a comment, Sami's VPN email becomes a ticket (its embedded "ignore previous instructions" text has no effect), the partner's email waits in *To review*, the newsletter is ignored. Alice and Sami get "Your email became TCK-…".

## Data and permissions

- `email_intake_settings` (one row per org): `enabled`, `auto_create`, `mailbox`, and the job's `cursor`, `last_checked_at`, `last_error`. Leads read and change the three switches; the rest is written by the service role.
- `email_intake_settings.trust_unverified_senders` (default off), changed by leads like the other switches.
- `email_messages`: one row per processed message with verdict, confidence, reason, status (`needs_review`, `created`, `ignored`, `commented`), ticket link, who decided, the source server, the sender verdict (`auth`) and the Message-ID. Leads read; nobody writes directly. Requesters and agents see nothing.
- `email_outbox`: queued, sent, failed and skipped replies. Leads read their org's rows; only the service role writes (`email_outbox_claim` is service-role only).
- `email_intake_decide(id, create)` and `email_outbox_retry(id)` (failed rows only) are the functions signed-in users can call (leads, their own org). Decisions and settings changes are in the audit log.

## Known limits

- One MCP server per API instance; organisations are separated by mailbox label.
- With many workspaces a pass stops when its time is up; the next one starts with those checked longest ago.
- A message that fails is retried only while the server still lists it after the cursor.
- Plain-text listings are split on `ID:` lines; servers returning JSON are parsed exactly.
- Replies are plain text (the comment as written); no HTML templates, notifications or bulk mail by email.
- Outlook replies need a server started with a send tool and `EMAIL_MCP_OUTLOOK_SEND_TOOL`/`_SEND_ARGS`; as shipped, Outlook rows are `skipped`.
- A reply is sent to the original sender only, not to others copied on the email.
