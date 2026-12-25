/** Saved views: a name for what is on screen (view, filters, sort, grouping, columns). Private or shared; one can open by default. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Plus, Star } from "../../components/icons";
import { Button, Dialog, ErrorNote, IconButton, useConfirm, useToast } from "../../components/ui";
import { useLive } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { Trash, Users } from "./icons";
import { viewPath } from "./lib";
import { Popover } from "./ui";

interface SavedView { id: string; owner_id: string; name: string; path: string; shared: boolean }

function useViews(orgId: string, userId: string) {
  useLive("task_views", [["task-views", orgId]], `org_id=eq.${orgId}`);
  return useQuery({
    queryKey: ["task-views", orgId, userId],
    staleTime: 60_000,
    queryFn: async () => {
      const [v, d] = await Promise.all([
        supabase.from("task_views").select("id, owner_id, name, path, shared").eq("org_id", orgId).order("name"),
        supabase.from("task_view_defaults").select("view_id").eq("org_id", orgId).eq("user_id", userId).maybeSingle(),
      ]);
      if (v.error) throw v.error;
      if (d.error) throw d.error;
      return { views: v.data as SavedView[], byDefault: (d.data as { view_id: string } | null)?.view_id ?? null };
    },
  });
}

/** Opening Tasks (or the page the view is on) with nothing chosen shows my default view. Never again on that visit, so filters can be cleared. */
export function useDefaultView() {
  const me = useMe();
  const { data } = useViews(me.orgId, me.id);
  const nav = useNavigate();
  const { pathname, search, state } = useLocation();
  const settled = useRef(!!search || !!(state as { picked?: boolean } | null)?.picked);
  useEffect(() => {
    if (search) settled.current = true; // a filter was set before the answer came
    if (settled.current || !data) return;
    settled.current = true;
    const v = data.views.find((x) => x.id === data.byDefault);
    if (v && (pathname === "/app/work/list" || v.path.split("?")[0] === pathname)) nav(v.path, { replace: true, state: { picked: true } });
  }, [data, search, pathname, nav]);
}

export function ViewsMenu() {
  const me = useMe();
  const { pathname, search } = useLocation();
  const { data, isError } = useViews(me.orgId, me.id);
  const qc = useQueryClient();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const [confirm, dialog] = useConfirm();
  const here = viewPath(pathname, search);
  const views = data?.views ?? [];
  const run = useMutation({
    mutationFn: async (op: { kind: "default"; id: string | null } | { kind: "delete"; id: string }) => {
      const { error } = op.kind === "delete" ? await supabase.from("task_views").delete().eq("id", op.id)
        : op.id ? await supabase.from("task_view_defaults").upsert({ user_id: me.id, org_id: me.orgId, view_id: op.id })
        : await supabase.from("task_view_defaults").delete().eq("user_id", me.id).eq("org_id", me.orgId);
      if (error) throw new Error(errorText(error));
    },
    onError: (e) => toast(e.message, "bad"),
    onSettled: () => qc.invalidateQueries({ queryKey: ["task-views", me.orgId] }),
  });
  const now = views.find((v) => v.path === here);
  return (
    <>
      <Popover label={now?.name ?? t("Views")} align="right" className="btn btn-ghost btn-sm max-w-48" button={<span className="truncate">{now?.name ?? t("Views")}</span>}>
        {(close) => (
          <div className="text-body">
            {isError && <p className="px-2 py-2 text-mute">{t("We couldn't load this.")}</p>}
            {!isError && !views.length && <p className="px-2 py-2 text-mute">{t("Save the filters, sort and columns on screen to come back to them in one click.")}</p>}
            <ul className="max-h-72 overflow-y-auto">
              {views.map((v) => {
                const mine = v.owner_id === me.id, isDefault = data?.byDefault === v.id;
                return (
                  <li key={v.id} className="flex items-center gap-0.5">
                    <Link to={v.path} state={{ picked: true }} onClick={close} aria-current={v === now ? "page" : undefined} className="flex min-h-control min-w-0 flex-1 items-center gap-2 rounded-md px-2 hover:bg-fg/[.05] aria-[current]:font-semibold">
                      <span className="truncate">{v.name}</span>{v.shared && <span className="text-mute" title={t("Shared with the workspace")}><Users size={13} /><span className="sr-only">{t("Shared with the workspace")}</span></span>}
                    </Link>
                    <IconButton label={isDefault ? t("“{name}” opens by default. Stop", { name: v.name }) : t("Open “{name}” by default", { name: v.name })} aria-pressed={isDefault} size="sm" onClick={() => run.mutate({ kind: "default", id: isDefault ? null : v.id })}>
                      <Star size={14} fill={isDefault ? "currentColor" : "none"} /></IconButton>
                    {(mine || (v.shared && me.isLead)) && <IconButton label={t("Delete the view “{name}”", { name: v.name })} size="sm"
                      onClick={async () => { if (await confirm({ title: t("Delete the view “{name}”?", { name: v.name }), body: v.shared ? t("It disappears for everybody. The tasks are not touched.") : t("The tasks are not touched."), action: t("Delete view"), danger: true })) run.mutate({ kind: "delete", id: v.id }); }}><Trash size={14} /></IconButton>}
                  </li>
                );
              })}
            </ul>
            <button type="button" className="btn btn-quiet btn-sm mt-1 w-full !justify-start" onClick={() => { close(); setSaving(true); }}><Plus size={14} /> {t("Save this view…")}</button>
          </div>
        )}
      </Popover>
      {dialog}
      <SaveDialog open={saving} onClose={() => setSaving(false)} path={here} mine={views.filter((v) => v.owner_id === me.id)} />
    </>
  );
}

