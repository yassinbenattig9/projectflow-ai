import { useState, type FormEvent } from "react";
import { Button, Dialog, ErrorNote } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { useCaptcha } from "./captcha";
import { SocialButtons } from "./SocialButtons";
import { CodeField, verifyCode } from "./TwoFactor";
import { authError, isFresh, tokenClaims, verifiedFactor } from "./lib";

/** Has a password of their own, rather than Google or Microsoft only. */
export const usesPassword = (providers: unknown) => !Array.isArray(providers) || !providers.length || providers.includes("email");

/**
 * "Is it really you?" before a sensitive change: a code for people with an authenticator, else the password.
 * `const [confirmMe, dialog] = useReauth()`; render `dialog`; `if (await confirmMe()) …`. Says yes at once within 9 minutes of the last
 * check, unless `always`. The server checks for itself (security_fresh in Postgres, the token's `amr` in the API).
 */
export function useReauth() {
  const [asked, setAsked] = useState<{ code: boolean; resolve: (yes: boolean) => void } | null>(null);
  const ask = async (always = false) => {
    const code = !!(await verifiedFactor());
    if (!always && isFresh((await tokenClaims()).amr, code)) return true;
    return new Promise<boolean>((resolve) => setAsked({ code, resolve }));
  };
  const answer = (yes: boolean) => { asked?.resolve(yes); setAsked(null); };
  const dialog = <Dialog open={!!asked} onClose={() => answer(false)} title={t("Confirm it's you")}>{asked && <Form code={asked.code} onDone={() => answer(true)} />}</Dialog>;
  return [ask, dialog] as const;
}

function Form({ code, onDone }: { code: boolean; onDone: () => void }) {
  const user = useSession().session?.user;
  const captcha = useCaptcha();
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); e.stopPropagation();
    setBusy(true); setError(null);
    try {
      if (code) await verifyCode(value);
      else {
        const { session_id: old } = await tokenClaims();
        const { error } = await supabase.auth.signInWithPassword({ email: user!.email!, password: value, options: { captchaToken: captcha.token } });
        captcha.reset();
        if (error) throw authError(error);
        if (old) await supabase.rpc("end_sessions", { p_id: old }); // this browser now holds the new one
      }
      onDone();
    } catch (x) { setError(x as Error); setValue(""); } finally { setBusy(false); }
  };
  if (!code && !usesPassword(user?.app_metadata.providers)) {
    return <div className="space-y-3"><p className="text-[14.5px] text-mute">{t("Sign in again, then repeat this change within 10 minutes.")}</p><SocialButtons next={location.pathname} /></div>;
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      {code ? <CodeField id="ra-code" value={value} onChange={setValue} /> : (
        <div>
          <label htmlFor="ra-pw" className="label">{t("Current password")}</label>
          <input id="ra-pw" className="field" type="password" autoComplete="current-password" required data-autofocus value={value} onChange={(e) => setValue(e.target.value)} />
        </div>
      )}
      {!code && captcha.widget}
      <ErrorNote error={error} />
      <Button type="submit" className="w-full" loading={busy} disabled={!code && !captcha.ready}>{t("Confirm")}</Button>
    </form>
  );
}
