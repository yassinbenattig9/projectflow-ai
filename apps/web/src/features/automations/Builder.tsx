import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Fragment, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Plus, X } from "../../components/icons";
import { ErrorNote, Spinner, Split, useToast } from "../../components/ui";
import { ago, ticketRef } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { asError, must, plural, useConfirm } from "../admin/kit";
import { useRules, useVocab } from "./data";
import {
  ACTIONS, COMMENTERS, capital, quote, ruleName, FIELDS, HEALTH, PLACEHOLDERS, RECIPIENTS, TEMPLATES, TRIGGERS, blankDraft, defaultAction, defaultCondition,
  defaultTrigger, describeCondition, describeOutcome, describeValue, familyLabel, familyOf, opsFor, priorityOpts, problems, statusOpts,
  toRow, valueOpts, type Action, type ActionType, type Condition, type Draft, type Family, type Field, type Outcome, type TriggerType, type Vocab,
} from "./model";
import { Chip, Pick, Switch, Verdict } from "./ui";

export default function Builder() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const me = useMe();
  const { vocab, ready } = useVocab(me.orgId);
  const rules = useRules(me.orgId);
  const existing = rules.data?.find((r) => r.id === id);
  const isNew = !id || id === "new";

  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => {
    if (draft) return;
    if (isNew) {
      const tpl = TEMPLATES.find((x) => x.key === params.get("template"));
      setDraft(tpl ? { ...tpl.draft(), enabled: true } : blankDraft());
    } else if (existing) {
      const { name, enabled, trigger, match, conditions, actions } = existing;
      setDraft({ name: ruleName(name), enabled, trigger, match, conditions, actions });
    }
  }, [draft, existing, isNew, params]);

  if (!isNew && rules.data && !existing) {
    return <div className="px-4 py-16 text-center md:px-8"><p className="font-medium">{t("This automation no longer exists.")}</p><Link className="btn btn-ghost mt-4" to="/app/automations">{t("Back to automations")}</Link></div>;
  }
  if (!draft || !ready) return <div className="grid h-60 place-items-center text-mute"><Spinner size={18} /></div>;
  return <Editor key={id ?? "new"} id={isNew ? null : id!} initial={draft} vocab={vocab} canEdit={me.isLead}
    meta={existing && { runs: existing.run_count, last: existing.last_run_at }} />;
}

