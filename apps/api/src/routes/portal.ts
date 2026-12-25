import { createHmac, timingSafeEqual } from "node:crypto";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { admin, body, env, type App } from "../lib/ctx.js";

/**
 * The public portal and the website widget. No session: everything goes through the service-role functions of
 * 20261224000320_contacts.sql, which return only public columns. Contacts prove who they are with the secret link we mail them
 * (`Authorization: Bearer <key>`).
 *
 * Captcha: not included (above a workspace's hourly cap each address still gets one request through, see `open`). To add one, verify its token in `form()` below (Turnstile: POST the token and TURNSTILE_SECRET_KEY to
 * challenges.cloudflare.com/turnstile/v0/siteverify), send the token from RequestForm in PortalHome.tsx, and allow its origin in the CSPs.
 */

export const MAX_FILES = 5, MAX_FILE = 10 * 1024 * 1024;
const BUCKET = "attachments";
/** What a stranger may send: nothing a browser would run, and the first bytes must match the extension. */
const TYPES: Record<string, { mime: string; magic: (b: Buffer) => boolean }> = (() => {
  const starts = (...sig: number[]) => (b: Buffer) => sig.every((x, i) => b[i] === x);
  const zip = starts(0x50, 0x4b, 0x03, 0x04), text = (b: Buffer) => !b.includes(0);
  const jpg = { mime: "image/jpeg", magic: starts(0xff, 0xd8, 0xff) };
  const ooxml = "application/vnd.openxmlformats-officedocument.", odf = "application/vnd.oasis.opendocument.";
  return {
    png: { mime: "image/png", magic: starts(0x89, 0x50, 0x4e, 0x47) }, jpg, jpeg: jpg,
    gif: { mime: "image/gif", magic: starts(0x47, 0x49, 0x46, 0x38) },
    webp: { mime: "image/webp", magic: (b) => b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP" },
    pdf: { mime: "application/pdf", magic: starts(0x25, 0x50, 0x44, 0x46) },
    txt: { mime: "text/plain", magic: text }, csv: { mime: "text/csv", magic: text },
    docx: { mime: `${ooxml}wordprocessingml.document`, magic: zip }, xlsx: { mime: `${ooxml}spreadsheetml.sheet`, magic: zip },
    pptx: { mime: `${ooxml}presentationml.presentation`, magic: zip }, odt: { mime: `${odf}text`, magic: zip }, ods: { mime: `${odf}spreadsheet`, magic: zip },
  };
})();
export const typeOf = (name: string) => TYPES[(/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase()];
export const looksRight = (name: string, head: Uint8Array) => !!typeOf(name)?.magic(Buffer.from(head));

const Slug = z.string().regex(/^[a-z0-9-]{3,40}$/);
const Lang = z.enum(["en", "fr"]).catch("en");
const Email = z.string().trim().toLowerCase().max(254).regex(/^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$/, "Enter a valid email address");
const Message = z.string().trim().min(1, "Write a message first").max(10_000, "This message is too long");
const Files = z.array(z.object({ path: z.string().max(200), name: z.string().trim().min(1).max(200) })).max(MAX_FILES).default([]);

const hmac = (x: string) => createHmac("sha256", env.SUPABASE_SERVICE_ROLE_KEY).update(`portal:${x}`).digest("hex");
const DAY = 86_400_000, MIN_FILL = 3000;
/** Proves the form was opened here, and when. */
export const formKey = (slug: string, at = Date.now()) => `${at}.${hmac(`form:${slug}:${at}`)}`;
export function formAge(slug: string, key: string) {
  const [at = "", sig = ""] = key.split(".");
  const want = Buffer.from(hmac(`form:${slug}:${at}`)), got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got) ? Date.now() - Number(at) : NaN;
}

/** Vercel sets x-real-ip itself; anywhere else a header is only what the caller claims, so the socket decides. IPv6: one customer = one /64. */
export function clientIp(c: { req: { header: (n: string) => string | undefined }; env: unknown }) {
  const ip = (process.env.VERCEL ? c.req.header("x-real-ip") : (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress) ?? "unknown";
  if (!ip.includes(":") || ip.includes(".")) return ip;
  const [head = "", tail] = ip.split("::");
  const left = head.split(":").filter(Boolean), right = tail?.split(":").filter(Boolean) ?? [];
  const full = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":");
}

type Ctx = Parameters<typeof clientIp>[0];
type Limit = [who: "ip" | "org" | "email", max: number, seconds: number, key?: string];
/** Counted in Postgres so every instance shares it. An error refuses the request: these are the only doors open to strangers. */
async function allowed(c: Ctx, action: string, limits: Limit[]) {
  for (const [who, max, seconds, key] of limits) {
    const id = who === "org" ? key! : hmac(who === "ip" ? clientIp(c) : key!).slice(0, 32);
    const { data, error } = await admin.rpc("portal_allow", { p_key: `${action}:${who}:${id}`, p_limit: max, p_window_s: seconds });
    if (error) throw error;
    if (!data) return false;
  }
  return true;
}
const slow = () => new HTTPException(429, { message: "Too many requests from here. Wait a few minutes, then try again." });
const guard = async (c: Ctx, action: string, limits: Limit[]) => { if (!await allowed(c, action, limits)) throw slow(); };

/**
 * The workspace's own hourly cap. Past it, an address that has not used the form this hour still gets one through, up to ten times the cap:
 * a flood from a few addresses can't close the door on everyone else. Nothing here depends on the email typed, so it reveals nothing.
 */
const open = async (c: Ctx, action: string, max: number, org: string) => {
  const first = await allowed(c, `${action}-first`, [["ip", 1, 3600]]);
  if (!await allowed(c, action, [["org", max, 3600, org]]) && !(first && await allowed(c, `${action}-over`, [["org", max * 10, 3600, org]]))) throw slow();
};

/** Call a portal function; a rule it raises becomes a readable 4xx, anything else stays a generic 500. */
async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await admin.rpc(fn, args);
  if (error?.code === "28000") throw new HTTPException(401, { message: error.message });
  if (error?.code === "P0001") throw new HTTPException(400, { message: error.message });
  if (error) throw error;
  return data as T;
}

