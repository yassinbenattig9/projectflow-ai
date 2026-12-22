/**
 * Project docs: Markdown pages nested one level, with write/preview tabs, who edited last, version history and files per page.
 * Route: /app/projects/:id/docs[/:docId]. Who reads and writes follows the project (staff, its owner and members).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Plus } from "../../components/icons";
import { Avatar, Empty, ErrorNote, Page, Spinner, useToast } from "../../components/ui";
import { ago, useLive, usePeople } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { useConfirm } from "../admin/kit";
import { lineDiff, type DiffLine } from "../kb/diff";
import { ArticleBody } from "../kb/Markdown";
import { History, Pencil } from "../kb/parts";
import { Trash } from "../work/icons";
import { Attachments } from "./Attachments";
import { docTree, useDocVersions, useDocs, useProjectVisible, type Doc, type DocVersion } from "./data";
import { Chevron, Pages } from "./icons";

const when = (iso: string) => new Date(iso).toLocaleString(locale(), { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export default function Docs() {
  const { id = "", docId } = useParams();
  const [sp, setSp] = useSearchParams();
  const me = useMe();
  const navigate = useNavigate();
  const project = useQuery({
    queryKey: ["files", "project", id],
    queryFn: async () => {
      const { data, error } = await supabase.from("projects").select("id, title, org_id").eq("id", id).maybeSingle();
      if (error) throw error;
      return data as { id: string; title: string; org_id: string } | null;
    },
  });
  const visible = useProjectVisible(id);
  const manage = useQuery({
    queryKey: ["files", "can-manage", id],
    queryFn: async () => (await supabase.rpc("can_manage_project", { p_project: id })).data as boolean,
  });
  const docs = useDocs(id);
  useLive("project_docs", [["files", "docs", id]], `project_id=eq.${id}`);
  const all = docs.data ?? [];
  const tree = docTree(all);
  const current = all.find((d) => d.id === docId) ?? (docId ? undefined : tree[0]?.doc);
  const creating = sp.get("new") === "1";
  const parentForNew = sp.get("parent");

  // open the first page when none is selected, so the URL always names what is on screen
  useEffect(() => {
    if (!docId && !creating && tree[0]) navigate(`/app/projects/${id}/docs/${tree[0].doc.id}`, { replace: true });
  }, [docId, creating, tree, id, navigate]);

  if (project.isPending || visible.isPending || docs.isPending) return <Page><div className="grid h-40 place-items-center text-mute"><Spinner /></div></Page>;
  if (!project.data || !visible.data) {
    return <Page><Empty title={t("These docs aren't available")} action={<Link to="/app/projects" className="btn btn-ghost">{t("Back to projects")}</Link>}>
      {t("Docs are open to the project's owner, its members and the support team.")}
    </Empty></Page>;
  }
  const startNew = (parent?: string) => setSp(parent ? { new: "1", parent } : { new: "1" });

  return (
    <Page wide>
      <nav aria-label={t("Breadcrumb")} className="mb-2 flex items-center gap-1.5 text-[13px] text-mute">
        <Link to={`/app/projects/${id}`} className="truncate hover:text-fg hover:underline">{project.data.title}</Link>
        <Chevron size={13} /><span className="text-fg">{t("Docs")}</span>
      </nav>
      <header className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-[clamp(24px,3vw,32px)] font-medium leading-[1.1] tracking-[-0.035em]">{t("Project docs")}</h1>
        <button type="button" className="btn btn-solid btn-sm" onClick={() => startNew()}><Plus size={14} /> {t("New page")}</button>
      </header>
      <ErrorNote error={docs.error} />

      <div className="grid gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
        <nav aria-label={t("Pages")} className="lg:sticky lg:top-20 lg:self-start">
          {tree.length === 0 ? <p className="text-[13px] text-mute">{t("No pages yet.")}</p> : (
            <ul className="space-y-0.5">
              {tree.map(({ doc, children }) => (
                <li key={doc.id}>
                  <PageLink doc={doc} project={id} active={current?.id === doc.id && !creating} />
                  {children.length > 0 && (
                    <ul className="ml-3 border-l border-line pl-2">
                      {children.map((c) => <li key={c.id}><PageLink doc={c} project={id} active={current?.id === c.id && !creating} /></li>)}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          )}
        </nav>

        <div className="min-w-0">
          {creating ? (
            <Editor key={`new-${parentForNew ?? ""}`} projectId={id} orgId={project.data.org_id} all={all} parentId={parentForNew}
              onDone={(saved) => { setSp({}); if (saved) navigate(`/app/projects/${id}/docs/${saved}`); }} />
          ) : current ? (
            <DocView key={current.id} doc={current} all={all} canManage={!!manage.data} meId={me.id} orgId={project.data.org_id}
              onAddChild={() => startNew(current.id)} />
          ) : docId ? (
            <Empty title={t("This page was deleted")} action={<Link to={`/app/projects/${id}/docs`} className="btn btn-ghost">{t("See all pages")}</Link>} />
          ) : (
            <Empty title={t("Start the project's handbook")} action={<button type="button" className="btn btn-solid" onClick={() => startNew()}><Plus size={14} /> {t("Write the first page")}</button>}>
              {t("Plans, decisions, how-tos: one place the whole team can read and edit, with every earlier version kept.")}
            </Empty>
          )}
        </div>
      </div>
    </Page>
  );
}

function PageLink({ doc, project, active }: { doc: Doc; project: string; active: boolean }) {
  return (
    <Link to={`/app/projects/${project}/docs/${doc.id}`} aria-current={active ? "page" : undefined}
      className={clsx("flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-[13.5px]", active ? "bg-ink text-on-ink" : "text-mute hover:bg-fg/[.04] hover:text-fg")}>
      <Pages size={14} className="shrink-0 opacity-70" /><span className="truncate">{doc.title}</span>
    </Link>
  );
}

function DocView({ doc, all, canManage, meId, orgId, onAddChild }: {
  doc: Doc; all: Doc[]; canManage: boolean; meId: string; orgId: string; onAddChild: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [confirm, confirmDialog] = useConfirm();
  const { data: people } = usePeople(orgId);
  const [editing, setEditing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [viewing, setViewing] = useState<DocVersion | null>(null);
  const [mode, setMode] = useState<"changes" | "text">("changes");
  const historyRef = useRef<HTMLHeadingElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  // the history sits below a possibly long page: bring it into view and move focus to it
  useEffect(() => {
    if (!showHistory) return;
    historyRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    historyRef.current?.focus({ preventScroll: true });
  }, [showHistory]);
  const versions = useDocVersions(showHistory ? doc.id : undefined);
  const editor = doc.updated_by ? people?.get(doc.updated_by) : undefined;
  const children = all.filter((d) => d.parent_id === doc.id);
  const historyId = useId();

  if (editing) return <Editor projectId={doc.project_id} orgId={orgId} all={all} doc={doc} onDone={() => setEditing(false)} />;

  const remove = async () => {
    const yes = await confirm({
      title: t("Delete “{title}”?", { title: doc.title }),
      body: children.length
        ? t("Its {n} sub-pages, their files and every earlier version go too. This can't be undone.", { n: children.length })
        : t("Its files and every earlier version go too. This can't be undone."),
      action: t("Delete page"), danger: true,
    });
    if (!yes) return;
    const { data, error } = await supabase.from("project_docs").delete().eq("id", doc.id).select("id");
    if (error || !data.length) return toast(error ? errorText(error) : t("You can't delete this page"), "bad");
    qc.invalidateQueries({ queryKey: ["files", "docs", doc.project_id] });
    toast(t("“{title}” deleted", { title: doc.title }));
    navigate(`/app/projects/${doc.project_id}/docs`);
  };

  const restore = async (v: DocVersion) => {
    const { data, error } = await supabase.from("project_docs").update({ title: v.title, body: v.body }).eq("id", doc.id).select("id");
    if (error || !data.length) return toast(error ? errorText(error) : t("You can't edit this page"), "bad");
    qc.invalidateQueries({ queryKey: ["files"] });
    setViewing(null);
    toast(t("Earlier version restored. The text it replaced is in the history."));
  };

  const shown = viewing ?? doc;
  return (
    <article className="space-y-5" aria-labelledby="doc-title">
      <div ref={topRef} tabIndex={-1} className="card scroll-mt-20 p-5 outline-none sm:p-7">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id="doc-title" className="break-words text-[24px] font-medium leading-tight tracking-[-0.03em]">{shown.title}</h2>
            <p className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12.5px] text-mute">
              {viewing ? t("Version written by {name} on {date}", { name: (viewing.edited_by && people?.get(viewing.edited_by)?.full_name) || t("someone"), date: when(viewing.edited_at) }) : <>
                <Avatar name={editor?.full_name} color={editor?.avatar_color} size={18} />
                <span>{t("Edited by {name}", { name: editor?.full_name ?? t("someone") })} · <time dateTime={doc.updated_at} title={when(doc.updated_at)}>{ago(doc.updated_at)}</time></span>
              </>}
            </p>
          </div>
          {!viewing && (
            <div className="flex flex-wrap gap-1.5">
              <button type="button" className="btn btn-solid btn-sm" onClick={() => setEditing(true)}><Pencil size={14} /> {t("Edit")}</button>
              {!doc.parent_id && <button type="button" className="btn btn-ghost btn-sm" onClick={onAddChild}><Plus size={14} /> {t("Sub-page")}</button>}
              <button type="button" className="btn btn-ghost btn-sm" aria-expanded={showHistory} aria-controls={historyId} onClick={() => setShowHistory((x) => !x)}>
                <History size={14} /> {t("History")}
              </button>
              {(doc.created_by === meId || canManage) && (
                <button type="button" className="btn btn-quiet btn-sm !px-2 hover:text-bad" onClick={remove} aria-label={t("Delete “{title}”", { title: doc.title })} title={t("Delete page")}><Trash size={15} /></button>
              )}
            </div>
          )}
        </div>
        {viewing && (
          <div className="mb-5 flex flex-wrap items-center gap-2 rounded-xl bg-fg/[.04] px-3 py-2 text-[13px]">
            <span className="mr-auto text-mute">{t("You are looking at an earlier version.")}</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setViewing(null)}>{t("Back to current")}</button>
            <button type="button" className="btn btn-solid btn-sm" onClick={() => restore(viewing)}>{t("Restore this version")}</button>
          </div>
        )}
        {viewing && (
          <div className="mb-4 flex rounded-full border border-line p-0.5 w-fit" role="tablist" aria-label={t("Editor view")}>
            {(["changes", "text"] as const).map((v) => (
              <button key={v} type="button" role="tab" aria-selected={mode === v} onClick={() => setMode(v)}
                className={clsx("rounded-full px-3 py-1 text-[12.5px] font-medium", mode === v ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
                {v === "changes" ? t("Changes since this version") : t("This version")}
              </button>
            ))}
          </div>
        )}
        {viewing && mode === "changes"
          ? <Diff lines={lineDiff([viewing.title, "", viewing.body].join("\n"), [doc.title, "", doc.body].join("\n"))} />
          : shown.body.trim() ? <ArticleBody markdown={shown.body} className="text-[15px]" /> : <p className="text-[14px] text-dim">{t("This page is empty.")}</p>}
      </div>

      {showHistory && (
        <section id={historyId} className="card p-5" aria-labelledby={`${historyId}-h`}>
          <h3 id={`${historyId}-h`} ref={historyRef} tabIndex={-1} className="mb-3 scroll-mt-20 text-[15px] font-medium outline-none">{t("Earlier versions")}</h3>
          {versions.isPending ? <Spinner /> : !versions.data?.length ? <p className="text-[13px] text-mute">{t("No earlier versions: this page hasn't been edited since it was written.")}</p> : (
            <ol className="divide-y divide-line">
              {versions.data.map((v) => (
                <li key={v.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 text-[13.5px]">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{v.title}</span>
                    <span className="block text-[12px] text-mute">{t("By {name}, {date}", { name: (v.edited_by && people?.get(v.edited_by)?.full_name) || t("someone"), date: when(v.edited_at) })}</span>
                  </span>
                  <button type="button" className="btn btn-ghost btn-sm" aria-pressed={viewing?.id === v.id} onClick={() => { setViewing(v); setMode("changes"); topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); topRef.current?.focus({ preventScroll: true }); }}>
                    {t("Read")}
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      <Attachments entity="doc" id={doc.id} orgId={orgId} framed />
      {confirmDialog}
    </article>
  );
}

function Editor({ projectId, orgId, all, doc, parentId, onDone }: {
  projectId: string; orgId: string; all: Doc[]; doc?: Doc; parentId?: string | null; onDone: (savedId?: string) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState(doc?.title ?? "");
  const [body, setBody] = useState(doc?.body ?? "");
  const [parent, setParent] = useState(doc ? doc.parent_id ?? "" : parentId ?? "");
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hasChildren = !!doc && all.some((d) => d.parent_id === doc.id);
  const parents = all.filter((d) => !d.parent_id && d.id !== doc?.id);
  const ids = useId();

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setError(t("Give the page a title."));
    setBusy(true);
    setError(null);
    const fields = { title: title.trim(), body, parent_id: parent || null };
    // optimistic concurrency: only overwrite the version this editor was opened on
    const q = doc
      ? supabase.from("project_docs").update(fields).eq("id", doc.id).eq("updated_at", doc.updated_at).select("id")
      : supabase.from("project_docs").insert({ ...fields, org_id: orgId, project_id: projectId }).select("id");
    const { data, error: err } = await q;
    setBusy(false);
    if (err) return setError(errorText(err));
    if (!data?.length) return setError(t("Someone else saved this page while you were editing. Copy your text, reload the page and apply your changes again."));
    qc.invalidateQueries({ queryKey: ["files"] });
    toast(doc ? t("Page saved") : t("Page created"));
    onDone(data[0]!.id);
  };

  return (
    <form onSubmit={save} className="card space-y-4 p-5 sm:p-7" aria-label={doc ? t("Edit page") : t("New page")}>
      <div>
        <label htmlFor={`${ids}-title`} className="label">{t("Title")}</label>
        <input id={`${ids}-title`} className="field text-[17px] font-medium" required maxLength={200} value={title} onChange={(e) => { setTitle(e.target.value); setError(null); }} autoFocus />
      </div>
      {!hasChildren && parents.length > 0 && (
        <div>
          <label htmlFor={`${ids}-parent`} className="label">{t("Sits under")}</label>
          <select id={`${ids}-parent`} className="field" value={parent} onChange={(e) => setParent(e.target.value)}>
            <option value="">{t("Nothing: a top-level page")}</option>
            {parents.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </div>
      )}
      <div>
        <div className="mb-1.5 flex items-end justify-between gap-3">
          <label htmlFor={`${ids}-body`} className="label !mb-0">{t("Content")}</label>
          <div className="flex rounded-full border border-line p-0.5" role="tablist" aria-label={t("Editor view")}>
            {(["write", "preview"] as const).map((v) => (
              <button key={v} type="button" role="tab" id={`${ids}-tab-${v}`} aria-selected={tab === v} aria-controls={`${ids}-panel-${v}`} tabIndex={tab === v ? 0 : -1}
                onClick={() => setTab(v)}
                onKeyDown={(e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); const n = v === "write" ? "preview" : "write"; setTab(n); document.getElementById(`${ids}-tab-${n}`)?.focus(); } }}
                className={clsx("rounded-full px-3 py-1 text-[12.5px] font-medium", tab === v ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
                {v === "write" ? t("Write") : t("Preview")}
              </button>
            ))}
          </div>
        </div>
        <div id={`${ids}-panel-write`} role="tabpanel" aria-labelledby={`${ids}-tab-write`} hidden={tab !== "write"}>
          <textarea id={`${ids}-body`} className="field min-h-[45vh] resize-y font-mono text-[13.5px] leading-relaxed" maxLength={100000} value={body}
            onChange={(e) => setBody(e.target.value)} spellCheck placeholder={t("## Goal\n\nWhat this page is for.\n\n- [ ] A task list\n| A | table |")} />
          <p className="mt-1.5 text-[11.5px] text-dim">{t("Markdown: ## heading, **bold**, - [ ] task, | tables |, `code`.")}</p>
        </div>
        <div id={`${ids}-panel-preview`} role="tabpanel" aria-labelledby={`${ids}-tab-preview`} hidden={tab !== "preview"} tabIndex={0}
          className="min-h-[45vh] rounded-xl border border-line p-5">
          {body.trim() ? <ArticleBody markdown={body} className="text-[15px]" /> : <p className="text-[13.5px] text-dim">{t("Nothing to preview yet.")}</p>}
        </div>
      </div>
      {error && <p role="alert" className="rounded-xl border border-bad/30 bg-bad/10 px-3 py-2 text-[13px] text-bad">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className="btn btn-ghost" onClick={() => onDone()}>{t("Cancel")}</button>
        <button type="submit" className="btn btn-solid" disabled={busy}>{busy && <Spinner />} {doc ? t("Save page") : t("Create page")}</button>
      </div>
    </form>
  );
}

/** Line changes from an earlier version to the current text; long unchanged runs fold. */
function Diff({ lines }: { lines: DiffLine[] }) {
  const added = lines.filter((l) => l.type === "add").length, removed = lines.filter((l) => l.type === "del").length;
  if (!added && !removed) return <p className="text-[14px] text-mute">{t("No differences with the current text.")}</p>;
  const rows: (DiffLine | { type: "fold"; n: number })[] = [];
  for (let i = 0; i < lines.length;) {
    let j = i;
    while (j < lines.length && lines[j]!.type === "same") j++;
    if (j - i > 6) { rows.push(...lines.slice(i, i + 2), { type: "fold", n: j - i - 4 }, ...lines.slice(j - 2, j)); i = j; }
    else if (j > i) { rows.push(...lines.slice(i, j)); i = j; }
    else rows.push(lines[i++]!);
  }
  return (
    <div>
      <p className="mb-3 text-[12.5px] text-mute">{t("Lines added: {added} · removed: {removed}", { added, removed })}</p>
      <div className="overflow-x-auto rounded-xl border border-line font-mono text-[12.5px] leading-relaxed" tabIndex={0} aria-label={t("Changes since this version")}>
        {rows.map((r, i) => r.type === "fold"
          ? <div key={i} className="border-y border-line bg-fg/[.03] px-3 py-1 text-dim">{t("… {n} unchanged lines", { n: r.n })}</div>
          : (
            <div key={i} className={clsx("flex min-w-fit whitespace-pre-wrap", r.type === "add" && "bg-ok/10", r.type === "del" && "bg-bad/10")}>
              <span aria-hidden className={clsx("w-7 shrink-0 select-none text-center", r.type === "add" ? "text-ok" : r.type === "del" ? "text-bad" : "text-dim")}>{r.type === "add" ? "+" : r.type === "del" ? "−" : ""}</span>
              <span className="sr-only">{r.type === "add" ? t("Added:") : r.type === "del" ? t("Removed:") : ""}</span>
              <span className={clsx("pr-3", r.type === "same" && "text-mute", r.type === "del" && "line-through decoration-bad/40")}>{r.text || " "}</span>
            </div>
          ))}
      </div>
    </div>
  );
}
