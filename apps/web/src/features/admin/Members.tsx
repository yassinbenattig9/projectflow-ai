import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Plus, X } from "../../components/icons";
import { Avatar, Empty, ErrorNote, useToast } from "../../components/ui";
import { ago, useLive } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api, supabase } from "../../lib/supabase";
import type { Role } from "../../lib/types";
import { Handover, type Leaver } from "../lifecycle/Handover";
import { AVAILABILITY_TONE, Dot, ROLES, Section, SaveButton, asError, availabilityLabel, must, roleLabel, useConfirm, useMembers, type Member } from "./kit";

interface Account { user_id: string; email: string | null; last_sign_in_at: string | null }import { ResendInvitation } from "../email/InvitationEmail";

interface Invitation { id: string; email: string; role: Role; token: string; created_at: string; expires_at: string; invited_by: string | null;
  /** The latest email of this invitation (mail_outbox.status); null or 'disabled': none was sent. */
  email_status?: string | null }

const INVITE_COLS = "id, email, role, token, created_at, expires_at, invited_by, email_status";
const mailText = (s: string | null | undefined) => (s === "sent" || s === "delivered" ? t("email sent") : s === "queued" ? t("email on its way")
  : !s || s === "disabled" ? t("not emailed: copy the link") : t("email failed: copy the link instead"));
const inviteLink = (token: string) => `${location.origin}/invite/${token}`;

export default function Members() {
  const me = useMe();
  return (
    <div className="space-y-6">
      <MemberList />
      {me.isLead && <Invitations />}
    </div>
  );
}

