import { useMutation, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Plus } from "../../components/icons";
import { Empty, ErrorNote, Page, PageHeader, useToast } from "../../components/ui";
import { ago } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Modal, asError, must, plural } from "../admin/kit";
import { useRules, useRuns, useVocab, type Run, type RunFilter } from "./data";
import { TEMPLATES, TIMED, capital, ruleName, describeOutcome, describeRule, describeTrigger, familyOf, type Rule, type TriggerType, type Vocab } from "./model";
import { EntityLink, Switch, Verdict } from "./ui";

export default function Automations() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "log" ? "log" : "rules";
  const [picking, setPicking] = useState(false);
  const tabs = [{ key: "rules", label: t("Rules") }, { key: "log", label: t("Run log") }] as const;
  return (
    <Page wide>
      <PageHeader eyebrow={t("Automations")} title={t("Routine work,")} accent={t("handled for you.")}
        actions={me.isLead && <button className="btn btn-solid" onClick={() => setPicking(true)}><Plus size={15} /> {t("New automation")}</button>}>
        {t("When something happens and the conditions are met, the actions run on their own: every change is logged and follows the same rules as people.")}
      </PageHeader>
      <div role="tablist" aria-label={t("Automations")} className="mb-6 inline-flex rounded-full border border-line p-1">
        {tabs.map((x) => (
          <button key={x.key} role="tab" aria-selected={tab === x.key} onClick={() => setParams(x.key === "log" ? { tab: "log" } : {})}
            className={clsx("rounded-full px-4 py-1.5 text-[14px] transition-colors", tab === x.key ? "bg-ink font-medium text-on-ink" : "text-mute hover:text-fg")}>
            {x.label}
          </button>
        ))}
      </div>
      <div role="tabpanel">{tab === "rules" ? <RuleList onNew={() => setPicking(true)} /> : <RunLog />}</div>
      <TemplatePicker open={picking} onClose={() => setPicking(false)} />
    </Page>
  );
}

function RuleList({ onNew }: { onNew: () => void }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: rules, isPending, error } = useRules(me.orgId);
  const { vocab } = useVocab(me.orgId);
  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => must(supabase.from("automation_rules").update({ enabled }).eq("id", id)),
    onMutate: ({ id, enabled }) => qc.setQueryData<Rule[]>(["automations", me.orgId], (xs) => xs?.map((r) => (r.id === id ? { ...r, enabled } : r))),
    onSuccess: (_r, v) => toast(v.enabled ? t("Automation switched on") : t("Automation switched off")),
    onError: (e) => { toast(asError(e).message, "bad"); void qc.invalidateQueries({ queryKey: ["automations", me.orgId] }); },
  });

  if (isPending) return <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-24" />)}</div>;
  if (error) return <ErrorNote error={asError(error)} />;
  if (!rules?.length) {
    return (
      <Empty title={t("No automations yet")} action={me.isLead && <button className="btn btn-ghost" onClick={onNew}>{t("Start from a template")}</button>}>
        {t("Let the routine work run itself: alerts on critical tickets, reminders to requesters, follow-ups on overdue tasks.")}
      </Empty>
    );
  }
  const on = rules.filter((r) => r.enabled).length;
  return (
    <>
      <p className="mb-3 text-[13.5px] text-mute">{t("{on} of {n} switched on", { on, n: rules.length })}</p>
      <ul className="space-y-3">
        {rules.map((r) => <RuleCard key={r.id} r={r} vocab={vocab} canEdit={me.isLead} onToggle={(enabled) => toggle.mutate({ id: r.id, enabled })} />)}
      </ul>
    </>
  );
}