function SaveDialog({ open, onClose, path, mine }: { open: boolean; onClose: () => void; path: string; mine: SavedView[] }) {
  const me = useMe();
  const id = useId();
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState("");
  const [shared, setShared] = useState(false);
  const [byDefault, setByDefault] = useState(false);
  const same = mine.find((v) => v.name.toLowerCase() === name.trim().toLowerCase());
  const save = useMutation({
    mutationFn: async () => {
      const row = { name: name.trim(), path, shared };
      const { data, error } = same ? await supabase.from("task_views").update(row).eq("id", same.id).select("id").single()
        : await supabase.from("task_views").insert({ ...row, org_id: me.orgId, owner_id: me.id }).select("id").single();
      if (error) throw new Error(errorText(error));
      if (byDefault) {
        const { error: e } = await supabase.from("task_view_defaults").upsert({ user_id: me.id, org_id: me.orgId, view_id: data.id });
        if (e) throw new Error(errorText(e));
      }
    },
    onSuccess: () => { toast(t("View saved")); setName(""); setShared(false); setByDefault(false); onClose(); },
    onSettled: () => qc.invalidateQueries({ queryKey: ["task-views", me.orgId] }),
  });
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim()) save.mutate(); };
  return (
    <Dialog open={open} onClose={onClose} title={t("Save this view")} footer={<><Button variant="ghost" onClick={onClose}>{t("Cancel")}</Button><Button type="submit" form={id} loading={save.isPending} disabled={!name.trim()}>{same ? t("Replace view") : t("Save view")}</Button></>}>
      <form id={id} onSubmit={submit} className="space-y-3">
        <div><label htmlFor={`${id}-n`} className="label">{t("Name")}</label>
          <input id={`${id}-n`} data-autofocus className="field" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} placeholder={t("e.g. Late this week")} aria-describedby={same ? `${id}-s` : undefined} />
          {same && <p id={`${id}-s`} className="mt-1 text-small text-mute">{t("You already have this view: it will show what is on screen now.")}</p>}</div>
        {me.isStaff && <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} />{t("Share it with the workspace")}</label>}
        <label className="flex min-h-8 items-center gap-2"><input type="checkbox" checked={byDefault} onChange={(e) => setByDefault(e.target.checked)} />{t("Open it by default when I go to Tasks")}</label>
        <ErrorNote error={save.error} />
      </form>
    </Dialog>
  );
}
