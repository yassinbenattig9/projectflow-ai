import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Avatar, Button, ErrorNote, Select, useConfirm, useToast } from "../../components/ui";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api, supabase } from "../../lib/supabase";
import { Section, Toggle, must, useMembers } from "../admin/kit";
import { CopyButton } from "../developers/Copy";
import { useReauth } from "./Reauth";
import { useSecurity } from "./lib";

interface Settings { mfa_required_from: string | null; audit_retention_days: number | null }
const useSettings = (orgId: string) => useQuery({
  queryKey: ["security", "settings", orgId],
  queryFn: async () => {
    const { data, error } = await supabase.from("security_settings").select("mfa_required_from, audit_retention_days").eq("org_id", orgId).maybeSingle();
    if (error) throw error;
    return (data ?? { mfa_required_from: null, audit_retention_days: null }) as Settings; // no row until an admin changes something
  },
});

export default function Access() {
  return <div className="space-y-6"><Requirement /><People /><Domains /><Retention /></div>;
}

function Requirement() {
  const me = useMe();
  const qc = useQueryClient(), toast = useToast();
  const { data, isPending, error } = useSettings(me.orgId);
  const mine = useSecurity().data;
  const [days, setDays] = useState("14");
  const [confirm, confirmation] = useConfirm();
  const save = useMutation({
    mutationFn: async (on: boolean) => {
      if (!(await confirm(on
        ? { title: t("Require two-step verification?"), body: t("Members without it get an email now. When the delay ends they can't open {org} until they set it up.", { org: me.orgName }), action: t("Require it") }
        : { title: t("Make two-step verification optional?"), body: t("Members will be able to turn it off and sign in with their password alone."), action: t("Make it optional"), danger: true }))) return;
      const { error } = await supabase.rpc("security_require_mfa", { p_org: me.orgId, p_days: on ? Number(days) : null });
      if (error) throw error;
      toast(t("Saved"));
      await qc.invalidateQueries({ queryKey: ["security"] });
    },
  });
  const from = data?.mfa_required_from;
  return (
    <Section title={t("Two-step verification for everyone")} hint={t("The database enforces it, for the app and for direct access alike. API keys and automatic jobs keep working.")}>
      {isPending ? <div className="skeleton h-10" /> : from ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[14.5px]">{t(new Date(from) <= new Date() ? "Required since {date}." : "Required from {date}.", { date: new Date(from).toLocaleDateString(locale(), { dateStyle: "long" }) })}</p>
          <Button variant="ghost" loading={save.isPending} onClick={() => save.mutate(false)}>{t("Make it optional")}</Button>
        </div>
      ) : mine && !mine.mfa ? (
        <p className="text-[14.5px] text-mute">{t("Set it up for yourself first, so you don't lock yourself out.")} <Link to="/app/settings/security" className="text-fg underline underline-offset-2">{t("Set up two-step verification")}</Link></p>
      ) : (
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="ac-days" className="label">{t("People have")}</label>
            <Select id="ac-days" value={days} onChange={(e) => setDays(e.target.value)}>
              <option value="0">{t("No delay: now")}</option>
              {[7, 14, 30].map((n) => <option key={n} value={n}>{t("{n} days to set it up", { n })}</option>)}
            </Select>
          </div>
          <Button loading={save.isPending} onClick={() => save.mutate(true)}>{t("Require it")}</Button>
        </div>
      )}
      <div className="mt-3"><ErrorNote error={error ?? save.error} /></div>
      {confirmation}
    </Section>
  );
}

