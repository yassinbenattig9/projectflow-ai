import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ErrorNote, QueryError, Spinner } from "../../components/ui";
import { locale, t } from "../../lib/prefs";
import { usePeople } from "../../lib/data";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Section, asError, must } from "../admin/kit";
import { FIELDS, MAX_BYTES, MULTI, PRIORITIES, REQUIRED, TASK_STATUSES, TICKET_STATUSES, fold, personKey, type Config, type Field, type Item, type Kind, type Msg, type Source } from "./parse";
import { Report } from "./Report";
import { loadError, problemText, valueLabel } from "./text";
import type { Analysis, Choices, Request } from "./worker";

const BATCH = 50;
type Step = "file" | "columns" | "values" | "preview" | "running" | "report";
interface Past { id: string; file_name: string; source: Source; kind: Kind; status: string; created_at: string; file_hash: string; settings: Config }

function useWorker() {
  const ref = useRef<{ w: Worker; pending: Map<number, { ok: (r: unknown) => void; no: (e: Error) => void }>; n: number } | null>(null);
  useEffect(() => () => { ref.current?.w.terminate(); ref.current = null; }, []);
  return <T,>(m: Request) => new Promise<T>((ok, no) => {
    if (!ref.current) {
      const w = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
      const pending = new Map<number, { ok: (r: unknown) => void; no: (e: Error) => void }>();
      w.onmessage = (e: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
        const p = pending.get(e.data.id);
        pending.delete(e.data.id);
        if (e.data.error !== undefined) p?.no(new Error(e.data.error)); else p?.ok(e.data.result);
      };
      ref.current = { w, pending, n: 0 };
    }
    const id = ++ref.current.n;
    ref.current.pending.set(id, { ok: ok as (r: unknown) => void, no });
    ref.current.w.postMessage({ ...m, id });
  });
}

const fieldLabel = (f: Field): string => ({
  id: t("Source ID"), title: t("Title"), description: t("Description"), status: t("Status"), priority: t("Priority"),
  created: t("Created date"), updated: t("Updated date"), resolved: t("Resolved date"), due: t("Due date"), start: t("Start date"),
  estimate: t("Estimate (hours)"), requester_name: t("Requester name"), requester_email: t("Requester email"), assignee: t("Assignee"),
  labels: t("Labels"), project: t("Project"), comment: t("Comment"), attachment: t("Attachment link"), email: t("Email"), full_name: t("Full name"), company: t("Company"),
}[f]);

