import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Plus } from "../../components/icons";
import { Avatar, Empty, ErrorNote, useToast } from "../../components/ui";
import { useLive } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Dot, Modal, PALETTE, SaveButton, Swatches, asError, must, plural, roleLabel, useConfirm, useMembers } from "./kit";

interface Team { id: string; name: string; color: string; lead_id: string | null; team_members: { user_id: string }[] }
interface Draft { id?: string; name: string; color: string; lead_id: string; members: Set<string> }

export default function Teams() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const key = ["admin", "teams", me.orgId];
  useLive("teams", [key], `org_id=eq.${me.orgId}`);
  useLive("team_members", [key], `org_id=eq.${me.orgId}`);
  const { data: teams = [], isPending, error } = useQuery({
    queryKey: key,
    queryFn: () => must(supabase.from("teams").select("id, name, color, lead_id, team_members(user_id)").eq("org_id", me.orgId).order("name")) as Promise<Team[]>,
  });
  const { data: members = [] } = useMembers(me.orgId);
  const person = (id: string | null) => members.find((m) => m.user_id === id);
  const [draft, setDraft] = useState<Draft | null>(null);

  const save = useMutation({
    mutationFn: async (d: Draft) => {
      const row = { org_id: me.orgId, name: d.name.trim(), color: d.color, lead_id: d.lead_id || null };
      const team = d.id
        ? await must(supabase.from("teams").update({ name: row.name, color: row.color, lead_id: row.lead_id }).eq("id", d.id).select("id").single())
        : await must(supabase.from("teams").insert(row).select("id").single());
      const before = new Set(teams.find((x) => x.id === team.id)?.team_members.map((m) => m.user_id) ?? []);
      const add = [...d.members].filter((u) => !before.has(u));
      const drop = [...before].filter((u) => !d.members.has(u));
      if (add.length) await must(supabase.from("team_members").insert(add.map((user_id) => ({ org_id: me.orgId, team_id: team.id, user_id }))));
      if (drop.length) await must(supabase.from("team_members").delete().eq("team_id", team.id).in("user_id", drop));
    },
    onSuccess: (_r, d) => {
      toast(d.id ? t("Team saved") : t("Team created"));
      setDraft(null);
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ["admin", "member-teams", me.orgId] });
    },
  });
  const saveError = save.error && /teams_org_id_name_key/.test(save.error.message) ? new Error(t("A team with this name already exists.")) : save.error;
  const remove = useMutation({
    mutationFn: (id: string) => must(supabase.from("teams").delete().eq("id", id)),
    onSuccess: () => { toast(t("Team deleted")); void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ["admin", "member-teams", me.orgId] }); },
    onError: (e) => toast(asError(e).message, "bad"),
  });

  const open = (x?: Team) => {
    save.reset();
    setDraft(x ? { id: x.id, name: x.name, color: x.color, lead_id: x.lead_id ?? "", members: new Set(x.team_members.map((m) => m.user_id)) }
      : { name: "", color: PALETTE[teams.length % PALETTE.length]!.hex, lead_id: "", members: new Set() });
  };
  async function askDelete(x: Team) {
    if (await confirm({ title: t("Delete the team “{name}”?", { name: x.name }), body: t("Its members stay in the organization; only the grouping goes."), action: t("Delete team"), danger: true })) {
      remove.mutate(x.id);
    }
  }

  return (
    <div className="space-y-4">
      {dialog}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="max-w-xl text-[14px] text-mute">{t("Group people the way your company works: by site, by skill or by shift. A person can belong to several teams.")}</p>
        <button className="btn btn-solid" onClick={() => open()}><Plus size={15} /> {t("New team")}</button>
      </div>
      <ErrorNote error={error} />
      {isPending ? <div className="grid gap-3 md:grid-cols-2">{[0, 1].map((i) => <div key={i} className="skeleton h-36" />)}</div>
        : !teams.length ? (
          <Empty title={t("No teams yet")} action={<button className="btn btn-ghost" onClick={() => open()}>{t("Create the first team")}</button>}>
            {t("Teams help managers see who covers what. They don't change routing.")}
          </Empty>
        ) : (
          <ul className="grid gap-3 md:grid-cols-2">
            {teams.map((x) => {
              const lead = person(x.lead_id);
              return (
                <li key={x.id} className="card flex flex-col p-5">
                  <div className="flex items-start gap-3">
                    <span className="mt-1.5"><Dot color={x.color} /></span>
                    <div className="min-w-0 flex-1">
                      <h3 className="truncate font-medium">{x.name}</h3>
                      <p className="text-[13px] text-mute">
                        {plural(x.team_members.length, t("{n} member", { n: x.team_members.length }), t("{n} members", { n: x.team_members.length }))} · {lead ? t("led by {name}", { name: lead.profiles.full_name }) : t("no lead")}
                      </p>
                    </div>
                  </div>
                  <div className="mt-4 flex flex-1 items-end justify-between gap-3">
                    <span className="flex -space-x-1.5">
                      {x.team_members.slice(0, 8).map((m) => { const p = person(m.user_id); return p && <Avatar key={m.user_id} name={p.profiles.full_name} color={p.profiles.avatar_color} size={26} ring />; })}
                      {x.team_members.length > 8 && <span className="grid size-[26px] place-items-center rounded-full bg-fg/10 text-[11px] ring-2 ring-paper">+{x.team_members.length - 8}</span>}
                    </span>
                    <span className="flex gap-1">
                      <button className="btn btn-ghost btn-sm" onClick={() => open(x)} aria-label={t("Edit {name}", { name: x.name })}>{t("Edit")}</button>
                      <button className="btn btn-quiet btn-sm" onClick={() => void askDelete(x)} aria-label={t("Delete the team “{name}”", { name: x.name })}>{t("Delete")}</button>
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}

      <Modal open={!!draft} onClose={() => setDraft(null)} title={draft?.id ? t("Edit team") : t("New team")} wide>
        {draft && (
          <form id="team-form" className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); if (draft.name.trim().length >= 2) save.mutate(draft); }}>
            <div>
              <label htmlFor="team-name" className="label">{t("Name")}</label>
              <input id="team-name" className="field" required minLength={2} maxLength={60} autoFocus value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder={t("e.g. Field support")} />
            </div>
            <div>
              <p className="label">{t("Colour")}</p>
              <Swatches value={draft.color} onChange={(color) => setDraft({ ...draft, color })} label={t("Team colour")} />
            </div>
            <div>
              <label htmlFor="team-lead" className="label">{t("Team lead")}</label>
              <select id="team-lead" className="field" value={draft.lead_id} onChange={(e) => setDraft({ ...draft, lead_id: e.target.value })}>
                <option value="">{t("No lead")}</option>
                {members.filter((m) => m.role !== "requester").map((m) => <option key={m.user_id} value={m.user_id}>{m.profiles.full_name}</option>)}
              </select>
            </div>
            <fieldset>
              <legend className="label">{t("Members ({n})", { n: draft.members.size })}</legend>
              <ul className="max-h-64 divide-y divide-line overflow-y-auto rounded-xl border border-line">
                {members.map((m) => (
                  <li key={m.user_id}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-fg/[.03]">
                      <input type="checkbox" className="size-4 accent-[var(--color-ink)]" checked={draft.members.has(m.user_id)}
                        onChange={(e) => { const s = new Set(draft.members); if (e.target.checked) s.add(m.user_id); else s.delete(m.user_id); setDraft({ ...draft, members: s }); }} />
                      <Avatar name={m.profiles.full_name} color={m.profiles.avatar_color} size={24} />
                      <span className="min-w-0 flex-1 truncate text-[14px]">{m.profiles.full_name}</span>
                      <span className="text-[12.5px] text-mute">{roleLabel(m.role)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
            <ErrorNote error={saveError} />
            <div className="flex justify-end gap-2 border-t border-line pt-4">
              <button type="button" className="btn btn-ghost" onClick={() => setDraft(null)}>{t("Cancel")}</button>
              <SaveButton busy={save.isPending}>{draft.id ? t("Save team") : t("Create team")}</SaveButton>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
