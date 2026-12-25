import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type FormEvent, type InputHTMLAttributes, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Arrow, Logo } from "../../components/icons";
import { ErrorNote, PrefsSwitch, Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Role } from "../../lib/types";
import { alreadyRegistered } from "../onboarding/lib";
import { SocialButtons } from "../security/SocialButtons";
import { TwoFactorStep } from "../security/TwoFactor";
import { useCaptcha } from "../security/captcha";
import { MIN_PASSWORD, authError, useSecurity } from "../security/lib";
import { asError, roleLabel } from "./kit";

/** Same frame as the Login page: the form on the light side, context on the navy side. */
function AuthShell({ title, lead, children, side }: { title: string; lead?: ReactNode; children: ReactNode; side: ReactNode }) {
  return (
    <div className="grid min-h-[100svh] lg:grid-cols-2">
      <section className="flex flex-col px-6 py-8 md:px-14">
        <div className="flex items-center justify-between gap-3">
          <Link to="/" className="inline-flex w-fit items-center gap-2 text-[16px] font-semibold tracking-[-0.03em]"><Logo size={22} />ProjectFlow</Link>
          <PrefsSwitch />
        </div>
        <div className="mx-auto flex w-full max-w-[400px] flex-1 flex-col justify-center py-12">
          <h1 className="animate-rise text-[34px] font-medium leading-[1.08] tracking-[-0.04em]">{title}</h1>
          {lead && <p className="mt-2 text-mute">{lead}</p>}
          <div className="mt-8">{children}</div>
        </div>
      </section>
      <section className="navy flex flex-col justify-center px-6 py-10 md:px-14 lg:py-16">
        <div className="mx-auto w-full max-w-[520px]">{side}</div>
      </section>
    </div>
  );
}

function Side({ eyebrow, title, accent, children }: { eyebrow: string; title: string; accent: string; children?: ReactNode }) {
  return (
    <>
      <p className="eyebrow mb-2">{eyebrow}</p>
      <h2 className="text-[30px] font-medium leading-[1.1] tracking-[-0.035em]">{title} <em className="serif-em text-rose">{accent}</em></h2>
      {children && <div className="mt-3 text-[15px] text-mute">{children}</div>}
    </>
  );
}

function Field({ id, label, ...p }: { id: string; label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label htmlFor={id} className="label">{label}</label>
      <input id={id} className="field" {...p} />
    </div>
  );
}

const Submit = ({ busy, ready = true, children }: { busy: boolean; ready?: boolean; children: ReactNode }) => (
  <button className="btn btn-solid mt-2 h-12 w-full" disabled={busy || !ready}>{busy ? <Spinner /> : <>{children} <Arrow size={15} /></>}</button>
);

// ─── invite/:token
interface Preview { org_name: string; email: string; role: Role; state: "valid" | "expired" | "revoked" | "accepted"; expires_at: string }