function Editor({ id, initial, vocab, canEdit, meta }: { id: string | null; initial: Draft; vocab: Vocab; canEdit: boolean; meta?: { runs: number; last: string | null } }) {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [confirm, dialog] = useConfirm();
  const [d, setD] = useState<Draft>(initial);
  const [base, setBase] = useState<Draft>(initial); // last saved version
  const [tried, setTried] = useState(false);
  const family = familyOf(d.trigger.type);
  const issues = problems(d);
  const dirty = JSON.stringify(toRow(d)) !== JSON.stringify(toRow(base));

  useEffect(() => { // unsaved work survives an accidental reload prompt
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const save = useMutation({
    mutationFn: async () => {
      const row = toRow(d);
      if (id) return must(supabase.from("automation_rules").update(row).eq("id", id).select("id").single());
      return must(supabase.from("automation_rules").insert({ ...row, org_id: me.orgId }).select("id").single());
    },
    onSuccess: (r) => {
      toast(id ? t("Automation saved") : t("Automation created"));
      setBase(d);
      void qc.invalidateQueries({ queryKey: ["automations", me.orgId] });
      if (!id) navigate(`/app/automations/${(r as { id: string }).id}`, { replace: true });
    },
  });
  const remove = useMutation({
    mutationFn: () => must(supabase.from("automation_rules").delete().eq("id", id!)),
    onSuccess: () => { toast(t("Automation deleted")); void qc.invalidateQueries({ queryKey: ["automations", me.orgId] }); navigate("/app/automations"); },
    onError: (e) => toast(asError(e).message, "bad"),
  });

  const submit = () => { setTried(true); if (!issues.length) save.mutate(); };
  const setTrigger = (type: TriggerType) => {
    const fam = familyOf(type);
    setD((x) => ({
      ...x, trigger: defaultTrigger(type),
      // keep what still makes sense for the new kind of item
      conditions: fam === family ? x.conditions : x.conditions.filter((c) => FIELDS.find((f) => f.field === c.field)?.families.includes(fam) && !["status"].includes(c.field)),
      actions: fam === family ? x.actions : (() => { const kept = x.actions.filter((a) => ACTIONS.find((y) => y.type === a.type)?.families.includes(fam) && a.type !== "set_status"); return kept.length ? kept : [defaultAction("notify", fam, vocab)]; })(),
    }));
  };

  return (
    <Split railLabel={t("Test this automation")} rail={<TestPanel draft={d} family={family} vocab={vocab} canTest={canEdit} />}>
      {dialog}
      <div className="mx-auto max-w-[860px]">
        <nav aria-label={t("Breadcrumb")} className="mb-4 text-[13.5px] text-mute">
          <Link to="/app/automations" className="hover:text-fg">{t("Automations")}</Link> <span aria-hidden>/</span> <span className="text-fg">{id ? d.name || t("Untitled") : t("New automation")}</span>
        </nav>

        <form onSubmit={(e) => { e.preventDefault(); submit(); }} aria-label={t("Automation")}>
          <fieldset disabled={!canEdit} className="min-w-0">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="min-w-0 flex-1 basis-full sm:basis-0">
                <label htmlFor="rule-name" className="sr-only">{t("Name")}</label>
                <input id="rule-name" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} maxLength={80} placeholder={t("Name this automation")}
                  className="w-full rounded-lg bg-transparent px-1 py-1 -mx-1 text-[clamp(22px,2.6vw,30px)] font-medium tracking-[-0.03em] placeholder:text-dim focus:bg-fg/[.04] focus:outline-none" />
                <p className="mt-1 text-[13.5px] text-mute">
                  {meta ? (meta.runs ? plural(meta.runs, t("Ran once · {when}", { when: ago(meta.last) }), t("Ran {n} times · {when}", { n: meta.runs, when: ago(meta.last) })) : t("Hasn't run yet")) : t("Read it out loud: if the sentence makes sense, the automation does too.")}
                </p>
              </div>
              <label className="flex items-center gap-2.5 text-[14px] sm:pt-2">
                <Switch on={d.enabled} onChange={(enabled) => setD({ ...d, enabled })} label={t("Automation on")} disabled={!canEdit} />
                <span aria-hidden>{d.enabled ? t("Switched on") : t("Switched off")}</span>
              </label>
            </div>

            <div className="card mt-6 divide-y divide-line">
              <Clause word={t("When")}>
                <div className="flex flex-wrap items-center gap-2">
                  <Pick label={t("Trigger")} value={d.trigger.type} onChange={(v) => setTrigger(v as TriggerType)}
                    groups={(["ticket", "task", "project"] as Family[]).map((f) => ({ label: familyLabel(f), options: TRIGGERS.filter((x) => x.family === f).map((x) => ({ value: x.type, label: x.label() })) }))} />
                  <TriggerParams d={d} setD={setD} />
                </div>
                {(["ticket_sla_at_risk", "ticket_sla_breached", "ticket_idle", "task_overdue", "project_health_changed"] as TriggerType[]).includes(d.trigger.type) && (
                  <p className="mt-2 text-[13px] text-mute">{t("Checked every 5 minutes, and only once for each occurrence.")}</p>
                )}
              </Clause>

              <Clause word={t("If")}>
                {d.conditions.length ? (
                  <>
                    <p className="mb-3 flex flex-wrap items-center gap-2 text-[14.5px]">
                      <Pick label={t("Match")} value={d.match} onChange={(v) => setD({ ...d, match: v as Draft["match"] })}
                        options={[{ value: "all", label: t("all") }, { value: "any", label: t("any") }]} />
                      <span>{t("of these are true:")}</span>
                    </p>
                    <ol className="space-y-2.5">
                      {d.conditions.map((c, i) => (
                        <ConditionRow key={i} c={c} first={i === 0} match={d.match} family={family} vocab={vocab}
                          onChange={(nc) => setD({ ...d, conditions: d.conditions.map((x, j) => (j === i ? nc : x)) })}
                          onRemove={() => setD({ ...d, conditions: d.conditions.filter((_, j) => j !== i) })} />
                      ))}
                    </ol>
                  </>
                ) : <p className="text-[14.5px] text-mute">{t("Always: every time it happens.")}</p>}
                {canEdit && d.conditions.length < 20 && (
                  <AddMenu label={d.conditions.length ? t("Add a condition") : t("Only when…")}
                    options={FIELDS.filter((f) => f.families.includes(family)).map((f) => ({ value: f.field, label: f.label() }))}
                    onPick={(f) => setD({ ...d, conditions: [...d.conditions, defaultCondition(f as Field, family, vocab)] })} />
                )}
              </Clause>

              <Clause word={t("Then")}>
                <ol className="space-y-3">
                  {d.actions.map((a, i) => (
                    <ActionRow key={i} a={a} n={i + 1} count={d.actions.length} family={family} vocab={vocab} canEdit={canEdit}
                      onChange={(na) => setD({ ...d, actions: d.actions.map((x, j) => (j === i ? na : x)) })}
                      onMove={(dir) => { const xs = [...d.actions]; const [m] = xs.splice(i, 1); xs.splice(i + dir, 0, m!); setD({ ...d, actions: xs }); }}
                      onRemove={() => setD({ ...d, actions: d.actions.filter((_, j) => j !== i) })} />
                  ))}
                </ol>
                {canEdit && d.actions.length < 10 && (
                  <AddMenu label={d.actions.length ? t("Add another action") : t("Add an action")}
                    options={ACTIONS.filter((x) => x.families.includes(family)).map((x) => ({ value: x.type, label: x.label(family) }))}
                    onPick={(type) => setD({ ...d, actions: [...d.actions, defaultAction(type as ActionType, family, vocab)] })} />
                )}
              </Clause>
            </div>
          </fieldset>

          {tried && issues.length > 0 && (
            <ul role="alert" className="mt-4 space-y-1 rounded-xl border border-bad/30 bg-bad/10 px-4 py-3 text-[14px] text-bad">
              {issues.map((x) => <li key={x}>{x}</li>)}
            </ul>
          )}
          <div className="mt-4"><ErrorNote error={save.error && asError(save.error)} /></div>

          {canEdit ? (
            <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex gap-2">
                <button className="btn btn-solid" disabled={save.isPending}>{save.isPending ? <Spinner /> : id ? t("Save changes") : t("Create automation")}</button>
                <Link to="/app/automations" className="btn btn-ghost">{dirty ? t("Discard") : t("Back")}</Link>
              </div>
              {id && (
                <button type="button" className="btn btn-quiet" onClick={async () => {
                  if (await confirm({ title: t("Delete “{name}”?", { name: base.name }), body: t("It stops at once. Its run log is kept."), action: t("Delete automation"), danger: true })) remove.mutate();
                }}>{t("Delete")}</button>
              )}
            </div>
          ) : (
            <p className="mt-5 text-[13.5px] text-mute">{t("Only managers and admins can change automations.")}</p>
          )}
        </form>
      </div>
    </Split>
  );
}

function Clause({ word, children }: { word: string; children: ReactNode }) {
  return (
    <section className="grid grid-cols-1 gap-2 px-4 py-5 sm:grid-cols-[84px_minmax(0,1fr)] sm:gap-4 md:px-6">
      <h2 className="serif-em pt-1 text-[22px] leading-none text-rose-ink">{word}</h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

/** "+ Add …" as a select: one control, keyboard friendly, no popover to manage. */
function AddMenu({ label, options, onPick }: { label: string; options: { value: string; label: string }[]; onPick: (v: string) => void }) {
  const id = useId();
  return (
    <div className="mt-3">
      <label htmlFor={id} className="relative inline-flex cursor-pointer items-center gap-1.5 rounded-full px-2 py-1 text-[14px] font-medium text-mute hover:bg-fg/[.05] hover:text-fg focus-within:outline-2 focus-within:outline-focus">
        <Plus size={14} /> {label}
        <select id={id} value="" onChange={(e) => { if (e.target.value) onPick(e.target.value); }} className="absolute inset-0 cursor-pointer opacity-0">
          <option value="">{label}</option>
          {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </label>
    </div>
  );
}

function TriggerParams({ d, setD }: { d: Draft; setD: (d: Draft) => void }) {
  const tr = d.trigger;
  const set = (patch: Partial<Draft["trigger"]>) => setD({ ...d, trigger: { ...tr, ...patch } });
  const fam = familyOf(tr.type);
  switch (tr.type) {
    case "ticket_status_changed": case "task_status_changed":
      return (<>
        <Fill text={t("from {from} to {to}")} parts={{
          from: <Pick label={t("From status")} value={tr.from ?? ""} onChange={(v) => set({ from: v || null })} placeholder={t("any status")} options={statusOpts(fam)} />,
          to: <Pick label={t("To status")} value={tr.to ?? ""} onChange={(v) => set({ to: v || null })} placeholder={t("any status")} options={statusOpts(fam)} />,
        }} />
      </>);
    case "ticket_priority_changed":
      return <Fill text={t("to {to}")} parts={{ to: <Pick label={t("New priority")} value={tr.to ?? ""} onChange={(v) => set({ to: v || null })} placeholder={t("any priority")} options={priorityOpts()} /> }} />;
    case "project_health_changed":
      return <Fill text={t("to {to}")} parts={{ to: <Pick label={t("New health")} value={tr.to ?? ""} onChange={(v) => set({ to: v || null })} placeholder={t("anything")} options={HEALTH} /> }} />;
    case "comment_added":
      return <Fill text={t("from {who}")} parts={{ who: <Pick label={t("Reply from")} value={tr.by ?? "anyone"} onChange={(v) => set({ by: v })} options={COMMENTERS} /> }} />;
    case "ticket_sla_at_risk":
      return <Fill text={t("after {n}% of its resolution time")} parts={{ n: <NumberWord label={t("Percent of the resolution time")} value={tr.percent ?? 75} min={10} max={95} onChange={(percent) => set({ percent })} /> }} />;
    case "ticket_idle":
      return <Fill text={t("for {n} hours without a reply")} parts={{ n: <NumberWord label={t("Hours without a reply")} value={tr.hours ?? 24} min={1} max={720} onChange={(hours) => set({ hours })} /> }} />;
    default: return null;
  }
}

function NumberWord({ label, value, min, max, onChange }: { label: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <input type="number" inputMode="numeric" aria-label={label} min={min} max={max} value={text}
      onChange={(e) => { setText(e.target.value); const n = Number(e.target.value); if (Number.isInteger(n) && n >= min && n <= max) onChange(n); }}
      onBlur={() => { const n = Math.min(max, Math.max(min, Math.round(Number(text) || min))); setText(String(n)); onChange(n); }}
      className="w-[4.5rem] rounded-[10px] border border-line-strong bg-surface px-2.5 py-1.5 text-center text-[14.5px] font-medium tabular focus:border-focus focus:outline-none" />
  );
}

function ConditionRow({ c, first, match, family, vocab, onChange, onRemove }: {
  c: Condition; first: boolean; match: Draft["match"]; family: Family; vocab: Vocab; onChange: (c: Condition) => void; onRemove: () => void;
}) {
  const kind = FIELDS.find((f) => f.field === c.field)?.kind;
  const values = valueOpts(c.field, family, vocab);
  return (
    <li className="flex items-start gap-2 text-[14.5px]">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <span className={clsx("shrink-0 text-[13px] text-mute sm:w-8", first && "hidden sm:block")}>{first ? "" : match === "any" ? t("or") : t("and")}</span>
      <Pick label={t("Field")} value={c.field} onChange={(f) => onChange(defaultCondition(f as Field, family, vocab))}
        options={FIELDS.filter((f) => f.families.includes(family)).map((f) => ({ value: f.field, label: f.label() }))} />
      {kind !== "hours" && (
        <Pick label={t("Comparison")} value={c.op} options={opsFor(c.field)}
          onChange={(op) => onChange({ ...c, op: op as Condition["op"], value: op === "is_set" || op === "is_empty" ? undefined : kind === "text" ? String(c.value ?? "") : Array.isArray(c.value) && c.value.length ? c.value : values[0] ? [values[0].value] : [] })} />
      )}
      {kind === "hours" && <span>{t("is")}</span>}
      {kind === "text" && (
        <input aria-label={t("Words to look for")} value={String(c.value ?? "")} maxLength={200} onChange={(e) => onChange({ ...c, value: e.target.value })} placeholder={t("words…")}
          className="w-44 rounded-[10px] border border-line-strong bg-surface px-3 py-1.5 text-[14.5px] focus:border-focus focus:outline-none" />
      )}
      {kind === "hours" && <Pick label={t("When")} value={String(c.value ?? "outside")} options={values} onChange={(v) => onChange({ ...c, value: v })} />}
      {(kind === "enum" || kind === "ref") && (c.op === "is" || c.op === "is_not") && (
        <MultiPick field={c.field} family={family} vocab={vocab} value={Array.isArray(c.value) ? c.value : []} onChange={(value) => onChange({ ...c, value })} />
      )}
      </div>
      <RemoveButton label={t("Remove the condition “{x}”", { x: describeCondition(c, family, vocab) })} onClick={onRemove} />
    </li>
  );
}

/** One value, or several joined by "or": the first pick reads naturally, more can be added. */
function MultiPick({ field, family, vocab, value, onChange }: { field: Field; family: Family; vocab: Vocab; value: string[]; onChange: (v: string[]) => void }) {
  const opts = valueOpts(field, family, vocab);
  const rest = opts.filter((o) => !value.includes(o.value));
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      {value.map((v, i) => (
        <span key={v} className="inline-flex items-center gap-2">
          {i > 0 && <span className="text-mute">{t("or")}</span>}
          <Pick label={t("Value")} value={v} options={[...opts.filter((o) => o.value === v || !value.includes(o.value))]}
            placeholder={opts.find((o) => o.value === v) ? undefined : t("no longer exists")}
            onChange={(nv) => onChange(nv ? value.map((x, j) => (j === i ? nv : x)) : value.filter((_, j) => j !== i))} />
          {value.length > 1 && <RemoveButton small label={t("Remove {x}", { x: describeValue(field, family, [v], vocab) })} onClick={() => onChange(value.filter((_, j) => j !== i))} />}
        </span>
      ))}
      {!value.length && <Pick label={t("Value")} value="" placeholder={opts.length ? t("choose…") : t("nothing to choose yet")} options={opts} onChange={(v) => v && onChange([v])} />}
      {value.length > 0 && rest.length > 0 && value.length < 50 && (
        <Pick label={t("Add another value")} value="" placeholder={t("+ or…")} options={rest} onChange={(v) => v && onChange([...value, v])} className="!border-dashed !border-line-strong !bg-transparent !text-mute" />
      )}
    </span>
  );
}

function RemoveButton({ label, onClick, small }: { label: string; onClick: () => void; small?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick}
      className={clsx("grid shrink-0 place-items-center rounded-full text-mute hover:bg-fg/[.06] hover:text-fg disabled:hidden", small ? "size-6" : "size-8")}>
      <X size={small ? 12 : 14} />
    </button>
  );
}

function ActionRow({ a, n, count, family, vocab, canEdit, onChange, onMove, onRemove }: {
  a: Action; n: number; count: number; family: Family; vocab: Vocab; canEdit: boolean;
  onChange: (a: Action) => void; onMove: (dir: -1 | 1) => void; onRemove: () => void;
}) {
  const staff = vocab.people.filter((p) => p.role !== "requester").map((p) => ({ value: p.id, label: p.name }));
  const named = (xs: { id: string; name: string }[]) => xs.map((x) => ({ value: x.id, label: x.name }));
  const label = ACTIONS.find((x) => x.type === a.type)?.label(family) ?? a.type;
  return (
    <li className="rounded-xl border border-line p-3 md:p-3.5">
      <div className="flex items-start gap-2">
        <span aria-hidden className="mt-1.5 grid size-6 shrink-0 place-items-center rounded-full bg-fg/[.06] text-[12px] font-semibold tabular text-mute">{n}</span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 text-[14.5px]">
          <Pick label={t("Action {n}", { n })} value={a.type} onChange={(type) => onChange(defaultAction(type as ActionType, family, vocab))}
            options={ACTIONS.filter((x) => x.families.includes(family)).map((x) => ({ value: x.type, label: x.label(family) }))} />
          {a.type === "set_priority" && <Fill text={t("to {value}")} parts={{ value: <Pick label={t("Priority")} value={a.value ?? ""} options={priorityOpts()} onChange={(value) => onChange({ ...a, value })} /> }} />}
          {a.type === "set_status" && family !== "ticket" && <Fill text={t("to {value}")} parts={{ value: <Pick label={t("Status")} value={a.value ?? ""} options={statusOpts(family)} onChange={(value) => onChange({ ...a, value })} /> }} />}
          {a.type === "assign_person" && <Pick label={t("Person")} value={a.user ?? ""} placeholder={t("choose someone…")} options={family === "task" ? named(vocab.people) : staff} onChange={(user) => onChange({ ...a, user })} />}
          {a.type === "assign_team" && <Fill text={t("— the least busy available member of {team}")} parts={{ team: <Pick label={t("Team")} value={a.team ?? ""} placeholder={t("choose a team…")} options={named(vocab.teams)} onChange={(team) => onChange({ ...a, team })} /> }} />}
          {a.type === "add_label" && <Pick label={t("Label")} value={a.label ?? ""} placeholder={t("choose a label…")} options={named(vocab.labels)} onChange={(l) => onChange({ ...a, label: l })} />}
        </div>
        {canEdit && (
          <div className="flex shrink-0 items-center">
            <button type="button" className="grid size-8 place-items-center rounded-full text-mute hover:bg-fg/[.06] hover:text-fg disabled:opacity-30" disabled={n === 1} onClick={() => onMove(-1)} aria-label={t("Move “{x}” up", { x: label })}>↑</button>
            <button type="button" className="grid size-8 place-items-center rounded-full text-mute hover:bg-fg/[.06] hover:text-fg disabled:opacity-30" disabled={n === count} onClick={() => onMove(1)} aria-label={t("Move “{x}” down", { x: label })}>↓</button>
            {count > 1 && <RemoveButton label={t("Remove the action “{x}”", { x: label })} onClick={onRemove} />}
          </div>
        )}
      </div>

      <div className="pl-8">
        {a.type === "set_status" && family === "ticket" && <Hint>{t("Only resolved tickets and tickets waiting on their requester can be closed this way: an automation follows the same rules as the system.")}</Hint>}
        {a.type === "unassign" && <Hint>{t("Only a ticket nobody has picked up yet goes back to the queue: an automation can't take work away from someone.")}</Hint>}
        {a.type === "escalate" && <Hint>{t("The assignee's manager is told, or every manager when there is none, and the ticket is marked as escalated.")}</Hint>}
        {(a.type === "reply" || a.type === "add_note") && (
          <Message label={a.type === "reply" ? t("Reply") : family === "ticket" ? t("Internal note") : t("Task comment")} value={a.body ?? ""} max={a.type === "reply" ? 5000 : 2000}
            family={family} onChange={(body) => onChange({ ...a, body })}
            hint={a.type === "reply" ? t("Sent to the requester in your name, marked as written by this automation.") : undefined} />
        )}
        {a.type === "notify" && <Recipients a={a} family={family} vocab={vocab} onChange={onChange} />}
        {a.type === "create_task" && <TaskFields a={a} family={family} vocab={vocab} onChange={onChange} />}
      </div>
    </li>
  );
}

/** A translated phrase with controls in its {slots}, so each language keeps its own word order. */
function Fill({ text, parts }: { text: string; parts: Record<string, ReactNode> }) {
  return <>{text.split(/(\{\w+\})/).map((x, i) => {
    const m = /^\{(\w+)\}$/.exec(x);
    return m ? <Fragment key={i}>{parts[m[1]!]}</Fragment> : x.trim() ? <span key={i}>{x.trim()}</span> : null;
  })}</>;
}

const Hint = ({ children }: { children: ReactNode }) => <p className="mt-2 text-[13px] text-mute">{children}</p>;

function Message({ label, value, max, family, onChange, hint, optional }: { label: string; value: string; max: number; family: Family; onChange: (v: string) => void; hint?: string; optional?: boolean }) {
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  const insert = (token: string) => {
    const el = ref.current;
    const at = el?.selectionStart ?? value.length;
    const next = value.slice(0, at) + token + value.slice(el?.selectionEnd ?? at);
    onChange(next.slice(0, max));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + token.length, at + token.length); });
  };
  return (
    <div className="mt-3">
      <label htmlFor={id} className="label">{label}{optional && <span className="font-normal text-mute"> · {t("optional")}</span>}</label>
      <textarea id={id} ref={ref} className="field min-h-[88px] text-[14.5px]" value={value} maxLength={max} onChange={(e) => onChange(e.target.value)} />
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-[12.5px] text-mute">{t("Insert:")}</span>
        {PLACEHOLDERS[family].map((p) => <Chip key={p} onClick={() => insert(p)} label={t("Insert {x}", { x: p })}><code className="text-[12px]">{p}</code></Chip>)}
      </div>
      {hint && <Hint>{hint}</Hint>}
    </div>
  );
}

