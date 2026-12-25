import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ErrorNote, QueryError, Spinner, useToast } from "../../components/ui";
import { ago } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api, supabase } from "../../lib/supabase";
import { Modal, SaveButton, Section, Toggle, asError, must, plural, useConfirm } from "../admin/kit";
import { usePlanHas } from "./ApiKeys";
import { SecretModal } from "./Copy";
import { EVENTS, deliveryError } from "./text";

type Kind = "webhook" | "slack" | "teams";
interface Endpoint { id: string; kind: Kind; name: string; url_hint: string; events: string[]; include_internal: boolean; is_active: boolean; disabled_reason: "paused" | "failing" | null; last_success_at: string | null }
interface Delivery { id: string; event_type: string; status: "pending" | "delivered" | "failed"; attempts: number; next_attempt_at: string; response_status: number | null; response_body: string | null; error: string | null; created_at: string }
interface Outcome { state: Delivery["status"]; error: string | null }

const KIND: Record<Kind, () => string> = { webhook: () => t("Webhook"), slack: () => "Slack", teams: () => "Microsoft Teams" };
const HOW: Record<Kind, () => string> = {
  webhook: () => t("We send signed JSON to your HTTPS address."),
  slack: () => t("In Slack, create an app with an incoming webhook, choose the channel, and paste its address here."),
  teams: () => t("In Teams, open the channel's workflows, choose the one that posts when a webhook request is received, and paste its address here."),
};

