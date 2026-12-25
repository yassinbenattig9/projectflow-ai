import { PlanNotice } from "../billing/PlanNotice";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { ErrorNote, Page, PageHeader, Spinner, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { errorText, supabase } from "../../lib/supabase";
import { Section, asError, must } from "../admin/kit";

type Mode = "off" | "suggest" | "auto_reply";
const MODES: { id: Mode; label: () => string; hint: () => string }[] = [
  { id: "off", label: () => t("Off"), hint: () => t("No suggestions on tickets.") },
  { id: "suggest", label: () => t("Suggest"), hint: () => t("Staff generate a draft on a ticket, review it and send it.") },
  { id: "auto_reply", label: () => t("Auto reply"), hint: () => t("New tickets get the reply on their own when the AI is confident enough. Never closes a ticket.") },
];

/** Leads: how the autopilot works in this workspace. No row yet means "suggest" at 80%. */
export default function AutopilotSettings() {
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const key = ["autopilot", "settings", me.orgId];
  const settings = useQuery({
    queryKey: key, enabled: me.isLead,
    queryFn: async () => (await must(supabase.from("autopilot_settings").select("mode, min_confidence").eq("org_id", me.orgId).maybeSingle())) as { mode: Mode; min_confidence: number } | null,
  });
  const [mode, setMode] = useState<Mode>("suggest");
  const [pct, setPct] = useState(80);
  useEffect(() => {
    if (settings.data) { setMode(settings.data.mode); setPct(Math.round(settings.data.min_confidence * 100)); }
  }, [settings.data]);

  const save = useMutation({
    mutationFn: async () => {
      const patch = { mode, min_confidence: pct / 100 };
      const q = settings.data
        ? supabase.from("autopilot_settings").update(patch).eq("org_id", me.orgId).select("org_id")
        : supabase.from("autopilot_settings").insert({ org_id: me.orgId, ...patch }).select("org_id");
      const { error } = await q;
      if (error) throw new Error(errorText(error));
    },
    onSuccess: () => { toast(t("Saved")); void qc.invalidateQueries({ queryKey: key }); },
    onError: (e) => toast(asError(e).message, "bad"),
  });

  if (!me.isLead) return <Navigate to="/app" replace />;
  const submit = (e: FormEvent) => { e.preventDefault(); save.mutate(); };
  return (
    <Page>
      <PageHeader eyebrow={t("Autopilot")} title={t("Answers drafted,")} accent={t("grounded in what you know.")}>
        {t("The autopilot drafts the reply that resolves a ticket from published knowledge base articles and similar resolved tickets, and shows its sources.")}
      </PageHeader>
      <PlanNotice feature="autopilot" />
      <Section title={t("Settings")}>
        {settings.isPending ? <div className="skeleton h-40" /> : (
          <form onSubmit={submit} className="space-y-5">
            <fieldset>
              <legend className="label">{t("Mode")}</legend>
              <div className="mt-1 space-y-2">
                {MODES.map((m) => (
                  <label key={m.id} className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3 has-[:checked]:border-line-strong has-[:checked]:bg-fg/[.04]">
                    <input type="radio" name="autopilot-mode" className="mt-1" value={m.id} checked={mode === m.id} onChange={() => setMode(m.id)} />
                    <span><span className="block text-[14px] font-medium">{m.label()}</span><span className="block text-[13px] text-mute">{m.hint()}</span></span>
                  </label>
                ))}
              </div>
            </fieldset>
            <div>
              <label htmlFor="autopilot-threshold" className="label">{t("Minimum confidence to reply on its own")}</label>
              <div className="flex items-center gap-3">
                <input id="autopilot-threshold" type="range" min={50} max={100} step={5} value={pct} onChange={(e) => setPct(Number(e.target.value))}
                  disabled={mode !== "auto_reply"} className="w-full max-w-xs" aria-valuetext={`${pct}%`} />
                <output htmlFor="autopilot-threshold" className="tabular w-12 text-[14px]">{pct}%</output>
              </div>
              <p className="mt-1 text-[13px] text-mute">{t("Only used in auto reply mode. Below it, the draft waits on the ticket for staff.")}</p>
            </div>
            <button className="btn btn-solid" disabled={save.isPending}>{save.isPending && <Spinner />}{t("Save settings")}</button>
          </form>
        )}
        <ErrorNote error={settings.error && asError(settings.error)} />
      </Section>
    </Page>
  );
}