function Recipients({ a, family, vocab, onChange }: { a: Action; family: Family; vocab: Vocab; onChange: (a: Action) => void }) {
  const to = a.to ?? [];
  const toggle = (v: string) => onChange({ ...a, to: to.includes(v) ? to.filter((x) => x !== v) : [...to, v] });
  const people = vocab.people.filter((p) => to.includes(p.id));
  const [msg, setMsg] = useState(!!a.message);
  return (
    <div className="mt-3">
      <p className="label" id={`${family}-who`}>{t("Who")}</p>
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-labelledby={`${family}-who`}>
        {RECIPIENTS.filter((r) => r.families.includes(family)).map((r) => <Chip key={r.value} on={to.includes(r.value)} onClick={() => toggle(r.value)}>{r.label()}</Chip>)}
        {people.map((p) => <Chip key={p.id} on onClick={() => toggle(p.id)} label={t("Remove {x}", { x: p.name })}>{p.name}</Chip>)}
        <Pick label={t("Add someone")} value="" placeholder={t("+ someone else")} options={vocab.people.filter((p) => !to.includes(p.id)).map((p) => ({ value: p.id, label: p.name }))}
          onChange={(v) => v && toggle(v)} className="!rounded-full !border-dashed !border-line-strong !bg-transparent !py-1 !text-[13px] !font-normal !text-mute" />
      </div>
      {msg || a.message ? (
        <Message label={t("Message")} optional value={a.message ?? ""} max={500} family={family} onChange={(message) => onChange({ ...a, message })} />
      ) : (
        <button type="button" className="mt-2 text-[13.5px] font-medium text-mute underline-offset-2 hover:text-fg hover:underline" onClick={() => setMsg(true)}>{t("Add a message")}</button>
      )}
    </div>
  );
}

