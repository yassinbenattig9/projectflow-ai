import { createClient } from "@supabase/supabase-js";
import { t } from "./prefs";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
if (!url || !key) throw new Error("Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY — copy apps/web/.env.example to .env.local");

export const supabase = createClient(url, key);

const API = (import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:8787";

/** Call the Node API with the current Supabase session. Throws with the server's message on failure. */
export async function api<T>(path: string, body?: unknown, method: "GET" | "POST" | "PATCH" | "DELETE" = "POST"): Promise<T> {
  const call = (token: string) => fetch(`${API}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const { data } = await supabase.auth.getSession();
  let res = await call(data.session?.access_token ?? "");
  if (res.status === 401 && data.session) {
    // the stored session can be stale (expired, or revoked server-side): refresh once, else sign out cleanly
    const { data: fresh, error } = await supabase.auth.refreshSession();
    if (error || !fresh.session) { await supabase.auth.signOut(); throw new Error(t("Your session has expired. Sign in again.")); }
    res = await call(fresh.session.access_token);
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`);
  return json;
}

/** Postgres errors from our triggers carry human text; strip the noise. */
export const errorText = (e: unknown) => {
  const m = (e as { message?: string })?.message?.replace(/^.*?exception:\s*/i, "");
  return m ? t(m) : t("Something went wrong");
};