function MemberList() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const key = ["admin", "members", me.orgId];
  useLive("memberships", [key, ["people", me.orgId]], `org_id=eq.${me.orgId}`);
  const { data: members, isPending, error } = useMembers(me.orgId);
  const { data: teams = new Map<string, { name: string; color: string }[]>() } = useQuery({
    queryKey: ["admin", "member-teams", me.orgId],
    queryFn: async () => {
      const rows = (await must(supabase.from("team_members").select("user_id, teams(name, color)").eq("org_id", me.orgId))) as unknown as
        { user_id: string; teams: { name: string; color: string } }[];
      const m = new Map<string, { name: string; color: string }[]>();
      for (const r of rows) m.set(r.user_id, [...(m.get(r.user_id) ?? []), r.teams]);
      return m;
    },
  });
  const { data: accounts, error: accountsError } = useQuery({
    queryKey: ["admin", "accounts", me.orgId],
    enabled: me.isLead,
    retry: false,
    queryFn: async () => new Map((await api<{ accounts: Account[] }>(`/v1/admin/members?orgId=${me.orgId}`, undefined, "GET")).accounts.map((a) => [a.user_id, a])),
  });

  const patch = useMutation({
    mutationFn: ({ user_id, values }: { user_id: string; values: Partial<Pick<Member, "role" | "capacity_points">> }) =>
      must(supabase.from("memberships").update(values).eq("org_id", me.orgId).eq("user_id", user_id)),
    onMutate: async ({ user_id, values }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Member[]>(key);
      qc.setQueryData<Member[]>(key, (rows) => rows?.map((r) => (r.user_id === user_id ? { ...r, ...values } : r)));
      return { prev };
    },
    onError: (e, _v, ctx) => { qc.setQueryData(key, ctx?.prev); toast(asError(e).message, "bad"); },
    onSuccess: () => toast(t("Saved")),
    onSettled: () => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ["people", me.orgId] }); },
  });
  const [leaver, setLeaver] = useState<Leaver | null>(null);

  const roleChoices = (m: Member) => ROLES.filter((r) => me.role === "admin" || r !== "admin" || m.role === "admin");
  const canEdit = (m: Member) => me.isLead && (me.role === "admin" || m.role !== "admin");

  return (
    <Section title={t("Members")} hint={me.isLead
      ? t("Roles decide what people can do. Capacity is how many points of work routing gives someone at once.")
      : t("Everyone in {org}. Only managers and admins can change roles.", { org: me.orgName })}>
      <Handover who={leaver} onClose={() => setLeaver(null)} onDone={() => setLeaver(null)} />
      <ErrorNote error={error} />
      {accountsError && <div className="mb-3"><ErrorNote error={new Error(t("Emails and last sign-in times couldn't be loaded: {reason}", { reason: accountsError.message }))} /></div>}
      {isPending ? <div className="space-y-2">{Array.from({ length: 5 }, (_, i) => <div key={i} className="skeleton h-12" />)}</div>
        : !members?.length ? <Empty title={t("No members yet")}>{t("Invite your first colleague below.")}</Empty> : (
          <ul className="divide-y divide-line border-y border-line" aria-label={t("Members")}>
            {members.map((m) => {
              const acc = accounts?.get(m.user_id);
              const self = m.user_id === me.id;
              const memberTeams = teams.get(m.user_id) ?? [];
              return (
                <li key={m.user_id} className="grid gap-x-4 gap-y-2.5 py-3 xl:grid-cols-[minmax(0,1fr)_132px_104px_120px_76px] xl:items-center">
                  <span className="flex min-w-0 items-center gap-3">
                    <Avatar name={m.profiles.full_name} color={m.profiles.avatar_color} size={32} />
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{m.profiles.full_name}{self && <span className="ml-1.5 text-[12px] font-normal text-mute">({t("you")})</span>}</span>
                      <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-mute">
                        <Dot color={AVAILABILITY_TONE[m.availability]} /><span className="shrink-0">{availabilityLabel(m.availability)}</span>
                        <span aria-hidden>·</span><span className="truncate">{acc?.email ?? m.profiles.title ?? "—"}</span>
                      </span>
                      {memberTeams.length > 0 && (
                        <span className="mt-1 flex flex-wrap gap-1" aria-label={t("Teams")}>
                          {memberTeams.map((x) => (
                            <span key={x.name} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-fg/[.06] px-2 py-0.5 text-[11.5px]"><Dot color={x.color} />{x.name}</span>
                          ))}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-4 gap-y-2 pl-11 xl:contents">
                    {canEdit(m) ? (
                      <select className="field !h-8 !w-[132px] !py-0 text-[13.5px]" aria-label={t("Role of {name}", { name: m.profiles.full_name })}
                        value={m.role} onChange={(e) => patch.mutate({ user_id: m.user_id, values: { role: e.target.value as Role } })}>
                        {roleChoices(m).map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
                      </select>
                    ) : <span className="text-[13.5px]">{roleLabel(m.role)}</span>}
                    <span>
                      {m.role === "requester" ? <span className="text-[13px] text-dim">{t("No capacity")}</span> : me.isLead ? (
                        <CapacityInput key={`${m.user_id}-${m.capacity_points}`} value={m.capacity_points} name={m.profiles.full_name}
                          onSave={(v) => patch.mutate({ user_id: m.user_id, values: { capacity_points: v } })} />
                      ) : <span className="tabular text-[13.5px]">{m.capacity_points} {t("pts")}</span>}
                    </span>
                    <span className="text-[12.5px] text-mute">
                      {me.isLead && acc && (acc.last_sign_in_at ? t("Last sign-in {x}", { x: ago(acc.last_sign_in_at) }) : t("Never signed in"))}
                    </span>
                    <span className="xl:text-right">
                      {me.isLead && !self && canEdit(m) && (
                        <button className="btn btn-quiet btn-sm !px-2" onClick={() => setLeaver({ user_id: m.user_id, role: m.role, name: m.profiles.full_name })} aria-label={t("Remove {name}", { name: m.profiles.full_name })}>
                          {t("Remove")}
                        </button>
                      )}
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
    </Section>
  );
}

function CapacityInput({ value, name, onSave }: { value: number; name: string; onSave: (v: number) => void }) {
  const [v, setV] = useState(String(value));
  const n = Number(v);
  const valid = Number.isInteger(n) && n >= 1 && n <= 200;
  const commit = () => { if (valid && n !== value) onSave(n); else if (!valid) setV(String(value)); };
  return (
    <span className="inline-flex items-center gap-1.5">
      <input type="number" min={1} max={200} className="field tabular !h-8 !w-[72px] !py-0 text-[13.5px]" aria-label={t("Capacity of {name}", { name })}
        value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
      <span className="text-[12.5px] text-mute">{t("pts")}</span>
    </span>
  );
}

function Invitations() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const key = ["admin", "invitations", me.orgId];
  useLive("invitations", [key], `org_id=eq.${me.orgId}`);
  const { data: invites = [], isPending, error } = useQuery({
    queryKey: key,
    queryFn: () => must(supabase.from("invitations").select(INVITE_COLS)
      .eq("org_id", me.orgId).is("accepted_at", null).is("revoked_at", null).order("created_at", { ascending: false })) as Promise<Invitation[]>,
  });
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("agent");
  const [fresh, setFresh] = useState<Invitation | null>(null);

  const create = useMutation({
    mutationFn: () => (must(supabase.from("invitations").insert({ org_id: me.orgId, email: email.trim(), role })
      .select(INVITE_COLS).single()) as Promise<Invitation>).catch((e: Error) => {
      throw /invitations_open/.test(e.message) ? new Error(t("{email} already has a pending invitation.", { email: email.trim() })) : e;
    }),
    onSuccess: (inv) => { setFresh(inv); setEmail(""); void qc.invalidateQueries({ queryKey: key }); },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => must(supabase.from("invitations").update({ revoked_at: new Date().toISOString() }).eq("id", id)),
    onMutate: async (id) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Invitation[]>(key);
      qc.setQueryData<Invitation[]>(key, (rows) => rows?.filter((r) => r.id !== id));
      if (fresh?.id === id) setFresh(null);
      return { prev };
    },
    onError: (e, _v, ctx) => { qc.setQueryData(key, ctx?.prev); toast(asError(e).message, "bad"); },
    onSuccess: () => toast(t("Invitation revoked")),
  });

  const copy = async (token: string) => {
    try { await navigator.clipboard.writeText(inviteLink(token)); toast(t("Invite link copied")); }
    catch { toast(t("Copy failed: select the link and copy it by hand."), "bad"); }
  };
  async function askRevoke(inv: Invitation) {
    if (await confirm({ title: t("Revoke the invitation for {email}?", { email: inv.email }), body: t("The link stops working at once. You can invite them again later."), action: t("Revoke invitation"), danger: true })) {
      revoke.mutate(inv.id);
    }
  }
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  const roles = ROLES.filter((r) => me.role === "admin" || r !== "admin");

  return (
    <Section title={t("Invitations")} hint={t("They get a personal link that works once, for that address, for 7 days. You can also copy it and send it yourself.")}>
      {dialog}
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_160px_auto] sm:items-end">
        <div>
          <label htmlFor="inv-email" className="label">{t("Email address")}</label>
          <input id="inv-email" type="email" className="field" required maxLength={254} autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("name@company.com")} />
        </div>
        <div>
          <label htmlFor="inv-role" className="label">{t("Role")}</label>
          <select id="inv-role" className="field" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {roles.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
          </select>
        </div>
        <SaveButton busy={create.isPending}><Plus size={15} /> {t("Invite")}</SaveButton>
      </form>
      <div className="mt-3"><ErrorNote error={create.error} /></div>

      {fresh && (
        <div className="mt-4 rounded-xl border border-line bg-fg/[.03] p-4" role="status">
          <p className="text-[14px]">{["queued", "sent", "delivered"].includes((invites.find((x) => x.id === fresh.id) ?? fresh).email_status ?? "")
            ? t("Invitation created for {email}. The email is on its way; you can also copy the link.", { email: fresh.email })
            : t("Invitation created for {email}. Copy the link and send it to them.", { email: fresh.email })}</p>
          <div className="mt-3 flex flex-col gap-2 sm:flex-row">
            <button type="button" className="btn btn-solid btn-sm !h-9 shrink-0" onClick={() => void copy(fresh.token)}>{t("Copy link")}</button>
            <input readOnly className="field tabular !h-9 min-w-0 flex-1 text-[13px]" value={inviteLink(fresh.token)} aria-label={t("Invite link")} onFocus={(e) => e.target.select()} />
          </div>
        </div>
      )}

      <h3 className="eyebrow mb-2 mt-6">{t("Pending")}</h3>
      <ErrorNote error={error} />
      {isPending ? <div className="skeleton h-12" /> : !invites.length ? (
        <p className="py-3 text-[14px] text-mute">{t("No pending invitations.")}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {invites.map((inv) => {
            const expired = Date.parse(inv.expires_at) < Date.now();
            return (
              <li key={inv.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{inv.email}</span>
                  <span className="block text-[12.5px] text-mute">
                    {roleLabel(inv.role)} · {expired
                      ? <span className="text-bad">{t("expired {x}", { x: ago(inv.expires_at) })}</span>
                      : t("expires {date}", { date: new Date(inv.expires_at).toLocaleDateString(locale(), { day: "numeric", month: "short" }) })}
                    {!expired && <> · {mailText(inv.email_status)}</>}
                  </span>
                </span>
                {inv.email_status && inv.email_status !== "disabled" && <ResendInvitation id={inv.id} email={inv.email} />}
                {!expired && <button className="btn btn-ghost btn-sm" onClick={() => void copy(inv.token)}>{t("Copy link")}</button>}
                <button className="btn btn-quiet btn-sm" onClick={() => void askRevoke(inv)} aria-label={t("Revoke the invitation for {email}", { email: inv.email })}>
                  <X size={14} /> {expired ? t("Clear") : t("Revoke")}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}
