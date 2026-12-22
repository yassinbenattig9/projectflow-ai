import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Avatar, Empty, ErrorNote } from "../../components/ui";
import { usePeople } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { KINDS, actionText, details, entityOf, subject, type Entry } from "./auditText";
import { must } from "./kit";

const PAGE = 25;
const PERIODS = [{ days: 7, label: () => t("Last 7 days") }, { days: 30, label: () => t("Last 30 days") }, { days: 90, label: () => t("Last 90 days") }, { days: 0, label: () => t("All time") }];

export default function Audit() {
  const me = useMe();
  const { data: people } = usePeople(me.orgId);
  const [entity, setEntity] = useState("");
  const [actor, setActor] = useState("");
  const [days, setDays] = useState(30);
  const [page, setPage] = useState(0);
  const filters = { entity, actor, days };
  const { data, isPending, isFetching, error } = useQuery({
    queryKey: ["admin", "audit", me.orgId, filters, page],
    placeholderData: keepPreviousData,
    queryFn: async () => {
      let q = supabase.from("audit_log").select("id, actor_id, action, entity, entity_id, before, after, created_at", { count: "exact" })
        .eq("org_id", me.orgId).order("created_at", { ascending: false }).order("id", { ascending: false }).range(page * PAGE, page * PAGE + PAGE - 1);
      if (entity) q = q.in("entity", KINDS.find((k) => k.key === entity)?.tables ?? [entity]);
      if (actor === "system") q = q.is("actor_id", null); else if (actor) q = q.eq("actor_id", actor);
      if (days) q = q.gte("created_at", new Date(Date.now() - days * 86400_000).toISOString());
      const { data, count, error } = await q;
      if (error) throw error;
      return { rows: data as Entry[], count: count ?? 0 };
    },
  });
  const { data: catalog } = useQuery({
    queryKey: ["admin", "audit-names", me.orgId],
    queryFn: async () => {
      const [a, ty, tm] = await Promise.all([
        must(supabase.from("applications").select("id, name").eq("org_id", me.orgId)),
        must(supabase.from("intervention_types").select("id, name").eq("org_id", me.orgId)),
        must(supabase.from("teams").select("id, name").eq("org_id", me.orgId)),
      ]);
      return new Map([...a, ...ty, ...tm].map((x: { id: string; name: string }) => [x.id, x.name]));
    },
  });
  const change = (f: () => void) => { f(); setPage(0); };

  const nameOf = (id: unknown) => (typeof id === "string" && (people?.get(id)?.full_name ?? catalog?.get(id))) || null;

  const total = data?.count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const actors = [...(people?.values() ?? [])].sort((a, b) => a.full_name.localeCompare(b.full_name));

  return (
    <div className="space-y-4">
      <p className="max-w-2xl text-[14px] text-mute">{t("Every change to members, invitations, skills, the catalog, SLAs, teams and settings, with who made it and when. Only admins see this.")}</p>
      <div className="flex flex-wrap gap-2">
        <label className="w-full sm:w-auto"><span className="sr-only">{t("What changed")}</span>
          <select className="field !h-9 !w-full !rounded-full !py-0 text-[14px] sm:!w-48" value={entity} onChange={(e) => change(() => setEntity(e.target.value))}>
            <option value="">{t("Everything")}</option>
            {KINDS.map((k) => <option key={k.key} value={k.key}>{k.label()}</option>)}
          </select>
        </label>
        <label className="w-full sm:w-auto"><span className="sr-only">{t("Changed by")}</span>
          <select className="field !h-9 !w-full !rounded-full !py-0 text-[14px] sm:!w-48" value={actor} onChange={(e) => change(() => setActor(e.target.value))}>
            <option value="">{t("Anyone")}</option>
            <option value="system">{t("System")}</option>
            {actors.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
          </select>
        </label>
        <label className="w-full sm:w-auto"><span className="sr-only">{t("Period")}</span>
          <select className="field !h-9 !w-full !rounded-full !py-0 text-[14px] sm:!w-40" value={days} onChange={(e) => change(() => setDays(Number(e.target.value)))}>
            {PERIODS.map((p) => <option key={p.days} value={p.days}>{p.label()}</option>)}
          </select>
        </label>
      </div>

      <ErrorNote error={error} />
      {isPending ? <div className="space-y-2">{Array.from({ length: 6 }, (_, i) => <div key={i} className="skeleton h-14" />)}</div>
        : !data?.rows.length ? (
          <Empty title={entity || actor || days ? t("Nothing matches these filters") : t("No changes recorded yet")}>
            {entity || actor || days ? t("Widen the period or clear a filter.") : t("Changes to the workspace will be listed here.")}
          </Empty>
        ) : (
          <div className="card" aria-busy={isFetching}>
            <ol className="divide-y divide-line">
              {data.rows.map((e) => {
                const who = e.actor_id ? people?.get(e.actor_id) : null;
                const d = details(e, nameOf);
                return (
                  <li key={e.id} className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 px-4 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] md:px-5">
                    {who ? <Avatar name={who.full_name} color={who.avatar_color} size={28} />
                      : <span className="grid size-7 place-items-center rounded-full bg-fg/[.08] text-[11px] font-semibold text-mute" aria-hidden>{e.actor_id ? "?" : "⚙"}</span>}
                    <div className="min-w-0 text-[14px]">
                      <p>
                        <span className="font-medium">{who?.full_name ?? (e.actor_id ? t("Former member") : t("System"))}</span>{" "}
                        <span className="text-mute">{actionText(e.action)}</span>{" "}
                        <span className="text-mute">{entityOf(e.entity).noun()}</span>{" "}
                        <span className="font-medium">{subject(e, nameOf)}</span>
                      </p>
                      {d.length > 0 && (
                        <ul className="mt-1 space-y-0.5 text-[12.5px] text-mute">
                          {d.slice(0, 6).map((x) => (
                            <li key={x.k} className="break-words">
                              {x.label}: {x.from != null && <del className="text-dim">{x.from}</del>}{x.from != null && x.to != null && " → "}{x.to != null && <span className="text-fg">{x.to}</span>}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <time dateTime={e.created_at} className="col-start-2 text-[12.5px] text-mute sm:col-start-auto sm:text-right">
                      {new Date(e.created_at).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" })}
                    </time>
                  </li>
                );
              })}
            </ol>
            <nav aria-label={t("Pages")} className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-[13px] text-mute md:px-5">
              <span>{t("{from}–{to} of {n}", { from: page * PAGE + 1, to: Math.min(total, page * PAGE + PAGE), n: total })}</span>
              <span className="flex gap-2">
                <button className="btn btn-ghost btn-sm" disabled={page === 0} onClick={() => setPage(page - 1)}>{t("Newer")}</button>
                <button className="btn btn-ghost btn-sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>{t("Older")}</button>
              </span>
            </nav>
          </div>
        )}
    </div>
  );
}
