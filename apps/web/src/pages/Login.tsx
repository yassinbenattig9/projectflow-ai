import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Arrow, Logo } from "../components/icons";
import { Avatar, ErrorNote, PrefsSwitch, Spinner } from "../components/ui";
import { SocialButtons } from "../features/security/SocialButtons";
import { useCaptcha } from "../features/security/captcha";
import { authError, safeNext } from "../features/security/lib";
import { t } from "../lib/prefs";
import { useSession } from "../lib/session";
import { supabase } from "../lib/supabase";

// Demo seats from supabase/seed.sql (local demo data only).
// One-click demo seats exist only in builds given VITE_DEMO_PASSWORD (git-ignored env), so the repo holds no working password.
const DEMO_PASSWORD = import.meta.env.VITE_DEMO_PASSWORD as string | undefined;
const PERSONAS = [
  { id: "alice", name: "Alice Martin", get role() { return t("Requester"); }, get hint() { return t("Report a problem, follow it live"); }, color: "#f1e4d0" },
  { id: "karim", name: "Karim Haddad", get role() { return t("Support engineer"); }, get hint() { return t("Work the queue with AI help"); }, color: "#dde5f3" },
  { id: "leila", name: "Leila Mansouri", get role() { return t("Head of IT"); }, get hint() { return t("Dashboards, SLAs, approvals"); }, color: "#f0dfe9" },
  { id: "sami", name: "Sami Trabelsi", get role() { return t("Project owner"); }, get hint() { return t("Brief → AI plan → approval"); }, color: "#e6e9ef" },
  { id: "sarah", name: "Sarah Benali", get role() { return t("ERP specialist"); }, get hint() { return t("SAP & Sage expert"); }, color: "#d8ebe1" },
  { id: "nadia", name: "Nadia Cherif", get role() { return t("Admin"); }, get hint() { return t("Full access"); }, color: "#d5dce6" },
];

export default function Login() {
  const { session, ready } = useSession();
  const [params] = useSearchParams();
  const nav = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? safeNext(params.get("next")) ?? "/app"; // the page they asked for before signing in
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const captcha = useCaptcha();

  async function signIn(mail: string, pass: string, key: string) {
    setBusy(key); setError(null);
    const { error } = await supabase.auth.signInWithPassword({ email: mail, password: pass, options: { captchaToken: captcha.token } });
    captcha.reset();
    setBusy(null);
    if (error) setError(new Error(error.message === "Invalid login credentials" ? t("That email and password don't match. Check both and try again.") : authError(error).message));
    else nav(from, { replace: true });
  }

  const as = params.get("as");
  useEffect(() => {
    if (DEMO_PASSWORD && as && PERSONAS.some((p) => p.id === as) && ready && !session) void signIn(`${as}@atlas.test`, DEMO_PASSWORD, as);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [as, ready]);

  if (ready && session) return <Navigate to={from} replace />;

  const submit = (e: FormEvent) => { e.preventDefault(); void signIn(email.trim(), password, "form"); };

  return (
    <div className={`grid min-h-[100svh] ${DEMO_PASSWORD ? "lg:grid-cols-2" : ""}`}>
      <section className="flex flex-col px-6 py-8 md:px-14">
        <div className="flex items-center justify-between gap-3">
          <Link to="/" className="inline-flex w-fit items-center gap-2 text-[16px] font-semibold tracking-[-0.03em]"><Logo size={22} />ProjectFlow</Link>
          <PrefsSwitch />
        </div>
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-12">
          <h1 className="animate-rise text-[36px] font-medium leading-[1.05] tracking-[-0.04em]">{t("Welcome back.")}</h1>
          <p className="mt-2 text-mute">{t("Sign in to your service desk.")}</p>
          <form onSubmit={submit} className="mt-8 space-y-4">
            <div>
              <label htmlFor="email" className="label">{t("Work email")}</label>
              <input id="email" className="field" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("you@company.com")} />
            </div>
            <div>
              <div className="flex items-baseline justify-between gap-3">
                <label htmlFor="password" className="label">{t("Password")}</label>
                <Link to="/forgot-password" className="text-[13.5px] text-mute hover:text-fg">{t("Forgot your password?")}</Link>
              </div>
              <input id="password" className="field" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
            {captcha.widget}
            <ErrorNote error={error} />
            <button className="btn btn-solid mt-2 h-12 w-full" disabled={!!busy || !captcha.ready}>{busy === "form" ? <Spinner /> : <>{t("Sign in")} <Arrow size={15} /></>}</button>
          </form>
          <SocialButtons next={`/login?next=${encodeURIComponent(from)}`} />
          <p className="mt-6 text-center text-[14px] text-mute">{t("No workspace yet?")} <Link to="/signup" className="font-medium text-fg underline-offset-4 hover:underline">{t("Create one")}</Link></p>
        </div>
      </section>
      {DEMO_PASSWORD && (
      <section className="navy flex flex-col justify-between gap-8 px-6 py-10 md:px-14 lg:py-16" aria-labelledby="demo-title">
        <div className="mx-auto w-full max-w-[520px] lg:my-auto">
          <p className="eyebrow mb-2">{t("Or try a demo seat")}</p>
          <h2 id="demo-title" className="text-[30px] font-medium leading-[1.1] tracking-[-0.035em]">{t("See it from")} <em className="serif-em text-rose">{t("any desk.")}</em></h2>
          <p className="mt-2 text-[15px] text-mute">{t("Atlas Group, with six weeks of history. Open two seats in two windows to watch changes arrive live.")}</p>
          <ul className="mt-6">
            {PERSONAS.map((p, i) => (
              <li key={p.id} className="animate-rise border-b border-line" style={{ animationDelay: `${0.04 * i}s` }}>
                <button onClick={() => signIn(`${p.id}@atlas.test`, DEMO_PASSWORD!, p.id)} disabled={!!busy}
                  className="group flex w-full items-center gap-3 rounded-lg px-1 py-3 text-left transition-colors hover:bg-fg/[.04]">
                  <Avatar name={p.name} color={p.color} size={34} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-medium">{p.name}</span>
                    <span className="block truncate text-[13px] text-mute">{p.hint}</span>
                  </span>
                  <span className="hidden text-[13px] text-mute sm:block">{p.role}</span>
                  {busy === p.id ? <Spinner /> : <Arrow size={15} className="text-mute transition-transform group-hover:translate-x-0.5 group-hover:text-fg" />}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </section>
      )}
    </div>
  );
}
