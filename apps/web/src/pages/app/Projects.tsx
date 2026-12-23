import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Arrow, Plus } from "../../components/icons";
import { Avatar, Empty, ErrorNote, Page, PageHeader, QueryError, Spinner } from "../../components/ui";
import { ago, useLive, usePeople } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import type { Project } from "../../lib/types";
import { useOverview, type WorkProjectStatus } from "../../features/work/data";
import { HealthPill } from "../../features/work/ui";

export const PROJECT_STATUS: Record<WorkProjectStatus, { label: string; tone: string }> = {
  draft: { get label() { return t("Draft"); }, tone: "#a0a8b5" },
  in_review: { get label() { return t("In review"); }, tone: "#e0a13a" },
  changes_requested: { get label() { return t("Changes requested"); }, tone: "#b07cc6" },
  approved: { get label() { return t("Approved"); }, tone: "#7f9ccf" },
  rejected: { get label() { return t("Rejected"); }, tone: "#ff4f6d" },
  in_progress: { get label() { return t("In progress"); }, tone: "#3e6fd8" },
  done: { get label() { return t("Done"); }, tone: "#1fa86b" },
  on_hold: { get label() { return t("On hold"); }, tone: "#a0a8b5" },
  cancelled: { get label() { return t("Cancelled"); }, tone: "#b8bfcb" },
};

export function ProjectStatusPill({ status }: { status: WorkProjectStatus }) {
  const s = PROJECT_STATUS[status] ?? PROJECT_STATUS.draft;
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12px] font-medium"><span className="size-1.5 rounded-full" style={{ background: s.tone }} />{s.label}</span>;
}

export default function Projects() {
  const me = useMe();
  const { data: people } = usePeople(me.orgId);
  const { data: overview } = useOverview(me.orgId);
  useLive("projects", [["projects", me.orgId]], `org_id=eq.${me.orgId}`);
  // task counts come from project_overview (RLS applies, one row per project), not from embedding every task
  const { data = [], isPending, isError, error, refetch } = useQuery({
    queryKey: ["projects", me.orgId],
    queryFn: async () => {
      const { data, error } = await supabase.from("projects").select("*").eq("org_id", me.orgId).order("created_at", { ascending: false });
      if (error) throw error;
      return data as (Omit<Project, "status"> & { status: WorkProjectStatus })[];
    },
  });

  return (
    <Page>
      <PageHeader eyebrow={t("Projects")} title={t("From brief")} accent={t("to backlog.")}
        actions={<Link to="/app/projects/new" className="btn btn-rose"><Plus size={15} /> {t("New project")}</Link>}>
        {t("Describe an idea, let the AI draft the plan, send it for approval.")}
      </PageHeader>
      {isError ? <QueryError error={error} onRetry={() => refetch()} />
        : isPending ? <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-52" />)}</div>
        : data.length === 0 ? <Empty title={t("No projects yet")} action={<Link to="/app/projects/new" className="btn btn-ghost">{t("Start one")}</Link>}>{t("Your first brief takes about two minutes.")}</Empty>
        : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {data.map((p, i) => {
              const o = overview?.get(p.id);
              const total = o?.total_tasks ?? 0, done = o?.done_tasks ?? 0;
              const pct = total ? done / total : 0;
              const owner = people?.get(p.owner_id);
              return (
                <Link key={p.id} to={`/app/projects/${p.id}`} className="card group flex animate-rise flex-col p-6 transition-colors hover:border-line-strong" style={{ animationDelay: `${i * 0.05}s` }}>
                  <div className="mb-5 flex items-center gap-2"><ProjectStatusPill status={p.status} />{o?.health && <HealthPill health={o.health} />}<span className="ml-auto text-[11.5px] text-dim">{ago(p.created_at)}</span></div>
                  <h2 className="text-[18px] font-medium tracking-[-0.025em]">{p.title}</h2>
                  <p className="mt-1.5 line-clamp-2 text-[13px] text-mute">{p.description}</p>
                  <div className="mt-auto pt-6">
                    <div className="mb-2 flex justify-between text-[11.5px] text-dim"><span>{total ? t("{done}/{n} tasks", { done, n: total }) : p.estimated_days ? t("≈ {n} days", { n: p.estimated_days }) : t("Not planned yet")}</span><span className="tabular">{Math.round(pct * 100)}%</span></div>
                    <div className="h-1 rounded-full bg-fg/[.06]"><div className="h-full rounded-full bg-ink" style={{ width: `${pct * 100}%` }} /></div>
                    <div className="mt-4 flex items-center gap-2 text-[12px] text-mute"><Avatar name={owner?.full_name} color={owner?.avatar_color} size={20} />{owner?.full_name}<Arrow size={13} className="ml-auto text-dim transition-transform group-hover:translate-x-0.5 group-hover:text-fg" /></div>
                  </div>
                </Link>
              );
            })}
          </div>
        )}
    </Page>
  );
}

export function ProjectNew() {
  const me = useMe();
  const nav = useNavigate();
  const [title, setTitle] = useState("");
  const [domain, setDomain] = useState("");
  const [description, setDescription] = useState("");
  const create = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.from("projects").insert({ org_id: me.orgId, owner_id: me.id, title: title.trim(), domain: domain.trim() || null, description: description.trim() }).select("id").single();
      if (error) throw new Error(errorText(error));
      return data.id as string;
    },
    onSuccess: (id) => nav(`/app/projects/${id}`),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); create.mutate(); };
  return (
    <Page>
      <PageHeader eyebrow={t("New project · step 1 of 3")} title={t("What do you")} accent={t("want to build?")}>{t("Plain language is perfect. Next, the AI asks a few questions and drafts the plan.")}</PageHeader>
      <form onSubmit={submit} className="card max-w-3xl space-y-5 p-6 md:p-8">
        <div className="grid gap-5 md:grid-cols-[2fr_1fr]">
          <div><label htmlFor="pt" className="label">{t("Project name")}</label><input id="pt" className="field" required minLength={3} maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t("Supplier self-service portal")} /></div>
          <div><label htmlFor="pd" className="label">{t("Business area")}</label><input id="pd" className="field" value={domain} maxLength={80} onChange={(e) => setDomain(e.target.value)} placeholder={t("Finance")} /></div>
        </div>
        <div>
          <label htmlFor="pdesc" className="label">{t("The brief")}</label>
          <textarea id="pdesc" className="field min-h-[220px] resize-y leading-relaxed" required minLength={30} maxLength={20000} value={description} onChange={(e) => setDescription(e.target.value)}
            placeholder={t("Who is it for, what problem does it solve, what must it connect to, any deadline or constraint…")} />
          <p className="mt-1.5 text-[11.5px] text-dim">{description.trim().length < 30 ? t("{n} more characters to go", { n: 30 - description.trim().length }) : t("Great, that's enough to start.")}</p>
        </div>
        <ErrorNote error={create.error} />
        <div className="flex justify-end"><button className="btn btn-rose h-11 px-5" disabled={create.isPending || title.trim().length < 3 || description.trim().length < 30}>{create.isPending ? <Spinner /> : <>{t("Continue")} <Arrow size={15} /></>}</button></div>
      </form>
    </Page>
  );
}
