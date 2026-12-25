/** Portfolio (staff): every project with health, owner, schedule, progress and hours (logged against planned). */
import clsx from "clsx";
import { useMemo } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Avatar, Empty, Page, PageHeader } from "../../components/ui";
import { usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { ProjectStatusPill } from "../../pages/app/Projects";
import { HEALTH, useLoggedMinutes, useOverview, useProjectsLite, type Health, type WorkProjectStatus } from "./data";
import { Diamond } from "./icons";
import { todayIso } from "./lib";
import { ProjectsNav } from "./ProjectsNav";
import { Bar, HealthPill, shortDate } from "./ui";

const ACTIVE: WorkProjectStatus[] = ["approved", "in_progress", "on_hold"];
const sel = "h-8 rounded-full border border-line bg-surface pl-3 pr-7 text-[13px]";

export default function Portfolio() {
  const me = useMe();
  const { data: projects = [], isPending } = useProjectsLite(me.orgId);
  const { data: overview } = useOverview(me.orgId);
  const { data: people } = usePeople(me.orgId);
  const { data: logged } = useLoggedMinutes(me.orgId);
  const [sp, setSp] = useSearchParams();
  const scope = sp.get("scope") ?? "active", health = sp.get("health") ?? "", owner = sp.get("owner") ?? "";
  const set = (k: string, v: string) => setSp((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });
  const today = todayIso();

  const rows = useMemo(() => projects.filter((p) => {
    const o = overview?.get(p.id);
    if (scope === "active" && !ACTIVE.includes(p.status)) return false;
    if (scope === "pipeline" && !["draft", "in_review", "changes_requested"].includes(p.status)) return false;
    if (scope === "closed" && !["done", "cancelled", "rejected"].includes(p.status)) return false;
    if (health && o?.health !== health) return false;
    if (owner && p.owner_id !== owner) return false;
    return true;
  }), [projects, overview, scope, health, owner]);

  const active = projects.filter((p) => ACTIVE.includes(p.status));
  const count = (h: Health) => active.filter((p) => overview?.get(p.id)?.health === h).length;
  const slipping = active.reduce((s, p) => s + (overview?.get(p.id)?.slipped_milestones ?? 0), 0);
  const owners = [...new Set(projects.map((p) => p.owner_id))].map((id) => people?.get(id)).filter((p) => !!p).sort((a, b) => a!.full_name.localeCompare(b!.full_name));

  const tiles: { label: string; value: number; tone?: string; onClick?: () => void; pressed?: boolean }[] = [
    { label: t("Active projects"), value: active.length, onClick: () => { set("scope", "active"); set("health", ""); }, pressed: scope === "active" && !health },
    ...(["on_track", "at_risk", "off_track"] as Health[]).map((h) => ({ label: HEALTH[h].label(), value: count(h), tone: HEALTH[h].tone, onClick: () => set("health", health === h ? "" : h), pressed: health === h })),
    { label: t("Late milestones"), value: slipping },
  ];

  return (
    <Page wide>
      <PageHeader title={t("Portfolio")} tabs={<ProjectsNav />}>{t("Health is computed from overdue tasks, late milestones and the target date, unless the owner sets it.")}</PageHeader>

      <dl className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-5">
        {tiles.map((x) => {
          const inner = <><dt className="flex items-center gap-1.5 text-[12.5px] text-mute">{x.tone && <span className="size-1.5 rounded-full" style={{ background: x.tone }} aria-hidden />}{x.label}</dt><dd className="mt-1 text-[26px] font-medium tabular tracking-[-0.03em]">{overview || !x.tone ? x.value : "—"}</dd></>;
          return x.onClick
            ? <div key={x.label}><button type="button" aria-pressed={x.pressed} onClick={x.onClick} className={clsx("card w-full px-4 py-3 text-left transition-colors hover:border-line-strong", x.pressed && "!border-fg")}>{inner}</button></div>
            : <div key={x.label} className="card px-4 py-3">{inner}</div>;
        })}
      </dl>

      <div className="mb-4 flex flex-wrap items-center gap-2" role="search" aria-label={t("Filter projects")}>
        <label className="sr-only" htmlFor="pf-scope">{t("Stage")}</label>
        <select id="pf-scope" className={sel} value={scope} onChange={(e) => set("scope", e.target.value)}>
          <option value="active">{t("Running")}</option>
          <option value="pipeline">{t("In the pipeline")}</option>
          <option value="closed">{t("Closed")}</option>
          <option value="all">{t("All projects")}</option>
        </select>
        <label className="sr-only" htmlFor="pf-health">{t("Health")}</label>
        <select id="pf-health" className={sel} value={health} onChange={(e) => set("health", e.target.value)}>
          <option value="">{t("Any health")}</option>
          {(["on_track", "at_risk", "off_track"] as Health[]).map((h) => <option key={h} value={h}>{HEALTH[h].label()}</option>)}
        </select>
        <label className="sr-only" htmlFor="pf-owner">{t("Owner")}</label>
        <select id="pf-owner" className={sel} value={owner} onChange={(e) => set("owner", e.target.value)}>
          <option value="">{t("Any owner")}</option>
          {owners.map((p) => <option key={p!.id} value={p!.id}>{p!.full_name}</option>)}
        </select>
      </div>

      {isPending ? <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-16" />)}</div>
        : rows.length === 0 ? <Empty title={projects.length ? t("No project matches these filters") : t("No projects yet")} action={<Link to="/app/projects/new" className="btn btn-ghost">{t("Start a project")}</Link>}>{t("Approved projects appear here with their health and progress.")}</Empty>
        : (
          <div className="card relative overflow-x-auto">
            <table className="w-full min-w-[720px] text-[13.5px]">
              <thead className="border-b border-line text-left text-[12.5px] text-mute">
                <tr>
                  <th scope="col" className="px-4 py-2.5 font-medium">{t("Project")}</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">{t("Health")}</th>
                  <th scope="col" className="px-3 py-2.5 font-medium">{t("Schedule")}</th>
                  <th scope="col" className="w-40 px-3 py-2.5 font-medium">{t("Progress")}</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">{t("Hours")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const o = overview?.get(p.id);
                  const owner = people?.get(p.owner_id);
                  const ratio = o?.total_tasks ? o.done_tasks / o.total_tasks : 0;
                  const late = !!p.target_date && p.target_date < today && ACTIVE.includes(p.status);
                  const spent = logged?.get(p.id) ?? 0;
                  return (
                    <tr key={p.id} className="border-b border-line align-top last:border-0 hover:bg-fg/[.02]">
                      <td className="px-4 py-3">
                        <Link to={`/app/projects/${p.id}`} className="line-clamp-2 font-medium hover:underline">{p.title}</Link>
                        <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-mute">
                          <ProjectStatusPill status={p.status} />
                          <span className="flex items-center gap-1.5"><Avatar name={owner?.full_name} color={owner?.avatar_color} size={18} /><span className="sr-only">{t("Owner")}: </span>{owner?.full_name ?? "—"}</span>
                        </span>
                      </td>
                      <td className="px-3 py-3"><HealthPill health={o?.health} overridden={!!p.health_override && ACTIVE.includes(p.status)} />{p.health_note && ACTIVE.includes(p.status) && <p className="mt-1 line-clamp-2 max-w-44 text-[11.5px] text-mute" title={p.health_note}>{p.health_note}</p>}</td>
                      <td className="px-3 py-3 text-[12.5px]">
                        <p className="whitespace-nowrap text-mute">
                          {p.start_date ? shortDate(p.start_date) : "—"} → <span className={clsx(late && "font-semibold text-rose-ink")}>{p.target_date ? shortDate(p.target_date, true) : "—"}</span>
                        </p>
                        {o?.next_milestone && (
                          <p className="mt-1 flex items-center gap-1.5"><Diamond size={11} className={clsx("shrink-0", o.next_milestone_date! < today ? "text-rose-ink" : "text-mute")} />
                            <span className="sr-only">{t("Next milestone")}: </span><span className="line-clamp-1 break-all">{o.next_milestone}</span>
                            <span className={clsx("whitespace-nowrap", o.next_milestone_date! < today ? "font-semibold text-rose-ink" : "text-mute")}>{shortDate(o.next_milestone_date!)}</span></p>
                        )}
                      </td>
                      <td className="px-3 py-3">
                        <div className="mb-1 flex justify-between gap-2 text-[11.5px] text-mute tabular"><span>{o?.total_tasks ? t("{done}/{n} tasks", { done: o.done_tasks, n: o.total_tasks }) : t("No tasks")}</span><span>{Math.round(ratio * 100)}%</span></div>
                        <Bar ratio={ratio} label={t("Progress of {title}", { title: p.title })} />
                        {!!o?.overdue_tasks && <p className="mt-1 text-[11.5px] text-rose-ink">{t("{n} overdue", { n: o.overdue_tasks })}</p>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 text-right tabular">
                        <HoursCell logged={spent} planned={o?.planned_hours} estimate={o?.estimate_hours} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
    </Page>
  );
}

/** Logged hours over the planned ones; the plan's estimate underneath. */
export function HoursCell({ logged, planned, estimate }: { logged: number; planned?: number; estimate?: number }) {
  const h = Math.round(logged / 6) / 10;
  const over = !!planned && h > planned;
  return (
    <span className="inline-flex flex-col items-end" title={t("Logged / planned in tasks · estimated in the plan")}>
      <span><span className={clsx("font-medium", over ? "text-rose-ink" : "text-fg")}>{h}</span><span className="text-mute"> / {planned != null ? Math.round(planned) : "—"} h</span></span>
      <span className="text-[11.5px] text-mute">{estimate ? t("plan {n} h", { n: Math.round(estimate) }) : t("no plan")}</span>
    </span>
  );
}
