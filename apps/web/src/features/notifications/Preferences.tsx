import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { QueryError, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Section, Toggle, asError, must } from "../admin/kit";
import { groupedFor } from "../admin/notifyTypes";
import { useMailStatus } from "../email/status";
import { allZones } from "../onboarding/lib";

interface Settings { email_paused: boolean; delivery: "now" | "daily"; digest_hour: number; quiet_from: string | null; quiet_to: string | null; timezone: string | null; lang: "en" | "fr" | null }
const DEFAULTS: Settings = { email_paused: false, delivery: "now", digest_hour: 8, quiet_from: null, quiet_to: null, timezone: null, lang: null };
type Pref = { type: string; in_app: boolean; email: boolean | null };
type Way = "off" | "app" | "email";
const hhmm = (h: number) => `${String(h).padStart(2, "0")}:00`;

/** The bell links here: /app/settings/profile#notifications. */
export function NotificationPreferences() {
  const here = useRef<HTMLDivElement>(null);
  useEffect(() => { if (location.hash === "#notifications") here.current?.scrollIntoView(); }, []);
  return <div ref={here} className="scroll-mt-topbar"><Preferences /></div>;
}

/** Profile > Notifications: per type off / in app / in app and email, then when emails may arrive. */
function Preferences() {
  const me = useMe(), qc = useQueryClient(), toast = useToast();
  const key = ["notifications", "prefs", me.id, me.orgId];
  const mail = useMailStatus(me.orgId);
  const q = useQuery({
    queryKey: key,
    queryFn: async () => {
      const mine = <T,>(table: string, cols: string) => must(supabase.from(table).select(cols).eq("org_id", me.orgId).eq("user_id", me.id)) as unknown as Promise<T[]>;
      const [prefs, settings] = await Promise.all([mine<Pref>("notification_prefs", "type, in_app, email"),
        mine<Settings>("notification_settings", "email_paused, delivery, digest_hour, quiet_from, quiet_to, timezone, lang")]);
      return { prefs, settings: { ...DEFAULTS, ...settings[0] } };
    },
  });
  type Data = NonNullable<typeof q.data>;
  // shown at once, put back when the server refuses
  const save = useMutation({
    mutationFn: ({ write }: { next: (d: Data) => Data; write: () => PromiseLike<{ data: unknown; error: unknown }> }) => must(write()),
    onMutate: async ({ next }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<Data>(key);
      if (prev) qc.setQueryData(key, next(prev));
      return { prev };
    },
    onError: (e, _v, ctx) => { qc.setQueryData(key, ctx?.prev); toast(asError(e).message, "bad"); },
  });
  const ids = { org_id: me.orgId, user_id: me.id };
  const setWay = (type: string, way: Way) => {
    const p: Pref = { type, in_app: way !== "off", email: way === "email" };
    save.mutate({ next: (d) => ({ ...d, prefs: [...d.prefs.filter((x) => x.type !== type), p] }), write: () => supabase.from("notification_prefs").upsert({ ...ids, ...p }) });
  };
  const set = (patch: Partial<Settings>) =>
    save.mutate({ next: (d) => ({ ...d, settings: { ...d.settings, ...patch } }), write: () => supabase.from("notification_settings").upsert({ ...ids, ...patch }) });

  const title = t("Notifications"), hint = t("Choose what reaches you, and how. Changes apply at once.");
  if (q.error) return <Section title={title} hint={hint}><QueryError error={q.error} onRetry={() => void q.refetch()} compact /></Section>;
  if (!q.data) return <Section title={title} hint={hint}><div className="skeleton h-40" /></Section>;
  const { prefs, settings: s } = q.data;
  const wayOf = (type: string, byDefault: boolean): Way => {
    const p = prefs.find((x) => x.type === type);
    return p && !p.in_app ? "off" : p?.email ?? byDefault ? "email" : "app";
  };
  const own = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const zones = [...new Set([...(s.timezone ? [s.timezone] : []), own, ...allZones()])];
  const quiet = s.quiet_from !== null;

  return (
    <Section title={title} hint={hint}>
      {mail.data?.sending === false && <p className="mb-5 rounded-xl bg-fg/[.04] px-3.5 py-2.5 text-[13.5px] text-mute">{t("Email is not set up on this server: for now everything stays in the app.")}</p>}
      {s.email_paused && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-fg/[.04] px-3.5 py-2.5 text-[13.5px]">
          <span>{t("You unsubscribed: no notification is emailed to you.")}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => set({ email_paused: false })}>{t("Resume emails")}</button>
        </div>
      )}
      <div className="space-y-5">
        {groupedFor(me).map(([area, types]) => (
          <fieldset key={area}>
            <legend className="eyebrow">{area}</legend>
            <div className="divide-y divide-line">
              {types.map((x) => (
                <div key={x.type} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                  <label htmlFor={`way-${x.type}`} className="min-w-0">
                    <span className="block text-[14.5px]">{x.label()}</span>
                    <span className="block text-[13px] text-mute">{x.hint()}</span>
                  </label>
                  <select id={`way-${x.type}`} className="field !h-9 shrink-0 text-[13.5px] sm:!w-48" value={wayOf(x.type, !!x.email)} onChange={(e) => setWay(x.type, e.target.value as Way)}>
                    <option value="off">{t("Off")}</option>
                    <option value="app">{t("In the app")}</option>
                    {/* an automation emails people only when its rule says so */}
                    {x.type !== "automation" && <option value="email">{t("In the app and by email")}</option>}
                  </select>
                </div>
              ))}
            </div>
          </fieldset>
        ))}

        <fieldset disabled={s.email_paused} className="disabled:opacity-60">
          <legend className="eyebrow">{t("When emails arrive")}</legend>
          <p className="mt-1 text-[13px] text-mute">{t("Several updates close together make one email, and what you read in the app first is not emailed.")}</p>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="mail-delivery">{t("Frequency")}</label>
              <select id="mail-delivery" className="field" value={s.delivery} onChange={(e) => set({ delivery: e.target.value as Settings["delivery"] })}>
                <option value="now">{t("Within a few minutes")}</option>
                <option value="daily">{t("One summary a day")}</option>
              </select>
            </div>
            {s.delivery === "daily" && (
              <div>
                <label className="label" htmlFor="mail-hour">{t("Summary at")}</label>
                <select id="mail-hour" className="field" value={s.digest_hour} onChange={(e) => set({ digest_hour: Number(e.target.value) })}>
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hhmm(h)}</option>)}
                </select>
              </div>
            )}
            <div>
              <label className="label" htmlFor="mail-tz">{t("Time zone")}</label>
              <select id="mail-tz" className="field" value={s.timezone ?? ""} onChange={(e) => set({ timezone: e.target.value || null })}>
                <option value="">{t("Same as the workspace")}</option>
                {zones.map((z) => <option key={z} value={z}>{z.replace(/_/g, " ")}</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="mail-lang">{t("Email language")}</label>
              <select id="mail-lang" className="field" value={s.lang ?? ""} onChange={(e) => set({ lang: (e.target.value || null) as Settings["lang"] })}>
                <option value="">{t("Same as the workspace")}</option>
                <option value="en">English</option>
                <option value="fr">Français</option>
              </select>
            </div>
          </div>
          {s.delivery === "now" && <>
            <Toggle label={t("Quiet hours")} hint={t("Emails wait until the end of this period.")} checked={quiet} disabled={s.email_paused}
              onChange={(on) => set(on ? { quiet_from: "19:00", quiet_to: "08:00" } : { quiet_from: null, quiet_to: null })} />
            {quiet && (
              <div className="grid grid-cols-2 gap-4 sm:max-w-xs">
                {(["quiet_from", "quiet_to"] as const).map((k) => (
                  <div key={k}>
                    <label className="label" htmlFor={k}>{k === "quiet_from" ? t("From##sender") : t("Until")}</label>
                    <select id={k} className="field" value={s[k]!.slice(0, 5)} onChange={(e) => set({ [k]: e.target.value })}>
                      {Array.from({ length: 24 }, (_, h) => <option key={h} value={hhmm(h)}>{hhmm(h)}</option>)}
                    </select>
                  </div>
                ))}
              </div>
            )}
          </>}
        </fieldset>
      </div>
    </Section>
  );
}
