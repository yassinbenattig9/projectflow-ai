import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Link } from "react-router-dom";
import { Avatar, Empty, ErrorNote, useToast } from "../../components/ui";
import { allRows } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Dot, asError, must, useMembers } from "./kit";

interface Type { id: string; name: string; required_level: number; applications: { name: string; color: string } | null }
type Levels = Map<string, number>; // `${user}:${type}` → 1..5
const k = (u: string, ty: string) => `${u}:${ty}`;

export default function Skills() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: members = [], isPending: loadingPeople } = useMembers(me.orgId);
  const agents = members.filter((m) => m.role === "agent");
  const { data: types = [], isPending: loadingTypes, error } = useQuery({
    queryKey: ["admin", "skill-types", me.orgId],
    queryFn: async () => (await allRows<Type>((a, b) => supabase.from("intervention_types").select("id, name, required_level, applications(name, color)")
      .eq("org_id", me.orgId).eq("is_active", true).order("id").range(a, b)))
      .sort((a, b) => (a.applications?.name ?? "~").localeCompare(b.applications?.name ?? "~") || a.name.localeCompare(b.name)),
  });
  const key = ["admin", "skills", me.orgId];
  const { data: levels = new Map() as Levels } = useQuery({
    queryKey: key,
    queryFn: async (): Promise<Levels> => new Map((await allRows<{ user_id: string; intervention_type_id: string; level: number }>((a, b) =>
      supabase.from("user_skills").select("user_id, intervention_type_id, level").eq("org_id", me.orgId).order("user_id").order("intervention_type_id").range(a, b)))
      .map((s) => [k(s.user_id, s.intervention_type_id), s.level])),
  });

  const set = useMutation({
    mutationFn: ({ user, type, level }: { user: string; type: string; level: number }) => must(level === 0
      ? supabase.from("user_skills").delete().eq("user_id", user).eq("intervention_type_id", type)
      : supabase.from("user_skills").upsert({ org_id: me.orgId, user_id: user, intervention_type_id: type, level })),
    onMutate: async ({ user, type, level }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Levels>(key);
      const next = new Map(prev);
      if (level) next.set(k(user, type), level); else next.delete(k(user, type));
      qc.setQueryData(key, next);
      return { prev };
    },
    onError: (e, _v, ctx) => { qc.setQueryData(key, ctx?.prev); toast(asError(e).message, "bad"); },
  });

  if (loadingPeople || loadingTypes) return <div className="skeleton h-80" />;
  if (error) return <ErrorNote error={error} />;
  if (!types.length) return <Empty title={t("No intervention types yet")} action={<Link to="/app/settings/catalog" className="btn btn-ghost">{t("Open the service catalog")}</Link>}>{t("Skills are rated per type of problem. Add types first.")}</Empty>;
  if (!agents.length) return <Empty title={t("No support engineers yet")} action={<Link to="/app/settings/members" className="btn btn-ghost">{t("Open members")}</Link>}>{t("Give someone the agent role to rate their skills.")}</Empty>;

  const covered = (ty: Type) => agents.filter((a) => (levels.get(k(a.user_id, ty.id)) ?? 0) >= ty.required_level).length;

  return (
    <div className="space-y-4">
      <p className="max-w-2xl text-[14px] text-mute">
        {t("Routing only offers a ticket to engineers rated at or above the type's required level. 0 means they never get it automatically.")}
      </p>
      <div className="card overflow-x-auto">
        <table className="text-[13.5px]">
          <caption className="sr-only">{t("Skills matrix: engineers by intervention type, level 0 to 5")}</caption>
          <thead>
            <tr className="border-b border-line align-bottom">
              <th scope="col" className="sticky left-0 z-10 min-w-[180px] bg-surface px-4 py-3 text-left font-normal text-mute">{t("Engineer")}</th>
              {types.map((ty) => (
                <th key={ty.id} scope="col" className="min-w-[104px] px-2 py-3 text-left font-normal">
                  <span className="flex items-center gap-1.5 text-[11.5px] text-mute">{ty.applications && <Dot color={ty.applications.color} />}<span className="truncate">{ty.applications?.name ?? t("General")}</span></span>
                  <span className="mt-0.5 block font-medium leading-tight text-fg">{ty.name}</span>
                  <span className="text-[11.5px] text-mute">{t("needs {n}+", { n: ty.required_level })}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {agents.map((a) => (
              <tr key={a.user_id} className="border-b border-line">
                <th scope="row" className="sticky left-0 z-10 bg-surface px-4 py-2 text-left font-normal">
                  <span className="flex items-center gap-2.5"><Avatar name={a.profiles.full_name} color={a.profiles.avatar_color} size={24} /><span className="truncate">{a.profiles.full_name}</span></span>
                </th>
                {types.map((ty) => {
                  const lvl = levels.get(k(a.user_id, ty.id)) ?? 0;
                  const below = lvl > 0 && lvl < ty.required_level;
                  return (
                    <td key={ty.id} className="px-2 py-1.5">
                      <span className="relative inline-flex">
                        <select value={lvl} onChange={(e) => set.mutate({ user: a.user_id, type: ty.id, level: Number(e.target.value) })}
                          aria-label={t("{name}, {type}: level", { name: a.profiles.full_name, type: ty.name })}
                          title={below ? t("Below the required level: not routed") : undefined}
                          className={clsx("tabular h-8 w-[64px] cursor-pointer appearance-none rounded-lg border px-2.5 text-center font-medium transition-colors",
                            lvl >= ty.required_level ? "border-transparent" : "border-line", lvl >= 4 && "text-on-ink", !lvl && "text-dim")}
                          style={{ background: lvl ? `color-mix(in oklab, var(--color-ink) ${lvl * 17}%, transparent)` : undefined }}>
                          {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n} className="bg-surface text-fg">{n === 0 ? "—" : n}</option>)}
                        </select>
                        {below && <span aria-hidden className="pointer-events-none absolute -right-1 -top-1 grid size-3.5 place-items-center rounded-full bg-warn text-[9px] font-bold text-white">!</span>}
                      </span>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" className="sticky left-0 z-10 bg-surface px-4 py-3 text-left text-[12.5px] font-normal text-mute">{t("Qualified engineers")}</th>
              {types.map((ty) => {
                const n = covered(ty);
                return <td key={ty.id} className={clsx("px-2 py-3 text-[12.5px]", n === 0 ? "font-semibold text-bad" : n === 1 ? "text-warn" : "text-mute")}>
                  {n === 0 ? t("Nobody") : n === 1 ? t("Only 1") : t("{n} people", { n })}
                </td>;
              })}
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="text-[12.5px] text-mute"><span className="mr-1 inline-grid size-3.5 place-items-center rounded-full bg-warn align-[-2px] text-[9px] font-bold text-white" aria-hidden>!</span>{t("Rated below the type's required level, so not routed yet.")}</p>
    </div>
  );
}