export function Invite() {
  const { token = "" } = useParams();
  const { session, ready, switchTo } = useSession();
  const qc = useQueryClient();
  const nav = useNavigate();
  const { data: inv, isPending } = useQuery({
    queryKey: ["invite", token],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("invitation_preview", { p_token: token });
      if (error) throw asError(error);
      return ((data as Preview[])[0] ?? null);
    },
  });
  const [mode, setMode] = useState<"new" | "existing">("new");
  const captcha = useCaptcha();
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [checkEmail, setCheckEmail] = useState(false);

  async function accept() {
    const { data: orgId, error } = await supabase.rpc("accept_invitation", { p_token: token });
    if (error) throw asError(error);
    await qc.invalidateQueries({ queryKey: ["me"] });
    switchTo(orgId as string); // the one just joined, not the one last used
    nav("/app", { replace: true });
  }
  async function run(f: () => Promise<void>) {
    setBusy(true); setError(null);
    try { await f(); } catch (e) { setError(e as Error); } finally { setBusy(false); }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!inv) return;
    void run(async () => {
      if (mode === "new") {
        const { data, error } = await supabase.auth.signUp({
          email: inv.email, password, options: { data: { full_name: name.trim() }, emailRedirectTo: location.href, captchaToken: captcha.token },
        });
        captcha.reset();
        if (error) throw authError(error);
        if (!data.session) { setCheckEmail(true); return; } // email confirmation is on: they come back through the same link
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email: inv.email, password, options: { captchaToken: captcha.token } });
        captcha.reset();
        if (error) throw error.code === "invalid_credentials" ? new Error(t("That password doesn't match this email. Try again or reset it.")) : authError(error);
      }
      await accept();
    });
  };

  const side = inv
    ? <Side eyebrow={t("You're invited")} title={t("Join {org}", { org: inv.org_name })} accent={t("on ProjectFlow.")}>
        {t("Your role there: {role}. Requests, tickets and projects for the whole team live in one place.", { role: roleLabel(inv.role) })}
      </Side>
    : <Side eyebrow={t("Invitation")} title={t("Join your team")} accent={t("on ProjectFlow.")} />;

  if (!ready || isPending) return <div className="grid min-h-[100svh] place-items-center text-mute"><Spinner size={18} /></div>;

  if (!inv || inv.state !== "valid") {
    const msg = !inv ? t("This invitation link isn't valid. Check that you copied all of it.")
      : inv.state === "expired" ? t("This invitation has expired. Ask the person who invited you for a new link.")
      : inv.state === "revoked" ? t("This invitation was withdrawn. Ask an admin of {org} if you still need access.", { org: inv.org_name })
      : t("This invitation has already been used. Sign in to continue.");
    return (
      <AuthShell title={t("This link can't be used")} lead={msg} side={side}>
        <Link to="/login" className="btn btn-solid h-12 w-full">{t("Go to sign in")} <Arrow size={15} /></Link>
      </AuthShell>
    );
  }

  if (session) {
    const mine = session.user.email?.toLowerCase() === inv.email;
    return (
      <AuthShell title={mine ? t("Accept your invitation") : t("Wrong account")} side={side}
        lead={mine ? t("You're signed in as {email}.", { email: inv.email })
          : t("This invitation is for {email}, but you're signed in as {other}.", { email: inv.email, other: session.user.email ?? "" })}>
        <div className="space-y-3">
          <ErrorNote error={error} />
          {mine ? (
            <button className="btn btn-solid h-12 w-full" disabled={busy} onClick={() => void run(accept)}>
              {busy ? <Spinner /> : <>{t("Join {org}", { org: inv.org_name })} <Arrow size={15} /></>}
            </button>
          ) : (
            <button className="btn btn-solid h-12 w-full" onClick={() => void supabase.auth.signOut()}>{t("Sign out and continue as {email}", { email: inv.email })}</button>
          )}
        </div>
      </AuthShell>
    );
  }

  if (checkEmail) {
    return (
      <AuthShell title={t("Check your inbox")} side={side}
        lead={t("We sent a confirmation link to {email}. Open it, then you'll land back here to join {org}.", { email: inv.email, org: inv.org_name })}>
        <span />
      </AuthShell>
    );
  }

  return (
    <AuthShell title={mode === "new" ? t("Create your account") : t("Welcome back.")} side={side}
      lead={mode === "new" ? t("Choose a password to join {org}.", { org: inv.org_name }) : t("Sign in to add {org} to your account.", { org: inv.org_name })}>
      <div className="mb-6 flex rounded-full border border-line bg-surface p-0.5" role="group" aria-label={t("Do you have an account?")}>
        {(["new", "existing"] as const).map((m) => (
          <button key={m} type="button" aria-pressed={mode === m} onClick={() => { setMode(m); setError(null); }}
            className={`flex-1 rounded-full px-3 py-1.5 text-[13.5px] font-medium transition-colors ${mode === m ? "bg-ink text-on-ink" : "text-mute hover:text-fg"}`}>
            {m === "new" ? t("I'm new here") : t("I have an account")}
          </button>
        ))}
      </div>
      <SocialButtons next={`/invite/${token}`} />
      <form onSubmit={submit} className="mt-4 space-y-4">
        <Field id="inv-email" label={t("Work email")} type="email" value={inv.email} readOnly autoComplete="username" />
        {mode === "new" && <Field id="inv-name" label={t("Full name")} required maxLength={80} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />}
        <Field id="inv-pw" label={t("Password")} type="password" required minLength={mode === "new" ? MIN_PASSWORD : undefined} value={password}
          autoComplete={mode === "new" ? "new-password" : "current-password"} onChange={(e) => setPassword(e.target.value)}
          aria-describedby={mode === "new" ? "inv-pw-hint" : undefined} />
        {mode === "new" && <p id="inv-pw-hint" className="-mt-2 text-[12.5px] text-mute">{t("At least {n} characters.", { n: MIN_PASSWORD })}</p>}
        {captcha.widget}
        <ErrorNote error={error} />
        <Submit busy={busy} ready={captcha.ready}>{mode === "new" ? t("Create account and join") : t("Sign in and join")}</Submit>
        {mode === "existing" && <p className="text-center text-[13.5px]"><Link to="/forgot-password" className="text-mute underline-offset-2 hover:text-fg hover:underline">{t("Forgot your password?")}</Link></p>}
      </form>
    </AuthShell>
  );
}

