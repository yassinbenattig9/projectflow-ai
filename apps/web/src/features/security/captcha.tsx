import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { getLang, t } from "../../lib/prefs";

const SITE_KEY = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;
interface Turnstile { render(el: HTMLElement, o: Record<string, unknown>): string; reset(id: string): void; remove(id: string): void }
const api = () => (window as unknown as { turnstile?: Turnstile }).turnstile;

let loading: Promise<void> | undefined;
const load = () => (loading ??= new Promise<void>((resolve, reject) => {
  const s = Object.assign(document.createElement("script"), { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", async: true });
  s.onload = () => resolve();
  s.onerror = () => { loading = undefined; s.remove(); reject(new Error("turnstile")); };
  document.head.append(s);
}));

/**
 * Cloudflare Turnstile for the forms Supabase Auth protects: sign-in, sign-up and password reset. Without VITE_TURNSTILE_SITE_KEY it is
 * nothing at all. Render `widget` in the form, wait for `ready`, pass `token` as `captchaToken`, and call `reset()` after each attempt.
 */
export function useCaptcha(): { widget: ReactNode; token: string | undefined; ready: boolean; reset: () => void } {
  const box = useRef<HTMLDivElement>(null), id = useRef<string>(undefined);
  const [token, setToken] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!SITE_KEY) return;
    let live = true;
    load().then(() => {
      if (!live || !box.current) return;
      id.current = api()!.render(box.current, {
        sitekey: SITE_KEY, language: getLang(), theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
        callback: (x: string) => { setToken(x); setFailed(false); }, "expired-callback": () => setToken(undefined), "error-callback": () => setFailed(true),
      });
    }, () => live && setFailed(true));
    return () => { live = false; if (id.current) api()?.remove(id.current); };
  }, []);
  const reset = useCallback(() => { if (id.current) { setToken(undefined); api()?.reset(id.current); } }, []);
  if (!SITE_KEY) return { widget: null, token: undefined, ready: true, reset };
  return {
    token, ready: !!token, reset,
    widget: <div>
      <div ref={box} className="min-h-[65px]" />
      {failed && <p role="alert" className="mt-1 text-[13px] text-bad">{t("The anti-robot check couldn't load. Turn off your content blocker for this page, then reload it.")}</p>}
    </div>,
  };
}
