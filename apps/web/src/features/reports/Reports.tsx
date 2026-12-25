import clsx from "clsx";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Empty, ErrorNote, Page, PageHeader, QueryError, Spinner, useConfirm, useToast } from "../../components/ui";
import { PRIORITY, usePeople, type Person } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import type { Priority } from "../../lib/types";
import { InsightLine } from "./charts";
import { useFilterOptions, useReport, useViewActions, useViews, type SavedView } from "./data";
import { AgentsView, DeskView } from "./Desk";
import { FILTER_KEYS, PRESETS, REPORT_FILTERS, deltaOf, fmtDay, fmtHoursNum, fmtMin, fmtNum, fmtPct, headline, insight, presetLabel,
  rangeOf, type FilterKey, type Filters, type Preset, type ReportKind } from "./lib";
import { ProjectsView } from "./Projects";
import { HeatmapView, TimeView, weekdayName } from "./TimeAndArrivals";
import "./print.css";

type Tab = "overview" | ReportKind;
export const REPORT_LABEL: Record<ReportKind, () => string> = {
  desk: () => t("Service desk"), agents: () => t("Agents"), projects: () => t("Projects"), time: () => t("Time"), heatmap: () => t("Arrivals"),
};

const readFilters = (p: URLSearchParams): Filters => Object.fromEntries(FILTER_KEYS.flatMap((k) => (p.get(k) ? [[k, p.get(k)!]] : [])));

