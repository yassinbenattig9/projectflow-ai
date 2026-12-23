import { createClient } from "@supabase/supabase-js";
import { FR } from "./fr";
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
  }).catch(() => { throw new Error(t("Couldn't reach the server. Check your connection and try again.")); }); // network/CORS: the browser's "Failed to fetch" means nothing to people
  const { data } = await supabase.auth.getSession();
  let res = await call(data.session?.access_token ?? "");
  if (res.status === 401 && data.session) {
    // the stored session can be stale (expired, or revoked server-side): refresh once, else sign out cleanly
    const { data: fresh, error } = await supabase.auth.refreshSession();
    if (error || !fresh.session) { await supabase.auth.signOut(); throw new Error(t("Your session has expired. Sign in again.")); }
    res = await call(fresh.session.access_token);
  }
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  // 5xx bodies ("Internal error") say nothing useful and aren't meant for people; API 4xx messages are translated here
  if (res.status >= 500) throw new Error(t("Something went wrong"));
  if (!res.ok) throw new Error(json.error ? t(json.error) : t("Request failed ({status})", { status: res.status }));
  return json;
}

// Messages raised with values (raise exception 'transition % → % not allowed'): the French key keeps the % slots, filled in order.
const TEMPLATES = Object.keys(FR).filter((k) => k.includes("%") && !k.includes("{"))
  .map((k) => [new RegExp(`^${k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, "(.+?)")}$`), k] as const);
const fill = (m: string) => {
  for (const [re, k] of TEMPLATES) { const v = m.match(re); if (v) { let i = 1; return t(k).replace(/%/g, () => v[i++] ?? ""); } }
  return t(m);
};

/** Postgres errors from our triggers carry human text; strip the noise. */
export const errorText = (e: unknown) => {
  const m = (e as { message?: string })?.message?.replace(/^.*?exception:\s*/i, "");
  return m ? fill(m) : t("Something went wrong");
};
