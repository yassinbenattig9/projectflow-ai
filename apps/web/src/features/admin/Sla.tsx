import { PlanNotice } from "../billing/PlanNotice";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { ErrorNote, PriorityTag, useToast } from "../../components/ui";
import { PRIORITY, duration } from "../../lib/data";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Priority } from "../../lib/types";
import { Section, SaveButton, must } from "./kit";

const PRIORITIES: Priority[] = ["critical", "high", "normal", "low"];
const DEFAULTS: Record<Priority, [number, number]> = { critical: [15, 240], high: [60, 480], normal: [240, 1440], low: [480, 4320] };
type Unit = 1 | 60 | 1440;
interface Amount { n: string; unit: Unit }
type Row = { first: Amount; resolve: Amount; business: boolean };

/** Show minutes in the largest unit that divides them evenly. */
const toAmount = (min: number): Amount => {
  const unit: Unit = min % 1440 === 0 ? 1440 : min % 60 === 0 ? 60 : 1;
  return { n: String(min / unit), unit };
};
const minutes = (a: Amount) => Math.round(Number(a.n) * a.unit);

export default function Sla() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const key = ["admin", "sla", me.orgId];
  const { data, error } = useQuery({
    queryKey: key,
    queryFn: () => must(supabase.from("sla_policies").select("priority, first_response_minutes, resolution_minutes, business_hours").eq("org_id", me.orgId)),
  });
  const [rows, setRows] = useState<Record<Priority, Row> | null>(null);
  // a background refetch must not wipe unsaved edits
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!data || dirty) return;
    setRows(Object.fromEntries(PRIORITIES.map((p) => {
      const r = data.find((x: { priority: Priority }) => x.priority === p);
      const [f, res] = r ? [r.first_response_minutes as number, r.resolution_minutes as number] : DEFAULTS[p];
      return [p, { first: toAmount(f), resolve: toAmount(res), business: !!r?.business_hours }];
    })) as Record<Priority, Row>);
  }, [data, dirty]);

  const save = useMutation({
    mutationFn: (r: Record<Priority, Row>) => must(supabase.from("sla_policies").upsert(PRIORITIES.map((p) => ({
      org_id: me.orgId, priority: p, first_response_minutes: minutes(r[p].first), resolution_minutes: minutes(r[p].resolve), business_hours: r[p].business,
    })))),
    onSuccess: async () => {
      toast(t("SLA policies saved. New deadlines apply to tickets created from now on."));
      await qc.invalidateQueries({ queryKey: key });
      setDirty(false);
    },
  });

  if (error) return <ErrorNote error={error} />;
  if (!rows) return <div className="skeleton h-72" />;
  const problem = (p: Priority) => {
    const f = minutes(rows[p].first), r = minutes(rows[p].resolve);
    if (!(f >= 5) || !(r >= 5)) return t("Use at least 5 minutes.");
    if (f > 43200) return t("First response can be at most 30 days.");
    if (r > 129600) return t("Resolution can be at most 90 days.");
    if (r < f) return t("Resolution can't come before the first response.");
    return null;
  };
  const invalid = PRIORITIES.some(problem);
  const set = <K extends keyof Row>(p: Priority, field: K, a: Row[K]) => { setRows({ ...rows, [p]: { ...rows[p], [field]: a } }); setDirty(true); };
  const submit = (e: FormEvent) => { e.preventDefault(); if (!invalid) save.mutate(rows); };

  return (
    <form onSubmit={submit} className="space-y-6">
      <PlanNotice feature="sla" />
      <Section title={t("SLA policies")} hint={t("How quickly each priority gets a first reply and a fix, counted from when the ticket is created, in working time when business hours are on; managers are alerted when a deadline is missed.")}>
        <div className="-mx-5 overflow-x-auto md:-mx-6">
          <table className="w-full text-left text-[14px]">
            <thead className="border-y border-line text-[12.5px] text-mute">
              <tr>
                <th className="px-5 py-2.5 font-normal md:px-6">{t("Priority")}</th>
                <th className="px-3 py-2.5 font-normal">{t("First response within")}</th>
                <th className="px-3 py-2.5 font-normal">{t("Resolved within")}</th>
                <th className="px-3 py-2.5 font-normal">{t("Count business hours only")}</th>
              </tr>
            </thead>
            <tbody>
              {PRIORITIES.map((p) => {
                const err = problem(p);
                return (
                  <tr key={p} className="border-b border-line align-top last:border-0">
                    <th scope="row" className="px-5 py-3 font-normal md:px-6">
                      <PriorityTag priority={p} />
                      {err && <p id={`sla-err-${p}`} className="mt-1.5 max-w-[180px] text-[12.5px] text-bad">{err}</p>}
                    </th>
                    <td className="px-3 py-3"><AmountInput value={rows[p].first} onChange={(a) => set(p, "first", a)} label={t("First response for {p}", { p: PRIORITY[p].label })} invalid={!!err} errId={`sla-err-${p}`} /></td>
                    <td className="px-3 py-3"><AmountInput value={rows[p].resolve} onChange={(a) => set(p, "resolve", a)} label={t("Resolution for {p}", { p: PRIORITY[p].label })} invalid={!!err} errId={`sla-err-${p}`} /></td>
                    <td className="px-3 py-3">
                      <label className="relative mt-1.5 inline-flex cursor-pointer">
                        <input type="checkbox" role="switch" className="peer sr-only" checked={rows[p].business}
                          aria-label={t("Count business hours only for {p}", { p: PRIORITY[p].label })} aria-describedby="sla-business-hint"
                          onChange={(e) => set(p, "business", e.target.checked)} />
                        <span aria-hidden className="h-6 w-10 rounded-full bg-fg/15 transition-colors peer-checked:bg-ink peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-focus" />
                        <span aria-hidden className="absolute left-0.5 top-0.5 size-5 rounded-full bg-surface shadow transition-transform peer-checked:translate-x-4" />
                      </label>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p id="sla-business-hint" className="mt-3 text-[13px] text-mute">{t("Business hours only: the clock runs during the organization's working hours, skips holidays and stops while waiting on the requester. A day means one working day.")}</p>
      </Section>
      <ErrorNote error={save.error} />
      <div className="flex justify-end"><SaveButton busy={save.isPending} disabled={invalid}>{t("Save SLA policies")}</SaveButton></div>
    </form>
  );
}

function AmountInput({ value, onChange, label, invalid, errId }: { value: Amount; onChange: (a: Amount) => void; label: string; invalid: boolean; errId: string }) {
  const m = minutes(value);
  return (
    <div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
        <input type="number" min={1} step="any" required className="field tabular !h-9 !w-20 !py-0" aria-label={t("Amount")}
          aria-invalid={invalid} aria-describedby={invalid ? errId : undefined}
          value={value.n} onChange={(e) => onChange({ ...value, n: e.target.value })} />
        <select className="field !h-9 !w-auto !py-0" aria-label={t("Unit")} value={value.unit} onChange={(e) => onChange({ ...value, unit: Number(e.target.value) as Unit })}>
          <option value={1}>{t("minutes")}</option>
          <option value={60}>{t("hours")}</option>
          <option value={1440}>{t("days")}</option>
        </select>
      </div>
      <p className="mt-1 text-[12.5px] text-mute">{m > 0 ? duration(m) : "—"}</p>
    </div>
  );
}
