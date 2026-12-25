import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button, ErrorNote, useConfirm, useToast } from "../../components/ui";
import { ago } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Section, must } from "../admin/kit";
import { useReauth } from "./Reauth";
import { Enrol, RecoveryCodes } from "./TwoFactor";
import { authError, useSecurity, verifiedFactor } from "./lib";

export default function Mine() {
  return <div className="space-y-6"><TwoStep /><Sessions /></div>;
}

function TwoStep() {
  const { data, isPending, error } = useSecurity();
  const qc = useQueryClient(), toast = useToast();
  const [setup, setSetup] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [confirmMe, reauth] = useReauth();
  const [confirm, confirmation] = useConfirm();
  const refresh = () => qc.invalidateQueries({ queryKey: ["security"] });
  const off = useMutation({
    mutationFn: async () => {
      if (!(await confirm({ title: t("Turn off two-step verification?"), body: t("Your password alone will open your account, and your recovery codes stop working. Workspaces that require it will close to you."), action: t("Turn it off"), danger: true }))) return;
      if (!(await confirmMe(true))) return;
      const factor = await verifiedFactor();
      if (factor) { const { error } = await supabase.auth.mfa.unenroll({ factorId: factor.id }); if (error) throw authError(error); }
      await supabase.auth.refreshSession(); // else the token says "two steps done" for up to an hour
      toast(t("Two-step verification is off"));
      await refresh();
    },
  });
  const renew = useMutation({
    mutationFn: async () => {
      if (!(await confirm({ title: t("Create new recovery codes?"), body: t("The codes you saved before stop working."), action: t("Create new codes") }))) return;
      if (await confirmMe()) setCodes((await must(supabase.rpc("mfa_codes_new"))) as string[]);
    },
  });
  const due = data?.required[0];
  return (
    <Section title={t("Two-step verification")} hint={t("At sign-in, a code from an app on your phone as well as your password. Someone who learns your password still can't get in.")}>
      {isPending ? <div className="skeleton h-12" /> : error ? <ErrorNote error={error} />
        : codes ? <RecoveryCodes codes={codes} onDone={() => { setCodes(null); void refresh(); }} />
        : setup ? <Enrol onDone={() => { setSetup(false); toast(t("Two-step verification is on. Your other devices were signed out.")); }} />
        : data.mfa ? (
          <div className="space-y-4">
            <p className="text-[14.5px]"><span className="font-medium">{t("It is on.")}</span>{" "}
              <span className="text-mute">{data.codes ? t("Your recovery codes are ready if you lose your phone.") : t("You have no recovery codes: create them now, or losing your phone locks you out.")}</span></p>
            <div className="flex flex-wrap gap-2">
              <Button variant={data.codes ? "ghost" : "primary"} loading={renew.isPending} onClick={() => renew.mutate()}>{t("Create new recovery codes")}</Button>
              <Button variant="ghost" loading={off.isPending} onClick={() => off.mutate()}>{t("Turn it off")}</Button>
            </div>
            <ErrorNote error={off.error ?? renew.error} />
          </div>
        ) : (
          <div className="space-y-4">
            {due && <p className="text-[14.5px]">{due.closed ? t("{org} needs two-step verification", { org: due.name })
              : t("{org} requires it from {date}.", { org: due.name, date: new Date(due.from).toLocaleDateString(locale(), { dateStyle: "long" }) })}</p>}
            <Button onClick={() => setSetup(true)}>{t("Set up two-step verification")}</Button>
          </div>
        )}
      {confirmation}{reauth}
    </Section>
  );
}

interface Row { id: string; device: string | null; ip: string | null; created_at: string; last_used_at: string; two_step: boolean; current: boolean }

function Sessions() {
  const uid = useSession().session?.user.id;
  const qc = useQueryClient(), toast = useToast();
  const [confirm, confirmation] = useConfirm();
  const key = ["security", "sessions", uid];
  const { data, isPending, error } = useQuery({ queryKey: key, queryFn: async () => (await must(supabase.rpc("my_sessions"))) as Row[] });
  const end = useMutation({
    mutationFn: async (s: Row | null) => {
      if (!(await confirm({
        title: s ? t("Sign out this device?") : t("Sign out all other devices?"),
        body: t("Unsaved text there is lost, and signing in again needs your password."), action: t("Sign out"), danger: true,
      }))) return;
      await must(supabase.rpc("end_sessions", { p_id: s?.id ?? null }));
      toast(t("Signed out"));
      await qc.invalidateQueries({ queryKey: key });
    },
  });
  const others = data?.some((s) => !s.current);
  return (
    <Section title={t("Where you're signed in")} hint={t("Sign out anything you don't recognize, then change your password.")}
      actions={others && <Button variant="ghost" size="sm" onClick={() => end.mutate(null)}>{t("Sign out all others")}</Button>}>
      <ErrorNote error={error ?? end.error} />
      {isPending ? <div className="skeleton h-14" /> : (
        <ul className="divide-y divide-line">
          {data?.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <p className="text-[14.5px] font-medium">{s.device ?? t("Unknown device")}</p>
                <p className="text-[13px] text-mute">{[s.current ? t("This device") : t("Last used {when}", { when: ago(s.last_used_at) }), s.ip].filter(Boolean).join(" · ")}</p>
              </div>
              {!s.current && <Button variant="ghost" size="sm" aria-label={t("Sign out {device}", { device: s.device ?? t("Unknown device") })} loading={end.isPending && end.variables?.id === s.id} onClick={() => end.mutate(s)}>{t("Sign out")}</Button>}
            </li>
          ))}
        </ul>
      )}
      {confirmation}
    </Section>
  );
}
