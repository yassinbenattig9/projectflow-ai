import { useQuery } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import { Link, useLocation } from "react-router-dom";
import { Logo } from "../../components/icons";
import { PrefsSwitch, QueryError } from "../../components/ui";
import { t } from "../../lib/prefs";
import { CopyButton } from "./Copy";
import { typeOf, type Schema } from "./text";

const SPEC = `${(import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:8787"}/api/v1/openapi.json`;

type Json = { content: { "application/json": { schema: Schema } } };
export interface Operation {
  tags: string[]; summary: string; description?: string; "x-scope": string; requestBody?: Json; responses: Record<string, Partial<Json>>;
  parameters: { name: string; in: string; required: boolean; schema: Schema }[]; "x-codeSamples": { source: string }[];
}
export interface Spec {
  servers: { url: string }[]; paths: Record<string, Record<string, Operation>>; webhooks: Record<string, { post: { summary: string } }>;
  components: { schemas: Record<string, Schema> }; "x-webhook-verify": string;
}

const Code = ({ children, label }: { children: string; label: string }) => (
  <div className="rounded-xl border border-line bg-fg/[.04]">
    <div className="flex justify-end px-2 pt-2"><CopyButton text={children} label={t("Copy: {what}", { what: label })} /></div>
    <pre tabIndex={0} role="region" aria-label={label} className="overflow-x-auto px-4 pb-4 pt-1 text-[12.5px] leading-relaxed"><code>{children}</code></pre>
  </div>
);