// ─── signup: a new account that then creates its own workspace (/start); invite links go to /invite
export function Signup() {
  const [params] = useSearchParams();
  const token = params.get("token");
  const { session, ready, me } = useSession();
  const nav = useNavigate();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [checkEmail, setCheckEmail] = useState(false);
  const [exists, setExists] = useState(false);
  const captcha = useCaptcha();
  if (token) return <Navigate to={`/invite/${encodeURIComponent(token)}`} replace />;
  if (ready && session && !checkEmail) return <Navigate to={me ? "/app" : "/start"} replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    const { data, error } = await supabase.auth.signUp({
      email: email.trim(), password, options: { data: { full_name: name.trim() }, emailRedirectTo: `${location.origin}/start`, captchaToken: captcha.token },
    });
    captcha.reset();
    setBusy(false);
    if (alreadyRegistered(error)) return setExists(true);
    if (error) return setError(authError(error));
    if (!data.session) return setCheckEmail(true); // email confirmation is on: the link brings them to /start
    nav("/start", { replace: true });
  };
  const side = <Side eyebrow={t("Get started")} title={t("Your team's service desk")} accent={t("in two minutes.")}>
    {t("Create an account, name your workspace and pick a starter template. Joining a colleague's workspace? Open the invite link they sent you instead.")}
  </Side>;

  if (exists) {
    return (
      <AuthShell title={t("You already have an account")} side={side}
        lead={t("{email} is already registered. Sign in to continue, or reset your password if you've forgotten it.", { email: email.trim() })}>
        <div className="space-y-3">
          <Link to="/login" className="btn btn-solid h-12 w-full">{t("Go to sign in")} <Arrow size={15} /></Link>
          <Link to="/forgot-password" className="btn btn-ghost h-12 w-full">{t("Reset your password")}</Link>
          <button type="button" className="w-full text-center text-[13.5px] text-mute underline-offset-2 hover:text-fg hover:underline" onClick={() => setExists(false)}>{t("Use another email")}</button>
        </div>
      </AuthShell>
    );
  }
  if (checkEmail) {
    return (
      <AuthShell title={t("Check your inbox")} side={side}
        lead={t("We sent a confirmation link to {email}. Open it to finish creating your workspace.", { email: email.trim() })}>
        <Link to="/login" className="btn btn-ghost h-12 w-full">{t("Back to sign in")}</Link>
        <p className="mt-4 text-center text-[13.5px] text-mute">{t("Already have an account with this email?")} <Link to="/forgot-password" className="text-fg underline-offset-4 hover:underline">{t("Reset your password")}</Link></p>
      </AuthShell>
    );
  }
  return (
    <AuthShell title={t("Create your account")} side={side} lead={t("Free to start. You'll set up your workspace next.")}>
      <SocialButtons next="/signup" />
      <form onSubmit={(e) => void submit(e)} className="mt-4 space-y-4">
        <Field id="su-name" label={t("Full name")} required maxLength={80} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
        <Field id="su-email" label={t("Work email")} type="email" required maxLength={254} autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("you@company.com")} />
        <Field id="su-pw" label={t("Password")} type="password" required minLength={MIN_PASSWORD} autoComplete="new-password" value={password}
          onChange={(e) => setPassword(e.target.value)} aria-describedby="su-pw-hint" />
        <p id="su-pw-hint" className="-mt-2 text-[12.5px] text-mute">{t("At least {n} characters.", { n: MIN_PASSWORD })}</p>
        {captcha.widget}
        <ErrorNote error={error} />
        <Submit busy={busy} ready={captcha.ready}>{t("Create account")}</Submit>
        <p className="text-center text-[13.5px]"><Link to="/login" className="text-mute underline-offset-2 hover:text-fg hover:underline">{t("I already have an account")}</Link></p>
      </form>
    </AuthShell>
  );
}