export default function Reports() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const tabs: { id: Tab; label: string }[] = [
    { id: "overview", label: t("Overview") },
    { id: "desk", label: REPORT_LABEL.desk() },
    ...(me.isLead ? [{ id: "agents" as const, label: REPORT_LABEL.agents() }] : []),
    { id: "projects", label: REPORT_LABEL.projects() },
    { id: "time", label: REPORT_LABEL.time() },
    { id: "heatmap", label: REPORT_LABEL.heatmap() },
  ];
  const tab = tabs.find((x) => x.id === params.get("r"))?.id ?? "overview";
  const filters = readFilters(params);
  const setFilters = (next: Filters, report: Tab = tab) => setParams(() => {
    const n = new URLSearchParams({ r: report });
    for (const k of FILTER_KEYS) if (next[k]) n.set(k, next[k]!);
    return n;
  }, { replace: true });
  const people = usePeople(me.orgId).data;
  const [saving, setSaving] = useState(false);

  if (!me.isStaff) return <Page><Empty title={t("Reports are for the support team")}>{t("Your requests and their status are on your overview.")}</Empty></Page>;
  const range = rangeOf(filters);

  return (
    <Page wide>
      <div className="reports-page">
        <PageHeader eyebrow={t("Reports")} title={t("How the work is")} accent={t("going")}
          actions={tab !== "overview" && <>
            <button className="btn btn-ghost btn-sm" onClick={() => setSaving(true)}>{t("Save view")}</button>
            <button className="btn btn-ghost btn-sm" onClick={() => print()}>{t("Print / Save as PDF")}</button>
          </>}>
          {t("Trends, service levels and where time goes, with the table behind every chart.")}
        </PageHeader>

        <div className="no-print mb-5 flex w-fit max-w-full overflow-x-auto rounded-full border border-line bg-surface p-0.5" role="tablist" aria-label={t("Reports")}
          onKeyDown={(e) => {
            const i = tabs.findIndex((x) => x.id === tab);
            const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : null;
            if (j == null) return;
            const next = tabs[(j + tabs.length) % tabs.length]!;
            setFilters(filters, next.id);
            (e.currentTarget.querySelector(`#rtab-${next.id}`) as HTMLElement | null)?.focus();
          }}>
          {tabs.map((x) => (
            <button key={x.id} id={`rtab-${x.id}`} role="tab" aria-selected={tab === x.id} aria-controls="report-panel" tabIndex={tab === x.id ? 0 : -1}
              onClick={() => setFilters(filters, x.id)}
              className={clsx("whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13.5px] font-medium", tab === x.id ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
              {x.label}
            </button>
          ))}
        </div>

        <div id="report-panel" role="tabpanel" aria-labelledby={`rtab-${tab}`}>
          {tab === "overview" ? <Overview people={people} /> : <>
            <PrintHeader report={tab} filters={filters} range={range} people={people} />
            <FilterBar report={tab} filters={filters} onChange={(f) => setFilters(f)} people={people} />
            <ReportBody report={tab} filters={filters} range={range} people={people} />
          </>}
        </div>
        {saving && tab !== "overview" && <SaveDialog report={tab} filters={filters} onClose={() => setSaving(false)} />}
      </div>
    </Page>
  );
}

function ReportBody({ report, filters, range, people }: { report: ReportKind; filters: Filters; range: { from: string; to: string }; people?: Map<string, Person> }) {
  const me = useMe();
  const q = useReport(report, me.orgId, filters);
  if (q.error) return <QueryError error={q.error} onRetry={() => q.refetch()} />;
  if (q.isPending) return <div className="grid gap-3">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-40" />)}</div>;
  const d = q.data;
  if (!d) return <Empty title={t("Nothing to show")} />;
  // refetch keeps the frame: the previous render stays, dimmed
  return (
    <div className={clsx("transition-opacity", q.isPlaceholderData && "opacity-60")} aria-busy={q.isFetching}>
      {report === "desk" && <DeskView r={d as never} range={range} lead={me.isLead} people={people} />}
      {report === "agents" && <AgentsView rows={d as never} range={range} people={people} />}
      {report === "projects" && <ProjectsView r={d as never} range={range} />}
      {report === "time" && <TimeView r={d as never} range={range} lead={me.isLead} people={people} />}
      {report === "heatmap" && <HeatmapView r={d as never} range={range} />}
    </div>
  );
}

// ─── filters: one row above everything they scope, the date range first
const FILTER_LABEL: Record<Exclude<FilterKey, "preset" | "from" | "to">, () => string> = {
  application: () => t("Application"), type: () => t("Intervention type"), priority: () => t("Priority"), team: () => t("Team"),
  project: () => t("Project"), user: () => t("Person"),
};

function useOptions(people?: Map<string, Person>) {
  const me = useMe();
  const o = useFilterOptions(me.orgId).data;
  return (k: Exclude<FilterKey, "preset" | "from" | "to">): { id: string; name: string }[] => {
    if (k === "priority") return (["critical", "high", "normal", "low"] as Priority[]).map((p) => ({ id: p, name: PRIORITY[p].label }));
    if (k === "user") return [...(people?.values() ?? [])].filter((p) => p.role !== "requester").map((p) => ({ id: p.id, name: p.full_name })).sort((a, b) => a.name.localeCompare(b.name));
    if (k === "project") return (o?.projects ?? []).map((p) => ({ id: p.id, name: p.title }));
    return (({ application: o?.apps, type: o?.types, team: o?.teams })[k] ?? []) as { id: string; name: string }[];
  };
}

function FilterBar({ report, filters, onChange, people }: { report: ReportKind; filters: Filters; onChange: (f: Filters) => void; people?: Map<string, Person> }) {
  const me = useMe();
  const options = useOptions(people);
  const preset = (PRESETS as readonly string[]).includes(filters.preset ?? "") ? (filters.preset as Preset) : "30d";
  const range = rangeOf(filters);
  const dims = REPORT_FILTERS[report].filter((k) => k !== "user" || me.isLead) as Exclude<FilterKey, "preset" | "from" | "to">[];
  const set = (k: FilterKey, v: string) => onChange({ ...filters, [k]: v || undefined });
  const count = dims.filter((k) => filters[k]).length;
  const [open, setOpen] = useState(false); // phones: the dimension filters fold behind a "Filters" button
  const id = useId();
  return (
    <div className="no-print mb-4 flex flex-wrap items-end gap-3">
      <label className="min-w-[150px] flex-1 sm:flex-none">
        <span className="label !text-[12.5px] !text-mute">{t("Period")}</span>
        <select className="field !py-2" value={preset} onChange={(e) => onChange({ ...filters, preset: e.target.value, ...(e.target.value === "custom" ? range : { from: undefined, to: undefined }) })}>
          {PRESETS.map((p) => <option key={p} value={p}>{presetLabel(p)}</option>)}
        </select>
      </label>
      {preset === "custom" && <>
        <label><span className="label !text-[12.5px] !text-mute">{t("From")}</span>
          <input type="date" className="field !py-2" value={range.from} max={range.to} onChange={(e) => e.target.value && set("from", e.target.value)} /></label>
        <label><span className="label !text-[12.5px] !text-mute">{t("To")}</span>
          <input type="date" className="field !py-2" value={range.to} min={range.from} onChange={(e) => e.target.value && set("to", e.target.value)} /></label>
      </>}
      {dims.length > 0 && (
        <button type="button" className="btn btn-ghost btn-sm mb-1 sm:hidden" aria-expanded={open} aria-controls={`${id}-more`} onClick={() => setOpen((o) => !o)}>
          {t("Filters")}
          {count > 0 && <span className="grid min-w-5 place-items-center rounded-full bg-ink px-1 text-[11px] tabular text-on-ink" aria-label={t("Active filters: {n}", { n: count })}>{count}</span>}
        </button>
      )}
      <div id={`${id}-more`} className={clsx("w-full flex-wrap items-end gap-3 sm:contents", open ? "flex" : "hidden")}>
      {dims.map((k) => (
        <label key={k} className="min-w-[150px] max-w-[220px] flex-1 sm:flex-none">
          <span className="label !text-[12.5px] !text-mute">{FILTER_LABEL[k]()}</span>
          <select className="field !py-2" value={filters[k] ?? ""} onChange={(e) => set(k, e.target.value)}>
            <option value="">{t("All")}</option>
            {options(k).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </label>
      ))}
      {count > 0 && <button className="btn btn-quiet btn-sm mb-1" onClick={() => onChange({ preset: filters.preset, from: filters.from, to: filters.to })}>{t("Clear filters")}</button>}
      </div>
      <p className="mb-2 ml-auto text-[12.5px] text-dim">{t("{from} – {to}", { from: fmtDay(range.from, { day: "numeric", month: "short", year: "numeric" }), to: fmtDay(range.to, { day: "numeric", month: "short", year: "numeric" }) })}</p>
    </div>
  );
}

/** Only on paper: what this report is, for which period and filters, and when it was printed. */
function PrintHeader({ report, filters, range, people }: { report: ReportKind; filters: Filters; range: { from: string; to: string }; people?: Map<string, Person> }) {
  const me = useMe();
  const options = useOptions(people);
  const parts = REPORT_FILTERS[report].flatMap((k) => {
    const v = filters[k];
    const key = k as Exclude<FilterKey, "preset" | "from" | "to">;
    return v ? [`${FILTER_LABEL[key]()}: ${options(key).find((o) => o.id === v)?.name ?? v}`] : [];
  });
  return (
    <div className="print-only mb-6 border-b border-line pb-3">
      <p className="text-[12px]">{me.orgName} · {t("Printed {d}", { d: new Date().toLocaleString(locale()) })}</p>
      <h2 className="text-[22px] font-medium">{REPORT_LABEL[report]()}</h2>
      <p className="text-[13px]">{fmtDay(range.from, { day: "numeric", month: "long", year: "numeric" })} – {fmtDay(range.to, { day: "numeric", month: "long", year: "numeric" })}{parts.length ? ` · ${parts.join(" · ")}` : ""}</p>
    </div>
  );
}

// ─── save a view
function SaveDialog({ report, filters, onClose }: { report: ReportKind; filters: Filters; onClose: () => void }) {
  const me = useMe();
  const ref = useRef<HTMLDialogElement>(null);
  const { save } = useViewActions(me.orgId, me.id);
  const toast = useToast();
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [touched, setTouched] = useState(false);
  useEffect(() => { ref.current?.showModal(); }, []);
  const bad = !name.trim();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (bad) return;
    // a period preset is saved as the preset ("last 30 days" stays relative); a custom range keeps its dates
    const f = Object.fromEntries(Object.entries(filters).filter(([k, v]) => v && (filters.preset === "custom" || (k !== "from" && k !== "to"))));
    save.mutate({ name: name.trim(), report, filters: f, shared }, {
      onSuccess: () => { toast(t("View saved")); ref.current?.close(); },
    });
  };
  return (
    <dialog ref={ref} onClose={onClose} aria-labelledby="save-view-title"
      className="m-auto w-[min(440px,calc(100vw-32px))] rounded-2xl border border-line bg-surface p-0 text-fg shadow-[0_40px_100px_-30px_rgb(14_26_43/.55)] backdrop:bg-navy/40 backdrop:backdrop-blur-sm">
      <form onSubmit={submit} className="p-6" noValidate>
        <h2 id="save-view-title" className="text-[18px] font-medium">{t("Save this view")}</h2>
        <p className="mt-1 text-[13.5px] text-mute">{t("Keeps the report and its filters under a name. Pin it to the reports overview later.")}</p>
        <label className="mt-5 block">
          <span className="label">{t("Name")}</span>
          <input className="field" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} onBlur={() => setTouched(true)}
            aria-invalid={touched && bad} aria-describedby={touched && bad ? "view-name-err" : undefined} placeholder={t("e.g. Weekly desk review")} />
          {touched && bad && <span id="view-name-err" className="mt-1 block text-[12.5px] text-bad">{t("Give the view a name.")}</span>}
        </label>
        <label className="mt-4 flex items-start gap-2.5 text-[14px]">
          <input type="checkbox" className="mt-1 accent-[var(--color-ink)]" checked={shared} onChange={(e) => setShared(e.target.checked)} />
          <span>{t("Share with the support team")}<span className="block text-[12.5px] text-mute">{t("Everyone on staff can open it; only you can change it.")}</span></span>
        </label>
        {save.error && <div className="mt-4"><ErrorNote error={save.error} /></div>}
        <div className="mt-6 flex justify-end gap-2">
          <button type="button" className="btn btn-quiet" onClick={() => ref.current?.close()}>{t("Cancel")}</button>
          <button className="btn btn-solid" disabled={save.isPending}>{save.isPending ? <Spinner /> : t("Save view")}</button>
        </div>
      </form>
    </dialog>
  );
}