export default function Webhooks() {
  const me = useMe(), qc = useQueryClient(), toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [form, setForm] = useState<Endpoint | "new" | null>(null);
  const [log, setLog] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const allowed = usePlanHas(me.orgId, "webhooks");
  const queryKey = ["developers", "webhooks", me.orgId];
  const list = useQuery({
    queryKey,
    queryFn: async () => (await must(supabase.from("webhook_endpoints").select("id, kind, name, url_hint, events, include_internal, is_active, disabled_reason, last_success_at")
      .eq("org_id", me.orgId).order("created_at"))) as Endpoint[],
  });
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey }), qc.invalidateQueries({ queryKey: ["developers", "deliveries"] })]);
  const act = useMutation({ mutationFn: (run: () => Promise<unknown>) => run(), onError: (e) => toast(e.message, "bad"), onSettled: refresh });

  const test = (e: Endpoint) => act.mutate(async () => {
    const r = await api<Outcome>(`/v1/webhooks/${e.id}/send`);
    if (r.state === "delivered") toast(t("The test got through"));
    else toast(t("The test failed: {why}", { why: r.error ? deliveryError(r.error) : t("no answer yet") }), "bad");
  });
  const rotate = async (e: Endpoint) => {
    if (await confirm({ title: t("Replace the signing secret of “{name}”?", { name: e.name }), danger: true, action: t("Replace secret"),
      body: t("The old secret stops at once: your receiver refuses our messages until it has the new one.") }))
      act.mutate(async () => setSecret((await api<{ secret: string }>(`/v1/webhooks/${e.id}/rotate`)).secret));
  };
  const remove = async (e: Endpoint) => {
    if (await confirm({ title: t("Delete “{name}”?", { name: e.name }), danger: true, action: t("Delete webhook"),
      body: t("Its delivery log and the messages still waiting are deleted too. This cannot be undone.") }))
      act.mutate(async () => { const { error } = await supabase.from("webhook_endpoints").delete().eq("id", e.id); if (error) throw asError(error); toast(t("Webhook deleted")); });
  };

  return (
    <div className="space-y-5">
      <Section title={t("Webhooks, Slack and Teams")} actions={<button type="button" className="btn btn-solid" disabled={!allowed} onClick={() => setForm("new")}>{t("Add a webhook")}</button>}
        hint={<>{t("Tell a channel or another tool when something happens here.")}{" "}<Link className="underline underline-offset-2 hover:text-fg" to="/developers#webhooks" target="_blank">{t("How to receive webhooks")}</Link></>}>
        {allowed === false && <p className="mb-4 rounded-xl border border-line px-4 py-3 text-[14.5px]">{t("Your plan does not include webhooks. Upgrade to add one.")}</p>}
        {list.error ? <QueryError error={list.error} onRetry={() => void list.refetch()} compact /> : !list.data ? <div className="skeleton h-24" /> : !list.data.length ? <p className="text-[14px] text-mute">{t("No webhook yet.")}</p> : (
          <ul className="divide-y divide-line">
            {list.data.map((e) => (
              <li key={e.id} className="py-4">
                <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="text-[14.5px]">{e.name} <span className="text-mute">· {KIND[e.kind]()}</span></p>
                    <p className="break-all font-mono text-[12.5px] text-mute">{e.url_hint}</p>
                    <p className="text-[13px] text-mute">
                      {e.is_active ? t("On") : <span className="text-bad">{e.disabled_reason === "failing" ? t("Switched off: nothing got through for a day") : t("Paused")}</span>}
                      {" · "}{plural(e.events.length, t("{n} event", { n: e.events.length }), t("{n} events", { n: e.events.length }))}
                      {e.last_success_at && <> · {t("last delivery {when}", { when: ago(e.last_success_at) })}</>}
                    </p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={e.name}>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm(e)}>{t("Edit")}</button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={act.isPending} onClick={() => act.mutate(() => api(`/v1/webhooks/${e.id}`, { is_active: !e.is_active }, "PATCH"))}>{e.is_active ? t("Pause") : t("Switch on")}</button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={act.isPending} onClick={() => test(e)}>{t("Send a test")}</button>
                  <button type="button" className="btn btn-ghost btn-sm" aria-expanded={log === e.id} onClick={() => setLog(log === e.id ? null : e.id)}>{t("Deliveries")}</button>
                  {e.kind === "webhook" && <button type="button" className="btn btn-ghost btn-sm" disabled={act.isPending} onClick={() => void rotate(e)}>{t("Replace secret")}</button>}
                  <button type="button" className="btn btn-ghost btn-sm" disabled={act.isPending} onClick={() => void remove(e)}>{t("Delete")}</button>
                </div>
                {log === e.id && <Deliveries endpoint={e.id} />}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Modal wide open={!!form} onClose={() => setForm(null)} title={form === "new" ? t("Add a webhook") : t("Edit the webhook")}>
        {form && <EndpointForm orgId={me.orgId} old={form === "new" ? null : form} onDone={(s) => { setForm(null); setSecret(s); void refresh(); }} />}
      </Modal>
      <SecretModal secret={secret} title={t("Signing secret")} onClose={() => setSecret(null)}>{t("Your receiver uses it to check that a message comes from us. Copy it now: it is not shown again.")}</SecretModal>
      {dialog}
    </div>
  );
}

function EndpointForm({ orgId, old, onDone }: { orgId: string; old: Endpoint | null; onDone: (secret: string | null) => void }) {
  const [kind, setKind] = useState<Kind>(old?.kind ?? "webhook"), [name, setName] = useState(old?.name ?? ""), [url, setUrl] = useState("");
  const [events, setEvents] = useState<string[]>(old?.events ?? ["ticket.created", "ticket.resolved"]), [internal, setInternal] = useState(old?.include_internal ?? false);
  const save = useMutation({
    mutationFn: async () => {
      const p = { name: name.trim(), events, include_internal: internal && events.includes("ticket.commented") };
      if (old) { await api(`/v1/webhooks/${old.id}`, { ...p, ...(url.trim() && { url: url.trim() }) }, "PATCH"); return null; }
      return (await api<{ secret: string | null }>("/v1/webhooks", { ...p, orgId, kind, url: url.trim() })).secret;
    },
    onSuccess: onDone,
  });
  return (
    <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      {!old && (
        <div>
          <label className="label" htmlFor="wh-kind">{t("Send to")}</label>
          <select id="wh-kind" className="field" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
            {(Object.keys(KIND) as Kind[]).map((k) => <option key={k} value={k}>{KIND[k]()}</option>)}
          </select>
        </div>
      )}
      <div>
        <label className="label" htmlFor="wh-name">{t("Name")}</label>
        <input id="wh-name" className="field" required minLength={2} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
      </div>
      <div>
        <label className="label" htmlFor="wh-url">{old ? t("New address (leave empty to keep the current one)") : t("Address")}</label>
        <input id="wh-url" type="url" className="field" required={!old} maxLength={2000} autoComplete="off" value={url} placeholder={old?.url_hint ?? "https://"} aria-describedby="wh-how" onChange={(e) => setUrl(e.target.value)} />
        <p id="wh-how" className="mt-1 text-[13px] text-mute">{HOW[kind]()}</p>
      </div>
      <fieldset>
        <legend className="label">{t("When")}</legend>
        <div className="grid gap-1">
          {Object.entries(EVENTS).map(([id, label]) => (
            <label key={id} className="flex cursor-pointer items-start gap-2.5 py-1 text-[14px]">
              <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-[var(--color-ink)]" checked={events.includes(id)} onChange={() => setEvents((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]))} />
              <span className="min-w-0"><code className="text-[12.5px]">{id}</code> <span className="block text-[13px] text-mute">{label()}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      {events.includes("ticket.commented") && (
        <Toggle checked={internal} onChange={setInternal} label={t("Send internal notes too")} hint={t("Notes meant for your staff will leave ProjectFlow and be readable by anyone who receives this webhook.")} />
      )}
      <ErrorNote error={save.error} />
      <div className="flex justify-end"><SaveButton busy={save.isPending} disabled={!events.length}>{old ? t("Save") : t("Add webhook")}</SaveButton></div>
    </form>
  );
}

const STATE: Record<Delivery["status"], () => string> = { pending: () => t("Waiting"), delivered: () => t("Delivered"), failed: () => t("Failed") };

function Deliveries({ endpoint }: { endpoint: string }) {
  const qc = useQueryClient(), toast = useToast(), queryKey = ["developers", "deliveries", endpoint];
  const rows = useQuery({
    queryKey, refetchInterval: 15_000,
    queryFn: async () => (await must(supabase.from("webhook_deliveries").select("id, event_type, status, attempts, next_attempt_at, response_status, response_body, error, created_at")
      .eq("endpoint_id", endpoint).order("created_at", { ascending: false }).limit(30))) as Delivery[],
  });
  const again = useMutation({
    mutationFn: (delivery: string) => api<Outcome>(`/v1/webhooks/${endpoint}/send`, { delivery }),
    onSuccess: (r) => toast(r.state === "delivered" ? t("Delivered") : t("Still failing: {why}", { why: r.error ? deliveryError(r.error) : t("no answer yet") }), r.state === "delivered" ? "ok" : "bad"),
    onError: (e) => toast(e.message, "bad"), onSettled: () => qc.invalidateQueries({ queryKey: ["developers"] }),
  });
  if (rows.error) return <QueryError error={rows.error} onRetry={() => void rows.refetch()} compact />;
  if (!rows.data) return <div className="skeleton mt-3 h-20" />;
  if (!rows.data.length) return <p className="mt-3 text-[14px] text-mute">{t("Nothing sent yet. Deliveries are kept for 30 days.")}</p>;
  return (
    <ul className="mt-3 divide-y divide-line rounded-xl border border-line px-4" aria-label={t("Deliveries")}>
      {rows.data.map((d) => (
        <li key={d.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
          <div className="min-w-0 flex-1 basis-56 text-[13px]">
            <p><code className="text-[12.5px]">{d.event_type}</code> <span className="text-mute">· {ago(d.created_at)}</span></p>
            <p className="text-mute">
              <span className={d.status === "failed" ? "text-bad" : undefined}>{STATE[d.status]()}</span>
              {d.response_status && ` · HTTP ${d.response_status}`}
              {d.attempts > 1 && <> · {t("{n} attempts", { n: d.attempts })}</>}
              {d.status === "pending" && d.attempts > 0 && <> · {t("next try {when}", { when: ago(d.next_attempt_at) })}</>}
            </p>
            {d.error && <p className="break-words text-mute">{deliveryError(d.error)}</p>}
            {d.status !== "delivered" && d.response_body && <details className="text-mute"><summary className="cursor-pointer">{t("What the receiver said")}</summary><pre className="overflow-x-auto whitespace-pre-wrap break-words text-[12px]">{d.response_body}</pre></details>}
          </div>
          {d.status !== "pending" && <button type="button" className="btn btn-ghost btn-sm" disabled={again.isPending} aria-label={t("Send {event} again", { event: d.event_type })} onClick={() => again.mutate(d.id)}>{again.isPending && again.variables === d.id ? <Spinner /> : t("Send again")}</button>}
        </li>
      ))}
    </ul>
  );
}
