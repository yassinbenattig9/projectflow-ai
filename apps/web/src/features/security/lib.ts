import { useQuery } from "@tanstack/react-query";
import { t } from "../../lib/prefs";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { asError, must } from "../admin/kit";

/** Same number as minimum_password_length in Supabase Auth (docs/SECURITY.md), which is what enforces it. */
export const MIN_PASSWORD = 10;

/** Auth's error codes in words people can act on. */
const CODES: Record<string, () => string> = {
  invalid_credentials: () => t("That password isn't right. Try again or reset it."),
  current_password_invalid: () => t("Your current password isn't right."),
  current_password_required: () => t("Your current password isn't right."),
  same_password: () => t("Choose a password you aren't using now."),
  insufficient_aal: () => t("Enter a code from your authenticator app first."),
  captcha_failed: () => t("The anti-robot check didn't pass. Try again."),
  mfa_verification_failed: () => t("That code isn't right. Codes change every 30 seconds: use the one on screen now."),
  mfa_challenge_expired: () => t("That code isn't right. Codes change every 30 seconds: use the one on screen now."),
  over_request_rate_limit: () => t("Too many attempts. Wait a few minutes, then try again."),
  over_email_send_rate_limit: () => t("Too many attempts. Wait a few minutes, then try again."),
  email_not_confirmed: () => t("Open the confirmation link we emailed you, then sign in."),
  email_exists: () => t("This address can't be used. Try another one."),
  email_address_invalid: () => t("This address can't be used. Try another one."),
  unexpected_failure: () => t("Something went wrong"),
};
export function authError(e: unknown): Error {
  const { code, reasons } = (e ?? {}) as { code?: string; reasons?: string[] };
  if (code === "weak_password") {
    return new Error(reasons?.includes("pwned") ? t("This password appeared in a data leak. Choose another one.") : t("Use at least {n} characters.", { n: MIN_PASSWORD }));
  }
  return code && CODES[code] ? new Error(CODES[code]!()) : asError(e);
}

/** A path of this site to go back to after a provider's page; anything else is dropped (open redirects). */
export const safeNext = (p: string | null | undefined) => (p && /^\/(?![/\\])[^\s\\]*$/.test(p) ? p : null);

export interface Required { org_id: string; name: string; from: string; closed: boolean }
export interface Security { state: "single" | "code" | "strong" | "ended" | "open"; mfa: boolean; codes: number | null; required: Required[] }
export const securityKey = (uid?: string) => ["security", "me", uid];
export function useSecurity() {
  const uid = useSession().session?.user.id;
  return useQuery({ queryKey: securityKey(uid), enabled: !!uid, staleTime: 60_000, queryFn: async () => (await must(supabase.rpc("security_me"))) as Security });
}

/** The claims of the access token this browser holds (already checked by the server that issued it). */
export async function tokenClaims() {
  const { data } = await supabase.auth.getSession();
  const part = data.session?.access_token.split(".")[1];
  if (!part) return {};
  try { return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/"))) as { session_id?: string; amr?: { method: string; timestamp: number }[] }; }
  catch { return {}; }
}
/** Signed in, or entered a code, in the last 9 minutes: the server accepts 10. */
export const isFresh = (amr: { method: string; timestamp: number }[] | undefined, code: boolean, now = Date.now()) =>
  !!amr?.some((a) => (!code || a.method === "totp") && now / 1000 - a.timestamp < 540);

export const verifiedFactor = async () => {
  const { data, error } = await supabase.auth.mfa.listFactors();
  if (error) throw authError(error);
  return data.totp[0] ?? null; // `totp` lists verified ones only
};
