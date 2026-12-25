import { useQuery } from "@tanstack/react-query";
import { getLang, t } from "../../lib/prefs";
import { errorText } from "../../lib/supabase";
import type { FieldDef } from "../fields/data";

const API = (import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:8787";

export interface Portal {
  name: string; accent: string; logo: string | null; welcome: string; welcome_fr: string; branding: boolean; articles: boolean; form: string;
  fields: Pick<FieldDef, "id" | "label" | "label_fr" | "help" | "type" | "options" | "required">[];
}
export type Status = "received" | "working" | "waiting" | "solved" | "closed" | "cancelled";
export interface Summary { id: string; number: number; title: string; status: Status; created_at: string }
export interface Request extends Summary {
  description: string; rating: number | null; rating_comment: string | null; can_reply: boolean;
  thread: { id: string; mine: boolean; name: string | null; body: string; at: string }[];
  files: { id: string; name: string; size: number; mine: boolean }[];
}
export interface Found { slug: string; title: string; summary: string; snippet: string }

export class PortalError extends Error { constructor(message: string, readonly status: number) { super(message); } }

/** A call to the public API. No session: a contact's own pages send the key from their emailed link. */
export async function portalApi<T>(slug: string, path: string, body?: unknown): Promise<T> {
  const key = getKey(slug);
  const res = await fetch(`${API}/portal/${encodeURIComponent(slug)}${path}`, {
    method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) },
  }).catch(() => { throw new PortalError(t("Couldn't reach the server. Check your connection and try again."), 0); });
  const json = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new PortalError(res.status >= 500 ? t("Something went wrong") : errorText({ message: json.error }), res.status);
  return json;
}

// The key lives in this tab only, and leaves the address bar at once (history, screenshots, shared links).
const name = (slug: string) => `pf-portal-${slug}`;
export function getKey(slug: string) { try { return sessionStorage.getItem(name(slug)); } catch { return null; } }
export function takeKey(slug: string) {
  const key = window.location.hash.slice(1);
  if (!/^[0-9a-f]{64}$/.test(key)) return;
  try { sessionStorage.setItem(name(slug), key); } catch { return; /* storage blocked: leave the link as it is */ }
  window.history.replaceState(window.history.state, "", window.location.pathname + window.location.search);
}
export function dropKey(slug: string) { try { sessionStorage.removeItem(name(slug)); } catch { /* nothing stored */ } }

export const usePortal = (slug: string) => useQuery({ queryKey: ["portal", slug], queryFn: () => portalApi<Portal>(slug, ""), retry: (n, e) => n < 1 && (e as PortalError).status !== 404 });
export const search = (slug: string, q: string) => portalApi<{ articles: Found[] }>(slug, `/articles?lang=${getLang()}&q=${encodeURIComponent(q.slice(0, 300))}`).then((r) => r.articles);

/** Black or white, whichever reads better on the workspace's colour (WCAG relative luminance; always at least 4.5:1). */
export function onAccent(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.179 ? "#000000" : "#ffffff";
}

export const ACCEPT = ".png,.jpg,.jpeg,.gif,.webp,.pdf,.txt,.csv,.docx,.xlsx,.pptx,.odt,.ods";
export const MAX_FILES = 5, MAX_FILE = 10 * 1024 * 1024;
/** Uploads one file to a one-time address; the API checks it again when the message is sent. */
export async function upload(slug: string, file: File) {
  const { path, url, type } = await portalApi<{ path: string; url: string; type: string }>(slug, "/uploads", { name: file.name.slice(-200), size: file.size });
  const res = await fetch(url, { method: "PUT", headers: { "Content-Type": type }, body: file }).catch(() => null);
  if (!res?.ok) throw new Error(t("“{name}” couldn't be uploaded. Try again.", { name: file.name }));
  return { path, name: file.name.slice(-200) };
}