function Fields({ title, rows }: { title: string; rows: { name: string; schema: Schema; required?: boolean }[] }) {
  if (!rows.length) return null;
  return (
    <div>
      <h4 className="eyebrow mb-1">{title}</h4>
      <dl className="divide-y divide-line text-[13.5px]">
        {rows.map((r) => (
          <div key={r.name} className="flex flex-wrap gap-x-3 py-1.5">
            <dt><code>{r.name}</code>{r.required && <span className="ml-1.5 text-[12px] text-rose-ink">{t("required")}</span>}</dt>
            <dd className="min-w-0 break-words text-mute">{typeOf(r.schema)}{r.schema.description && <> · {t(r.schema.description)}</>}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
const fieldsOf = (s?: Schema) => Object.entries(s?.properties ?? {}).map(([name, schema]) => ({ name, schema, required: s!.required?.includes(name) }));

function Endpoint({ method, path, op }: { method: string; path: string; op: Operation }) {
  return (
    <article className="grid gap-5 border-t border-line py-8 lg:grid-cols-2">
      <div className="min-w-0 space-y-4">
        <div>
          <h3 className="text-[17px] font-medium tracking-[-0.02em]">{t(op.summary)}</h3>
          <p className="mt-1 break-all font-mono text-[13px]"><span className="font-semibold uppercase">{method}</span> {path}</p>
          <p className="mt-1 text-[13px] text-mute">{t("Scope")} <code>{op["x-scope"]}</code></p>
        </div>
        {op.description && <p className="text-[14.5px] text-mute">{t(op.description)}</p>}
        <Fields title={t("Query")} rows={op.parameters.filter((p) => p.in === "query")} />
        <Fields title={t("Body")} rows={fieldsOf(op.requestBody?.content["application/json"].schema)} />
      </div>
      <div className="min-w-0"><Code label={t(op.summary)}>{op["x-codeSamples"][0]!.source}</Code></div>
    </article>
  );
}

const Block = ({ id, title, children }: { id: string; title: string; children: ReactNode }) => (
  <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-6 border-t border-line-strong py-10">
    <h2 id={`${id}-title`} className="mb-4 text-[24px] font-medium tracking-[-0.03em]">{title}</h2>
    {children}
  </section>
);

export function ReferenceBody({ spec }: { spec: Spec }) {
  const ops = Object.entries(spec.paths).flatMap(([path, m]) => Object.entries(m).map(([method, op]) => ({ path, method, op })));
  const tags = [...new Set(ops.map((o) => o.op.tags[0]!))], slug = (x: string) => x.toLowerCase().replace(/ /g, "-");
  const base = spec.servers[0]!.url;
  return (
    <div className="grid gap-x-12 lg:grid-cols-[180px_minmax(0,1fr)]">
      <nav aria-label={t("On this page")} className="mb-8 lg:sticky lg:top-6 lg:self-start">
        <ul className="flex flex-wrap gap-x-4 gap-y-2 text-[14px] lg:flex-col">
          {[["start", t("Getting started")], ...tags.map((x) => [slug(x), t(x)]), ["webhooks", t("Webhooks")], ["objects", t("Objects")]].map(([id, label]) => <li key={id}><a className="text-mute hover:text-fg" href={`#${id}`}>{label}</a></li>)}
        </ul>
      </nav>
      <div className="min-w-0">
        <Block id="start" title={t("Getting started")}>
          <div className="space-y-4 text-[15px] [&>p]:max-w-[68ch]">
            <p>{t("An admin creates a key in Settings > API keys and chooses what it may read and write. Send it with every request. It gives access to one workspace, and the examples below work as they are once these variables are set.")}</p>
            <Code label={t("Set the key")}>{`export PROJECTFLOW_API_KEY="pfk_..."\ncurl "${base}/people" -H "Authorization: Bearer $PROJECTFLOW_API_KEY"`}</Code>
            <p>{t("A key acts as the person who created it: history shows their name, and the rules of the app apply. It stops working when they are no longer a manager or admin. Never put a key in a web page or a mobile app.")}</p>
            <p>{t("Lists come newest first, 25 at a time. Send next_cursor back as cursor to get the next page; it is null on the last one.")}</p>
            <p>{t("Send an Idempotency-Key with a POST and you can repeat it safely for 24 hours: the first answer comes back and nothing is created twice.")}</p>
            <p>{t("A key can make 120 requests a minute. Every answer says what is left in RateLimit-Remaining; after a 429, wait for the seconds in Retry-After.")}</p>
            <p>{t("Errors always have the same shape. code is stable, message is for people and may change.")}</p>
            <Code label={t("An error")}>{`{ "error": { "code": "not_found", "message": "..." } }`}</Code>
            <p><a className="underline underline-offset-2 hover:text-fg" href={SPEC}>{t("OpenAPI 3.1 document")}</a></p>
          </div>
        </Block>
        {tags.map((tag) => <Block key={tag} id={slug(tag)} title={t(tag)}>{ops.filter((o) => o.op.tags[0] === tag).map((o) => <Endpoint key={o.method + o.path} {...o} />)}</Block>)}
        <Block id="webhooks" title={t("Webhooks")}>
          <div className="space-y-4 text-[15px] [&>p]:max-w-[68ch]">
            <p>{t("An admin adds an HTTPS address in Settings > Webhooks and chooses the events. We POST the event as JSON, with the whole object in data. Answer with a 2xx status within 10 seconds; redirects are not followed.")}</p>
            <p>{t("If you don't, we try again 7 more times over about a day, waiting longer each time. When nothing gets through for a day, the webhook is switched off and the admins are told.")}</p>
            <p>{t("The same event can arrive twice, or out of order. Keep webhook-id to ignore repeats, and check the signature before you trust a message:")}</p>
            <Code label={t("Check a signature (Node.js)")}>{spec["x-webhook-verify"]}</Code>
          </div>
          <dl className="mt-6 divide-y divide-line text-[14px]">
            {Object.entries(spec.webhooks).map(([id, w]) => <div key={id} className="grid gap-x-4 py-2 sm:grid-cols-[220px_1fr]"><dt><code>{id}</code></dt><dd className="text-mute">{t(w.post.summary)}</dd></div>)}
          </dl>
        </Block>
        <Block id="objects" title={t("Objects")}>
          <div className="space-y-2">
            {Object.entries(spec.components.schemas).filter(([name]) => name !== "Error").map(([name, s]) => (
              <details key={name} className="rounded-xl border border-line px-4 py-3">
                <summary className="cursor-pointer font-mono text-[14px]">{name}</summary>
                <div className="mt-3"><Fields title={t("Fields")} rows={fieldsOf(s).map((r) => ({ ...r, required: false }))} /></div>
              </details>
            ))}
          </div>
        </Block>
      </div>
    </div>
  );
}

export default function Reference() {
  const spec = useQuery({
    queryKey: ["developers", "spec"], staleTime: 300_000,
    queryFn: async () => { const r = await fetch(SPEC); if (!r.ok) throw new Error(`HTTP ${r.status}`); return (await r.json()) as Spec; },
  });
  const { hash } = useLocation();
  useEffect(() => { if (spec.data && hash) document.getElementById(hash.slice(1))?.scrollIntoView(); }, [spec.data, hash]); // the target did not exist when the browser looked for it
  return (
    <div className="min-h-[100svh] bg-paper px-5 py-6 md:px-12">
      <header className="mx-auto flex max-w-[1240px] items-center justify-between gap-3">
        <a href="/" className="inline-flex items-center gap-2 text-[16px] font-semibold tracking-[-0.03em]"><Logo size={22} />ProjectFlow</a>
        <div className="flex items-center gap-3"><PrefsSwitch /><Link to="/login" className="btn btn-ghost btn-sm">{t("Sign in")}</Link></div>
      </header>
      <main className="mx-auto max-w-[1240px] py-12">
        <h1 className="text-[clamp(30px,4vw,46px)] font-medium leading-[1.05] tracking-[-0.04em]">{t("API reference")}</h1>
        <p className="mb-10 mt-3 max-w-[60ch] text-[16px] text-mute">{t("Read and write tickets, tasks, projects and contacts from your own tools, and hear about changes as they happen.")}</p>
        {spec.error ? <QueryError error={spec.error} onRetry={() => void spec.refetch()} /> : !spec.data ? <div className="space-y-4"><div className="skeleton h-40" /><div className="skeleton h-40" /></div> : <ReferenceBody spec={spec.data} />}
      </main>
    </div>
  );
}
