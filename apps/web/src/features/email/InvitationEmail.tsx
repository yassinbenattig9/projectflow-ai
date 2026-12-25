import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Spinner, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { supabase } from "../../lib/supabase";
import { asError, must } from "../admin/kit";
import { mailState } from "./text";

/** For Settings > Members: what became of an invitation's email, in words. Empty when none was ever sent. */
export const InvitationEmailState = ({ status }: { status: string | null }) => {
  const s = status ? mailState(status) : null;
  return s && <span className={s.bad ? "text-bad" : undefined}>{s.label}</span>;
};
export function ResendInvitation({ id, email }: { id: string; email: string }) {
  const qc = useQueryClient(), toast = useToast();
  const send = useMutation({
    mutationFn: () => must(supabase.rpc("invitation_resend", { p_id: id })),
    onSuccess: () => { toast(t("Invitation queued for {email}", { email })); void qc.invalidateQueries({ queryKey: ["admin", "invitations"] }); },
    onError: (e) => toast(asError(e).message, "bad"),
  });
  return <button type="button" className="btn btn-ghost btn-sm" disabled={send.isPending} onClick={() => send.mutate()} aria-label={t("Send the invitation to {email} again", { email })}>{send.isPending ? <Spinner /> : t("Send again")}</button>;
}
