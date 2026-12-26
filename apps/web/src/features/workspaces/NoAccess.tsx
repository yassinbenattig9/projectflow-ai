import { useQuery } from "@tanstack/react-query";
import { Link, Navigate } from "react-router-dom";
import { Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { must } from "../admin/kit";

/**
 * Signed in, but no workspace to open: mine is suspended, I was removed from it (`lost`), it was deleted, or I have none yet.
 * The session keeps checking, so being let back in reopens the app.
 */
export default function NoAccess({ lost }: { lost: boolean }) {
  const { session, signOut } = useSession();
  const email = session?.user.email ?? "";
  const { data: suspended, isPending } = useQuery({
    queryKey: ["me", "suspended", session?.user.id],
    queryFn: async () => (await must(supabase.rpc("my_suspended_workspaces"))) as { name: string; reason: string | null }[],
  });
  if (isPending) return <div className="grid min-h-[60vh] place-items-center text-mute"><Spinner size={18} /></div>;
  const s = suspended?.[0];
  if (!s && !lost) return <Navigate to="/start" replace />; // no workspace yet: create one (an invite link joins one instead)
  return (
    <main className="mx-auto grid min-h-[100svh] max-w-[520px] content-center gap-3 px-6">
      <h1 className="text-[28px] font-medium leading-[1.1] tracking-[-0.035em]">{s ? t("{org} is suspended", { org: s.name }) : t("You no longer have access to a workspace")}</h1>
      <p className="text-mute">{s ? t("Nobody can open it for now, and nothing was deleted. An admin of the workspace can contact ProjectFlow to reopen it.")
        : t("An admin removed {email}, or the workspace was deleted. To come back, ask an admin there for a new invitation link.", { email })}</p>
      {s?.reason && <p className="rounded-[10px] border border-line bg-surface px-4 py-3">{t("Reason: {reason}", { reason: s.reason })}</p>}
      <div className="mt-3 flex flex-wrap gap-2">
        {!s && <Link to="/start" className="btn btn-solid">{t("Create a workspace")}</Link>}
        <button type="button" className="btn btn-ghost" onClick={() => void signOut()}>{t("Sign out")}</button>
      </div>
    </main>
  );
}
