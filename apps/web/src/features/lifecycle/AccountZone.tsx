/** Profile settings: download my data, leave this workspace, delete my account. */
import { useMutation } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { ErrorNote, Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe, useSession } from "../../lib/session";
import { api, errorText, supabase } from "../../lib/supabase";
import { Modal, Section, must } from "../admin/kit";
import { useReauth } from "../security/Reauth";
import { Handover, type Leaver } from "./Handover";
import { save } from "./zip";

export function AccountZone() {
  const me = useMe();
  const { session, signOut } = useSession();
  const email = session?.user.email ?? "";
  const [leaving, setLeaving] = useState<Leaver | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [typed, setTyped] = useState("");
  const download = useMutation({
    mutationFn: async () => save(new Blob([JSON.stringify(await must(supabase.rpc("my_personal_data")), null, 2)], { type: "application/json" }), "my-data.json"),
  });
  const [confirmMe, reauth] = useReauth();
  const del = useMutation({
    // the 409 names the workspaces: errorText() fills them into the translated sentence
    mutationFn: () => api("/v1/account", { email: typed }, "DELETE").catch((e: unknown) => { throw new Error(errorText(e)); }),
    onSuccess: () => signOut(),
  });
  const same = typed.trim().toLowerCase() === email.toLowerCase();
  const submit = (e: FormEvent) => { e.preventDefault(); if (same) void confirmMe().then((yes) => { if (yes) del.mutate(); }); };
  return (
    <>
      <Section title={t("Your personal data")} hint={t("Everything held about you in all your workspaces, as one JSON file: profile, requests, messages, time, leave and AI conversations.")}>
        <button type="button" className="btn btn-ghost" disabled={download.isPending} onClick={() => download.mutate()}>{download.isPending && <Spinner size={14} />}{t("Download my data")}</button>
        <div className="mt-3"><ErrorNote error={download.error} /></div>
      </Section>
      <Section title={t("Leave or delete")} hint={t("Leaving only ends your access to {org}. Deleting your account erases your personal data everywhere.", { org: me.orgName })}>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="btn btn-ghost" onClick={() => setLeaving({ user_id: me.id, role: me.role, name: me.full_name })}>{t("Leave {org}", { org: me.orgName })}</button>
          <button type="button" className="btn btn-ghost text-bad" onClick={() => setDeleting(true)}>{t("Delete my account…")}</button>
        </div>
      </Section>
      <Handover who={leaving} onClose={() => setLeaving(null)} onDone={() => setLeaving(null)} />
      <Modal open={deleting} onClose={() => setDeleting(false)} title={t("Delete your account?")}
        footer={<>
          <button type="button" className="btn btn-ghost" onClick={() => setDeleting(false)}>{t("Cancel")}</button>
          <button form="acc-delete" className="btn btn-solid" disabled={del.isPending || !same}>{del.isPending ? <Spinner /> : t("Delete my account")}</button>
        </>}>
        <form id="acc-delete" onSubmit={submit} className="space-y-4 text-[14.5px]">
          <p className="text-mute">{t("Your name, email, avatar, preferences and AI conversations are erased, you are signed out everywhere, and your open work goes back to your teams. Requests, messages and time you recorded stay with your company, signed “Deleted user”. This can't be undone.")}</p>
          <div>
            <label htmlFor="acc-email" className="label">{t("Type {email} to confirm", { email })}</label>
            <input id="acc-email" type="email" className="field" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
          </div>
          <ErrorNote error={del.error} />
        </form>
      </Modal>
      {reauth}
    </>
  );
}