interface Info { org_id: string; domains: string[]; [k: string]: unknown }
const lookup = async (slug: string) => (Slug.safeParse(slug).success ? await call<Info | null>("portal_info", { p_slug: slug }) : null);
async function portal(slug: string) {
  const info = await lookup(slug);
  if (!info) throw new HTTPException(404, { message: "This page is not available" });
  return info;
}
const token = (c: Ctx) => c.req.header("Authorization")?.replace(/^Bearer /, "").slice(0, 100) ?? "";
/** Runs `work` for at least `ms`, so the time taken says nothing about whether an address is known. */
async function steady<T>(ms: number, work: () => Promise<T>) {
  const [out] = await Promise.allSettled([work(), new Promise((r) => setTimeout(r, ms))]);
  if (out.status === "rejected") throw out.reason;
  return out.value;
}

/** Checks uploaded files before anything is saved: ours, small enough, and really what the name says. */
async function check(orgId: string, files: z.infer<typeof Files>) {
  const inbox = new RegExp(`^${orgId}/inbox/[0-9a-f-]{36}/file$`), store = admin.storage.from(BUCKET);
  if (new Set(files.map((f) => f.path)).size !== files.length) throw new HTTPException(400, { message: "Add this file again" });
  const out = [];
  for (const f of files) {
    const type = typeOf(f.name);
    if (!type) throw new HTTPException(400, { message: "This type of file is not accepted" });
    const { data: info } = inbox.test(f.path) ? await store.info(f.path) : { data: null };
    if (!info) throw new HTTPException(400, { message: "Add this file again" });
    if (!info.size || info.size > MAX_FILE) throw new HTTPException(400, { message: "Files can be up to 10 MB each" });
    const { data: blob } = await store.download(f.path);
    if (!blob || info.contentType?.split(";")[0] !== type.mime || !looksRight(f.name, new Uint8Array(await blob.slice(0, 4096).arrayBuffer()))) {
      throw new HTTPException(400, { message: "This file does not match its type. Save it again and retry." });
    }
    out.push({ ...f, size: info.size, mime: type.mime });
  }
  return out;
}
/** Moves checked files to the ticket. The request is already saved, so a failure is reported, not thrown. */
async function attach(orgId: string, ticket: string, files: Awaited<ReturnType<typeof check>>) {
  let lost = 0;
  for (const f of files) {
    const ext = /\.([a-z0-9]+)$/i.exec(f.name)![1]!.toLowerCase(), path = `${orgId}/ticket/${ticket}/${crypto.randomUUID()}-file.${ext}`;
    const { error } = await admin.storage.from(BUCKET).move(f.path, path);
    const { error: e2 } = error ? { error } : await admin.rpc("portal_file_add", { p_ticket: ticket, p_path: path, p_name: f.name.replace(/[\\/\u0000-\u001f]/g, "_"), p_size: f.size, p_mime: f.mime });
    if (e2) { lost++; console.warn("[portal] file not attached", { ticket, error: e2.message }); }
  }
  return lost;
}

