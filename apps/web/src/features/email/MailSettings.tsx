import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QueryError, Spinner, useToast } from "../../components/ui";
import { ago } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Section, Toggle, asError, must } from "../admin/kit";
import { useMailStatus, type JobRun } from "./status";
import { TEMPLATE_LABEL, jobLabel, jobProblem, mailState, waitingBySender } from "./text";

interface Sent { id: string; to_email: string; template: string; status: string; last_error: string | null; created_at: string; sent_at: string | null }
interface Failed { id: string; from_email: string; last_error: string | null; created_at: string }

interface Waiting { id: string; from_email: string; status: string; last_error: string | null }
interface Blocked { email: string; reason: string; created_at: string }

export default function MailSettings() {
  const me = useMe(), qc = useQueryClient(), toast = useToast();
  const status = useMailStatus(me.orgId);
  const listKey = ["email", "sent", me.orgId];
  const lists = useQuery({
    queryKey: listKey,
    queryFn: async () => {
      const [sent, failed, waiting, blocked] = await Promise.all([
        must(supabase.from("mail_outbox").select("id, to_email, template, status, last_error, created_at, sent_at").eq("org_id", me.orgId).order("created_at", { ascending: false }).limit(30)),
        must(supabase.from("mail_inbound").select("id, from_email, last_error, created_at").eq("org_id", me.orgId).eq("status", "failed").order("created_at", { ascending: false }).limit(10)),
        // the two caps of mail_inbound_accept; other queued mail is just about to be read
        must(supabase.from("mail_inbound").select("id, from_email, status, last_error").eq("org_id", me.orgId).in("status", ["held", "queued"]).like("last_error", "More than %").order("created_at", { ascending: false }).limit(500)),
        must(supabase.rpc("mail_blocked", { p_org: me.orgId })),
      ]);
      return { sent: sent as Sent[], failed: failed as Failed[], waiting: waitingBySender(waiting as Waiting[]), blocked: blocked as Blocked[] };
    },
  });
  const bad = (e: unknown) => toast(asError(e).message, "bad");
  const inbox = useMutation({
    mutationFn: (enabled: boolean) => must(supabase.from("mail_inboxes").update({ enabled }).eq("org_id", me.orgId)),
    onSettled: () => qc.invalidateQueries({ queryKey: ["email", "status", me.orgId] }), onError: bad,
  });
  const retry = useMutation({
    mutationFn: (id: string) => must(supabase.rpc("mail_retry", { p_id: id })),
    onSuccess: () => toast(t("Queued: it leaves within a minute or so")), onSettled: () => qc.invalidateQueries({ queryKey: listKey }), onError: bad,
  });
  const letIn = useMutation({
    mutationFn: (id: string) => must(supabase.rpc("mail_inbound_release", { p_id: id })),
    onSuccess: () => toast(t("It will be read within a minute or so")), onSettled: () => qc.invalidateQueries({ queryKey: listKey }), onError: bad,
  });
  const allow = useMutation({
    mutationFn: (email: string) => must(supabase.rpc("mail_release", { p_org: me.orgId, p_email: email })),
    onSuccess: () => toast(t("This address can get email again")), onSettled: () => qc.invalidateQueries({ queryKey: listKey }), onError: bad,
  });
  async function copy(address: string) {
    try { await navigator.clipboard.writeText(address); toast(t("Address copied")); } catch { toast(t("Select the address and copy it by hand"), "bad"); }
  }
  const s = status.data;

  return (
    <div className="space-y-5">
      <Section title={t("Sending")} hint={t("Invitations, replies to customers and notifications leave from here.")}>
        {status.error ? <QueryError error={status.error} onRetry={() => void status.refetch()} compact /> : !s ? <div className="skeleton h-10" /> : (
          <p className="text-[14.5px]">{s.sending ? t("Email is on.") : t("Email is not set up on this server, so nothing is sent. Messages are listed below as not sent. The server's owner has to add a mail provider (docs/EMAIL.md).")}</p>
        )}
      </Section>

      <Section title={t("Your support address")} hint={t("Mail sent to this address becomes a ticket, and an answer goes to its ticket. Forward your own support address to it.")}>
        {!s ? <div className="skeleton h-10" /> : !s.receiving || !s.address ? <p className="text-[14.5px] text-mute">{t("Receiving email is not set up on this server.")}</p> : <>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input readOnly className="field min-w-0 flex-1 text-[13.5px]" value={s.address} aria-label={t("Your support address")} onFocus={(e) => e.target.select()} />
            <button type="button" className="btn btn-ghost" onClick={() => void copy(s.address!)}>{t("Copy address")}</button>
          </div>
          <Toggle label={t("Turn mail to this address into tickets")} hint={t("Off: new mail to it is dropped. Answers to existing tickets still arrive.")} checked={!!s.enabled} disabled={inbox.isPending} onChange={(on) => inbox.mutate(on)} />
        </>}
        {!!lists.data?.waiting.length && <>
          <h3 className="eyebrow mb-1 mt-4">{t("Waiting: too many at once")}</h3>
          <p className="text-[13px] text-mute">{t("Nothing is lost. Mail held for a sender is kept 30 days. Let it in if you know them.")}</p>
          <ul className="divide-y divide-line">
            {lists.data.waiting.map((w) => (
              <li key={w.email} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5 text-[14px]">
                <span className="min-w-0 flex-1"><span className="break-all">{w.email}</span> <span className="text-mute">· {w.n === 1 ? t("1 email") : t("{n} emails", { n: w.n })}</span>
                  <span className="block text-[13px] text-mute">{w.reason && t(w.reason)}{!w.held && ` · ${t("goes in by itself, a little later")}`}</span></span>
                <button type="button" className="btn btn-ghost btn-sm" disabled={letIn.isPending} onClick={() => letIn.mutate(w.id)} aria-label={t("Let in the mail from {email}", { email: w.email })}>{letIn.isPending && letIn.variables === w.id ? <Spinner /> : t("Let in")}</button>
              </li>
            ))}
          </ul>
        </>}
        {!!lists.data?.failed.length && <>
          <h3 className="eyebrow mb-1 mt-4">{t("Could not be read")}</h3>
          <ul className="divide-y divide-line">
            {lists.data.failed.map((f) => <li key={f.id} className="py-2.5 text-[14px]"><span className="break-all">{f.from_email}</span> <span className="text-mute">· {ago(f.created_at)}</span>{f.last_error && <span className="block break-words text-[13px] text-mute">{t(f.last_error)}</span>}</li>)}
          </ul>
        </>}
      </Section>

      <Section title={t("Latest emails")} hint={t("The last 30 emails of this workspace.")}>
        {lists.error ? <QueryError error={lists.error} onRetry={() => void lists.refetch()} compact /> : !lists.data ? <div className="skeleton h-24" /> : !lists.data.sent.length ? <p className="text-[14px] text-mute">{t("No email yet.")}</p> : (
          <ul className="divide-y divide-line">
            {lists.data.sent.map((m) => {
              const st = mailState(m.status);
              return (
                <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block break-all text-[14.5px]">{m.to_email}</span>
                    <span className="block text-[13px] text-mute">{t(TEMPLATE_LABEL[m.template] ?? "Notification")} · {ago(m.created_at)} · <span className={st.bad ? "text-bad" : undefined}>{st.label}</span></span>
                    {st.bad && m.last_error && <span className="block break-words text-[13px] text-mute">{t(m.last_error)}</span>}
                  </span>
                  {["failed", "disabled", "suppressed"].includes(m.status) && !m.sent_at && s?.sending && (
                    <button type="button" className="btn btn-ghost btn-sm" disabled={retry.isPending} onClick={() => retry.mutate(m.id)} aria-label={t("Send the email to {email} again", { email: m.to_email })}>{retry.isPending && retry.variables === m.id ? <Spinner /> : t("Send again")}</button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title={t("Blocked addresses")} hint={t("We stop writing to an address that refuses mail (for 30 days) or reports it as spam.")}>
        {lists.error ? <QueryError error={lists.error} onRetry={() => void lists.refetch()} compact /> : !lists.data ? <div className="skeleton h-10" /> : !lists.data.blocked.length ? <p className="text-[14px] text-mute">{t("No blocked address.")}</p> : <>
          <ul className="divide-y divide-line">
            {lists.data.blocked.map((b) => (
              <li key={b.email} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5 text-[14px]">
                <span className="min-w-0 flex-1"><span className="break-all">{b.email}</span> <span className="text-mute">· {b.reason === "complaint" ? t("reported as spam") : t("refused by its server")} · {ago(b.created_at)}</span></span>
                {me.role === "admin" && <button type="button" className="btn btn-ghost btn-sm" disabled={allow.isPending} onClick={() => allow.mutate(b.email)} aria-label={t("Allow {email} again", { email: b.email })}>{allow.isPending && allow.variables === b.email ? <Spinner /> : t("Allow again")}</button>}
              </li>
            ))}
          </ul>
          {me.role !== "admin" && <p className="mt-2 text-[13px] text-mute">{t("Only an admin can allow an address again.")}</p>}
        </>}
      </Section>

      <Section title={t("Background work")} hint={t("Shared by the whole server. If nothing has run for a while, the server's owner has to check its scheduler (docs/EMAIL.md).")}>
        {!s ? <div className="skeleton h-24" /> : !s.jobs?.length ? <p className="text-[14px] text-mute">{t("Nothing has run yet.")}</p> : (
          <ul className="divide-y divide-line">{s.jobs.map((j) => <Job key={j.job} j={j} />)}</ul>
        )}
      </Section>
    </div>
  );
}

function Job({ j }: { j: JobRun }) {
  const problem = jobProblem(j);
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5">
      <span className="text-[14.5px]">{jobLabel(j.job)}</span>
      <span className="text-[13px] text-mute">
        {problem && <span className="text-bad">{problem} · </span>}
        {j.last_success_at ? t("last success {when}", { when: ago(j.last_success_at) }) : t("never succeeded yet")}
        {j.duration_ms != null && ` · ${(j.duration_ms / 1000).toFixed(1)} s`}
      </span>
    </li>
  );
}