// ─── forgot-password
export function ForgotPassword() {
  const { session, ready } = useSession();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const captcha = useCaptcha();
  const [error, setError] = useState<Error | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: `${location.origin}/reset-password`, captchaToken: captcha.token });
    captcha.reset();
    setBusy(false);
    if (error) setError(authError(error)); else setSent(true);
  };
  if (ready && session) return <Navigate to="/app/settings/profile" replace />; // signed in: change it from the profile instead
  const side = <Side eyebrow={t("Account")} title={t("Locked out?")} accent={t("It happens.")}>{t("The link we email you is valid for one hour and works once.")}</Side>;
  if (sent) {
    return (
      <AuthShell title={t("Check your inbox")} side={side} lead={t("If {email} has an account, a reset link is on its way.", { email: email.trim() })}>
        <Link to="/login" className="btn btn-ghost h-12 w-full">{t("Back to sign in")}</Link>
      </AuthShell>
    );
  }
  return (
    <AuthShell title={t("Reset your password")} side={side} lead={t("Enter your work email and we'll send you a link to choose a new one.")}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <Field id="fp-email" label={t("Work email")} type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t("you@company.com")} />
        {captcha.widget}
        <ErrorNote error={error} />
        <Submit busy={busy} ready={captcha.ready}>{t("Send reset link")}</Submit>
        <p className="text-center text-[13.5px]"><Link to="/login" className="text-mute underline-offset-2 hover:text-fg hover:underline">{t("Back to sign in")}</Link></p>
      </form>
    </AuthShell>
  );
}

// ─── reset-password (the emailed link signs the person in for this one purpose)
export function ResetPassword() {
  const { session, ready } = useSession();
  const nav = useNavigate();
  const [pw, setPw] = useState("");
  const [again, setAgain] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [waited, setWaited] = useState(false);
  const security = useSecurity();
  useEffect(() => { const x = setTimeout(() => setWaited(true), 1500); return () => clearTimeout(x); }, []); // the link's token is exchanged asynchronously
  const mismatch = touched && again.length > 0 && pw !== again;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setTouched(true);
    if (pw !== again) return;
    setBusy(true); setError(null);
    const { error } = await supabase.auth.updateUser({ password: pw });
    setBusy(false);
    if (error) setError(authError(error)); else nav("/app", { replace: true });
  };
  const side = <Side eyebrow={t("Account")} title={t("A fresh start")} accent={t("in a minute.")}>{t("Choose something you don't use anywhere else.")}</Side>;

  if (!ready || (!session && !waited)) return <div className="grid min-h-[100svh] place-items-center text-mute"><Spinner size={18} /></div>;
  if (!session) {
    return (
      <AuthShell title={t("This link has expired")} side={side} lead={t("Reset links work once and for one hour. Ask for a new one.")}>
        <Link to="/forgot-password" className="btn btn-solid h-12 w-full">{t("Send a new link")} <Arrow size={15} /></Link>
      </AuthShell>
    );
  }
  if (security.data?.state === "code") { // the link proves the mailbox, not the phone: Auth refuses the new password until the second step
    return <AuthShell title={t("Enter your verification code")} side={side} lead={t("Open your authenticator app and type the code for ProjectFlow.")}><TwoFactorStep /></AuthShell>;
  }
  return (
    <AuthShell title={t("Choose a new password")} side={side} lead={t("For {email}.", { email: session.user.email ?? "" })}>
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <Field id="rp-pw" label={t("New password")} type="password" required minLength={MIN_PASSWORD} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        <div>
          <Field id="rp-pw2" label={t("Repeat new password")} type="password" required minLength={MIN_PASSWORD} autoComplete="new-password" value={again}
            onChange={(e) => setAgain(e.target.value)} onBlur={() => setTouched(true)} aria-invalid={mismatch} aria-describedby={mismatch ? "rp-err" : undefined} />
          {mismatch && <p id="rp-err" className="mt-1.5 text-[13px] text-bad">{t("The two passwords don't match yet.")}</p>}
        </div>
        <ErrorNote error={error} />
        <Submit busy={busy}>{t("Save and sign in")}</Submit>
      </form>
    </AuthShell>
  );
}
