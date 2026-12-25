/** Org-wide file list for the support team: every attachment they can read, filtered and searchable. Filters live in the URL. */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Search } from "../../components/icons";
import { Empty, ErrorNote, Page, PageHeader, Spinner, useToast } from "../../components/ui";
import { ago, ticketRef, useLive, usePeople } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { Uploader } from "./Attachments";
import { downloadUrl, useSignedUrls, type Attachment } from "./data";
import { Download, KindIcon } from "./icons";
import { KIND_PATTERNS, formatBytes, kindOf, previewable, type FileEntity, type Kind } from "./lib";

const ENTITY_LABEL: Record<FileEntity, () => string> = {
  ticket: () => t("Tickets"), comment: () => t("Ticket replies and notes"), task: () => t("Tasks"),
  project: () => t("Projects"), doc: () => t("Project docs"), kb_article: () => t("Knowledge articles"),
};
const KIND_LABEL: Record<Kind, () => string> = {
  image: () => t("Images"), pdf: () => t("PDF"), doc: () => t("Documents"), sheet: () => t("Spreadsheets"),
  slides: () => t("Presentations"), archive: () => t("Archives"), text: () => t("Text"),
};
const LIMIT = 200;

/** Titles and links for the things files hang off, fetched in one round per entity type (RLS applies). */
async function describe(rows: Attachment[]) {
  const ids = (type: FileEntity) => [...new Set(rows.filter((r) => r.entity_type === type).map((r) => r.entity_id))];
  const out = new Map<string, { label: string; to: string }>();
  const run = async <T,>(type: FileEntity, q: (ids: string[]) => PromiseLike<{ data: unknown }>, map: (x: T) => [string, string, string]) => {
    const list = ids(type);
    if (!list.length) return;
    const { data } = await q(list);
    for (const x of (data ?? []) as T[]) { const [id, label, to] = map(x); out.set(id, { label, to }); }
  };
  await Promise.all([
    run("ticket", (l) => supabase.from("tickets").select("id, number, title").in("id", l),
      (x: { id: string; number: number; title: string }) => [x.id, `${ticketRef(x.number)} · ${x.title}`, `/app/tickets/${x.id}`]),
    run("comment", (l) => supabase.from("ticket_comments").select("id, ticket_id, tickets(number, title)").in("id", l),
      (x: { id: string; ticket_id: string; tickets: { number: number; title: string } | null }) =>
        [x.id, x.tickets ? `${ticketRef(x.tickets.number)} · ${x.tickets.title}` : t("Ticket reply"), `/app/tickets/${x.ticket_id}`]),
    run("task", (l) => supabase.from("tasks").select("id, title").in("id", l),
      (x: { id: string; title: string }) => [x.id, x.title, `/app/work/list?task=${x.id}`]),
    run("project", (l) => supabase.from("projects").select("id, title").in("id", l),
      (x: { id: string; title: string }) => [x.id, x.title, `/app/projects/${x.id}`]),
    run("doc", (l) => supabase.from("project_docs").select("id, title, project_id").in("id", l),
      (x: { id: string; title: string; project_id: string }) => [x.id, x.title, `/app/projects/${x.project_id}/docs/${x.id}`]),
    run("kb_article", (l) => supabase.from("kb_articles").select("id, title, slug").in("id", l),
      (x: { id: string; title: string; slug: string }) => [x.id, x.title, `/app/kb/${x.slug}`]),
  ]);
  return out;
}

