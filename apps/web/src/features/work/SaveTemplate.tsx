import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button, Dialog, ErrorNote, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import type { ProjectLite } from "./data";

/** Keeps a project's tasks, sub-tasks, order, labels and rhythm for the next one. People become roles. */
export function SaveTemplate({ project }: { project: ProjectLite }) {
  const me = useMe();
  const id = useId();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(project.title.slice(0, 120));
  const [about, setAbout] = useState("");
  const save = useMutation({
    mutationFn: async () => { const { error } = await supabase.rpc("template_save", { p_project: project.id, p_name: name.trim(), p_description: about.trim() }); if (error) throw new Error(errorText(error)); },
    onSuccess: () => { setOpen(false); void qc.invalidateQueries({ queryKey: ["project-templates", me.orgId] }); toast(t("Template saved. It's offered when you start a project.")); },
  });
  return (
    <>
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(true)}>{t("Save as template")}</button>
      <Dialog open={open} onClose={() => setOpen(false)} title={t("Save as template")}
        footer={<><Button variant="ghost" onClick={() => setOpen(false)}>{t("Cancel")}</Button><Button type="submit" form={id} loading={save.isPending} disabled={!name.trim()}>{t("Save template")}</Button></>}>
        <form id={id} className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (name.trim()) save.mutate(); }}>
          <p className="text-mute">{t("Keeps the tasks, sub-tasks, dependencies, labels, milestones and the days between them. People become roles, named after their job title. Comments and time stay here.")}</p>
          <div><label htmlFor={`${id}-n`} className="label">{t("Name")}</label><input id={`${id}-n`} data-autofocus className="field" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} /></div>
          <div><label htmlFor={`${id}-a`} className="label">{t("When to use it (optional)")}</label><input id={`${id}-a`} className="field" value={about} maxLength={200} onChange={(e) => setAbout(e.target.value)} /></div>
          <ErrorNote error={save.error} />
        </form>
      </Dialog>
    </>
  );
}