// The SPA's own page, served with this workspace's frame-ancestors (static hosting can't vary a header per workspace).
let page: { html: string; at: number } | null = null;
async function indexHtml() {
  if (!page || Date.now() - page.at > 60_000) {
    const res = await fetch(`${env.WEB_ORIGIN.split(",")[0]!.replace(/\/$/, "")}/index.html`, { signal: AbortSignal.timeout(5000), redirect: "error" });
    if (!res.ok) throw new Error(`index.html: ${res.status}`);
    page = { html: await res.text(), at: Date.now() };
  }
  return page.html;
}

export default function portalRoutes(app: App) {
  app.use("/portal/*", async (c, next) => {
    // the widget page arrives through the web host, so every visitor would share that host's address
    if (!/^\/portal\/[^/]+\/embed$/.test(c.req.path)) await guard(c, "any", [["ip", 240, 60]]);
    await next();
    c.header("Cache-Control", "no-store");
  });

  app.get("/portal/:slug", async (c) => {
    const slug = c.req.param("slug");
    const { org_id: _o, domains: _d, ...info } = await portal(slug);
    return c.json({ ...info, form: formKey(slug) });
  });

  // Reached through the web app's /embed/<slug> (apps/web/vercel.json). frame-ancestors wins over any X-Frame-Options.
  app.get("/portal/:slug/embed", async (c) => {
    const domains = (await lookup(c.req.param("slug")))?.domains ?? [];
    const from = domains.map((d) => (d.startsWith("localhost") ? `http://${d}` : `https://${d}`)).join(" ") || "'none'";
    return c.html(await indexHtml(), 200, { "Content-Security-Policy": `frame-ancestors ${from}; object-src 'none'; base-uri 'self'` });
  });

  app.get("/portal/:slug/articles", async (c) => {
    const q = (c.req.query("q") ?? "").slice(0, 300);
    return c.json({ articles: await call("portal_search", { p_slug: c.req.param("slug"), p_query: q, p_lang: Lang.parse(c.req.query("lang")) }) });
  });
  app.get("/portal/:slug/articles/:article", async (c) => {
    const article = await call("portal_article", { p_slug: c.req.param("slug"), p_article: c.req.param("article"), p_lang: Lang.parse(c.req.query("lang")) });
    if (!article) throw new HTTPException(404, { message: "This article is not available" });
    return c.json(article as object);
  });

  // A one-time upload address for one file; unused files are swept after a day (jobs/storage-gc.ts).
  app.post("/portal/:slug/uploads", async (c) => {
    const { name, size } = await body(c, z.object({ name: z.string().trim().min(1).max(200), size: z.number().int().min(1) }));
    const p = await portal(c.req.param("slug"));
    const type = typeOf(name);
    if (!type) throw new HTTPException(400, { message: "This type of file is not accepted" });
    if (size > MAX_FILE) throw new HTTPException(400, { message: "Files can be up to 10 MB each" });
    await guard(c, "upload", [["ip", 30, 3600], ["org", 500, 86_400, p.org_id]]);
    const path = `${p.org_id}/inbox/${crypto.randomUUID()}/file`;
    const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
    if (error) throw error;
    return c.json({ path, url: data.signedUrl, type: type.mime });
  });

  // A new request. The answer is the same for a new, known or blocked address: the reference travels by email only.
  app.post("/portal/:slug/requests", async (c) => {
    const slug = c.req.param("slug");
    const r = await body(c, z.object({
      email: Email, name: z.string().trim().max(120).default(""), title: z.string().trim().min(3, "Say in a few words what this is about").max(200), body: Message,
      fields: z.record(z.string().uuid(), z.union([z.string().max(10_000), z.number(), z.boolean(), z.array(z.string().max(200)).max(50), z.null()])).default({}),
      files: Files, lang: Lang, source: z.enum(["portal", "widget"]).catch("portal"), form: z.string().max(100), website: z.string().max(500).default(""),
    }));
    const p = await portal(slug);
    if (r.website) return steady(600, async () => c.json({ ok: true, lost: 0 })); // the field people never see: a bot filled it in
    const age = formAge(slug, r.form);
    if (!(age < DAY)) throw new HTTPException(400, { message: "This page was open for too long. Reload it, then send your request again." });
    if (age < MIN_FILL) throw new HTTPException(400, { message: "Wait a few seconds, then send your request again." });
    await guard(c, "submit", [["ip", 10, 3600], ["email", 20, 86_400, `${p.org_id}:${r.email}`]]);
    await open(c, "submit", 300, p.org_id);
    const files = await check(p.org_id, r.files);
    const lost = await steady(900, async () => {
      const id = await call<string | null>("portal_submit", { p_slug: slug, p_email: r.email, p_name: r.name, p_title: r.title, p_body: r.body, p_fields: r.fields, p_lang: r.lang, p_source: r.source });
      return id ? attach(p.org_id, id, files) : 0;
    });
    return c.json({ ok: true, lost });
  });

  // "Email me a link": always the same answer, in the same time.
  app.post("/portal/:slug/link", async (c) => {
    const slug = c.req.param("slug");
    const { email, lang } = await body(c, z.object({ email: Email, lang: Lang }));
    const p = await portal(slug);
    await guard(c, "link", [["ip", 10, 3600]]);
    await open(c, "link", 300, p.org_id);
    await steady(600, async () => {
      if (await allowed(c, "link", [["email", 5, 3600, `${p.org_id}:${email}`]])) await call("portal_send_link", { p_slug: slug, p_email: email, p_lang: lang });
    });
    return c.json({ ok: true });
  });

  // ─── With a secret link: this contact's own requests only (checked in every function).
  app.get("/portal/:slug/requests", async (c) => c.json(await call<object>("portal_tickets", { p_slug: c.req.param("slug"), p_token: token(c) })));
  const Id = z.string().uuid();
  const ticketId = (x: string) => { if (!Id.safeParse(x).success) throw new HTTPException(404, { message: "We could not find this request" }); return x; };
  app.get("/portal/:slug/requests/:id", async (c) =>
    c.json(await call<object>("portal_ticket", { p_slug: c.req.param("slug"), p_token: token(c), p_ticket: ticketId(c.req.param("id")) })));

  app.post("/portal/:slug/requests/:id/reply", async (c) => {
    const slug = c.req.param("slug"), id = ticketId(c.req.param("id"));
    const r = await body(c, z.object({ body: Message, files: Files }));
    const p = await portal(slug);
    await call("portal_ticket", { p_slug: slug, p_token: token(c), p_ticket: id }); // theirs, before we touch any file
    await guard(c, "reply", [["ip", 30, 3600], ["org", 1000, 3600, p.org_id]]);
    const files = await check(p.org_id, r.files);
    await call("portal_reply", { p_slug: slug, p_token: token(c), p_ticket: id, p_body: r.body });
    return c.json({ ok: true, lost: await attach(p.org_id, id, files) });
  });

  app.post("/portal/:slug/requests/:id/rating", async (c) => {
    const r = await body(c, z.object({ rating: z.number().int().min(1).max(5), comment: z.string().trim().max(1000).default("") }));
    await call("portal_rate", { p_slug: c.req.param("slug"), p_token: token(c), p_ticket: ticketId(c.req.param("id")), p_rating: r.rating, p_comment: r.comment });
    return c.json({ ok: true });
  });

  app.get("/portal/:slug/files/:id", async (c) => {
    const [f] = await call<{ path: string; name: string }[]>("portal_file", { p_slug: c.req.param("slug"), p_token: token(c), p_file: ticketId(c.req.param("id")) });
    if (!f) throw new HTTPException(404, { message: "This file is not available" });
    const { data, error } = await admin.storage.from(BUCKET).createSignedUrl(f.path, 60, { download: f.name }); // always a download, never shown inline
    if (error) throw error;
    return c.json({ url: data.signedUrl });
  });
}