function TaskFields({ a, family, vocab, onChange }: { a: Action; family: Family; vocab: Vocab; onChange: (a: Action) => void }) {
  const id = useId();
  const projects = [
    { value: "", label: t("no project") },
    ...(family !== "ticket" ? [{ value: "this", label: family === "project" ? t("this project") : t("the same project") }] : []),
    ...vocab.projects.map((p) => ({ value: p.id, label: p.name })),
  ];
  const owners = [
    { value: "", label: t("nobody yet") },
    ...(family !== "project" ? [{ value: "assignee", label: t("the assignee") }] : []),
    ...(family !== "ticket" ? [{ value: "project_owner", label: t("the project owner") }] : []),
    ...vocab.people.map((p) => ({ value: p.id, label: p.name })),
  ];
  return (
    <div className="mt-3 space-y-3">
      <div>
        <label htmlFor={id} className="label">{t("Task title")}</label>
        <input id={id} className="field text-[14.5px]" maxLength={200} value={a.title ?? ""} onChange={(e) => onChange({ ...a, title: e.target.value })} />
        <p className="mt-1.5 text-[12.5px] text-mute">{t("You can use {x}.", { x: PLACEHOLDERS[family].join(" ") })}</p>
      </div>
      <p className="flex flex-wrap items-center gap-2 text-[14.5px]">
        <Fill text={t("in {project} for {person}, due {due}")} parts={{
          project: <Pick label={t("Project")} value={a.project ?? ""} options={projects} onChange={(v) => onChange({ ...a, project: v || null })} />,
          person: <Pick label={t("Task assignee")} value={a.assignee ?? ""} options={owners} onChange={(v) => onChange({ ...a, assignee: v || null })} />,
          due: <Pick label={t("Due date")} value={a.due_days == null ? "" : String(a.due_days)} onChange={(v) => onChange({ ...a, due_days: v === "" ? null : Number(v) })}
          options={[{ value: "", label: t("no due date") }, { value: "0", label: t("the same day") }, ...[1, 2, 3, 5, 7, 14, 30].map((n) => ({ value: String(n), label: n === 1 ? t("the next day") : t("{n} days later", { n }) }))]} />,
        }} />
      </p>
    </div>
  );
}

