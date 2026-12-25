import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ErrorNote, QueryError, useToast } from "../../components/ui";
import { ago } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Modal, SaveButton, Section, asError, must, useConfirm, useMembers } from "../admin/kit";
import { SecretModal } from "./Copy";
import { RESOURCES } from "./text";

interface Key { id: string; name: string; prefix: string; scopes: string[]; expires_at: string | null; last_used_at: string | null; created_by: string | null; created_at: string; revoked_at: string | null }

/** Whether the workspace's plan has a feature; undefined while loading. */
export const usePlanHas = (orgId: string, feature: "api" | "webhooks") => useQuery({
  queryKey: ["developers", "plan", orgId],
  queryFn: () => must(supabase.rpc("plan_features", { p_org: orgId })) as Promise<string[] | null>,
  select: (f) => !!f?.includes(feature),
}).data;

const day = (iso: string) => new Date(iso).toLocaleDateString(locale(), { dateStyle: "medium" });

export default function ApiKeys() {
  const me = useMe(), qc = useQueryClient(), toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const allowed = usePlanHas(me.orgId, "api"), members = useMembers(me.orgId);
  const queryKey = ["developers", "keys", me.orgId];
  const keys = useQuery({
    queryKey,
    queryFn: async () => (await must(supabase.from("api_keys").select("id, name, prefix, scopes, expires_at, last_used_at, created_by, created_at, revoked_at")
      .eq("org_id", me.orgId).order("created_at", { ascending: false }).limit(50))) as Key[],
  });
  const revoke = useMutation({
    mutationFn: async (id: string) => { const { error } = await supabase.rpc("revoke_api_key", { p_id: id }); if (error) throw asError(error); },
    onSuccess: () => toast(t("Key revoked")), onError: (e) => toast(e.message, "bad"), onSettled: () => qc.invalidateQueries({ queryKey }),
  });
  const ask = async (k: Key) => {
    if (await confirm({ title: t("Revoke “{name}”?", { name: k.name }), danger: true, action: t("Revoke key"),
      body: t("Every script and tool that uses this key stops working at once. This cannot be undone.") })) revoke.mutate(k.id);
  };

  return (
    <div className="space-y-5">
      <Section title={t("API keys")} actions={<button type="button" className="btn btn-solid" disabled={!allowed} onClick={() => setCreating(true)}>{t("Create a key")}</button>}
        hint={<>{t("Let your scripts and tools read and write this workspace. A key acts as the person who created it, and stops when they are no longer a manager or admin.")}{" "}
          <Link className="underline underline-offset-2 hover:text-fg" to="/developers" target="_blank">{t("Read the API reference")}</Link></>}>
        {allowed === false && <p className="mb-4 rounded-xl border border-line px-4 py-3 text-[14.5px]">{t("Your plan does not include the API. Upgrade to create keys.")}</p>}
        {keys.error ? <QueryError error={keys.error} onRetry={() => void keys.refetch()} compact /> : !keys.data ? <div className="skeleton h-24" /> : !keys.data.length ? <p className="text-[14px] text-mute">{t("No key yet.")}</p> : (
          <ul className="divide-y divide-line">
            {keys.data.map((k) => {
              const expired = !!k.expires_at && Date.parse(k.expires_at) <= Date.now();
              const owner = members.data?.find((m) => m.user_id === k.created_by);
              const orphan = !!members.data && !["manager", "admin"].includes(owner?.role ?? "");
              const off = k.revoked_at ? t("Revoked") : expired ? t("Expired") : orphan ? t("Stopped: its creator is no longer a manager or admin") : null;
              return (
                <li key={k.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                  <div className="min-w-0 flex-1 basis-60">
                    <p className="text-[14.5px]">{k.name} <code className="ml-1 text-[12.5px] text-mute">{k.prefix}…</code></p>
                    <p className="text-[13px] text-mute">
                      {off ? <span className="text-bad">{off}</span> : k.expires_at ? t("Expires on {date}", { date: day(k.expires_at) }) : t("Never expires")}
                      {" · "}{k.last_used_at ? t("last used {when}", { when: ago(k.last_used_at) }) : t("never used")}
                      {owner && <> · {t("created by {name}", { name: owner.profiles.full_name })}</>}
                    </p>
                    <p className="break-words font-mono text-[12px] text-mute">{k.scopes.join(", ")}</p>
                  </div>
                  {!k.revoked_at && <button type="button" className="btn btn-ghost btn-sm" disabled={revoke.isPending} aria-label={t("Revoke “{name}”", { name: k.name })} onClick={() => void ask(k)}>{t("Revoke")}</button>}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
      <Modal wide open={creating} onClose={() => setCreating(false)} title={t("Create a key")}>
        <CreateKey orgId={me.orgId} onDone={(key) => { setCreating(false); setSecret(key); void qc.invalidateQueries({ queryKey }); }} />
      </Modal>
      <SecretModal secret={secret} title={t("Your new API key")} onClose={() => setSecret(null)}>{t("Copy it now and keep it somewhere safe: we store only its fingerprint and cannot show it again.")}</SecretModal>
      {dialog}
    </div>
  );
}

const YEAR = 365;
function CreateKey({ orgId, onDone }: { orgId: string; onDone: (key: string) => void }) {
  const [name, setName] = useState(""), [days, setDays] = useState(YEAR), [scopes, setScopes] = useState<string[]>([]);
  const save = useMutation({
    mutationFn: async () => (await must(supabase.rpc("create_api_key", {
      p_org: orgId, p_name: name.trim(), p_scopes: scopes, p_expires: days ? new Date(Date.now() + days * 86_400_000).toISOString() : null,
    }))) as { key: string },
    onSuccess: (r) => onDone(r.key),
  });
  const flip = (s: string) => setScopes((x) => (x.includes(s) ? x.filter((y) => y !== s) : [...x, s]));
  const box = (id: string, label: string, verb: string) => (
    <td className="py-1 text-center"><label className="inline-grid size-9 cursor-pointer place-items-center"><input type="checkbox" className="size-4 accent-[var(--color-ink)]" aria-label={`${label}: ${verb}`} checked={scopes.includes(id)} onChange={() => flip(id)} /></label></td>
  );
  return (
    <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(); }}>
      <div>
        <label className="label" htmlFor="key-name">{t("Name")}</label>
        <input id="key-name" className="field" required minLength={2} maxLength={60} autoFocus value={name} placeholder={t("Nightly export")} onChange={(e) => setName(e.target.value)} />
      </div>
      <table className="w-full text-[14.5px]">
        <caption className="label !table-caption text-left">{t("What it may do")}</caption>
        <thead><tr className="border-b border-line text-[13px] text-mute"><td /><th scope="col" className="w-20 py-1 font-medium">{t("Read")}</th><th scope="col" className="w-20 py-1 font-medium">{t("Edit")}</th></tr></thead>
        <tbody>
          {RESOURCES.map((r) => (
            <tr key={r.id} className="border-b border-line last:border-0">
              <th scope="row" className="text-left font-normal">{r.label()}</th>
              {box(`${r.id}:read`, r.label(), t("Read"))}
              {r.write ? box(`${r.id}:write`, r.label(), t("Edit")) : <td />}
            </tr>
          ))}
        </tbody>
      </table>
      <div>
        <label className="label" htmlFor="key-expiry">{t("Expires")}</label>
        <select id="key-expiry" className="field" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          <option value={30}>{t("In 30 days")}</option><option value={90}>{t("In 90 days")}</option><option value={YEAR}>{t("In a year")}</option><option value={0}>{t("Never")}</option>
        </select>
      </div>
      <ErrorNote error={save.error} />
      <div className="flex items-center justify-end gap-3">
        {!scopes.length && <span className="text-[13px] text-mute">{t("Tick at least one box.")}</span>}
        <SaveButton busy={save.isPending} disabled={!scopes.length}>{t("Create key")}</SaveButton>
      </div>
    </form>
  );
}
