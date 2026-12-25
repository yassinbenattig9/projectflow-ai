import { Link } from "react-router-dom";
import { t } from "../../lib/prefs";
import { useSession } from "../../lib/session";

/** Removed from my last workspace, or it was deleted. The session keeps checking, so being added back reopens the app. */
export default function NoAccess() {
  const { session, signOut } = useSession();
  return (
    <main className="mx-auto grid min-h-[100svh] max-w-[520px] content-center gap-3 px-6">
      <h1 className="text-[28px] font-medium leading-[1.1] tracking-[-0.035em]">{t("You no longer have access to a workspace")}</h1>
      <p className="text-mute">{t("An admin removed {email}, or the workspace was deleted. To come back, ask an admin there for a new invitation link.", { email: session?.user.email ?? "" })}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link to="/start" className="btn btn-solid">{t("Create a workspace")}</Link>
        <button type="button" className="btn btn-ghost" onClick={() => void signOut()}>{t("Sign out")}</button>
      </div>
    </main>
  );
}