// ───────────────────────────────────────────── dry run
interface Picked { id: string; label: string }
interface TestResult { kind: Family; matched: boolean; conditions: { ok: boolean; actual: unknown }[]; actions: Outcome[] }

function TestPanel({ draft, family, vocab, canTest }: { draft: Draft; family: Family; vocab: Vocab; canTest: boolean }) {
  const me = useMe();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Picked | null>(null);
  const [result, setResult] = useState<{ r: TestResult; draft: Draft } | null>(null);
  useEffect(() => { setPicked(null); setResult(null); }, [family]);
  const issues = problems({ ...draft, name: draft.name || "x" });

  const found = useQuery({
    queryKey: ["automations", "test-pick", me.orgId, family, q],
    enabled: canTest,
    queryFn: async (): Promise<Picked[]> => {
      const term = q.trim();
      if (family === "ticket") {
        let s = supabase.from("tickets").select("id, number, title").eq("org_id", me.orgId).order("created_at", { ascending: false }).limit(6);
        const num = Number(term.replace(/^tck-?/i, ""));
        if (term) s = Number.isInteger(num) && num > 0 ? s.eq("number", num) : s.ilike("title", `%${term.replace(/[%_]/g, "")}%`);
        return ((await must(s)) as { id: string; number: number; title: string }[]).map((x) => ({ id: x.id, label: `${ticketRef(x.number)} · ${x.title}` }));
      }
      const table = family === "task" ? "tasks" : "projects";
      let s = supabase.from(table).select("id, title").eq("org_id", me.orgId).order("created_at", { ascending: false }).limit(6);
      if (term) s = s.ilike("title", `%${term.replace(/[%_]/g, "")}%`);
      return ((await must(s)) as { id: string; title: string }[]).map((x) => ({ id: x.id, label: x.title }));
    },
  });
  const run = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("automation_test", { p_org: me.orgId, p_rule: toRow(draft), p_entity: picked!.id });
      if (error) throw asError(error);
      return data as TestResult;
    },
    onSuccess: (r) => setResult({ r, draft }),
  });
  const stale = result && JSON.stringify(toRow(result.draft)) !== JSON.stringify(toRow(draft));
  const noun = family === "ticket" ? t("a ticket") : family === "task" ? t("a task") : t("a project");

  return (
    <div>
      <p className="eyebrow mb-1 text-white/60">{t("Dry run")}</p>
      <h2 className="text-[20px] font-medium tracking-[-0.02em]">{t("Test against {x}", { x: noun })}</h2>
      <p className="mt-1.5 text-[13.5px] text-white/65">{t("See which conditions match and what would happen. Nothing is changed and nobody is notified.")}</p>
      {!canTest ? <p className="mt-6 text-[13.5px] text-white/65">{t("Managers and admins can test automations.")}</p> : (
        <>
          <label htmlFor="test-q" className="label mt-6">{family === "ticket" ? t("Find a ticket by number or title") : family === "task" ? t("Find a task") : t("Find a project")}</label>
          <input id="test-q" className="field text-[14.5px]" value={q} onChange={(e) => { setQ(e.target.value); setPicked(null); }} placeholder={family === "ticket" ? t("e.g. 42 or printer") : t("Type a few letters")} />
          <ul className="mt-2 space-y-1" aria-label={t("Matches")}>
            {found.isPending && <li className="px-2 py-2 text-white/60"><Spinner /></li>}
            {found.data?.map((x) => (
              <li key={x.id}>
                <button type="button" onClick={() => { setPicked(x); setResult(null); }} aria-pressed={picked?.id === x.id}
                  className={clsx("w-full truncate rounded-[10px] px-3 py-2 text-left text-[14px] transition-colors", picked?.id === x.id ? "bg-white text-navy" : "hover:bg-white/10")}>
                  {x.label}
                </button>
              </li>
            ))}
            {found.data && !found.data.length && <li className="px-2 py-2 text-[13.5px] text-white/60">{t("Nothing found.")}</li>}
          </ul>
          <button type="button" className="btn mt-4 w-full bg-white text-navy hover:bg-white/90" disabled={!picked || run.isPending || issues.length > 0} onClick={() => run.mutate()}>
            {run.isPending ? <Spinner /> : t("Run the test")}
          </button>
          {issues.length > 0 && <p className="mt-2 text-[13px] text-white/65">{t("Finish the automation to test it.")}</p>}
          <div className="mt-3"><ErrorNote error={run.error} /></div>
          {result && <TestReport r={result.r} draft={result.draft} vocab={vocab} stale={!!stale} />}
        </>
      )}
    </div>
  );
}

