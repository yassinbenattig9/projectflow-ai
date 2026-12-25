/** What the task views say when there is nothing to show, and the phone switch they share. */
import { useSyncExternalStore, useId, useState, type FormEvent } from "react";
import { Empty, Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { useAddTask, useOpenTask } from "./data";

const phone = typeof matchMedia === "undefined" ? null : matchMedia("(max-width: 767px)");
export const usePhone = () => useSyncExternalStore((l) => { phone?.addEventListener("change", l); return () => phone?.removeEventListener("change", l); }, () => !!phone?.matches);

/** Nothing matches the filters, or no task yet: then the first one can be typed right here. */
export function NoTasks({ filtered, onClear, projectId }: { filtered: boolean; onClear: () => void; projectId?: string }) {
  const me = useMe();
  const id = useId();
  const add = useAddTask(me.orgId);
  const openTask = useOpenTask();
  const [title, setTitle] = useState("");
  if (filtered) return <Empty title={t("No task matches these filters")} action={<button className="btn btn-ghost" onClick={onClear}>{t("Clear filters")}</button>}>{t("Try a wider due range or another assignee.")}</Empty>;
  if (!me.isStaff) return <Empty title={t("No tasks yet")}>{t("Tasks that concern you appear here.")}</Empty>;
  const submit = (e: FormEvent) => { e.preventDefault(); if (title.trim()) add.mutate({ title: title.trim(), project_id: projectId ?? null, assignee: me.id }, { onSuccess: openTask }); };
  return (
    <form onSubmit={submit} className="card mx-auto max-w-lg px-6 py-12 text-center">
      <label htmlFor={id} className="font-medium">{t("What needs doing first?")}</label>
      <p className="mt-1 text-body text-mute">{t("Name it, then choose who does it and by when.")}</p>
      <div className="mt-5 flex gap-2">
        <input id={id} autoFocus className="field" value={title} maxLength={200} placeholder={t("e.g. Book the venue")} onChange={(e) => setTitle(e.target.value)} />
        <button className="btn btn-solid shrink-0" disabled={!title.trim() || add.isPending}>{add.isPending ? <Spinner /> : t("Add task")}</button>
      </div>
    </form>
  );
}