function People() {
  const me = useMe();
  const qc = useQueryClient(), toast = useToast();
  const { data: members } = useMembers(me.orgId);
  const { data: rows, isPending, error } = useQuery({
    queryKey: ["security", "members", me.orgId],
    queryFn: async () => (await must(supabase.rpc("security_members", { p_org: me.orgId }))) as { user_id: string; mfa: boolean }[],
  });
  const [confirm, confirmation] = useConfirm();
  const [confirmMe, reauth] = useReauth();
  const reset = useMutation({
    mutationFn: async (p: { id: string; name: string }) => {
      if (!(await confirm({
        title: t("Reset two-step verification of {name}?", { name: p.name }),
        body: t("Only do this if you are sure {name} asked for it, for example face to face. Their authenticator and recovery codes stop working and they are signed out everywhere. They get an email.", { name: p.name }),
        action: t("Reset"), danger: true,
      }))) return;
      if (!(await confirmMe())) return;
      const { error } = await supabase.rpc("mfa_reset_member", { p_org: me.orgId, p_user: p.id });
      if (error) throw error;
      toast(t("Two-step verification of {name} was reset", { name: p.name }));
      await qc.invalidateQueries({ queryKey: ["security", "members"] });
    },
  });
  const on = new Set(rows?.filter((r) => r.mfa).map((r) => r.user_id));
  return (
    <Section title={t("Who uses it")} hint={rows && t("{n} of {total} members", { n: on.size, total: rows.length })}>
      <ErrorNote error={error ?? reset.error} />
      {isPending || !members ? <div className="skeleton h-24" /> : (
        <ul className="max-h-[420px] divide-y divide-line overflow-y-auto">
          {members.map((m) => (
            <li key={m.user_id} className="flex items-center gap-3 py-2.5">
              <Avatar name={m.profiles.full_name} color={m.profiles.avatar_color} size={28} />
              <span className="min-w-0 flex-1 truncate text-[14.5px]">{m.profiles.full_name}</span>
              <span className={`text-[13px] ${on.has(m.user_id) ? "text-fg" : "text-mute"}`}>{on.has(m.user_id) ? t("On##twostep") : t("Not set up")}</span>
              {on.has(m.user_id) && m.user_id !== me.id && (
                <Button variant="ghost" size="sm" aria-label={t("Reset two-step verification of {name}", { name: m.profiles.full_name })} loading={reset.isPending && reset.variables?.id === m.user_id}
                  onClick={() => reset.mutate({ id: m.user_id, name: m.profiles.full_name })}>{t("Reset")}</Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {confirmation}{reauth}
    </Section>
  );
}

interface Domain { id: string; domain: string; token: string; verified_at: string | null; auto_join: boolean }

function Domains() {
  const me = useMe();
  const qc = useQueryClient(), toast = useToast();
  const [name, setName] = useState("");
  const key = ["security", "domains", me.orgId];
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const { data, isPending, error } = useQuery({
    queryKey: key,
    queryFn: async () => (await must(supabase.from("workspace_domains").select("id, domain, token, verified_at, auto_join").eq("org_id", me.orgId).order("domain"))) as Domain[],
  });
  const [confirm, confirmation] = useConfirm();
  const add = useMutation({
    mutationFn: () => must(supabase.from("workspace_domains").insert({ org_id: me.orgId, domain: name.trim().toLowerCase().replace(/^@/, "") }).select("id")),
    onSuccess: () => { setName(""); void refresh(); },
  });
  const check = useMutation({ mutationFn: (d: Domain) => api(`/v1/security/domains/${d.id}/verify`), onSuccess: () => { toast(t("Domain verified")); void refresh(); } });
  const join = useMutation({ mutationFn: (d: Domain) => must(supabase.from("workspace_domains").update({ auto_join: !d.auto_join }).eq("id", d.id).select("id")), onSuccess: refresh });
  const remove = useMutation({
    mutationFn: async (d: Domain) => {
      if (!(await confirm({ title: t("Remove {domain}?", { domain: d.domain }), body: t("New people with this address will need an invitation. Members who already joined stay."), action: t("Remove"), danger: true }))) return;
      await must(supabase.from("workspace_domains").delete().eq("id", d.id).select("id"));
      await refresh();
    },
  });
  return (
    <Section title={t("Join with a company address")} hint={t("Prove that you own a domain, then let anyone with a verified address there join as a requester, without an invitation.")}>
      {isPending ? <div className="skeleton h-12" /> : (
        <ul className="divide-y divide-line">
          {data?.map((d) => (
            <li key={d.id} className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-all text-[15px] font-medium">{d.domain} <span className="text-[13px] font-normal text-mute">{d.verified_at ? t("Verified##domain") : t("Waiting for the DNS record")}</span></span>
                <span className="flex gap-2">
                  {!d.verified_at && <Button size="sm" loading={check.isPending && check.variables?.id === d.id} onClick={() => check.mutate(d)}>{t("Check now##domain")}</Button>}
                  <Button variant="ghost" size="sm" aria-label={t("Remove {domain}", { domain: d.domain })} onClick={() => remove.mutate(d)}>{t("Remove")}</Button>
                </span>
              </div>
              {d.verified_at
                ? <Toggle checked={d.auto_join} disabled={join.isPending} onChange={() => join.mutate(d)} label={t("People at {domain} can join by themselves", { domain: d.domain })} />
                : (
                  <div className="mt-2 rounded-xl border border-line bg-paper p-3 text-[13.5px]">
                    <p className="text-mute">{t("Add this TXT record where you manage {domain}, then check. It can take an hour to appear.", { domain: d.domain })}</p>
                    {[[t("Name##dns"), `_projectflow.${d.domain}`], [t("Value"), `projectflow-verify=${d.token}`]].map(([k, v]) => (
                      <p key={k} className="mt-2 flex flex-wrap items-center gap-2"><span className="w-14 text-mute">{k}</span><code className="min-w-0 break-all font-mono text-[13px]">{v}</code><CopyButton text={v!} label={t("Copy")} /></p>
                    ))}
                  </div>
                )}
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); add.mutate(); }} className="mt-3 flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <label htmlFor="ac-domain" className="label">{t("Domain")}</label>
          <input id="ac-domain" className="field" required maxLength={253} autoCapitalize="none" spellCheck={false} placeholder="acme.com" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <Button type="submit" variant="ghost" loading={add.isPending}>{t("Add")}</Button>
      </form>
      <div className="mt-3"><ErrorNote error={error ?? add.error ?? check.error ?? join.error ?? remove.error} /></div>
      {confirmation}
    </Section>
  );
}

function Retention() {
  const me = useMe();
  const qc = useQueryClient(), toast = useToast();
  const { data, isPending, error } = useSettings(me.orgId);
  const [confirm, confirmation] = useConfirm();
  const save = useMutation({
    mutationFn: async (days: number | null) => {
      if (days && !(await confirm({ title: t("Delete older audit entries?"), body: t("Entries older than {n} days are erased every night, starting tonight. This can't be undone.", { n: days }), action: t("Erase older entries"), danger: true }))) return;
      const { error } = await supabase.rpc("security_set_retention", { p_org: me.orgId, p_days: days });
      if (error) throw error;
      toast(t("Saved"));
      await qc.invalidateQueries({ queryKey: ["security", "settings"] });
    },
  });
  return (
    <Section title={t("Audit log retention")} hint={t("The log includes IP addresses and devices. Keep it only as long as your rules ask for.")}>
      {isPending ? <div className="skeleton h-10" /> : (
        <Select label={t("Audit log retention")} className="sm:max-w-[260px]" disabled={save.isPending} value={data?.audit_retention_days ?? ""} onChange={(e) => save.mutate(e.target.value ? Number(e.target.value) : null)}>
          <option value="">{t("Keep everything")}</option>
          {[90, 180, 365, 730, 1825].map((n) => <option key={n} value={n}>{t("{n} days", { n })}</option>)}
        </Select>
      )}
      <div className="mt-3"><ErrorNote error={error ?? save.error} /></div>
      {confirmation}
    </Section>
  );
}