export default function Import() {
  const me = useMe();
  const qc = useQueryClient();
  const run = useWorker();
  const people = usePeople(me.orgId);
  const members = [...(people.data?.values() ?? [])].sort((a, b) => a.full_name.localeCompare(b.full_name));

  const [step, setStep] = useState<Step>("file");
  const [source, setSource] = useState<Source>("csv");
  const [kind, setKind] = useState<Kind>("tickets");
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<Analysis | null>(null);
  const [choices, setChoices] = useState<Choices | null>(null);
  const [cfg, setCfg] = useState<Config>({ kind: "tickets", mapping: {}, statuses: {}, priorities: {}, people: {}, order: "dmy", keepExtra: true });
  const [orderPicked, setOrderPicked] = useState(false);
  const [preview, setPreview] = useState<{ items: Item[]; problems: Msg[] } | null>(null);
  const [resume, setResume] = useState<Past | null>(null);
  const [importId, setImportId] = useState<string | null>(null);
  const [done, setDone] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [open, setOpen] = useState<Past | null>(null);
  const set = (o: Partial<Config>) => setCfg((c) => ({ ...c, ...o }));

  const history = useQuery({
    queryKey: ["import", "history", me.orgId],
    queryFn: async () => (await must(supabase.from("imports").select("id, file_name, source, kind, status, created_at, file_hash, settings")
      .eq("org_id", me.orgId).order("created_at", { ascending: false }).limit(20))) as Past[],
  });
  const projects = useQuery({
    queryKey: ["import", "projects", me.orgId],
    queryFn: async () => (await must(supabase.from("projects").select("id, title").eq("org_id", me.orgId).order("title"))) as { id: string; title: string }[],
  });

  useEffect(() => {
    if (step !== "running") return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [step]);

  const attempt = async (fn: () => Promise<void>) => {
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e as Error); } finally { setBusy(false); }
  };
  const reset = () => { setStep("file"); setFile(null); setInfo(null); setPreview(null); setResume(null); setImportId(null); setError(null); setDone(0); };

  const readChoices = async (k: Kind, mapping: Config["mapping"], saved?: Config) => {
    const c = await run<Choices>({ type: "choices", kind: k, mapping });
    // people with the same name as a member are matched for the reader, who can change any of them
    const byName = new Map(members.map((m) => [fold(m.full_name), m.id]));
    const matched = Object.fromEntries(c.people.flatMap((p) => { const id = byName.get(fold(p.name ?? "")); return id ? [[personKey(p), id]] : []; }));
    setChoices(c);
    setOrderPicked(c.date.order !== "ambiguous" && c.date.order !== "mixed" || !!saved);
    set({
      mapping, statuses: { ...c.statuses, ...saved?.statuses }, priorities: { ...c.priorities, ...saved?.priorities },
      people: { ...matched, ...saved?.people }, order: saved?.order ?? (c.date.order === "mdy" ? "mdy" : "dmy"),
    });
  };

  const load = (f: File) => attempt(async () => {
    if (f.size > MAX_BYTES) throw new Error(t("This file is larger than 20 MB. Split it (by date or by project) and import the parts one after the other."));
    const k: Kind = source === "trello" ? "board" : kind;
    let a: Analysis;
    try { a = await run<Analysis>({ type: "load", file: f, source, kind: k }); }
    catch (e) { throw new Error(loadError((e as Error).message)); }
    const past = history.data?.find((p) => p.status === "running" && p.file_hash === a.hash && p.source === source && p.kind === k) ?? null;
    const name = a.boardName ?? f.name.replace(/\.[^.]+$/, "");
    const next: Config = { kind: k, mapping: a.mapping, statuses: {}, priorities: {}, people: {}, order: "dmy", keepExtra: true, projectName: name, ...past?.settings };
    setFile(f); setInfo(a); setResume(past); setCfg(next);
    if (source === "trello") { await readChoices(k, next.mapping, past?.settings); setStep("values"); }
    else setStep("columns");
  });

  const build = () => attempt(async () => {
    setPreview(await run<{ items: Item[]; problems: Msg[] }>({ type: "build", config: cfg }));
    setStep("preview");
  });

  const start = () => attempt(async () => {
    const items = preview!.items;
    const id = (await must(supabase.rpc("import_start", {
      p_org: me.orgId, p_source: source, p_kind: cfg.kind, p_file_name: file!.name, p_file_hash: info!.hash, p_total: items.length, p_settings: cfg,
    }))) as string;
    setImportId(id); setStep("running");
    await send(id, 0);
  });
  // on a network failure, `done` says where to carry on; rows already in are skipped anyway
  const send = async (id: string, from: number) => {
    const items = preview!.items;
    for (let i = from; i < items.length; i += BATCH) {
      const { error: e } = await supabase.rpc("import_batch", { p_import: id, p_rows: items.slice(i, i + BATCH) });
      if (e) throw asError(e);
      setDone(Math.min(i + BATCH, items.length));
    }
    await must(supabase.rpc("import_finish", { p_import: id }));
    setStep("report");
    void qc.invalidateQueries();
  };

  const statuses = cfg.kind === "tickets" ? TICKET_STATUSES : TASK_STATUSES;
  const headers = info ? [...new Set(info.headers)] : [];
  const indexes = (h: string) => info!.headers.flatMap((x, i) => (x === h ? [i] : []));
  const fieldOf = (h: string) => (Object.keys(cfg.mapping) as Field[]).find((f) => cfg.mapping[f]!.some((i) => info!.headers[i] === h)) ?? "";
  const assign = (h: string, field: Field | "") => {
    const mine = indexes(h);
    const mapping: Config["mapping"] = {};
    for (const [f, cols] of Object.entries(cfg.mapping) as [Field, number[]][]) {
      const rest = cols.filter((i) => !mine.includes(i));
      if (rest.length && (f !== field || MULTI.includes(f))) mapping[f] = rest;
    }
    if (field) mapping[field] = MULTI.includes(field) ? [...(mapping[field] ?? []), ...mine] : [mine[0]!];
    set({ mapping });
  };
  const required = cfg.kind === "board" ? null : REQUIRED[cfg.kind];

  const target = cfg.kind === "tasks" || cfg.kind === "board" ? (
    <div>
      <label className="label" htmlFor="imp-project">{t("Put the tasks in")}</label>
      <select id="imp-project" className="field" value={cfg.projectId ?? ""} onChange={(e) => set({ projectId: e.target.value || undefined })}>
        <option value="">{cfg.kind === "board" ? t("A new project named after the board") : cfg.mapping.project ? t("The projects named in the file") : t("A new project")}</option>
        {projects.data?.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
      </select>
      {cfg.kind === "tasks" && !cfg.mapping.project && !cfg.projectId && <>
        <label className="label mt-3" htmlFor="imp-project-name">{t("Name of the new project (empty: tasks without a project)")}</label>
        <input id="imp-project-name" className="field" maxLength={200} value={cfg.projectName ?? ""} onChange={(e) => set({ projectName: e.target.value })} />
      </>}
    </div>
  ) : null;

  if (open) return <Report id={open.id} fileName={open.file_name} undone={open.status === "undone"} onClose={() => setOpen(null)} />;

  return (
    <div className="space-y-6">
      {step === "file" && (
        <Section title={t("Import")} hint={t("Bring tickets, tasks and contacts from another tool. Original dates and authors are kept, nobody is notified or invited, and you can undo it.")}>
          <fieldset>
            <legend className="label">{t("Where does it come from?")}</legend>
            <div className="flex flex-wrap gap-4">
              {([["csv", t("CSV file")], ["trello", "Trello"], ["jira", "Jira"]] as const).map(([v, label]) => (
                <label key={v} className="flex items-center gap-2 text-[14.5px]">
                  <input type="radio" name="imp-source" checked={source === v} onChange={() => { setSource(v); if (kind === "contacts") setKind("tickets"); }} />{label}
                </label>
              ))}
            </div>
          </fieldset>
          <p className="mt-3 max-w-xl text-[13.5px] text-mute">
            {source === "trello" ? t("In Trello, open the board menu, choose Print, export, and share, then Export as JSON.")
              : source === "jira" ? t("In Jira, open the list of issues, then choose Export and CSV (all fields).")
                : t("The first line must hold the column names. Excel files: save as CSV first. Include an ID column to be able to update the same items later.")}
          </p>
          {source !== "trello" && (
            <div className="mt-4 max-w-xs">
              <label className="label" htmlFor="imp-kind">{t("Import as")}</label>
              <select id="imp-kind" className="field" value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
                <option value="tickets">{t("Tickets")}</option>
                <option value="tasks">{t("Tasks")}</option>
                {source === "csv" && <option value="contacts">{t("Contacts")}</option>}
              </select>
            </div>
          )}
          <div className="mt-4">
            <label className="label" htmlFor="imp-file">{t("File (up to 20 MB and 10,000 rows)")}</label>
            <input id="imp-file" key={source} type="file" className="field" disabled={busy || history.isPending}
              accept={source === "trello" ? ".json,application/json" : ".csv,.tsv,.txt,text/csv"} onChange={(e) => e.target.files?.[0] && void load(e.target.files[0])} />
          </div>
          {busy && <p role="status" className="mt-3 flex items-center gap-2 text-sm text-mute"><Spinner />{t("Reading the file…")}</p>}
          <div className="mt-3"><ErrorNote error={error} /></div>
        </Section>
      )}

      {info && (step === "columns" || step === "values" || step === "preview") && resume && (
        <p role="status" className="rounded-xl border border-line-strong px-3 py-2 text-sm">{t("This file was not finished last time. Your choices are back; rows already imported will not be duplicated.")}</p>
      )}

      {step === "columns" && info && (
        <Section title={t("Match the columns")} hint={t("{rows} rows, {encoding}. Check what each column is.", { rows: info.rows, encoding: info.encoding })}>
          <ul className="divide-y divide-line">
            {headers.map((h, n) => (
              <li key={h} className="grid gap-2 py-2.5 sm:grid-cols-[minmax(0,1fr)_220px] sm:items-center">
                <label htmlFor={`col-${n}`} className="min-w-0 text-[14px]">
                  <span className="block break-words font-medium">{h || t("(no name)")}{indexes(h).length > 1 ? ` ×${indexes(h).length}` : ""}</span>
                  <span className="block truncate text-[13px] text-mute">{info.sample.map((r) => r[indexes(h)[0]!]).filter(Boolean).join(" · ")}</span>
                </label>
                <select id={`col-${n}`} className="field" value={fieldOf(h)} onChange={(e) => assign(h, e.target.value as Field | "")}>
                  <option value="">{t("No matching field")}</option>
                  {FIELDS[cfg.kind as Exclude<Kind, "board">].map((f) => <option key={f} value={f}>{fieldLabel(f)}</option>)}
                </select>
              </li>
            ))}
          </ul>
          {cfg.kind !== "contacts" && (
            <label className="mt-4 flex items-start gap-2 text-[14px]">
              <input type="checkbox" className="mt-1" checked={cfg.keepExtra} onChange={(e) => set({ keepExtra: e.target.checked })} />
              {t("Add the columns with no matching field to the description, so nothing is lost")}
            </label>
          )}
          <div className="mt-4">{target}</div>
          {required && !cfg.mapping[required] && <p role="alert" className="mt-3 text-sm text-bad">{t("Choose which column is “{field}” to continue.", { field: fieldLabel(required) })}</p>}
          <div className="mt-3"><ErrorNote error={error} /></div>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="button" className="btn btn-solid" disabled={busy || !!(required && !cfg.mapping[required])}
              onClick={() => void attempt(async () => { await readChoices(cfg.kind, cfg.mapping, resume?.settings); setStep("values"); })}>
              {busy ? <Spinner /> : t("Continue")}
            </button>
            <button type="button" className="btn btn-ghost" onClick={reset}>{t("Choose another file")}</button>
          </div>
        </Section>
      )}

      {step === "values" && choices && (
        <Section title={t("Match values and people")} hint={t("Nobody is invited or emailed. A person you don't match keeps their name on what they wrote.")}>
          {(choices.date.order === "ambiguous" || choices.date.order === "mixed") && (
            <fieldset className="mb-5 rounded-xl border border-line-strong p-3">
              <legend className="px-1 text-[14px] font-medium">{choices.date.order === "mixed"
                ? t("The dates in this file mix both orders. Which one should be used? Dates that don't fit are listed in the report.")
                : t("Is {value} day/month or month/day?", { value: choices.date.example ?? "" })}</legend>
              {([["dmy", t("Day first (3 April is 03/04)")], ["mdy", t("Month first (3 April is 04/03)")]] as const).map(([v, label]) => (
                <label key={v} className="mr-5 inline-flex items-center gap-2 text-[14px]">
                  <input type="radio" name="imp-order" checked={orderPicked && cfg.order === v} onChange={() => { set({ order: v }); setOrderPicked(true); }} />{label}
                </label>
              ))}
            </fieldset>
          )}
          {([[t("Statuses"), "statuses", statuses], [t("Priorities"), "priorities", PRIORITIES]] as const).map(([title, key, options]) =>
            Object.keys(cfg[key]).length > 0 && (
              <div key={key} className="mb-5">
                <h3 className="mb-2 text-[14.5px] font-medium">{title}</h3>
                <ul className="space-y-2">
                  {Object.entries(cfg[key]).map(([from, to], n) => (
                    <li key={from} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_220px] sm:items-center">
                      <label htmlFor={`${key}-${n}`} className="break-words text-[14px]">{from}</label>
                      <select id={`${key}-${n}`} className="field" value={to} onChange={(e) => set({ [key]: { ...cfg[key], [from]: e.target.value } })}>
                        {options.map((o) => <option key={o} value={o}>{valueLabel(o)}</option>)}
                      </select>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          {choices.people.length > 0 && (
            <div className="mb-2">
              <h3 className="mb-2 text-[14.5px] font-medium">{t("People")}</h3>
              <ul className="max-h-96 space-y-2 overflow-y-auto p-1">
                {choices.people.map((p, n) => (
                  <li key={personKey(p)} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_220px] sm:items-center">
                    <label htmlFor={`who-${n}`} className="break-words text-[14px]">{p.name}{p.email && p.email !== p.name ? ` (${p.email})` : ""}</label>
                    <select id={`who-${n}`} className="field" value={cfg.people[personKey(p)] ?? ""} onChange={(e) => set({ people: { ...cfg.people, [personKey(p)]: e.target.value } })}>
                      <option value="">{p.email ? t("Match by email, else keep the name") : t("Not a member (keep the name)")}</option>
                      {members.map((m) => <option key={m.id} value={m.id}>{m.full_name}</option>)}
                    </select>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {cfg.kind === "board" && <div className="mt-4">{target}</div>}
          <div className="mt-3"><ErrorNote error={error} /></div>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="button" className="btn btn-solid" disabled={busy || !orderPicked} onClick={() => void build()}>{busy ? <Spinner /> : t("Preview")}</button>
            <button type="button" className="btn btn-ghost" onClick={() => (source === "trello" ? reset() : setStep("columns"))}>{t("Back")}</button>
          </div>
        </Section>
      )}

      {step === "preview" && preview && (
        <Section title={t("Check before importing")} hint={t("{n} items will be processed. Here are the first ones.", { n: preview.items.length })}>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[480px] text-left text-[13.5px]">
              <thead className="text-dim"><tr><th className="py-1.5 pr-3 font-medium">{t("Title")}</th><th className="pr-3 font-medium">{t("Status")}</th><th className="pr-3 font-medium">{t("Created date")}</th><th className="font-medium">{t("Comments")}</th></tr></thead>
              <tbody className="divide-y divide-line">
                {preview.items.slice(0, 10).map((i) => (
                  <tr key={`${i.entity}:${i.key}`}>
                    <td className="max-w-[280px] truncate py-1.5 pr-3">{i.title ?? i.email}</td>
                    <td className="pr-3">{i.status ? valueLabel(i.status) : ""}</td>
                    <td className="pr-3 tabular-nums">{i.created_at ? new Date(i.created_at).toLocaleDateString(locale()) : ""}</td>
                    <td className="tabular-nums">{i.comments?.length ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <h3 className="mt-5 text-[14.5px] font-medium">{t("Problems found: {n}", { n: preview.problems.length })}</h3>
          {!preview.problems.length ? <p className="text-sm text-mute">{t("None. The report will list anything that could not be carried over.")}</p> : (
            <ul className="mt-1 max-h-48 overflow-y-auto text-[13.5px] text-mute" tabIndex={0}>
              {preview.problems.slice(0, 100).map((p, i) => <li key={i} className="break-words py-0.5">{problemText(p)}</li>)}
            </ul>
          )}
          <div className="mt-3"><ErrorNote error={error} /></div>
          <div className="mt-5 flex flex-wrap gap-2">
            <button type="button" className="btn btn-solid" disabled={busy || !preview.items.length} onClick={() => void start()}>
              {busy ? <Spinner /> : t("Import {n} items", { n: preview.items.length })}
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setStep("values")}>{t("Back")}</button>
          </div>
        </Section>
      )}

      {step === "running" && preview && (
        <Section title={t("Importing…")} hint={t("Keep this tab open. If it closes, choose the same file again to finish: nothing is duplicated.")}>
          <progress className="h-2 w-full accent-rose" value={done} max={preview.items.length} aria-label={t("Import progress")} />
          <p role="status" className="mt-2 text-sm text-mute">{t("{done} of {total}", { done, total: preview.items.length })}</p>
          <div className="mt-3"><ErrorNote error={error} /></div>
          {error && <button type="button" className="btn btn-solid mt-3" disabled={busy} onClick={() => void attempt(() => send(importId!, done))}>{t("Try again")}</button>}
        </Section>
      )}

      {step === "report" && importId && <Report id={importId} fileName={file?.name ?? ""} undone={false} onClose={reset} />}

      {step === "file" && (
        <Section title={t("Past imports")}>
          {history.error ? <QueryError compact error={history.error} onRetry={() => void history.refetch()} />
            : history.isPending ? <div className="skeleton h-24" />
              : !history.data.length ? <p className="text-sm text-mute">{t("No imports yet. Choose a file above to start.")}</p> : (
                <ul className="divide-y divide-line">
                  {history.data.map((p) => (
                    <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-[14px]">
                      <span className="min-w-0 break-all">
                        {p.file_name}
                        <span className="block text-[13px] text-mute">
                          {new Date(p.created_at).toLocaleString(locale())} · {p.status === "done" ? t("Finished") : p.status === "undone" ? t("Undone") : t("Unfinished: choose the same file again to finish")}
                        </span>
                      </span>
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(p)}>{t("Report")}</button>
                    </li>
                  ))}
                </ul>
              )}
        </Section>
      )}
    </div>
  );
}
