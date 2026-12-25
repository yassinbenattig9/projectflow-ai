import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router-dom";
import { Check, Search } from "../../components/icons";
import { ErrorNote, Spinner } from "../../components/ui";
import { getLang, t } from "../../lib/prefs";
import { withValue, type FieldDef, type FieldValues } from "../fields/data";
import { FieldInput, useFieldErrors } from "../fields/CustomFieldsForm";
import { portalApi, search, upload, type Found, type Portal } from "./api";
import { FilePicker } from "./Files";
import { Shell, accentBtn } from "./Shell";

export default function PortalHome({ embed }: { embed?: boolean }) {
  const { slug = "" } = useParams();
  return <Shell slug={slug} embed={embed}>{(p) => <Home p={p} slug={slug} embed={embed} />}</Shell>;
}
export const Embed = () => <PortalHome embed />;

function useSearch(slug: string, text: string, on: boolean) {
  const [term, setTerm] = useState(text);
  useEffect(() => { const h = setTimeout(() => setTerm(text), 350); return () => clearTimeout(h); }, [text]);
  return { term, ...useQuery({ queryKey: ["portal", slug, "search", term, getLang()], enabled: on, queryFn: () => search(slug, term), staleTime: 60_000 }) };
}

function Results({ slug, items, compact, embed }: { slug: string; items: Found[]; compact?: boolean; embed?: boolean }) {
  return (
    <ul className="divide-y divide-line">
      {items.map((a) => (
        <li key={a.slug}>
          {/* a new tab while writing, so the message isn't lost */}
          <a href={`/p/${slug}/articles/${a.slug}`} {...(compact || embed ? { target: "_blank", rel: "noopener" } : {})} className="block rounded-lg px-2 py-3 hover:bg-fg/[.04]">
            <span className="block text-[15px] font-medium underline decoration-line-strong underline-offset-[3px]">{a.title}{(compact || embed) && <span className="sr-only"> {t("(opens in a new tab)")}</span>}</span>
            {!compact && (a.summary || a.snippet) && <span className="mt-0.5 block text-[13.5px] text-mute">{a.summary || a.snippet}</span>}
          </a>
        </li>
      ))}
    </ul>
  );
}

function Home({ p, slug, embed }: { p: Portal; slug: string; embed?: boolean }) {
  const [q, setQ] = useState("");
  const found = useSearch(slug, q.trim(), p.articles);
  return (
    <>
      <h1 className="text-[clamp(24px,5vw,32px)] font-medium leading-tight tracking-[-0.03em]">{t("How can we help?")}</h1>
      {(getLang() === "fr" ? p.welcome_fr || p.welcome : p.welcome || p.welcome_fr) && <p className="mt-2 whitespace-pre-line text-reading text-mute">{getLang() === "fr" ? p.welcome_fr || p.welcome : p.welcome || p.welcome_fr}</p>}
      {p.articles && (
        <section className="mt-6" aria-label={t("Help articles")}>
          <label className="relative block">
            <span className="sr-only">{t("Search the help articles")}</span>
            <Search size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-dim" />
            <input type="search" className="field !min-h-11 !pl-10 text-[16px]" maxLength={300} placeholder={t("Search the help articles")} value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
          <div className="mt-2" aria-live="polite">
            {found.isError ? <p className="py-3 text-[14px] text-bad">{t("The search isn't working right now. You can still send a request below.")}</p>
              : found.data?.length ? <Results slug={slug} items={found.data} embed={embed} />
              : found.data && q && <p className="py-3 text-[14px] text-mute">{t("No article matches. Send us a request below.")}</p>}
          </div>
        </section>
      )}
      <RequestForm p={p} slug={slug} embed={embed} />
    </>
  );
}

interface Draft { email: string; name: string; title: string; body: string; fields: FieldValues; files: File[] }
const blank = (): Draft => ({ email: "", name: "", title: "", body: "", fields: {}, files: [] });
/** Switching language redraws the page: what was typed is kept here until it is sent. */
const drafts: Record<string, Draft> = {};

