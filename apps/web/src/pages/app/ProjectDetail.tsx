import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Arrow, Check, Sparkle, X } from "../../components/icons";
import { AiBadge, Avatar, ErrorNote, Page, PriorityTag, Spinner, Split, useToast } from "../../components/ui";
import { COLUMNS, useLive, usePeople } from "../../lib/data";
import { locale, t, usePrefs } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api, errorText, supabase } from "../../lib/supabase";
import type { Analysis, Project, Task } from "../../lib/types";
import { TaskBoard } from "./Board";
import { PROJECT_STATUS, ProjectStatusPill } from "./Projects";
import { useOverview, useTasks, type ProjectLite, type WorkProjectStatus } from "../../features/work/data";
import { FilterBar, useFilters } from "../../features/work/Filters";
import { applyFilters } from "../../features/work/lib";
import { ListView } from "../../features/work/ListView";
import { MilestonesTab, ProjectOverview } from "../../features/work/ProjectWork";
import { TaskDrawerHost } from "../../features/work/TaskDrawer";
import { TimelineView } from "../../features/work/TimelineView";
import { HealthPill } from "../../features/work/ui";

type FullProject = Omit<Project, "status"> & { status: WorkProjectStatus; start_date: string | null; target_date: string | null; health_override: ProjectLite["health_override"]; health_note: string | null };
const RUNNING: WorkProjectStatus[] = ["approved", "in_progress", "on_hold", "done", "cancelled"];

