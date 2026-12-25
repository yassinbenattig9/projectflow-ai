/** Workspace settings, for admins: export everything, delete the workspace, restore it. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { ErrorNote, Spinner, useToast } from "../../components/ui";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api, supabase } from "../../lib/supabase";
import { Modal, Section, must } from "../admin/kit";
import { TABLES, exportWorkspace, type Page } from "./export";
import { save } from "./zip";

const LINK_DAYS = 7;

export function ExportSection() {
  const me = useMe();
  const [done, setDone] = useState(0);
  const run = useMutation({
    mutationFn: async () => {
      setDone(0);
      const id = await must(supabase.rpc("export_start", { p_org: me.orgId })) as number;
      const blob = await exportWorkspace(
        async (table, after) => await must(supabase.rpc("export_page", { p_export: id, p_table: table, p_after: after })) as Page,
        async (paths) => {
          const links = new Map((await must(supabase.storage.from("attachments").createSignedUrls(paths, LINK_DAYS * 86_400))).map((x) => [x.path, x.signedUrl]));
          return paths.map((p) => links.get(p) || null);
        },
        setDone);
      save(blob, `${me.orgName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "workspace"}-${new Date().toISOString().slice(0, 10)}.zip`);
    },
  });
  return (
    <Section title={t("Export everything")} hint={t("One ZIP file with every record as JSON, plus CSV files for spreadsheets. Files are listed with links that work for {n} days. Private AI conversations and secret keys are left out. The export is noted in the audit log.", { n: LINK_DAYS })}>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-ghost" disabled={run.isPending} onClick={() => run.mutate()}>{run.isPending && <Spinner size={14} />}{t("Export the workspace")}</button>
        <p role="status" className="text-[13.5px] text-mute">
          {run.isPending ? t("Keep this page open: {n}% done", { n: Math.round((done / TABLES.length) * 100) }) : run.isSuccess ? t("Export downloaded") : ""}
        </p>
      </div>
      <div className="mt-3"><ErrorNote error={run.error} /></div>
    </Section>
  );
}

export function DeleteSection() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const key = ["lifecycle", "deletion", me.orgId];
  const { data, error } = useQuery({
    queryKey: key,
    queryFn: () => must(supabase.from("organizations").select("name, delete_after").eq("id", me.orgId).single()) as Promise<{ name: string; delete_after: string | null }>,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: key });
  const del = useMutation({
    mutationFn: async () => {
      await must(supabase.rpc("workspace_delete", { p_org: me.orgId, p_name: name }));
      // stop the renewal now; if this fails (or there is no paid plan) the purge job still cancels the subscription in 14 days
      await api("/v1/billing/cancel", { orgId: me.orgId, cancel: true }).catch(() => {});
    },
    onSuccess: () => { setOpen(false); setName(""); refresh(); },
  });
  const restore = useMutation({
    mutationFn: () => must(supabase.rpc("workspace_restore", { p_org: me.orgId })),
    onSuccess: () => { toast(t("Workspace restored")); refresh(); },
  });
  if (error) return <ErrorNote error={error} />;
  if (!data) return null;
  if (data.delete_after) {
    return (
      <Section title={t("This workspace is being deleted")} hint={t("It is read-only. Everything in it, files included, is erased for good after {date}. Until then any admin can restore it.",
        { date: new Date(data.delete_after).toLocaleString(locale(), { dateStyle: "long", timeStyle: "short" }) })}>
        <button type="button" className="btn btn-solid" disabled={restore.isPending} onClick={() => restore.mutate()}>{restore.isPending ? <Spinner /> : t("Restore the workspace")}</button>
        <div className="mt-3"><ErrorNote error={restore.error} /></div>
      </Section>
    );
  }
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim() === data.name.trim()) del.mutate(); };
  return (
    <Section title={t("Delete the workspace")} hint={t("The workspace becomes read-only for 14 days, during which any admin can restore it. Then every ticket, project, article and file is erased for good.")}>
      <button type="button" className="btn btn-ghost text-bad" onClick={() => setOpen(true)}>{t("Delete the workspace…")}</button>
      <Modal open={open} onClose={() => setOpen(false)} title={t("Delete {name}?", { name: data.name })}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>{t("Cancel")}</button>
          <button form="ws-delete" className="btn btn-solid" disabled={del.isPending || name.trim() !== data.name.trim()}>{del.isPending ? <Spinner /> : t("Delete the workspace")}</button>
        </>}>
        <form id="ws-delete" onSubmit={submit} className="space-y-4 text-[14.5px]">
          <p className="text-mute">{t("Everyone keeps read access for 14 days, then tickets, projects, articles, time entries and files are erased for good. Export them first if you need a copy.")}</p>
          <div>
            <label htmlFor="ws-name" className="label">{t("Type “{name}” to confirm", { name: data.name })}</label>
            <input id="ws-name" className="field" autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <ErrorNote error={del.error} />
        </form>
      </Modal>
    </Section>
  );
}