// ─── overview: pinned views and the saved list
const viewHref = (v: SavedView) => `/app/reports?${new URLSearchParams({ r: v.report, ...(v.filters as Record<string, string>) })}`;
const periodOf = (v: SavedView) => {
  const p = (v.filters.preset ?? "30d") as Preset;
  if (p === "custom" && v.filters.from && v.filters.to) return `${fmtDay(v.filters.from)} – ${fmtDay(v.filters.to)}`;
  return presetLabel((PRESETS as readonly string[]).includes(p) ? p : "30d");
};

function Overview({ people }: { people?: Map<string, Person> }) {
  const me = useMe();
  const q = useViews(me.orgId, me.id);
  const act = useViewActions(me.orgId, me.id);
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const fail = (e: Error) => toast(t(e.message), "bad");
  if (q.error) return <ErrorNote error={q.error} />;
  if (q.isPending) return <div className="grid gap-3 md:grid-cols-2">{[0, 1].map((i) => <div key={i} className="skeleton h-44" />)}</div>;
  const { views, pinned } = q.data;
  const isPinned = (v: SavedView) => pinned.some((p) => p.id === v.id);
  const mine = (v: SavedView) => v.owner_id === me.id;
  return (
    <div className="space-y-8">
      {dialog}
      <section aria-labelledby="pinned-h">
        <h2 id="pinned-h" className="mb-3 text-[16px] font-medium">{t("Pinned")} <span className="text-[13px] font-normal text-dim">{t("{n} of 4", { n: pinned.length })}</span></h2>
        {pinned.length === 0 ? (
          <div className="card p-6 text-[14px] text-mute">{t("Pin up to four saved views to see their headline here at a glance.")}</div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">{pinned.map((v) => <PinnedCard key={v.id} v={v} people={people} />)}</div>
        )}
      </section>

      <section aria-labelledby="saved-h">
        <h2 id="saved-h" className="mb-3 text-[16px] font-medium">{t("Saved views")}</h2>
        {views.length === 0 ? (
          <Empty title={t("No saved views yet")} action={<Link to="/app/reports?r=desk" className="btn btn-solid">{t("Open the service desk report")}</Link>}>
            {t("Open a report, set its period and filters, then use “Save view” to keep it here.")}
          </Empty>
        ) : (
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[640px] text-[13.5px]">
              <caption className="sr-only">{t("Saved views")}</caption>
              <thead><tr className="text-left text-[12.5px] text-mute">
                {[t("Name"), t("Report"), t("Period"), t("Visibility"), ""].map((h, i) => <th key={i} scope="col" className="border-b border-line px-4 py-2.5 font-medium">{h}</th>)}
              </tr></thead>
              <tbody>
                {views.map((v) => (
                  <tr key={v.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-2.5"><Link to={viewHref(v)} className="font-medium hover:underline">{v.name}</Link></td>
                    <td className="px-4 py-2.5 text-mute">{REPORT_LABEL[v.report]()}</td>
                    <td className="px-4 py-2.5 text-mute">{periodOf(v)}</td>
                    <td className="px-4 py-2.5 text-mute">
                      {mine(v) ? (
                        <label className="inline-flex items-center gap-2">
                          <input type="checkbox" className="accent-[var(--color-ink)]" checked={v.shared}
                            onChange={(e) => act.save.mutate({ id: v.id, name: v.name, report: v.report, filters: v.filters, shared: e.target.checked }, { onError: fail })} />
                          {t("Shared")}
                        </label>
                      ) : t("Shared by {name}", { name: people?.get(v.owner_id)?.full_name ?? t("Former member") })}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-right">
                      <button className="btn btn-quiet btn-sm" disabled={!isPinned(v) && pinned.length >= 4} aria-pressed={isPinned(v)}
                        title={!isPinned(v) && pinned.length >= 4 ? t("You can pin up to 4 reports: unpin one first") : undefined}
                        onClick={() => act.pin.mutate({ id: v.id, on: !isPinned(v) }, { onError: fail })}>
                        {isPinned(v) ? t("Unpin") : t("Pin")}
                      </button>
                      {(mine(v) || (v.shared && me.isLead)) && (
                        <button className="btn btn-quiet btn-sm" aria-label={t("Delete view {name}", { name: v.name })}
                          onClick={async () => { if (await confirm({ title: t("Delete the view “{name}”?", { name: v.name }), body: t("This can't be undone."), action: t("Delete view"), danger: true })) act.remove.mutate(v.id, { onError: fail, onSuccess: () => toast(t("View deleted")) }); }}>
                          {t("Delete")}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/** A pinned view: its headline sentence and two or three numbers, linking to the full report. */
function PinnedCard({ v, people }: { v: SavedView; people?: Map<string, Person> }) {
  const me = useMe();
  const allowed = v.report !== "agents" || me.isLead;
  const q = useReport(v.report, me.orgId, v.filters, allowed);
  const d = q.data as any; // shape depends on v.report; each branch below reads its own fields
  let body: ReactNode = null;
  if (!allowed) body = <p className="text-[13px] text-mute">{t("Only managers can open this report.")}</p>;
  else if (q.error) body = <ErrorNote error={q.error} />;
  else if (q.isPending) body = <div className="skeleton h-16" />;
  else if (d) {
    const stats = (items: [string, string, ReturnType<typeof deltaOf>?][]) => (
      <dl className="mt-4 grid grid-cols-3 gap-3">
        {items.map(([k, val, delta]) => <div key={k}><dt className="truncate text-[12px] text-mute">{k}</dt><dd className="mt-0.5 text-[20px] font-medium tracking-[-0.02em]">{val}</dd>
          {delta?.text && <dd className="text-[11.5px] text-dim">{delta.text}</dd>}</div>)}
      </dl>
    );
    if (v.report === "desk") body = <>
      <InsightLine insight={headline([insight(t("Resolution time"), d.current.res_median, d.previous.res_median, "down", { steady: 5 }),
        insight(t("SLA compliance"), d.current.sla_pct, d.previous.sla_pct, "up", { points: true })])} />
      {stats([[t("Created##count"), fmtNum(d.current.created), deltaOf(d.current.created, d.previous.created, "none")],
        [t("SLA met"), fmtPct(d.current.sla_pct, 1), deltaOf(d.current.sla_pct, d.previous.sla_pct, "up", true)],
        [t("Resolution · median"), fmtMin(d.current.res_median), deltaOf(d.current.res_median, d.previous.res_median, "down")]])}
    </>;
    if (v.report === "agents") body = (
      <ol className="space-y-1.5 text-[13.5px]">
        {(d as { user_id: string; resolved: number; res_median: number | null }[]).slice(0, 3).map((a, i) => (
          <li key={a.user_id} className="flex justify-between gap-3"><span className="truncate">{i + 1}. {people?.get(a.user_id)?.full_name ?? "—"}</span>
            <span className="tabular text-mute">{t(a.resolved === 1 ? "{n} ticket resolved · median {x}" : "{n} tickets resolved · median {x}", { n: fmtNum(a.resolved), x: fmtMin(a.res_median) })}</span></li>
        ))}
      </ol>
    );
    if (v.report === "projects") body = <>
      <InsightLine insight={insight(t("Cycle time"), d.current.cycle_median, d.previous.cycle_median, "down", { steady: 5 })} />
      {stats([[t("Tasks completed"), fmtNum(d.current.done), deltaOf(d.current.done, d.previous.done, "up")],
        [t("Cycle time · median"), d.current.cycle_median == null ? "—" : t("{n} d", { n: fmtNum(d.current.cycle_median, 1) })], [t("Projects"), fmtNum(d.projects.length)]])}
    </>;
    if (v.report === "time") {
      const s = (x: { minutes: number; billable: number }) => (Number(x.minutes) ? (Number(x.billable) / Number(x.minutes)) * 100 : null);
      body = <>
        <InsightLine insight={insight(t("Billable share"), s(d.current), s(d.previous), "up", { points: true })} />
        {stats([[t("Hours logged"), fmtHoursNum(Number(d.current.minutes) / 60), deltaOf(d.current.minutes, d.previous.minutes, "up")],
          [t("Billable share"), fmtPct(s(d.current)), deltaOf(s(d.current), s(d.previous), "up", true)], [t("Projects"), fmtNum(d.by_project.length)]])}
      </>;
    }
    if (v.report === "heatmap") {
      const top = [...d.cells].sort((a: { n: number }, b: { n: number }) => b.n - a.n)[0];
      body = <>
        <p className="text-[13.5px] text-mute">{top ? t("Busiest hour: {d} {h}:00–{h2}:00", { d: weekdayName(top.dow, "long"), h: top.hour, h2: top.hour + 1 }) : t("Nothing in this period.")}</p>
        {stats([[t("Tickets"), fmtNum(d.total)], [t("Peak hour"), top ? fmtNum(top.n) : "—"], [t("Time zone"), d.timezone.split("/").pop()?.replace("_", " ") ?? ""]])}
      </>;
    }
  }
  return (
    <article className="card flex flex-col p-5">
      <header className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="truncate text-[15px] font-medium">{v.name}</h3>
          <p className="text-[12.5px] text-dim">{REPORT_LABEL[v.report]()} · {periodOf(v)}{v.shared ? ` · ${t("Shared")}` : ""}</p>
        </div>
        <Link to={viewHref(v)} className="btn btn-ghost btn-sm shrink-0" aria-label={t("Open {name}", { name: v.name })}>{t("Open##verb")}</Link>
      </header>
      <div className="flex-1">{body}</div>
    </article>
  );
}
