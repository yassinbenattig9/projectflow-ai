import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Folder, Inbox } from "../../components/icons";
import { Button, Dialog, ErrorNote, Menu, Select, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { perform } from "../copilot/actions";
import { CheckSquare } from "../work/icons";
import { useProjectsLite } from "../work/data";

/** "+ Create": the one place to make something. `onTask` opens the small task form, which the shell mounts once. */
export function CreateMenu({ onTask, button, className, align }: { onTask: () => void; button: React.ReactNode; className: string; align?: "start" | "end" }) {
  const nav = useNavigate();
  const me = useMe();
  return (
    <span data-create className="contents">
      <Menu label={t("Create")} button={button} className={className} align={align}
        items={[
          { id: "ticket", label: me.isStaff ? t("Ticket") : t("Request"), icon: <Inbox size={15} /> },
          { id: "task", label: t("Task"), icon: <CheckSquare size={15} /> },
          { id: "project", label: t("Project"), icon: <Folder size={15} /> },
        ]}
        onSelect={(id) => { if (id === "task") onTask(); else nav(id === "ticket" ? "/app/tickets/new" : "/app/projects/new"); }} />
    </span>
  );
}
/** The `c` key: opens whichever Create button is on screen (top bar, or the phone's tab bar). */
export const openCreate = () => [...document.querySelectorAll<HTMLElement>("[data-create] > span > button")].find((b) => b.getClientRects().length)?.click();

export function TaskDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <Dialog open={open} onClose={onClose} title={t("New task")}>{open && <TaskForm onClose={onClose} />}</Dialog>;
}

function TaskForm({ onClose }: { onClose: () => void }) {
  const me = useMe();
  const nav = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [project, setProject] = useState("");
  const [due, setDue] = useState("");
  const [mine, setMine] = useState(true);
  // only the owner or a lead may add tasks to a project (policy tasks_insert)
  const projects = (useProjectsLite(me.orgId).data ?? []).filter((p) => (me.isLead || p.owner_id === me.id) && !["done", "cancelled", "rejected"].includes(p.status));
  const create = useMutation({
    mutationFn: () => perform({
      id: "", state: "pending", kind: "create_task", title: title.trim(), description: "", priority: "normal", due_date: due || null,
      project: project ? { id: project, label: "" } : null, assignee: mine ? { id: me.id, name: me.full_name } : null,
    }, me),
    onSuccess: (to) => {
      void qc.invalidateQueries({ queryKey: ["tasks", me.orgId] });
      onClose(); toast(t("Task created")); if (to) nav(to);
    },
  });
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (title.trim() && !create.isPending) create.mutate(); }}>
      <label className="block"><span className="mb-1 block font-medium">{t("Title")}</span>
        <input data-autofocus className="field" required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block"><span className="mb-1 block font-medium">{t("Project")}</span>
          <Select value={project} onChange={(e) => setProject(e.target.value)}>
            <option value="">{t("No project")}</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </Select></label>
        <label className="block"><span className="mb-1 block font-medium">{t("Due date")}</span>
          <input type="date" className="field" value={due} onChange={(e) => setDue(e.target.value)} /></label>
      </div>
      <label className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={mine} onChange={(e) => setMine(e.target.checked)} />{t("Assign it to me")}</label>
      <ErrorNote error={create.error} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button>
        <Button type="submit" loading={create.isPending}>{t("Create task")}</Button>
      </div>
    </form>
  );
}