function TestReport({ r, draft, vocab, stale }: { r: TestResult; draft: Draft; vocab: Vocab; stale: boolean }) {
  return (
    <section aria-live="polite" className={clsx("mt-6 space-y-5", stale && "opacity-60")}>
      {stale && <p className="text-[13px] text-white/70">{t("The automation changed since this test: run it again.")}</p>}
      <div className="card p-4">
        <p className="text-[15px] font-medium">{r.matched ? t("It would run.") : t("It would not run: the conditions aren't met.")}</p>
        {!!draft.conditions.length && (
          <ul className="mt-3 space-y-2 text-[13.5px]">
            {draft.conditions.map((c, i) => {
              const res = r.conditions[i];
              return (
                <li key={i}>
                  <Verdict ok={res?.ok ?? null}>
                    <span className="sr-only">{res?.ok ? t("Matches:") : t("Does not match:")} </span>
                    {describeCondition(c, r.kind, vocab)}
                    {c.field !== "business_hours" && !["title", "description"].includes(c.field) && (
                      <span className="block text-white/60">{t("Here: {x}", { x: describeValue(c.field, r.kind, res?.actual, vocab) })}</span>
                    )}
                    {c.field === "business_hours" && <span className="block text-white/60">{res?.actual ? t("Now: within working hours") : t("Now: outside working hours")}</span>}
                  </Verdict>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {r.matched && (
        <div>
          <p className="eyebrow mb-2 text-white/60">{t("What would happen, in order")}</p>
          <ol className="space-y-2 text-[13.5px]">
            {r.actions.map((o, i) => (
              <li key={i} className="card px-3.5 py-2.5">
                <Verdict ok={o.reason === "unchanged" ? null : o.ok}>
                  <span className="sr-only">{o.ok ? t("Would happen:") : t("Would not happen:")} </span>
                  {capital(describeOutcome(o, r.kind, vocab))}
                  {o.ok && o.body && <span className="mt-1 block whitespace-pre-wrap text-white/65">{quote(o.body)}</span>}
                </Verdict>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

