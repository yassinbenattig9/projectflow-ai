import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ErrorNote, Spinner, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { supabase } from "../../lib/supabase";
import { Section, asError, must, useConfirm } from "../admin/kit";
import { toCsv } from "../time/lib";
import { entityLabel, noteText, outcomeLabel, reasonText } from "./text";

interface Row { entity: string; source_key: string; title: string; outcome: string; reason: string | null; notes: string[] }
interface Undo { removed: Record<string, number>; kept: Record<string, number> }

async function allRows(id: string) {
  const out: Row[] = [];
  for (let from = 0; ; from += 1000) {
    const page = (await must(supabase.from("import_rows").select("entity, source_key, title, outcome, reason, notes")
      .eq("import_id", id).order("n").range(from, from + 999))) as Row[];
    out.push(...page);
    if (page.length < 1000) return out;
  }
}
const list = (c: Record<string, number>) => Object.entries(c).map(([k, n]) => `${entityLabel(k)}: ${n}`).join(", ") || "0";

export function Report({ id, fileName, undone, onClose }: { id: string; fileName: string; undone: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const [only, setOnly] = useState("attention");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Error | null>(null);
  const { data: rows, error } = useQuery({ queryKey: ["import", "rows", id], queryFn: () => allRows(id) });

  const count = (o: string) => rows?.filter((r) => r.outcome === o).length ?? 0;
  const shown = (rows ?? []).filter((r) => (only === "all" ? true : only === "attention" ? r.outcome === "skipped" || r.notes.length > 0 : r.outcome === only));

  const download = () => {
    const csv = toCsv([
      [t("Result"), t("Type"), t("Source ID"), t("Title"), t("Why"), t("Not carried over")],
      ...(rows ?? []).map((r) => [outcomeLabel(r.outcome), entityLabel(r.entity), r.source_key, r.title, reasonText(r.reason), r.notes.map(noteText).join("\n")]),
    ]);
    const url = URL.createObjectURL(new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" }));
    const a = Object.assign(document.createElement("a"), { href: url, download: `import-report-${id.slice(0, 8)}.csv` });
    a.click();
    URL.revokeObjectURL(url);
  };

  const undo = async () => {
    setBusy(true); setFailed(null);
    try {
      const preview = (await must(supabase.rpc("import_undo", { p_import: id, p_dry: true }))) as Undo;
      const ok = await confirm({
        title: t("Undo this import?"), action: t("Delete imported items"), danger: true,
        body: <>
          <p>{t("Will be permanently deleted: {list}.", { list: list(preview.removed) })}</p>
          <p className="mt-2">{t("Kept because someone worked on them since: {list}.", { list: list(preview.kept) })}</p>
          <p className="mt-2">{t("Changes this import made to items from an earlier import are not reverted.")}</p>
        </>,
      });
      if (!ok) return;
      await must(supabase.rpc("import_undo", { p_import: id, p_dry: false }));
      toast(t("Import undone"));
      void qc.invalidateQueries();
      onClose();
    } catch (e) { setFailed(asError(e)); } finally { setBusy(false); }
  };

  return (
    <Section title={t("Import report")} hint={fileName} actions={<>
      <button type="button" className="btn btn-ghost btn-sm" onClick={download} disabled={!rows?.length}>{t("Download report (CSV)")}</button>
      {!undone && <button type="button" className="btn btn-ghost btn-sm" onClick={() => void undo()} disabled={busy}>{busy ? <Spinner /> : t("Undo this import")}</button>}
      <button type="button" className="btn btn-quiet btn-sm" onClick={onClose}>{t("Close")}</button>
    </>}>
      {dialog}
      <ErrorNote error={error ?? failed} />
      {!rows ? (!error && <div className="skeleton h-40" />) : <>
        <p role="status" className="text-[14.5px]">{t("{imported} imported, {updated} updated, {skipped} skipped.", { imported: count("imported"), updated: count("updated"), skipped: count("skipped") })}</p>
        <label className="label mt-4" htmlFor="rep-filter">{t("Show")}</label>
        <select id="rep-filter" className="field max-w-xs" value={only} onChange={(e) => setOnly(e.target.value)}>
          <option value="attention">{t("Needs attention")}</option>
          <option value="all">{t("Everything")}</option>
          <option value="imported">{t("Imported")}</option>
          <option value="updated">{t("Updated")}</option>
          <option value="skipped">{t("Skipped")}</option>
        </select>
        {!shown.length ? <p className="mt-4 text-sm text-mute">{t("Nothing to show with this filter.")}</p> : (
          <ul className="mt-4 divide-y divide-line">
            {shown.slice(0, 200).map((r) => (
              <li key={`${r.entity}:${r.source_key}`} className="py-2.5 text-[13.5px]">
                <p className="break-words"><span className="font-medium">{outcomeLabel(r.outcome)}</span> · {entityLabel(r.entity)} · {r.title || r.source_key}</p>
                {r.reason && <p className="break-words text-mute">{reasonText(r.reason)}</p>}
                {r.notes.map((n, i) => <p key={i} className="break-all text-mute">{noteText(n)}</p>)}
              </li>
            ))}
          </ul>
        )}
        {shown.length > 200 && <p className="mt-3 text-sm text-mute">{t("Showing the first 200 of {n}. The downloaded report has them all.", { n: shown.length })}</p>}
      </>}
    </Section>
  );
}
