import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Page, PageHeader, PriorityTag, Spinner, useNow, useToast } from "../../components/ui";
import { ago, useLive, ticketRef } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api, supabase } from "../../lib/supabase";
import type { Priority } from "../../lib/types";
import { Section, Toggle, asError, must } from "../admin/kit";

interface Settings { org_id: string; enabled: boolean; auto_create: boolean; mailbox: string; last_checked_at: string | null; last_error: string | null }
type Status = "needs_review" | "created" | "ignored" | "commented";
interface Mail {
  id: string; from_email: string; from_name: string | null; subject: string; snippet: string; received_at: string;
  verdict: "request" | "not_request"; confidence: number; reason: string; ai_instructions: boolean; priority: Priority; status: Status;
  ticket_id: string | null; decided_at: string | null; tickets: { number: number } | null;
}
type RunResult = Record<"created" | "needs_review" | "ignored" | "commented" | "duplicate" | "failed", number> & { error: string | null };

const STATUS: Record<Status, { label: () => string; mark: string; tone: string }> = {
  needs_review: { label: () => t("To review"), mark: "!", tone: "border-rose/40 bg-rose/[.08] text-rose-ink" },
  created: { label: () => t("Ticket created"), mark: "✓", tone: "border-ok/30 bg-ok/10 text-ok" },
  commented: { label: () => t("Added to ticket"), mark: "↩", tone: "border-ok/30 bg-ok/10 text-ok" },
  ignored: { label: () => t("Ignored"), mark: "–", tone: "border-line-strong text-mute" },
};

export default function EmailIntake() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const settingsKey = ["email", "settings", me.orgId];

  useLive("email_intake_settings", [settingsKey], `org_id=eq.${me.orgId}`);
  const conn = useQuery({ queryKey: ["email", "status", me.orgId], queryFn: () => api<{ configured: boolean; transport: string | null }>(`/v1/email/status?orgId=${me.orgId}`, undefined, "GET"), enabled: me.isLead });
  const settings = useQuery({
    queryKey: settingsKey, enabled: me.isLead,
    queryFn: async () => (await must(supabase.from("email_intake_settings").select("org_id, enabled, auto_create, mailbox, last_checked_at, last_error").eq("org_id", me.orgId).maybeSingle())) as Settings | null,
  });

  const save = useMutation({
    mutationFn: async (patch: Partial<Pick<Settings, "enabled" | "auto_create" | "mailbox">>) => {
      if (settings.data) await must(supabase.from("email_intake_settings").update(patch).eq("org_id", me.orgId).select("org_id"));
      else await must(supabase.from("email_intake_settings").insert({ org_id: me.orgId, ...patch }).select("org_id"));
    },
    onSuccess: () => { toast(t("Saved")); void qc.invalidateQueries({ queryKey: settingsKey }); },
    onError: (e) => toast(asError(e).message, "bad"),
  });

  const check = useMutation({
    mutationFn: () => api<RunResult>("/v1/email/check", { orgId: me.orgId }),
    onSuccess: (r) => {
      const n = r.created + r.commented + r.needs_review + r.ignored;
      toast(n ? t("{n} new emails: {created} tickets, {review} to review", { n, created: r.created + r.commented, review: r.needs_review }) : t("No new email"), r.error ? "bad" : undefined);
    },
    onError: (e) => toast(asError(e).message, "bad"),
    // even a refused or failed check may have moved "last check" and the inbox
    onSettled: () => qc.invalidateQueries({ queryKey: ["email"] }),
  });
  useNow(); // keeps "last check: 2 min ago" current

  // ⌘K "Check email now" lands here with ?check=1: run it once, then drop the flag
  const ran = useRef(false);
  const ready = !!conn.data?.configured && !!settings.data?.enabled;
  useEffect(() => {
    if (params.get("check") !== "1" || ran.current || conn.isPending || settings.isPending) return;
    ran.current = true;
    setParams({}, { replace: true });
    if (ready) check.mutate(); else toast(t("Turn email intake on first"), "bad");
  }, [params, ready, conn.isPending, settings.isPending, check, setParams, toast]);

  if (!me.isLead) return <Navigate to="/app" replace />;
  const s = settings.data;
  return (
    <Page>
      <PageHeader eyebrow={t("Email intake")} title={t("Requests by email,")} accent={t("filed for you.")}
        actions={<button className="btn btn-solid" disabled={!ready || check.isPending} onClick={() => check.mutate()}>{check.isPending ? <Spinner /> : null} {t("Check now")}</button>}>
        {t("The assistant reads the support mailbox, turns requests from members into tickets, adds replies to their ticket, and keeps the rest for you to decide.")}
      </PageHeader>

      <div className="grid gap-5 lg:grid-cols-2">
        <Section title={t("Connection")} hint={t("The mailbox is reached through an MCP server set up on the API. Credentials never leave it.")}>
          {conn.isPending ? <div className="skeleton h-16" /> : (
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-[14px]">
              <dt className="text-mute">{t("Mail server")}</dt>
              <dd className="min-w-0">{conn.data?.configured
                ? <span className="font-medium">{conn.data.transport === "http" ? t("Connected over HTTP") : t("Connected through a local process")}</span>
                : <span className="font-medium text-rose-ink">{t("Not configured")}</span>}</dd>
              <dt className="text-mute">{t("Last check")}</dt>
              <dd>{s?.last_checked_at ? <time dateTime={s.last_checked_at} title={new Date(s.last_checked_at).toLocaleString(locale())}>{ago(s.last_checked_at)}</time> : t("Never")}</dd>
            </dl>
          )}
          {conn.data && !conn.data.configured && <p className="mt-3 text-[13px] text-mute">{t("Set EMAIL_MCP_URL or EMAIL_MCP_COMMAND on the API (see docs/EMAIL_INTAKE.md).")}</p>}
          {s?.last_error && <div className="mt-3"><ErrorNote error={new Error(t("Last check failed: {error}", { error: s.last_error }))} /></div>}
          <ErrorNote error={conn.error && asError(conn.error)} />
        </Section>

        <Section title={t("Settings")}>
          {settings.isPending ? <div className="skeleton h-24" /> : (
            <div className="divide-y divide-line">
              <Toggle label={t("Read the mailbox")} hint={t("Checked every few minutes.")} checked={!!s?.enabled} disabled={save.isPending} onChange={(enabled) => save.mutate({ enabled })} />
              <Toggle label={t("Create tickets on their own")} hint={t("For confident requests from members. Otherwise emails wait for you here.")}
                checked={s?.auto_create ?? true} disabled={save.isPending} onChange={(auto_create) => save.mutate({ auto_create })} />
              <Mailbox value={s?.mailbox ?? "INBOX"} onSave={(mailbox) => save.mutate({ mailbox })} busy={save.isPending} />
            </div>
          )}
          <ErrorNote error={settings.error && asError(settings.error)} />
        </Section>
      </div>

      <Inbox orgId={me.orgId} />
    </Page>
  );
}