function Mermaid({ code }: { code: string }) {
  const id = useId().replace(/:/g, "");
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const dark = usePrefs().theme === "dark";
  useEffect(() => {
    let live = true;
    setSvg(null); setFailed(false);
    import("mermaid").then(async ({ default: m }) => {
      m.initialize({ startOnLoad: false, theme: "base", securityLevel: "strict", themeVariables: dark
        ? { primaryColor: "#111b2a", primaryBorderColor: "#e8ecf2", primaryTextColor: "#e8ecf2", lineColor: "#9aa6ba", fontFamily: "Instrument Sans, ui-sans-serif, system-ui, sans-serif" }
        : { primaryColor: "#ffffff", primaryBorderColor: "#0e1a2b", primaryTextColor: "#0e1a2b", lineColor: "#5b6576", fontFamily: "Instrument Sans, ui-sans-serif, system-ui, sans-serif" }, htmlLabels: false } as Parameters<typeof m.initialize>[0]); // SVG labels: the diagram is shown as an <img>, where HTML labels do not render
      try {
        const { svg } = await m.render(`m${id}`, code);
        if (live) setSvg(svg);
      } catch { if (live) setFailed(true); }
    });
    return () => { live = false; };
  }, [code, id, dark]);
  if (failed) return <pre className="overflow-x-auto rounded-xl bg-fg/[.04] p-4 font-mono text-[12.5px] text-mute">{code}</pre>;
  if (!svg) return <div className="skeleton h-48" />;
  // an <img> never executes scripts, whatever ends up in the diagram source
  return <img className="mx-auto max-w-full" alt={t("Diagram of the core entities")} src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`} />;
}

function Assistant({ project, onDone }: { project: Pick<Project, "id" | "ai_analysis">; onDone: () => void }) {
  const toast = useToast();
  const [questions, setQuestions] = useState<string[] | null>(null);
  const [answers, setAnswers] = useState<string[]>([]);
  const [source, setSource] = useState<string>();
  const clarify = useMutation({
    mutationFn: () => api<{ questions: string[]; source: string }>(`/ai/projects/${project.id}/clarify`),
    onSuccess: (r) => { setQuestions(r.questions); setAnswers(r.questions.map(() => "")); setSource(r.source); },
    onError: (e) => toast(e.message, "bad"),
  });
  const analyze = useMutation({
    mutationFn: () => api<Analysis>(`/ai/projects/${project.id}/analyze`, { answers: (questions ?? []).map((q, i) => ({ q, a: answers[i] ?? "" })).filter((x) => x.a.trim()) }),
    onSuccess: () => { onDone(); toast(t("Plan drafted. Review it, then send it for approval.")); },
    onError: (e) => toast(e.message, "bad"),
  });
  useEffect(() => { if (!project.ai_analysis && !questions && !clarify.isPending) clarify.mutate(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section className="card mt-6 overflow-hidden" aria-label={t("Project assistant")}>
      <div className="flex items-center gap-3 border-b border-line px-6 py-4">
        <span className="grid size-8 place-items-center rounded-full bg-ink text-on-ink"><Sparkle size={15} /></span>
        <div><p className="text-[14px] font-medium">{t("Project assistant")}</p><p className="text-[12px] text-mute">{t("Step 2 of 3 · a few questions so the plan fits")}</p></div>
        {source && <span className="ml-auto"><AiBadge source={source} /></span>}
      </div>
      <div className="space-y-5 p-6">
        {clarify.isPending && <p className="flex items-center gap-2 text-[13.5px] text-mute"><Spinner size={12} /> {t("Reading your brief…")}</p>}
        {questions?.map((q, i) => (
          <div key={q} className="animate-rise" style={{ animationDelay: `${i * 0.08}s` }}>
            <label htmlFor={`q${i}`} className="mb-2 flex gap-3 text-[15px]"><span className="serif-em text-[20px] leading-none text-mute">{i + 1}</span>{q}</label>
            <textarea id={`q${i}`} className="field min-h-[72px] resize-y text-[13.5px]" placeholder={t("Your answer (optional)")} maxLength={2000}
              value={answers[i] ?? ""} onChange={(e) => setAnswers((a) => a.map((x, j) => (j === i ? e.target.value : x)))} />
          </div>
        ))}
        {questions && (
          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-5">
            <span className="mr-auto text-[12px] text-dim">{t("Unanswered questions are fine; the AI will state its assumptions.")}</span>
            <button className="btn btn-solid h-11 px-5" onClick={() => analyze.mutate()} disabled={analyze.isPending}>
              {analyze.isPending ? <><Spinner /> {t("Drafting the plan…")}</> : <><Sparkle size={14} /> {project.ai_analysis ? t("Redraft the plan") : t("Draft the plan")}</>}
            </button>
          </div>
        )}
      </div>
    </section>
  );
}

function PlanSections({ a, tasks }: { a: Analysis; tasks: Task[] }) {
  return (
    <div className="mt-8 space-y-4">
      <section className="card p-6">
        <div className="mb-3 flex flex-wrap items-center gap-3"><h2 className="text-[16px] font-medium">{t("Plan drafted by ProjectFlow")}</h2><AiBadge source={a.source} confidence={a.confidence} /></div>
        <p className="text-[15px] leading-relaxed">{a.summary}</p>
      </section>
      <section className="card p-6">
        <h2 className="mb-2 text-[16px] font-medium">{tasks.length ? t("Tasks on the board") : t("Task breakdown")}</h2>
        <ul>
          {(tasks.length ? tasks.map((t) => ({ title: t.title, estimate_hours: t.estimate_hours ?? 0, priority: t.priority, status: t.status })) : a.tasks.map((t) => ({ ...t, status: undefined }))).map((t, i) => (
            <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-line py-3 text-[14.5px] first:border-0">
              <span className="w-6 text-[13px] text-mute tabular">{i + 1}</span>
              <span className="min-w-0 flex-1">{t.title}</span>
              {t.status && <span className="flex items-center gap-1.5 text-[12.5px] text-mute"><span className="size-1.5 rounded-full" style={{ background: COLUMNS.find((c) => c.id === t.status)?.tone }} />{COLUMNS.find((c) => c.id === t.status)?.label}</span>}
              <PriorityTag priority={t.priority} />
              <span className="rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12px] font-medium tabular">{t.estimate_hours} h</span>
            </li>
          ))}
        </ul>
      </section>
      <div className="grid gap-4 2xl:grid-cols-2">
        <section className="card p-6">
          <h2 className="mb-3 text-[16px] font-medium">{t("Modules")}</h2>
          <ul className="space-y-3">{a.modules.map((m) => <li key={m.name}><p className="text-[14.5px] font-medium">{m.name}</p><p className="text-[13.5px] text-mute">{m.description}</p></li>)}</ul>
        </section>
        {a.uml && <section className="card p-6"><h2 className="mb-3 text-[16px] font-medium">{t("Core entities")}</h2><Mermaid code={a.uml} /></section>}
      </div>
    </div>
  );
}

export default function ProjectDetail() {
  const { id = "" } = useParams();
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const nav = useNavigate();
  const { data: people } = usePeople(me.orgId);
  const key = ["project", id];
  useLive("projects", [key], `id=eq.${id}`);
  useLive("tasks", [["project-tasks", id]], `project_id=eq.${id}`);
  const [comment, setComment] = useState("");
  const [showAssistant, setShowAssistant] = useState(false);

  const { data: p, isPending } = useQuery({
    queryKey: key,
    queryFn: async () => (await supabase.from("projects").select("*").eq("id", id).maybeSingle()).data as FullProject | null,
  });
  const { data: tasks = [] } = useQuery({
    queryKey: ["project-tasks", id],
    queryFn: async () => (await supabase.from("tasks").select("*").eq("project_id", id).order("rank")).data as Task[],
  });

  const decide = useMutation({
    mutationFn: async (to: "in_review" | "changes_requested" | "rejected" | "start") => {
      if (to === "start") {
        const { data, error } = await supabase.rpc("start_project", { p_project: id });
        if (error) throw new Error(errorText(error));
        return t("Approved. {n} tasks added to the board.", { n: data as number });
      }
      const { error } = await supabase.from("projects").update({ status: to, ...(to !== "in_review" ? { decision_comment: comment.trim() || null } : {}) }).eq("id", id);
      if (error) throw new Error(errorText(error));
      return to === "in_review" ? t("Sent to your managers for approval.") : t("Decision sent to the project owner.");
    },
    onSuccess: (msg) => {
      toast(msg);
      for (const k of [key, ["projects"], ["tasks"], ["project-tasks", id]]) qc.invalidateQueries({ queryKey: k });
    },
    onError: (e) => toast(e.message, "bad"),
  });
  const remove = useMutation({
    mutationFn: async () => { const { error } = await supabase.from("projects").delete().eq("id", id); if (error) throw new Error(errorText(error)); },
    onSuccess: () => { toast(t("Project deleted")); nav("/app/projects"); },
    onError: (e) => toast(e.message, "bad"),
  });

  if (isPending) return <Page><div className="space-y-3"><div className="skeleton h-10 w-1/2" /><div className="skeleton h-80" /></div></Page>;
  if (!p) return <Page><div className="card p-10 text-center"><p className="font-medium">{t("This project doesn't exist or you can't see it.")}</p><Link to="/app/projects" className="btn btn-ghost mt-5">{t("Back to projects")}</Link></div></Page>;

  if (RUNNING.includes(p.status)) return <RunningProject p={p} tasks={tasks} />;

  const a = p.ai_analysis;
  const owner = people?.get(p.owner_id);
  const isOwner = p.owner_id === me.id;
  const editable = isOwner && (p.status === "draft" || p.status === "changes_requested");
  const hours = a?.tasks.reduce((s, t) => s + t.estimate_hours, 0) ?? 0;

  const decision = p.status === "in_review" && me.isLead;
  const rail = (
    <>
      {decision ? (
        <section aria-label={t("Your decision")}>
          <p className="eyebrow mb-1">{t("Your decision")}</p>
          <h2 className="text-[24px] font-medium tracking-[-0.03em]">{t("Approve this plan?")}</h2>
          <p className="mt-1 text-[14px] text-mute">{t("Approving creates every task on the team board.")}</p>
        </section>
      ) : (
        <>
          <p className="eyebrow mb-1">{t("Status")}</p>
          <h2 className="text-[24px] font-medium tracking-[-0.03em]">{(PROJECT_STATUS[p.status] ?? PROJECT_STATUS.draft).label}</h2>
        </>
      )}
      {p.decision_comment && (p.status === "changes_requested" || p.status === "rejected") && (
        <p className="mt-4 rounded-xl bg-fg/[.06] p-4 text-[14px]"><span className="text-mute">{t("Manager feedback:")} </span>{p.decision_comment}</p>
      )}
      {a && (
        <dl className="mt-5 grid grid-cols-3 gap-2 text-center">
          {[[t("Tasks"), String(a.tasks.length)], [t("Effort"), `${Math.round(hours)} h`], [t("Days"), `≈ ${p.estimated_days ?? "—"}`]].map(([l, v]) => (
            <div key={l} className="rounded-xl bg-fg/[.06] px-2 py-3"><dt className="text-[12px] text-mute">{l}</dt><dd className="mt-0.5 text-[20px] font-medium tabular">{v}</dd></div>
          ))}
        </dl>
      )}
      {a && a.risks.length > 0 && (
        <section className="mt-6" aria-label={t("Risks")}>
          <p className="eyebrow mb-1">{t("Risks")}</p>
          <ul>
            {a.risks.map((r) => (
              <li key={r.title} className="flex gap-3 border-b border-line py-3 text-[14px]">
                <i className="mt-[7px] size-2 shrink-0 rounded-full bg-rose" aria-hidden />
                <span>{r.title}<span className="block text-[13px] text-mute">{r.mitigation}</span></span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {!a && <p className="mt-4 text-[14px] text-mute">{t("No plan yet: the owner drafts one with the project assistant before sending it for review.")}</p>}
      {decision && (
        <div className="mt-6">
          <label htmlFor="decision-comment" className="eyebrow mb-2 block">{t("Comment for {name}", { name: owner?.full_name.split(" ")[0] ?? t("the owner") })}</label>
          <textarea id="decision-comment" className="field min-h-[96px] text-[14.5px]" placeholder={t("Required to reject or request changes")} value={comment} onChange={(e) => setComment(e.target.value)} maxLength={2000} />
          <div className="mt-3 flex flex-wrap gap-2">
            <button className="btn btn-rose" onClick={() => decide.mutate("start")} disabled={decide.isPending}><Check size={15} /> {t("Approve and create tasks")}</button>
            <button className="btn btn-ghost" onClick={() => decide.mutate("changes_requested")} disabled={decide.isPending || !comment.trim()}>{t("Request changes")}</button>
            <button className="btn btn-quiet" onClick={() => decide.mutate("rejected")} disabled={decide.isPending || !comment.trim()}><X size={14} /> {t("Reject")}</button>
          </div>
          <div className="mt-3"><ErrorNote error={decide.error} /></div>
        </div>
      )}
    </>
  );

  return (
    <Split railLabel={decision ? t("Your decision") : t("Project status and risks")} rail={rail}>
      <nav className="mb-4 text-[13px] text-mute" aria-label={t("Breadcrumb")}><Link to="/app/projects" className="hover:text-fg hover:underline">{t("Projects")}</Link> / {p.title}</nav>
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-3xl animate-rise">
          <div className="mb-3 flex items-center gap-3"><ProjectStatusPill status={p.status} />{p.domain && <span className="text-[13px] text-mute">{p.domain}</span>}</div>
          <h1 className="text-[clamp(28px,3.2vw,38px)] font-medium leading-[1.08] tracking-[-0.04em]">{p.title}</h1>
          <p className="mt-2 flex items-center gap-2 text-[13.5px] text-mute"><Avatar name={owner?.full_name} color={owner?.avatar_color} size={20} /> {t("Submitted by {name}", { name: owner?.full_name ?? "—" })}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {editable && a && <button className="btn btn-ghost" onClick={() => setShowAssistant((s) => !s)}><Sparkle size={14} /> {showAssistant ? t("Hide assistant") : t("Rework with AI")}</button>}
          {editable && a && <button className="btn btn-rose" onClick={() => decide.mutate("in_review")} disabled={decide.isPending}>{t("Send for approval")} <Arrow size={15} /></button>}
          {editable && <button className="btn btn-quiet" onClick={() => confirm(t("Delete “{title}”? This can't be undone.", { title: p.title })) && remove.mutate()}>{t("Delete")}</button>}
        </div>
      </header>
      <blockquote className="serif-em mt-6 max-w-3xl text-[22px] leading-[1.4] text-fg/85">“{p.description}”</blockquote>

      {editable && (!a || showAssistant) && <Assistant project={p} onDone={() => { setShowAssistant(false); qc.invalidateQueries({ queryKey: key }); }} />}

      {a && <PlanSections a={a} tasks={tasks} />}
    </Split>
  );
}

const TABS = ["overview", "tasks", "board", "timeline", "milestones", "plan"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, () => string> = {
  overview: () => t("Overview"), tasks: () => t("Tasks"), board: () => t("Board"), timeline: () => t("Timeline"), milestones: () => t("Milestones"), plan: () => t("Plan"),
};

/** Approved and later: the project is run from tabs; the review rail is no longer needed. */
function RunningProject({ p, tasks: planTasks }: { p: FullProject; tasks: Task[] }) {
  const me = useMe();
  const { data: people } = usePeople(me.orgId);
  const { data: overview } = useOverview(me.orgId);
  const { data: all, isPending } = useTasks(me.orgId);
  const [sp, setSp] = useSearchParams();
  const [filters] = useFilters();
  const tab: Tab = (TABS as readonly string[]).includes(sp.get("tab") ?? "") ? (sp.get("tab") as Tab) : "overview";
  const setTab = (x: string) => setSp((prev) => { const n = new URLSearchParams(prev); if (x === "overview") n.delete("tab"); else n.set("tab", x); return n; }, { replace: true });
  const tabsRef = useRef<HTMLDivElement>(null);
  const mine = useMemo(() => (all ?? []).filter((x) => x.project_id === p.id), [all, p.id]);
  const shown = useMemo(() => applyFilters(mine, { ...filters, project: undefined, ...(tab === "board" ? { status: undefined } : {}) }, me.id), [mine, filters, me.id, tab]);
  const o = overview?.get(p.id);
  const owner = people?.get(p.owner_id);
  const lite: ProjectLite = { id: p.id, title: p.title, status: p.status, owner_id: p.owner_id, start_date: p.start_date, target_date: p.target_date, domain: p.domain, health_override: p.health_override, health_note: p.health_note, created_at: p.created_at };

  const onTabKey = (e: KeyboardEvent) => {
    const i = TABS.indexOf(tab);
    const next = e.key === "ArrowRight" ? TABS[(i + 1) % TABS.length] : e.key === "ArrowLeft" ? TABS[(i - 1 + TABS.length) % TABS.length] : e.key === "Home" ? TABS[0] : e.key === "End" ? TABS[TABS.length - 1] : null;
    if (!next) return;
    e.preventDefault();
    setTab(next);
    requestAnimationFrame(() => tabsRef.current?.querySelector<HTMLElement>(`[data-tab="${next}"]`)?.focus());
  };

  return (
    <Page wide>
      <nav className="mb-4 text-[13px] text-mute" aria-label={t("Breadcrumb")}><Link to="/app/projects" className="hover:text-fg hover:underline">{t("Projects")}</Link> / {p.title}</nav>
      <header className="mb-6 animate-rise">
        <div className="mb-3 flex flex-wrap items-center gap-2"><ProjectStatusPill status={p.status} /><HealthPill health={o?.health} overridden={!!p.health_override} />{p.domain && <span className="text-[13px] text-mute">{p.domain}</span>}</div>
        <h1 className="text-[clamp(26px,3vw,36px)] font-medium leading-[1.08] tracking-[-0.04em]">{p.title}</h1>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-[13.5px] text-mute">
          <Avatar name={owner?.full_name} color={owner?.avatar_color} size={20} /> {owner?.full_name ?? "—"}
          {(p.start_date || p.target_date) && <span className="tabular">· {p.start_date ? new Date(`${p.start_date}T00:00`).toLocaleDateString(locale(), { day: "numeric", month: "short" }) : "—"} → {p.target_date ? new Date(`${p.target_date}T00:00`).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" }) : "—"}</span>}
        </p>
      </header>

      <div ref={tabsRef} role="tablist" aria-label={t("Project sections")} onKeyDown={onTabKey} className="-mx-4 mb-6 flex gap-1 overflow-x-auto border-b border-line px-4 md:mx-0 md:px-0">
        {TABS.map((x) => (
          <button key={x} data-tab={x} role="tab" id={`tab-${x}`} aria-selected={tab === x} aria-controls={`panel-${x}`} tabIndex={tab === x ? 0 : -1} onClick={() => setTab(x)}
            className={clsx("-mb-px whitespace-nowrap border-b-2 px-3 py-2.5 text-[13.5px] font-medium", tab === x ? "border-rose text-fg" : "border-transparent text-mute hover:text-fg")}>
            {TAB_LABEL[x]()}
            {x === "tasks" && <span className="ml-1.5 tabular text-dim">{mine.length}</span>}
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`}>
        {tab === "overview" && <ProjectOverview project={{ ...lite, description: p.description }} overview={o} onOpenTab={setTab} />}
        {(tab === "tasks" || tab === "board" || tab === "timeline") && <FilterBar hide={tab === "board" ? ["project", "status"] : ["project"]} />}
        {tab === "tasks" && (isPending ? <div className="skeleton h-80" /> : <ListView tasks={shown} projectId={p.id} showProject={false} />)}
        {tab === "board" && <TaskBoard tasks={shown} projectId={p.id} loading={isPending} />}
        {tab === "timeline" && (isPending ? <div className="skeleton h-80" /> : <TimelineView tasks={shown} projectId={p.id} />)}
        {tab === "milestones" && <MilestonesTab project={lite} />}
        {tab === "plan" && (p.ai_analysis
          ? <><blockquote className="serif-em max-w-3xl text-[20px] leading-[1.4] text-fg/85">“{p.description}”</blockquote><PlanSections a={p.ai_analysis} tasks={planTasks} /></>
          : <p className="card p-8 text-center text-[13.5px] text-mute">{t("This project was started without an AI plan.")}</p>)}
      </div>
      <TaskDrawerHost />
    </Page>
  );
}