function RequestForm({ p, slug, embed }: { p: Portal; slug: string; embed?: boolean }) {
  const [d, setD] = useState<Draft>(() => drafts[slug] ?? blank());
  const set = (v: Partial<Draft>) => setD((x) => (drafts[slug] = { ...x, ...v }));
  const [problem, setProblem] = useState<string | null>(null);
  const website = useRef<HTMLInputElement>(null);
  const done = useRef<HTMLHeadingElement>(null);
  const defs = p.fields as FieldDef[];
  const { box, errors, validate } = useFieldErrors(defs, d.fields);
  const text = `${d.title} ${d.body}`.trim();
  const hints = useSearch(slug, text.slice(0, 300), p.articles && text.length >= 8);
  const send = useMutation({
    mutationFn: async () => {
      const files = [];
      for (const f of d.files) files.push(await upload(slug, f));
      return portalApi<{ lost: number }>(slug, "/requests", { email: d.email, name: d.name, title: d.title, body: d.body, fields: d.fields, files, lang: getLang(),
        source: embed ? "widget" : "portal", form: p.form, website: website.current?.value ?? "" });
    },
    onSuccess: () => { delete drafts[slug]; },
  });
  useEffect(() => { if (send.isSuccess) done.current?.focus(); }, [send.isSuccess]);
  const submit = (e: FormEvent) => { e.preventDefault(); if (validate()) send.mutate(); };

  if (send.isSuccess) return (
    <section className="card mt-8 p-6 text-center sm:p-10">
      <div className="mx-auto mb-4 grid size-12 place-items-center rounded-full bg-ok-soft text-ok"><Check size={20} /></div>
      <h2 ref={done} tabIndex={-1} className="text-title outline-none">{t("We received your request")}</h2>
      <p className="mt-2 text-reading text-mute">{t("We'll answer at {email}. The confirmation email has a link to follow your request.", { email: d.email.trim() })}</p>
      {send.data.lost > 0 && <p className="mt-3 text-[14px] text-warn">{t("Your message was sent, but some files could not be added. Send them in reply to our email.")}</p>}
      <button type="button" className="btn btn-ghost mt-6" onClick={() => { setD(blank()); send.reset(); }}>{t("Send another request")}</button>
    </section>
  );
  return (
    <section className="card mt-8 p-5 sm:p-7" aria-labelledby="ask">
      <h2 id="ask" className="mb-5 text-title">{t("Send us a request")}</h2>
      <form onSubmit={submit} className="space-y-5">
        <div className="grid gap-5 sm:grid-cols-2">
          <div><label htmlFor="p-email" className="label">{t("Your email")}</label>
            <input id="p-email" type="email" autoComplete="email" required maxLength={254} className="field" value={d.email} onChange={(e) => set({ email: e.target.value })} /></div>
          <div><label htmlFor="p-name" className="label">{t("Your name")} <span className="font-normal text-dim">{t("(optional)")}</span></label>
            <input id="p-name" autoComplete="name" maxLength={120} className="field" value={d.name} onChange={(e) => set({ name: e.target.value })} /></div>
        </div>
        <div><label htmlFor="p-title" className="label">{t("What is it about?")}</label>
          <input id="p-title" required minLength={3} maxLength={200} className="field" value={d.title} onChange={(e) => set({ title: e.target.value })} /></div>
        <div><label htmlFor="p-body" className="label">{t("Your message")}</label>
          <textarea id="p-body" required maxLength={10000} className="field min-h-[140px] resize-y" value={d.body} onChange={(e) => set({ body: e.target.value })} /></div>
        <div aria-live="polite">
          {!!hints.data?.length && text.length >= 8 && (
            <div className="rounded-xl border border-line bg-fg/[.03] px-3 pt-3"><p className="px-2 text-[13px] font-medium">{t("These articles may already answer you")}</p><Results slug={slug} items={hints.data.slice(0, 3)} compact /></div>
          )}
        </div>
        {defs.length > 0 && <div ref={box} className="space-y-5">{defs.map((f) => <FieldInput key={f.id} def={f} orgId="" value={d.fields[f.id]} error={errors[f.id]} onChange={(v) => set({ fields: withValue(d.fields, f.id, v) })} />)}</div>}
        <FilePicker files={d.files} onChange={(files) => set({ files })} problem={problem} onProblem={setProblem} />
        {/* people never see this one; form-filling bots do */}
        <div className="absolute -left-[9999px]" aria-hidden="true"><label>Website<input ref={website} name="website" tabIndex={-1} autoComplete="off" /></label></div>
        <ErrorNote error={send.error} />
        <button className={`${accentBtn} w-full sm:w-auto`} disabled={send.isPending}>{send.isPending ? <Spinner /> : t("Send request")}</button>
        <p className="text-[12.5px] text-mute">{t("Your message and email address go to {name}, only to answer you.", { name: p.name })}</p>
      </form>
    </section>
  );
}
