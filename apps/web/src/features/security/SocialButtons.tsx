import { useState } from "react";
import { Button, ErrorNote } from "../../components/ui";
import { t } from "../../lib/prefs";
import { supabase } from "../../lib/supabase";
import { authError } from "./lib";

const on = (v: unknown) => v === "1" || v === "true";
/** Shown only in builds that say the provider is configured in Supabase Auth: a button that fails is worse than none. */
const PROVIDERS = [
  { id: "google" as const, on: on(import.meta.env.VITE_AUTH_GOOGLE), label: () => t("Continue with Google"), Logo: Google },
  { id: "azure" as const, on: on(import.meta.env.VITE_AUTH_MICROSOFT), label: () => t("Continue with Microsoft"), Logo: Microsoft },
].filter((p) => p.on);

/** `next`: the path of this site to land on, signed in. A refused or cancelled sign-in comes back to the same page with the reason. */
export function SocialButtons({ next }: { next: string }) {
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<Error | null>(() => (/[#&?]error(_code)?=/.test(location.hash + location.search)
    ? new Error(t("The sign-in didn't finish. Try again, or use your email and password.")) : null));
  if (!PROVIDERS.length) return null;
  async function go(provider: "google" | "azure") {
    setBusy(provider); setError(null);
    const { error } = await supabase.auth.signInWithOAuth({ provider, options: { redirectTo: `${location.origin}${next}`, scopes: provider === "azure" ? "email" : undefined } });
    if (error) { setError(authError(error)); setBusy(undefined); } // on success the browser is already leaving
  }
  return (
    <div className="space-y-2.5">
      {PROVIDERS.map(({ id, label, Logo }) => (
        <Button key={id} variant="ghost" className="h-12 w-full" loading={busy === id} disabled={!!busy && busy !== id} onClick={() => void go(id)}><Logo />{label()}</Button>
      ))}
      <ErrorNote error={error} />
      <div className="flex items-center gap-3 py-1 text-[13px] text-mute" role="separator">
        <span className="h-px flex-1 bg-line" />{t("or with your email")}<span className="h-px flex-1 bg-line" />
      </div>
    </div>
  );
}

// brand marks keep their own colours in both themes
function Google() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
      <path fill="#4285F4" d="M45.1 24.5c0-1.6-.1-3.1-.4-4.5H24v8.5h11.8a10.1 10.1 0 0 1-4.4 6.6v5.5h7.1c4.2-3.8 6.6-9.5 6.6-16.1z" />
      <path fill="#34A853" d="M24 46c5.9 0 10.9-2 14.5-5.4l-7.1-5.5c-2 1.3-4.5 2.1-7.4 2.1-5.7 0-10.5-3.8-12.3-9H4.4v5.7A22 22 0 0 0 24 46z" />
      <path fill="#FBBC05" d="M11.7 28.2a13.2 13.2 0 0 1 0-8.4v-5.7H4.4a22 22 0 0 0 0 19.8z" />
      <path fill="#EA4335" d="M24 10.8c3.2 0 6.1 1.1 8.4 3.3l6.3-6.3A22 22 0 0 0 4.4 14.1l7.3 5.7c1.8-5.2 6.6-9 12.3-9z" />
    </svg>
  );
}
function Microsoft() {
  return <svg width="17" height="17" viewBox="0 0 21 21" aria-hidden><path fill="#F25022" d="M0 0h10v10H0z" /><path fill="#7FBA00" d="M11 0h10v10H11z" /><path fill="#00A4EF" d="M0 11h10v10H0z" /><path fill="#FFB900" d="M11 11h10v10H11z" /></svg>;
}
