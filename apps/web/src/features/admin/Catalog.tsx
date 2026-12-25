import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState, type FormEvent } from "react";
import { Plus } from "../../components/icons";
import { Empty, ErrorNote, useToast } from "../../components/ui";
import { duration } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { APP_PALETTE, Dot, Modal, Section, SaveButton, Swatches, Toggle, asError, must, plural, useConfirm } from "./kit";

interface App { id: string; name: string; color: string; is_active: boolean }
interface Type { id: string; name: string; application_id: string | null; default_minutes: number; required_level: number; is_active: boolean }
type Table = "applications" | "intervention_types";
type Editing = { table: "applications"; row: Partial<App> } | { table: "intervention_types"; row: Partial<Type> };

export default function Catalog() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const [confirm, dialog] = useConfirm();
  const key = ["admin", "catalog", me.orgId];
  const { data, isPending, error } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const [apps, types] = await Promise.all([
        must(supabase.from("applications").select("id, name, color, is_active").eq("org_id", me.orgId).order("name")),
        must(supabase.from("intervention_types").select("id, name, application_id, default_minutes, required_level, is_active").eq("org_id", me.orgId).order("name")),
      ]);
      return { apps: apps as App[], types: types as Type[] };
    },
  });
  const [editing, setEditing] = useState<Editing | null>(null);
  const refresh = () => { void qc.invalidateQueries({ queryKey: key }); void qc.invalidateQueries({ queryKey: ["catalog", me.orgId] }); };

  const save = useMutation({
    mutationFn: async (e: Editing) => {
      const { id, ...values } = e.row;
      if ("name" in values && values.name) values.name = values.name.trim();
      await must(id ? supabase.from(e.table).update(values).eq("id", id) : supabase.from(e.table).insert({ ...values, org_id: me.orgId }));
    },
    onSuccess: (_r, e) => { toast(e.row.id ? t("Saved") : t("Added to the catalog")); setEditing(null); refresh(); },
  });
  const toggle = useMutation({
    mutationFn: ({ table, id, on }: { table: Table; id: string; on: boolean }) => must(supabase.from(table).update({ is_active: on }).eq("id", id)),
    onMutate: async ({ table, id, on }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<{ apps: App[]; types: Type[] }>(key);
      if (prev) {
        const flip = <R extends { id: string; is_active: boolean }>(rows: R[]) => rows.map((r) => (r.id === id ? { ...r, is_active: on } : r));
        qc.setQueryData(key, table === "applications" ? { ...prev, apps: flip(prev.apps) } : { ...prev, types: flip(prev.types) });
      }
      return { prev };
    },
    onError: (e, _v, ctx) => { qc.setQueryData(key, ctx?.prev); toast(asError(e).message, "bad"); },
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: async ({ table, id, name }: { table: Table; id: string; name: string }) => {
      const { error } = await supabase.from(table).delete().eq("id", id);
      if (!error) return t("“{name}” removed", { name });
      if (!/in use/.test(error.message)) throw asError(error);
      // referenced by tickets (or types): keep the history, take it out of new requests
      await must(supabase.from(table).update({ is_active: false }).eq("id", id));
      return t("“{name}” is used by existing tickets, so it was deactivated instead.", { name });
    },
    onSuccess: (msg) => { toast(msg); refresh(); },
    onError: (e) => toast(asError(e).message, "bad"),
  });

  async function askRemove(table: Table, row: { id: string; name: string }) {
    if (await confirm({
      title: t("Remove “{name}”?", { name: row.name }),
      body: t("If tickets already use it, it is deactivated instead so their history stays intact."),
      action: t("Remove"), danger: true,
    })) remove.mutate({ table, id: row.id, name: row.name });
  }

  if (error) return <ErrorNote error={error} />;
  if (isPending || !data) return <div className="skeleton h-96" />;
  const appName = (id: string | null) => data.apps.find((a) => a.id === id);
  const groups = [...data.apps.map((a) => ({ app: a as App | null, types: data.types.filter((x) => x.application_id === a.id) })),
    { app: null, types: data.types.filter((x) => !x.application_id) }].filter((g) => g.app || g.types.length);

  return (
    <div className="space-y-6">
      {dialog}
      <Section title={t("Applications")} hint={t("The services people ask for help with. Inactive ones disappear from new requests but stay on past tickets.")}
        actions={<button className="btn btn-ghost btn-sm" onClick={() => { save.reset(); setEditing({ table: "applications", row: { name: "", color: APP_PALETTE[data.apps.length % APP_PALETTE.length]!.hex, is_active: true } }); }}><Plus size={14} /> {t("Add application")}</button>}>
        {!data.apps.length ? <p className="text-[14px] text-mute">{t("No applications yet.")}</p> : (
          <ul className="divide-y divide-line border-y border-line">
            {data.apps.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
                <span className={clsx("flex min-w-0 flex-1 basis-full items-center gap-2.5 sm:basis-0", !a.is_active && "opacity-55")}>
                  <Dot color={a.color} /><span className="truncate font-medium">{a.name}</span>
                  <span className="text-[12.5px] text-mute">{((n) => plural(n, t("{n} type", { n }), t("{n} types", { n })))(data.types.filter((x) => x.application_id === a.id).length)}</span>
                  {!a.is_active && <span className="rounded-full bg-fg/[.06] px-2 py-0.5 text-[11.5px] text-mute">{t("Inactive")}</span>}
                </span>
                <Actions active={a.is_active} name={a.name}
                  onToggle={(on) => toggle.mutate({ table: "applications", id: a.id, on })}
                  onEdit={() => { save.reset(); setEditing({ table: "applications", row: a }); }}
                  onRemove={() => void askRemove("applications", a)} />
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title={t("Intervention types")} hint={t("Each type sets the default estimate and the skill level an engineer needs before routing offers it to them.")}
        actions={<button className="btn btn-ghost btn-sm" onClick={() => { save.reset(); setEditing({ table: "intervention_types", row: { name: "", application_id: data.apps[0]?.id ?? null, default_minutes: 60, required_level: 1, is_active: true } }); }}><Plus size={14} /> {t("Add type")}</button>}>
        {!data.types.length ? <Empty title={t("No intervention types yet")}>{t("Add the kinds of problems people report, such as “Login problem”.")}</Empty> : (
          <div className="space-y-5">
            {groups.map((g) => (
              <div key={g.app?.id ?? "none"}>
                <h3 className="eyebrow mb-1.5 flex items-center gap-2">{g.app && <Dot color={g.app.color} />}{g.app?.name ?? t("No application")}</h3>
                {!g.types.length ? <p className="py-2 text-[13.5px] text-dim">{t("No types for this application.")}</p> : (
                  <ul className="divide-y divide-line border-y border-line">
                    {g.types.map((x) => (
                      <li key={x.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5">
                        <span className={clsx("min-w-0 flex-1 basis-full sm:basis-0", !x.is_active && "opacity-55")}>
                          <span className="block truncate font-medium">{x.name}{!x.is_active && <span className="ml-2 rounded-full bg-fg/[.06] px-2 py-0.5 text-[11.5px] font-normal text-mute">{t("Inactive")}</span>}</span>
                          <span className="block text-[12.5px] text-mute">{t("about {d}", { d: duration(x.default_minutes) })} · {t("needs level {n}+", { n: x.required_level })}</span>
                        </span>
                        <Actions active={x.is_active} name={x.name}
                          onToggle={(on) => toggle.mutate({ table: "intervention_types", id: x.id, on })}
                          onEdit={() => { save.reset(); setEditing({ table: "intervention_types", row: x }); }}
                          onRemove={() => void askRemove("intervention_types", x)} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </Section>

      <Modal open={!!editing} onClose={() => setEditing(null)}
        title={editing?.table === "applications" ? (editing.row.id ? t("Edit application") : t("New application")) : editing?.row.id ? t("Edit intervention type") : t("New intervention type")}>
        {editing && (
          <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate(editing); }}>
            <div>
              <label htmlFor="cat-name" className="label">{t("Name")}</label>
              <input id="cat-name" className="field" required minLength={2} maxLength={editing.table === "applications" ? 60 : 80} autoFocus value={editing.row.name ?? ""}
                onChange={(e) => setEditing({ ...editing, row: { ...editing.row, name: e.target.value } } as Editing)} />
            </div>
            {editing.table === "applications" ? (
              <div>
                <p className="label">{t("Colour")}</p>
                <Swatches palette={APP_PALETTE} value={editing.row.color ?? ""} label={t("Application colour")} onChange={(color) => setEditing({ ...editing, row: { ...editing.row, color } })} />
              </div>
            ) : (
              <>
                <div>
                  <label htmlFor="cat-app" className="label">{t("Application")}</label>
                  <select id="cat-app" className="field" value={editing.row.application_id ?? ""} onChange={(e) => setEditing({ ...editing, row: { ...editing.row, application_id: e.target.value || null } })}>
                    <option value="">{t("No application")}</option>
                    {data.apps.map((a) => <option key={a.id} value={a.id}>{a.name}{a.is_active ? "" : ` (${t("Inactive").toLowerCase()})`}</option>)}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <label htmlFor="cat-min" className="label">{t("Default estimate (minutes)")}</label>
                    <input id="cat-min" type="number" className="field tabular" min={5} max={2400} step={5} required value={editing.row.default_minutes ?? 60}
                      onChange={(e) => setEditing({ ...editing, row: { ...editing.row, default_minutes: Number(e.target.value) } })} aria-describedby="cat-min-hint" />
                    <p id="cat-min-hint" className="mt-1 text-[12.5px] text-mute">{duration(editing.row.default_minutes ?? 60)}</p>
                  </div>
                  <div>
                    <label htmlFor="cat-lvl" className="label">{t("Required skill level")}</label>
                    <select id="cat-lvl" className="field tabular" value={editing.row.required_level ?? 1} onChange={(e) => setEditing({ ...editing, row: { ...editing.row, required_level: Number(e.target.value) } })}>
                      {[1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{t("Level {n}", { n })}</option>)}
                    </select>
                  </div>
                </div>
              </>
            )}
            <Toggle label={t("Active")} hint={t("Offered on new requests.")} checked={editing.row.is_active ?? true}
              onChange={(on) => setEditing({ ...editing, row: { ...editing.row, is_active: on } } as Editing)} />
            <ErrorNote error={save.error && /_key|duplicate/.test(save.error.message) ? new Error(t("That name is already used.")) : save.error} />
            {editing.table === "intervention_types" && editing.row.application_id && !appName(editing.row.application_id)?.is_active && (
              <p className="text-[13px] text-warn">{t("This application is inactive, so the type won't be offered either.")}</p>
            )}
            <div className="flex justify-end gap-2 border-t border-line pt-4">
              <button type="button" className="btn btn-ghost" onClick={() => setEditing(null)}>{t("Cancel")}</button>
              <SaveButton busy={save.isPending}>{editing.row.id ? t("Save") : t("Add")}</SaveButton>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

function Actions({ active, name, onToggle, onEdit, onRemove }: { active: boolean; name: string; onToggle: (on: boolean) => void; onEdit: () => void; onRemove: () => void }) {
  return (
    <span className="flex items-center gap-1">
      <button className="btn btn-quiet btn-sm" onClick={() => onToggle(!active)} aria-label={active ? t("Deactivate {name}", { name }) : t("Activate {name}", { name })}>
        {active ? t("Deactivate") : t("Activate")}
      </button>
      <button className="btn btn-ghost btn-sm" onClick={onEdit} aria-label={t("Edit {name}", { name })}>{t("Edit")}</button>
      <button className="btn btn-quiet btn-sm" onClick={onRemove} aria-label={t("Remove “{name}”", { name })}>{t("Remove")}</button>
    </span>
  );
}
