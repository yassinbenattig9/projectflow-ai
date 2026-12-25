import { useEffect, useState, type ReactNode } from "react";
import { Lock, Logo } from "../../components/icons";
import { PrefsSwitch, Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Enrol, TwoFactorStep } from "./TwoFactor";
import { useSecurity } from "./lib";

/**
 * Stands between a signed-in person and the app (main.tsx, RequireAuth). It only shows the way forward: Postgres refuses the data by
 * itself (session_allows), so a failure here lets the page through to its own error rather than locking anyone out.
 */
export function SecurityGate({ children }: { children: ReactNode }) {
  const { me, signOut } = useSession();
  const { data, isPending } = useSecurity();
  const [enrolling, setEnrolling] = useState(false); // until the recovery codes are saved, although the workspace opens before that
  const ended = data?.state === "ended";
  useEffect(() => { if (ended) void supabase.auth.signOut({ scope: "local" }); }, [ended]); // signed out from another device
  if (ended || (isPending && !me)) return <div className="grid min-h-[60vh] place-items-center text-mute"><Spinner size={18} /></div>;
  if (data?.state === "code") {
    return <Shell title={t("Enter your verification code")} lead={t("Open your authenticator app and type the code for ProjectFlow.")}><TwoFactorStep onCancel={() => void signOut()} /></Shell>;
  }
  const closed = data?.required.filter((r) => r.closed) ?? [];
  if (enrolling || (!me && closed.length)) {
    if (!enrolling) setEnrolling(true);
    return (
      <Shell title={t("Set up two-step verification")} lead={!closed.length ? "" : t("{org} asks for a second step at sign-in. It takes two minutes and needs an authenticator app on your phone.", { org: closed.map((r) => r.name).join(", ") })}>
        <Enrol onDone={() => setEnrolling(false)} />
        <button type="button" className="mt-6 text-[13.5px] text-mute underline-offset-2 hover:text-fg hover:underline" onClick={() => void signOut()}>{t("Sign out")}</button>
      </Shell>
    );
  }
  return children;
}

function Shell({ title, lead, children }: { title: string; lead: string; children: ReactNode }) {
  return (
    <div className="min-h-[100svh] px-6 py-8 md:px-14">
      <div className="flex items-center justify-between gap-3">
        <span className="inline-flex items-center gap-2 text-[16px] font-semibold tracking-[-0.03em]"><Logo size={22} />ProjectFlow</span>
        <PrefsSwitch />
      </div>
      <main className="mx-auto w-full max-w-[440px] py-12">
        <span className="grid size-11 place-items-center rounded-full border border-line bg-surface"><Lock size={18} /></span>
        <h1 className="mt-5 text-[30px] font-medium leading-[1.1] tracking-[-0.035em]">{title}</h1>
        <p className="mt-2 text-mute">{lead}</p>
        <div className="mt-8">{children}</div>
      </main>
    </div>
  );
}
