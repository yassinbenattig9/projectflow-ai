import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ErrorNote, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { DeleteSection, ExportSection } from "../lifecycle/WorkspaceZone";
import { Section, SaveButton, must } from "./kit";

interface Org { name: string; timezone: string; work_start: string; work_end: string; work_days: number[]; default_capacity: number;
  default_lang: "en" | "fr"; auto_close_resolved_hours: number; auto_close_pending_days: number }
const DAYS = [
  { n: 1, short: () => t("Mon") }, { n: 2, short: () => t("Tue") }, { n: 3, short: () => t("Wed") }, { n: 4, short: () => t("Thu") },
  { n: 5, short: () => t("Fri") }, { n: 6, short: () => t("Sat") }, { n: 7, short: () => t("Sun") },
];
const hhmm = (x: string) => x.slice(0, 5);

export default function Organization() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const key = ["admin", "org", me.orgId];
  const { data, error } = useQuery({
    queryKey: key,
    queryFn: () => must(supabase.from("organizations").select("name, timezone, work_start, work_end, work_days, default_capacity, default_lang, auto_close_resolved_hours, auto_close_pending_days").eq("id", me.orgId).single()) as Promise<Org>,
  });
  const [form, setForm] = useState<Org | null>(null);
  useEffect(() => { if (data) setForm({ ...data, work_start: hhmm(data.work_start), work_end: hhmm(data.work_end) }); }, [data]);
  const zones = useMemo(() => {
    const all = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
    return all.includes("UTC") ? all : ["UTC", ...all];
  }, []);

  const save = useMutation({
    mutationFn: (f: Org) => must(supabase.from("organizations").update({ ...f, name: f.name.trim() }).eq("id", me.orgId)),
    onSuccess: () => {
      toast(t("Organization settings saved"));
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ["me"] });
    },
  });

  if (error) return <ErrorNote error={error} />;
  if (!form) return <div className="skeleton h-96" />;
  const set = <K extends keyof Org>(k: K, v: Org[K]) => setForm({ ...form, [k]: v });
  const badHours = form.work_end <= form.work_start;
  const submit = (e: FormEvent) => { e.preventDefault(); if (!badHours && form.work_days.length) save.mutate(form); };

  return (
    <div className="space-y-6">
    <form onSubmit={submit} className="space-y-6">
      <Section title={t("Organization")} hint={t("The name everyone sees in the sidebar and in invitations.")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="org-name" className="label">{t("Name")}</label>
            <input id="org-name" className="field" required minLength={2} maxLength={80} value={form.name} onChange={(e) => set("name", e.target.value)} />
          </div>
          <div>
            <label htmlFor="org-tz" className="label">{t("Time zone")}</label>
            <select id="org-tz" className="field" value={form.timezone} onChange={(e) => set("timezone", e.target.value)}>
              {(zones.includes(form.timezone) ? zones : [form.timezone, ...zones]).map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="org-lang" className="label">{t("Language of the workspace")}</label>
            <select id="org-lang" className="field" value={form.default_lang} onChange={(e) => set("default_lang", e.target.value as Org["default_lang"])} aria-describedby="org-lang-hint">
              <option value="en">English</option>
              <option value="fr">Français</option>
            </select>
            <p id="org-lang-hint" className="mt-1.5 text-[13px] text-mute">{t("Used for new members, for emails, and for what the AI writes on its own.")}</p>
          </div>
        </div>
      </Section>

      <Section title={t("Working hours")} hint={t("Used by SLA policies set to count business hours only.")}>
        <fieldset className="space-y-4">
          <legend className="sr-only">{t("Working hours")}</legend>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="org-start" className="label">{t("Opens at")}</label>
              <input id="org-start" type="time" className="field" required value={form.work_start} onChange={(e) => set("work_start", e.target.value)} />
            </div>
            <div>
              <label htmlFor="org-end" className="label">{t("Closes at")}</label>
              <input id="org-end" type="time" className="field" required value={form.work_end} onChange={(e) => set("work_end", e.target.value)}
                aria-invalid={badHours} aria-describedby={badHours ? "org-hours-err" : undefined} />
              {badHours && <p id="org-hours-err" className="mt-1.5 text-[13px] text-bad">{t("Closing time must come after opening time.")}</p>}
            </div>
          </div>
          <div>
            <p className="label" id="org-days">{t("Working days")}</p>
            <div className="flex flex-wrap gap-1.5" role="group" aria-labelledby="org-days">
              {DAYS.map((d) => {
                const on = form.work_days.includes(d.n);
                return (
                  <button key={d.n} type="button" aria-pressed={on}
                    onClick={() => set("work_days", on ? form.work_days.filter((x) => x !== d.n) : [...form.work_days, d.n].sort())}
                    className={clsx("h-9 min-w-12 rounded-full border px-3 text-[13.5px] font-medium transition-colors",
                      on ? "border-transparent bg-ink text-on-ink" : "border-line text-mute hover:border-line-strong hover:text-fg")}>
                    {d.short()}
                  </button>
                );
              })}
            </div>
            {!form.work_days.length && <p className="mt-1.5 text-[13px] text-bad">{t("Pick at least one working day.")}</p>}
          </div>
        </fieldset>
      </Section>

      <Section title={t("Capacity")} hint={t("Points a new engineer can carry at once. A normal ticket weighs 2, a high one 3, a critical one 5. Change it per person under Members.")}>
        <div className="max-w-[200px]">
          <label htmlFor="org-cap" className="label">{t("Default capacity (points)")}</label>
          <input id="org-cap" type="number" className="field tabular" min={1} max={200} required value={form.default_capacity}
            onChange={(e) => set("default_capacity", Number(e.target.value))} />
        </div>
      </Section>

      <Section title={t("Closing tickets automatically")} hint={t("A solved ticket can be reopened until it closes. A ticket waiting for its requester closes when no answer comes.")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="org-close-solved" className="label">{t("Hours after it is solved")}</label>
            <input id="org-close-solved" type="number" className="field tabular" min={1} max={720} required value={form.auto_close_resolved_hours}
              onChange={(e) => set("auto_close_resolved_hours", Number(e.target.value))} />
          </div>
          <div>
            <label htmlFor="org-close-pending" className="label">{t("Days without an answer from the requester")}</label>
            <input id="org-close-pending" type="number" className="field tabular" min={1} max={90} required value={form.auto_close_pending_days}
              onChange={(e) => set("auto_close_pending_days", Number(e.target.value))} />
          </div>
        </div>
      </Section>

      <ErrorNote error={save.error} />
      <div className="flex justify-end"><SaveButton busy={save.isPending} disabled={badHours || !form.work_days.length}>{t("Save settings")}</SaveButton></div>
    </form>
    {me.role === "admin" && <><ExportSection /><DeleteSection /></>}
    </div>
  );
}