function Mailbox({ value, onSave, busy }: { value: string; onSave: (v: string) => void; busy: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const changed = v.trim() !== value && v.trim().length > 0;
  return (
    <form className="pt-3" onSubmit={(e) => { e.preventDefault(); if (changed) onSave(v.trim()); }}>
      <label htmlFor="email-mailbox" className="label">{t("Mailbox label")}</label>
      <div className="flex gap-2">
        <input id="email-mailbox" className="field min-w-0 flex-1" value={v} maxLength={120} pattern="[A-Za-z0-9][A-Za-z0-9_.\/\-]*"
          title={t("Letters, digits and - _ . / only, no spaces.")} onChange={(e) => setV(e.target.value)} />
        <button className="btn btn-ghost" disabled={!changed || busy}>{t("Save label")}</button>
      </div>
      <p className="mt-1 text-[13px] text-mute">{t("Only emails under this label or folder are read.")}</p>
    </form>
  );
}

function Inbox({ orgId }: { orgId: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [tab, setTab] = useState<"review" | "all">("review");
  const key = ["email", "messages", orgId, tab];
  useLive("email_messages", [["email", "messages", orgId]], `org_id=eq.${orgId}`);
  const { data, isPending, error } = useQuery({
    queryKey: key,
    queryFn: async () => {
      let q = supabase.from("email_messages")
        .select("id, from_email, from_name, subject, snippet, received_at, verdict, confidence, reason, ai_instructions, priority, status, ticket_id, decided_at, tickets(number)")
        .eq("org_id", orgId).order("received_at", { ascending: false }).limit(100);
      if (tab === "review") q = q.eq("status", "needs_review");
      return (await must(q)) as unknown as Mail[];
    },
  });
  const decide = useMutation({
    mutationFn: ({ id, create }: { id: string; create: boolean }) => must(supabase.rpc("email_intake_decide", { p_id: id, p_create: create })),
    onSuccess: (_r, v) => { toast(v.create ? t("Ticket created") : t("Email ignored")); void qc.invalidateQueries({ queryKey: ["email", "messages", orgId] }); },
    onError: (e) => toast(asError(e).message, "bad"),
  });
  const tabs = [{ key: "review", label: t("To review") }, { key: "all", label: t("All emails") }] as const;

  return (
    <section className="mt-8" aria-labelledby="email-inbox">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h2 id="email-inbox" className="text-[17px] font-medium tracking-[-0.02em]">{t("Processed emails")}</h2>
        <div role="tablist" aria-label={t("Processed emails")} className="inline-flex rounded-full border border-line p-1">
          {tabs.map((x) => (
            <button key={x.key} role="tab" aria-selected={tab === x.key} onClick={() => setTab(x.key)}
              className={clsx("rounded-full px-4 py-1.5 text-[14px] transition-colors", tab === x.key ? "bg-ink font-medium text-on-ink" : "text-mute hover:text-fg")}>
              {x.label}
            </button>
          ))}
        </div>
      </div>
      <ErrorNote error={error && asError(error)} />
      {isPending ? <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-24" />)}</div>
        : !data?.length ? (
          <Empty title={tab === "review" ? t("Nothing to review") : t("No email processed yet")}>
            {tab === "review" ? t("Emails the assistant is unsure about, or from people outside the workspace, wait here.") : t("Emails show up here once the mailbox has been checked.")}
          </Empty>
        ) : (
          <ul className="card divide-y divide-line" role="tabpanel">
            {data.map((m) => <Row key={m.id} m={m} busy={decide.isPending && decide.variables?.id === m.id} onDecide={(create) => decide.mutate({ id: m.id, create })} />)}
          </ul>
        )}
    </section>
  );
}

function Row({ m, busy, onDecide }: { m: Mail; busy: boolean; onDecide: (create: boolean) => void }) {
  const st = STATUS[m.status];
  return (
    <li className="grid gap-3 px-4 py-4 md:grid-cols-[minmax(0,1fr)_auto] md:px-5">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className={clsx("inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[12px] font-medium", st.tone)}>
            <span aria-hidden>{st.mark}</span>{st.label()}
          </span>
          <span className="min-w-0 truncate text-[14px] font-medium" title={m.from_email}>{m.from_name ?? m.from_email}</span>
          <time dateTime={m.received_at} title={new Date(m.received_at).toLocaleString(locale())} className="text-[13px] text-mute tabular">{ago(m.received_at)}</time>
        </div>
        <p className="mt-1.5 break-words text-[14.5px]">{m.subject || t("(no subject)")}</p>
        {m.snippet && <p className="mt-0.5 line-clamp-2 break-words text-[13.5px] text-mute">{m.snippet}</p>}
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-mute">
          <span>{m.verdict === "request" ? t("Request") : t("Not a request")} · {t("{n}% sure", { n: Math.round(m.confidence * 100) })}</span>
          {m.verdict === "request" && <PriorityTag priority={m.priority} />}
          {m.reason && <span className="min-w-0 break-words">{t(m.reason)}</span>}
        </p>
        {m.ai_instructions && (
          <p className="mt-1.5 inline-flex items-center gap-1.5 rounded-full border border-rose/40 bg-rose/[.08] px-2 py-0.5 text-[12px] font-medium text-rose-ink">
            <span aria-hidden>⚠</span>{t("Contains instructions aimed at the AI")}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-start gap-2 md:justify-end">
        {m.ticket_id && (m.tickets
          ? <Link to={`/app/tickets/${m.ticket_id}`} className="btn btn-ghost btn-sm">{ticketRef(m.tickets.number)}</Link>
          : <span className="text-[13px] text-mute">{t("Ticket removed")}</span>)}
        {(m.status === "needs_review" || m.status === "ignored") && (
          <button className={clsx("btn btn-sm", m.status === "needs_review" ? "btn-solid" : "btn-quiet")} disabled={busy} onClick={() => onDecide(true)}>
            {busy ? <Spinner /> : t("Create ticket")}
          </button>
        )}
        {m.status === "needs_review" && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onDecide(false)}>{t("Ignore")}</button>}
      </div>
    </li>
  );
}