function RuleCard({ r, vocab, canEdit, onToggle }: { r: Rule; vocab: Vocab; canEdit: boolean; onToggle: (v: boolean) => void }) {
  const s = describeRule(r, vocab);
  return (
    <li className={clsx("card flex items-start gap-4 p-4 transition-opacity md:p-5", !r.enabled && "opacity-70")}>
      <div className="pt-0.5"><Switch on={r.enabled} onChange={onToggle} disabled={!canEdit} label={t("Run “{name}”", { name: ruleName(r.name) })} /></div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <Link to={`/app/automations/${r.id}`} className="font-medium hover:underline">{ruleName(r.name)}</Link>
          <span className="text-[13px] text-mute tabular">
            {r.run_count ? plural(r.run_count, t("Ran once · {when}", { when: ago(r.last_run_at) }), t("Ran {n} times · {when}", { n: r.run_count, when: ago(r.last_run_at) })) : t("Hasn't run yet")}
          </span>
        </div>
        <p className="mt-1.5 text-[14px] leading-relaxed text-mute">
          <Kw>{t("When")}</Kw> {s.when}{s.when_ && <>, <Kw>{t("if")}</Kw> {s.when_}</>}, <Kw>{t("then")}</Kw> {s.then}.
        </p>
        <p className="mt-2 flex flex-wrap gap-1.5 text-[12px]">
          <span className="rounded-full bg-fg/[.06] px-2 py-0.5 text-mute">{t("On {x}", { x: familyOf(r.trigger.type) === "ticket" ? t("tickets") : familyOf(r.trigger.type) === "task" ? t("tasks") : t("projects") })}</span>
          {TIMED.includes(r.trigger.type) && <span className="rounded-full bg-fg/[.06] px-2 py-0.5 text-mute">{t("Checked every 5 minutes")}</span>}
          {!r.enabled && <span className="rounded-full border border-line-strong px-2 py-0.5 text-mute">{t("Switched off")}</span>}
        </p>
      </div>
    </li>
  );
}
const Kw = ({ children }: { children: string }) => <span className="font-medium text-fg">{children}</span>;

function TemplatePicker({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const go = (key?: string) => { onClose(); navigate(key ? `/app/automations/new?template=${key}` : "/app/automations/new"); };
  return (
    <Modal open={open} onClose={onClose} title={t("New automation")} wide>
      <p className="mb-4 text-[14px] text-mute">{t("Start from a proven recipe and adjust it, or write your own.")}</p>
      <ul className="-mx-2 max-h-[min(60vh,520px)] space-y-1 overflow-y-auto px-2">
        {TEMPLATES.map((x) => (
          <li key={x.key}>
            <button type="button" onClick={() => go(x.key)} className="w-full rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-fg/[.05] focus-visible:bg-fg/[.05]">
              <span className="block text-[14.5px] font-medium">{x.name()}</span>
              <span className="block text-[13px] text-mute">{capital(describeTrigger(x.draft().trigger))} · {x.hint()}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="mt-4 flex justify-end border-t border-line pt-4">
        <button type="button" className="btn btn-ghost" onClick={() => go()}>{t("Start from scratch")}</button>
      </div>
    </Modal>
  );
}

// ───────────────────────────────────────────── run log
function RunLog() {
  const me = useMe();
  const [f, setF] = useState<RunFilter>({ rule: "", outcome: "", kind: "" });
  const [limit, setLimit] = useState(50);
  const rules = useRules(me.orgId);
  const { vocab } = useVocab(me.orgId);
  const { data, isPending, error } = useRuns(me.orgId, f, limit);
  const sel = "field !w-auto max-w-full !py-2 text-[14px]";
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="min-w-0 max-w-full"><label htmlFor="log-rule" className="label">{t("Automation")}</label>
          <select id="log-rule" className={sel} value={f.rule} onChange={(e) => setF({ ...f, rule: e.target.value })}>
            <option value="">{t("All automations")}</option>
            {rules.data?.map((r) => <option key={r.id} value={r.id}>{ruleName(r.name)}</option>)}
          </select></div>
        <div className="min-w-0 max-w-full"><label htmlFor="log-outcome" className="label">{t("Outcome")}</label>
          <select id="log-outcome" className={sel} value={f.outcome} onChange={(e) => setF({ ...f, outcome: e.target.value as RunFilter["outcome"] })}>
            <option value="">{t("Everything")}</option>
            <option value="ran">{t("Ran")}</option>
            <option value="skipped">{t("Conditions not met")}</option>
            <option value="problem">{t("Problems")}</option>
          </select></div>
        <div className="min-w-0 max-w-full"><label htmlFor="log-kind" className="label">{t("Applies to")}</label>
          <select id="log-kind" className={sel} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as RunFilter["kind"] })}>
            <option value="">{t("Tickets, tasks and projects")}</option>
            <option value="ticket">{t("Tickets")}</option>
            <option value="task">{t("Tasks")}</option>
            <option value="project">{t("Projects")}</option>
          </select></div>
      </div>
      <ErrorNote error={error && asError(error)} />
      {isPending ? <div className="space-y-2">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-16" />)}</div>
        : !data?.runs.length ? (
          <Empty title={f.rule || f.outcome || f.kind ? t("No runs match these filters") : t("Nothing has run yet")}>
            {t("Each time an automation is checked, it shows up here with what it did.")}
          </Empty>
        ) : (
          <>
            <ol className="card divide-y divide-line">
              {data.runs.map((r) => <RunRow key={r.id} r={r} name={data.names.get(r.entity_id)} vocab={vocab} />)}
            </ol>
            {data.runs.length >= limit && limit < 500 && (
              <div className="mt-4 text-center"><button className="btn btn-ghost btn-sm" onClick={() => setLimit(limit + 100)}>{t("Show older runs")}</button></div>
            )}
          </>
        )}
    </div>
  );
}