export default function FilesPage() {
  const me = useMe();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const f = { q: sp.get("q") ?? "", entity: sp.get("entity") ?? "", by: sp.get("by") ?? "", kind: sp.get("kind") ?? "", from: sp.get("from") ?? "", to: sp.get("to") ?? "" };
  const [text, setText] = useState(f.q);
  const { data: people } = usePeople(me.orgId);
  const ids = useId();
  const set = (k: keyof typeof f, v: string) => setSp((p) => { const n = new URLSearchParams(p); if (v) n.set(k, v); else n.delete(k); return n; }, { replace: true });

  // search as they type, without a request per keystroke
  useEffect(() => { const h = setTimeout(() => text !== f.q && set("q", text.trim() ? text : ""), 250); return () => clearTimeout(h); });

  const key = ["files", "org", me.orgId, f];
  useLive("attachments", [["files", "org", me.orgId]], `org_id=eq.${me.orgId}`);
  const list = useQuery({
    queryKey: key,
    enabled: me.isStaff,
    queryFn: async () => {
      let q = supabase.from("attachments").select("*").eq("org_id", me.orgId).order("created_at", { ascending: false }).limit(LIMIT);
      if (f.entity) q = q.eq("entity_type", f.entity);
      if (f.by) q = q.eq("uploaded_by", f.by);
      if (f.kind in KIND_PATTERNS) q = q.or(KIND_PATTERNS[f.kind as Kind].map((p) => `mime_type.like.${p}`).join(","));
      if (f.from) q = q.gte("created_at", new Date(`${f.from}T00:00:00`).toISOString());
      if (f.to) q = q.lt("created_at", new Date(new Date(`${f.to}T00:00:00`).getTime() + 86_400_000).toISOString());
      if (f.q.trim()) q = q.ilike("filename", `%${f.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      const { data, error } = await q;
      if (error) throw error;
      const rows = data as Attachment[];
      return { rows, parents: await describe(rows) };
    },
  });
  const rows = list.data?.rows ?? [];
  const signed = useSignedUrls(rows.map((r) => r.storage_path));
  const filtered = Object.values(f).some(Boolean);
  const uploaders = [...(people?.values() ?? [])].sort((a, b) => a.full_name.localeCompare(b.full_name));

  if (!me.isStaff) return <Page><Empty title={t("Files are for the support team")}>{t("You'll find the files shared with you on your tickets and projects.")}</Empty></Page>;

  const download = async (a: Attachment) => { try { window.location.assign(await downloadUrl(a)); } catch (e) { toast(errorText(e), "bad"); } };

  return (
    <Page wide>
      <PageHeader title={t("Files")}>
        {t("Everything attached to tickets, tasks, projects, docs and articles that you can see.")}
      </PageHeader>

      <form role="search" className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-[minmax(0,2fr)_repeat(5,minmax(0,1fr))]" onSubmit={(e) => { e.preventDefault(); set("q", text); }}>
        <div className="col-span-2 lg:col-span-1">
          <label htmlFor={`${ids}-q`} className="label">{t("File name")}</label>
          <div className="relative">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-dim" />
            <input id={`${ids}-q`} type="search" className="field !pl-9" value={text} onChange={(e) => setText(e.target.value)} placeholder={t("e.g. invoice")} />
          </div>
        </div>
        <Select id={`${ids}-e`} label={t("Attached to")} value={f.entity} onChange={(v) => set("entity", v)}
          options={(Object.keys(ENTITY_LABEL) as FileEntity[]).map((k) => [k, ENTITY_LABEL[k]()])} />
        <Select id={`${ids}-k`} label={t("Type")} value={f.kind} onChange={(v) => set("kind", v)}
          options={(Object.keys(KIND_LABEL) as Kind[]).map((k) => [k, KIND_LABEL[k]()])} />
        <Select wide id={`${ids}-b`} label={t("Uploaded by")} value={f.by} onChange={(v) => set("by", v)} options={uploaders.map((p) => [p.id, p.full_name])} />
        <div>
          <label htmlFor={`${ids}-from`} className="label">{t("From")}</label>
          <input id={`${ids}-from`} type="date" className="field" value={f.from} max={f.to || undefined} onChange={(e) => set("from", e.target.value)} />
        </div>
        <div>
          <label htmlFor={`${ids}-to`} className="label">{t("To")}</label>
          <input id={`${ids}-to`} type="date" className="field" value={f.to} min={f.from || undefined} onChange={(e) => set("to", e.target.value)} />
        </div>
      </form>

      <ErrorNote error={list.error} />
      <div className="mb-2 flex min-h-8 items-center justify-between gap-3 text-[13px] text-mute" aria-live="polite">
        <span>{list.isPending ? "" : rows.length >= LIMIT ? t("Showing the latest {n} files. Narrow the filters to see older ones.", { n: LIMIT })
          : rows.length === 1 ? t("1 file") : t("{n} files", { n: rows.length })}</span>
        {filtered && <button type="button" className="btn btn-quiet btn-sm" onClick={() => { setText(""); setSp({}, { replace: true }); }}>{t("Clear filters")}</button>}
      </div>

      {list.isPending ? <div className="grid h-40 place-items-center text-mute"><Spinner /></div>
        : !rows.length ? (
          filtered
            ? <Empty title={t("No file matches these filters")} action={<button type="button" className="btn btn-ghost" onClick={() => { setText(""); setSp({}, { replace: true }); }}>{t("Clear filters")}</button>} />
            : <Empty title={t("No files yet")}>{t("Files people attach to tickets, tasks, projects and docs will be listed here.")}</Empty>
        ) : (
          <div className="card overflow-x-auto">
            <table className="w-full min-w-[760px] border-collapse text-left text-[13.5px]">
              <caption className="sr-only">{t("Files")}</caption>
              <thead className="text-[12px] text-mute">
                <tr className="border-b border-line">
                  <th scope="col" className="px-4 py-2.5 font-medium">{t("File")}</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">{t("Attached to")}</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">{t("Uploaded by")}</th>
                  <th scope="col" className="px-4 py-2.5 font-medium">{t("Added")}</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-medium">{t("Size")}</th>
                  <th scope="col" className="w-12 px-2 py-2.5"><span className="sr-only">{t("Download")}</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const kind = kindOf(r.mime_type);
                  const url = signed.data?.get(r.storage_path);
                  const parent = list.data?.parents.get(r.entity_id);
                  return (
                    <tr key={r.id} className="border-b border-line last:border-b-0 hover:bg-fg/[.02]">
                      <td className="max-w-[320px] px-4 py-2.5">
                        <div className="flex items-center gap-3">
                          <span className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-lg bg-fg/[.05] text-mute">
                            {previewable(r.mime_type) && url ? <img src={url} alt="" loading="lazy" className="size-full object-cover" /> : <KindIcon kind={kind} size={17} />}
                          </span>
                          {url ? (
                            <a href={url} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate font-medium hover:underline">
                              {r.filename}<span className="sr-only"> {t("(opens in a new tab)")}</span>
                            </a>
                          ) : <span className="min-w-0 truncate font-medium">{r.filename}</span>}
                        </div>
                      </td>
                      <td className="max-w-[280px] px-4 py-2.5">
                        <span className="block text-[11.5px] text-dim">{ENTITY_LABEL[r.entity_type]()}</span>
                        {parent ? <Link to={parent.to} className="block truncate hover:underline">{parent.label}</Link> : <span className="text-mute">—</span>}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5">{r.contact_id ? t("Customer") : <Uploader id={r.uploaded_by ?? ""} people={people} />}</td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-mute">
                        <time dateTime={r.created_at} title={new Date(r.created_at).toLocaleString(locale())}>{ago(r.created_at)}</time>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2.5 text-right tabular-nums text-mute">{formatBytes(r.size_bytes, locale())}</td>
                      <td className="px-2 py-2.5">
                        <button type="button" className="btn btn-quiet btn-sm !px-2" onClick={() => download(r)} aria-label={t("Download “{name}”", { name: r.filename })} title={t("Download")}>
                          <Download size={15} />
                        </button>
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

function Select({ id, label, value, onChange, options, wide }: { wide?: boolean; id: string; label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <div className={wide ? "col-span-2 lg:col-span-1" : undefined}>
      <label htmlFor={id} className="label">{label}</label>
      <select id={id} className="field" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t("All")}</option>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
}
