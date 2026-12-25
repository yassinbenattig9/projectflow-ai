# Email and background jobs

ProjectFlow sends invitations, answers to customers and notifications, and turns mail into tickets, through one provider: [Resend](https://resend.com/docs). Without a key nothing is sent: messages are kept as "not sent", Settings > Email says so, and a lead can send them again later.

The older MCP mailbox (docs/EMAIL_INTAKE.md) still works for self-hosting. A ticket that came through it is answered through it.

## Set up sending

1. Create a Resend account and an API key with full access (a "sending only" key cannot read received mail).
2. Add a sending domain (for example `mail.example.com`) and create the SPF, DKIM and DMARC records Resend shows. Wait until it says "verified".
3. Set these variables on the API, then redeploy:

| Variable | Example | Needed for |
|---|---|---|
| `MAIL_API_KEY` | `re_...` | everything |
| `MAIL_FROM` | `ProjectFlow <notifications@mail.example.com>` | sending |
| `WEB_ORIGIN` | `https://app.example.com` | links (the first one is used) |
| `API_ORIGIN` | `https://api.example.com` | one-click unsubscribe. On Vercel the production URL is used when it is missing |
| `MAIL_WEBHOOK_SECRET` | `whsec_...` | delivery reports, receiving |
| `MAIL_INBOUND_DOMAIN` | `in.example.com` | receiving |
| `MAIL_SIGNING_SECRET` | 32+ random characters | optional: signs reply addresses and links. Without it, a key derived from the service role key is used, and rotating that key breaks links already sent |
| `CRON_SECRET` | 32+ random characters | background jobs on a serverless host |

4. In Resend, add a webhook to `https://<API>/mail/webhook` with the events `email.sent`, `email.delivered`, `email.bounced`, `email.complained`, `email.failed`, `email.suppressed` and `email.received`. Put its signing secret in `MAIL_WEBHOOK_SECRET`.

## Set up receiving

1. In Resend, enable receiving on a subdomain used for nothing else (`in.example.com`) and create the MX record it shows. Never put that record on a domain that already receives mail.
2. Set `MAIL_INBOUND_DOMAIN` to it. Each workspace then sees its own address in Settings > Email, and can forward its support address there.

What happens to a message:

- An answer to one of our emails goes to its ticket: by the signed reply address, else by the `In-Reply-To` and `References` headers. Never by the subject alone.
- New mail from a stranger creates a contact and a ticket. New mail claiming to come from a member needs a DMARC pass, otherwise it waits under Email intake > To review. Members whose company has no DMARC record always wait there.
- Out-of-office replies, bounces, mailing lists and our own mail are ignored. Newsletters wait for review.
- Limits: past 20 messages an hour from one sender, the rest is held for 30 days in Settings > Email until a manager lets it in. Past 500 an hour in one workspace, mail from strangers is read later; members, known contacts and signed replies are not counted. Managers are told once a day. 4 MB of text. Attachments are not imported; the ticket names them.

## Run the jobs every minute

Our own Node server (`pnpm start`) needs nothing: it runs them on a timer. Vercel's free plan calls `/cron/jobs` once a day only, which is too slow for email. Let Supabase call it. Run this once in the SQL editor of the project; it is not in a migration because it holds a secret and an address.

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;
select vault.create_secret('<the value of CRON_SECRET>', 'projectflow_cron_secret');

select cron.schedule('projectflow-jobs', '* * * * *', $$
  select net.http_get(
    url := 'https://<API>/cron/jobs',
    headers := jsonb_build_object('Authorization', 'Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'projectflow_cron_secret')),
    timeout_milliseconds := 55000);
$$);
```

Check it: `select * from cron.job_run_details order by start_time desc limit 5;`, `select status_code, error_msg from net._http_response order by created desc limit 5;`, then Settings > Email > Background work. Stop it with `select cron.unschedule('projectflow-jobs');`.

Calls may overlap: each job holds a lease in `job_runs`, and queues are read with `for update skip locked`.

## When something fails

- Failed emails are retried after 2, 4, 8 and 16 minutes, then marked "could not be sent". Leads can send them again.
- A wrong key, an unverified domain or a used-up quota pauses the queue without using up attempts. The message is in `select job, last_error from job_runs;` (service role: it is shared by all workspaces, so the app shows only that the job fails).
- An address that bounced for good gets nothing from any workspace for 30 days. One that reported spam gets nothing more from that workspace. An admin can lift both in Settings > Email (20 a day); remove it from Resend's own suppression list too.