function RunRow({ r, name, vocab }: { r: Run; name?: { ref?: number; title: string }; vocab: Vocab }) {
  const family = r.entity_type;
  const done = r.actions.filter((a) => a.ok).length;
  const status = r.error === "loop_guard" ? { ok: false, text: t("Stopped: too many automations in a row") }
    : r.error ? { ok: false, text: t("Ran with a problem") }
    : r.matched ? { ok: true, text: plural(done, t("Ran · {n} action", { n: done }), t("Ran · {n} actions", { n: done })) }
    : { ok: null, text: t("Conditions not met") };
  const when = new Date(r.created_at);
  return (
    <li className="grid gap-2 px-4 py-3 md:grid-cols-[160px_minmax(0,1fr)_minmax(0,1.1fr)] md:gap-4 md:px-5">
      <time dateTime={r.created_at} title={when.toLocaleString(locale())} className="text-[13px] text-mute tabular">
        {ago(r.created_at)} <span className="hidden md:inline">· {when.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" })}</span>
      </time>
      <div className="min-w-0 text-[14px]">
        {r.rule_id ? <Link to={`/app/automations/${r.rule_id}`} className="block truncate font-medium hover:underline">{ruleName(r.rule_name)}</Link> : <span className="block truncate font-medium">{ruleName(r.rule_name)}</span>}
        <span className="flex min-w-0 gap-1 text-[13px] text-mute">
          <span className="shrink-0">{capital(describeTrigger({ type: r.trigger as TriggerType }))} ·</span>
          <EntityLink kind={r.entity_type} id={r.entity_id} name={name} />
        </span>
      </div>
      <div className="min-w-0 text-[13.5px]">
        <Verdict ok={status.ok}><span className="font-medium">{status.text}</span></Verdict>
        {r.matched && r.actions.length > 0 && (
          <ul className="mt-1 space-y-0.5 pl-6 text-[13px] text-mute">
            {r.actions.map((a, i) => <li key={i} className={clsx(!a.ok && a.reason === "error" && "text-bad")}>{capital(describeOutcome(a, family, vocab))}</li>)}
          </ul>
        )}
        {r.error && r.error !== "loop_guard" && !r.actions.some((a) => a.error) && <p className="mt-1 pl-6 text-[13px] text-bad">{r.error}</p>}
      </div>
    </li>
  );
}
