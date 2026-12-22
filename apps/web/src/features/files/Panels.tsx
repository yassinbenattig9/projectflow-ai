/** What the files feature shows inside ticket, task and project pages (registered in index.tsx). */
import { Link } from "react-router-dom";
import { Plus } from "../../components/icons";
import { ago } from "../../lib/data";
import { t } from "../../lib/prefs";
import type { PanelProps } from "../registry";
import { Attachments } from "./Attachments";
import { docTree, useDocs, useProjectVisible } from "./data";
import { Chevron, Pages } from "./icons";

export function AttachmentsPanel({ entity, id, orgId }: PanelProps) {
  return <Attachments entity={entity} id={id} orgId={orgId} framed={entity === "project"} />;
}

export function ProjectDocsPanel({ id }: PanelProps) {
  const visible = useProjectVisible(id);
  const docs = useDocs(id);
  if (visible.data === false) {
    // requesters can open any project, but its docs and files are for the people working on it
    return <p className="flex items-center gap-2 px-1 text-[13px] text-mute"><Pages size={14} /> {t("Docs and files are shared with project members.")}</p>;
  }
  if (!visible.data || docs.isPending) return null;
  const tree = docTree(docs.data ?? []);
  const base = `/app/projects/${id}/docs`;
  return (
    <section className="card p-5" aria-labelledby="files-docs-h">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 id="files-docs-h" className="flex items-center gap-2 text-[15px] font-medium"><Pages size={15} /> {t("Docs")}</h2>
        {tree.length > 0 && <Link to={base} className="btn btn-ghost btn-sm">{t("Open docs")} <Chevron size={13} /></Link>}
      </div>
      {tree.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed border-line-strong px-4 py-4">
          <p className="text-[13.5px] text-mute">{t("No docs yet. Keep the plan, decisions and how-tos next to the work.")}</p>
          <Link to={`${base}?new=1`} className="btn btn-solid btn-sm"><Plus size={14} /> {t("Write the first page")}</Link>
        </div>
      ) : (
        <ul className="divide-y divide-line">
          {tree.slice(0, 6).map(({ doc, children }) => (
            <li key={doc.id}>
              <Link to={`${base}/${doc.id}`} className="-mx-2 flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-fg/[.03]">
                <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{doc.title}</span>
                {children.length > 0 && <span className="shrink-0 text-[12px] text-mute">{children.length === 1 ? t("1 sub-page") : t("{n} sub-pages", { n: children.length })}</span>}
                <span className="shrink-0 text-[12px] text-dim">{ago(doc.updated_at)}</span>
              </Link>
            </li>
          ))}
          {tree.length > 6 && <li className="pt-2 text-[12.5px]"><Link to={base} className="text-mute hover:text-fg hover:underline">{t("{n} more pages", { n: tree.length - 6 })}</Link></li>}
        </ul>
      )}
    </section>
  );
}
