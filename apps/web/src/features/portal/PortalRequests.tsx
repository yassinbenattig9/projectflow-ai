import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import { Star } from "../../components/icons";
import { Empty, ErrorNote, QueryError, Spinner, useToast } from "../../components/ui";
import { ago, ticketRef } from "../../lib/data";
import { getLang, locale, t } from "../../lib/prefs";
import { formatBytes } from "../files/lib";
import { dropKey, getKey, portalApi, takeKey, upload, type PortalError, type Request, type Status, type Summary } from "./api";
import { FilePicker } from "./Files";
import { Shell, accentBtn } from "./Shell";

const STATUS: Record<Status, { label: () => string; dot: string }> = {
  received: { label: () => t("Received"), dot: "todo" }, working: { label: () => t("In progress"), dot: "active" }, waiting: { label: () => t("Waiting for your answer"), dot: "waiting" },
  solved: { label: () => t("Solved"), dot: "done" }, closed: { label: () => t("Closed"), dot: "todo" }, cancelled: { label: () => t("Cancelled"), dot: "todo" },
};
const Pill = ({ s }: { s: Status }) => <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12.5px] font-medium"><span className="size-1.5 rounded-full" style={{ background: `var(--color-dot-${STATUS[s].dot})` }} />{STATUS[s].label()}</span>;

/** Takes the key out of the address on arrival, then shows the page, or asks for a new link when there is none that works. */
function WithKey({ children }: { children: (slug: string, id: string) => ReactNode }) {
  const { slug = "", id = "" } = useParams();
  useState(() => takeKey(slug));
  return <Shell slug={slug} title={t("My requests")}>{() => (getKey(slug) ? children(slug, id) : <AskLink slug={slug} />)}</Shell>;
}
function AskLink({ slug, dead }: { slug: string; dead?: boolean }) {
  const [email, setEmail] = useState("");
  const send = useMutation({ mutationFn: () => portalApi(slug, "/link", { email, lang: getLang() }) });
  return (
    <section className="card mx-auto max-w-lg p-6">
      <h1 className="text-title">{dead ? t("This link no longer works") : t("Follow your requests")}</h1>
      {send.isSuccess ? <p role="status" className="mt-2 text-reading text-mute">{t("If {email} has sent us a request before, a link is on its way. Check your inbox and spam folder.", { email: email.trim() })}</p> : (
        <form className="mt-2 space-y-4" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
          <p className="text-reading text-mute">{t("Enter the email address you wrote from. We'll send you a private link, valid for 30 days.")}</p>
          <div><label htmlFor="l-email" className="label">{t("Your email")}</label><input id="l-email" type="email" autoComplete="email" required maxLength={254} className="field" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <ErrorNote error={send.error} />
          <button className={accentBtn} disabled={send.isPending}>{send.isPending ? <Spinner /> : t("Email me a link")}</button>
        </form>
      )}
    </section>
  );
}
const Failed = ({ slug, error, retry }: { slug: string; error: unknown; retry: () => void }) => {
  if ((error as PortalError).status !== 401) return (error as PortalError).status === 400 || (error as PortalError).status === 404 ? <Empty title={(error as Error).message} action={<Link className="btn btn-ghost" to={`/p/${slug}/requests`}>{t("My requests")}</Link>} /> : <QueryError error={error} onRetry={retry} />;
  dropKey(slug);
  return <AskLink slug={slug} dead />;
};

export function List() { return <WithKey>{(slug) => <ListBody slug={slug} />}</WithKey>; }
function ListBody({ slug }: { slug: string }) {
  const { data, error, refetch } = useQuery({ queryKey: ["portal", slug, "mine", getKey(slug)], retry: false, queryFn: () => portalApi<{ email: string; tickets: Summary[] }>(slug, "/requests") });
  if (error) return <Failed slug={slug} error={error} retry={() => refetch()} />;
  if (!data) return <div className="skeleton h-48" />;
  return (
    <>
      <h1 className="text-[clamp(24px,5vw,32px)] font-medium tracking-[-0.03em]">{t("My requests")}</h1>
      <p className="mb-5 mt-1 flex flex-wrap items-center gap-x-3 text-[14px] text-mute">{data.email}
        <button type="button" className="underline underline-offset-2 hover:text-fg" onClick={() => { dropKey(slug); window.location.assign(`/p/${slug}`); }}>{t("Leave this page")}</button></p>
      {!data.tickets.length ? <Empty title={t("No requests yet.")} action={<Link to={`/p/${slug}`} className="btn btn-ghost">{t("Send us a request")}</Link>} /> : (
        <ul className="card divide-y divide-line">
          {data.tickets.map((x) => <li key={x.id}><Link to={`/p/${slug}/requests/${x.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-3.5 hover:bg-fg/[.03]">
            <span className="min-w-0 flex-1 basis-56"><span className="block truncate font-medium">{x.title}</span><span className="text-[13px] text-mute">{ticketRef(x.number)} · {ago(x.created_at)}</span></span><Pill s={x.status} /></Link></li>)}
        </ul>
      )}
    </>
  );
}

export function Detail() { return <WithKey>{(slug, id) => <DetailBody key={id} slug={slug} id={id} />}</WithKey>; }
function DetailBody({ slug, id }: { slug: string; id: string }) {
  const qc = useQueryClient(), toast = useToast();
  const key = ["portal", slug, "one", id, getKey(slug)];
  const { data: r, error, refetch } = useQuery({ queryKey: key, retry: false, queryFn: () => portalApi<Request>(slug, `/requests/${id}`), refetchInterval: 60_000 });
  const [body, setBody] = useState(""), [files, setFiles] = useState<File[]>([]), [problem, setProblem] = useState<string | null>(null);
  const reply = useMutation({
    mutationFn: async () => {
      const up = [];
      for (const f of files) up.push(await upload(slug, f));
      return portalApi<{ lost: number }>(slug, `/requests/${id}/reply`, { body, files: up });
    },
    onSuccess: (x) => { setBody(""); setFiles([]); qc.invalidateQueries({ queryKey: key }); toast(x.lost ? t("Your message was sent, but some files could not be added.") : t("Message sent"), x.lost ? "bad" : "ok"); },
  });
  const open = async (file: string) => {
    try { window.location.assign((await portalApi<{ url: string }>(slug, `/files/${file}`)).url); } catch (e) { toast((e as Error).message, "bad"); }
  };
  if (error && !r) return <Failed slug={slug} error={error} retry={() => refetch()} />;
  if (!r) return <div className="space-y-3"><div className="skeleton h-9 w-2/3" /><div className="skeleton h-48" /></div>;
  const done = r.status === "solved" || r.status === "closed";
  const submit = (e: FormEvent) => { e.preventDefault(); reply.mutate(); };
  return (
    <>
      <Link to={`/p/${slug}/requests`} className="text-[13.5px] text-mute hover:underline">← {t("My requests")}</Link>
      <h1 className="mt-3 text-[clamp(22px,4.5vw,28px)] font-medium leading-tight tracking-[-0.03em] [overflow-wrap:anywhere]">{r.title}</h1>
      <p className="mb-6 mt-2 flex flex-wrap items-center gap-3 text-[13.5px] text-mute"><Pill s={r.status} />{ticketRef(r.number)} · {ago(r.created_at)}</p>
      <ol className="space-y-3">
        <Message mine at={r.created_at} body={r.description} />
        {r.thread.map((m) => <Message key={m.id} {...m} />)}
      </ol>
      {r.files.length > 0 && (
        <section className="mt-5" aria-label={t("Files")}><h2 className="label">{t("Files")}</h2><ul className="flex flex-wrap gap-2">
          {r.files.map((f) => <li key={f.id}><button type="button" className="btn btn-ghost max-w-full" onClick={() => open(f.id)}><span className="max-w-[220px] truncate">{f.name}</span><span className="text-mute">{formatBytes(f.size, locale())}</span></button></li>)}</ul></section>
      )}
      {done && r.can_reply && <Rate slug={slug} r={r} onDone={() => qc.invalidateQueries({ queryKey: key })} />}
      {r.can_reply ? (
        <form onSubmit={submit} className="card mt-6 space-y-4 p-5">
          <div><label htmlFor="r-body" className="label">{done ? t("Still not solved? Tell us and we'll reopen it.") : t("Add a message")}</label>
            <textarea id="r-body" required maxLength={10000} className="field min-h-[110px] resize-y" value={body} onChange={(e) => setBody(e.target.value)} /></div>
          <FilePicker files={files} onChange={setFiles} problem={problem} onProblem={setProblem} />
          <ErrorNote error={reply.error} />
          <button className={accentBtn} disabled={!body.trim() || reply.isPending}>{reply.isPending ? <Spinner /> : done ? t("Reopen and send") : t("Send message")}</button>
        </form>
      ) : <p className="mt-6 text-reading text-mute">{t("This request is closed.")} <Link to={`/p/${slug}`} className="underline underline-offset-2">{t("Send a new request")}</Link></p>}
    </>
  );
}
function Message({ mine, name, body, at }: { mine: boolean; name?: string | null; body: string; at: string }) {
  return (
    <li className={`card p-4 ${mine ? "" : "border-l-4 !border-l-[var(--accent)]"}`}>
      <p className="mb-1.5 flex justify-between gap-3 text-[13px]"><span className="font-medium">{mine ? t("You") : name || t("Support team")}</span><span className="text-mute">{ago(at)}</span></p>
      <p className="whitespace-pre-line text-reading [overflow-wrap:anywhere]">{body}</p>
    </li>
  );
}
function Rate({ slug, r, onDone }: { slug: string; r: Request; onDone: () => void }) {
  const [stars, setStars] = useState(r.rating ?? 0), [comment, setComment] = useState(r.rating_comment ?? "");
  const toast = useToast();
  const send = useMutation({ mutationFn: () => portalApi(slug, `/requests/${r.id}/rating`, { rating: stars, comment }), onSuccess: () => { toast(t("Thanks for the feedback.")); onDone(); } });
  return (
    <form className="card mt-6 space-y-4 p-5" onSubmit={(e) => { e.preventDefault(); send.mutate(); }}>
      <fieldset>
        <legend className="label">{r.status === "solved" ? t("Is it solved? Rate our help to close the request.") : t("How did we do?")}</legend>
        <div className="flex">
          {[1, 2, 3, 4, 5].map((n) => (
            <label key={n} className={`grid size-11 cursor-pointer place-items-center rounded-lg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-focus ${stars >= n ? "text-warn" : "text-dim"}`}>
              <input type="radio" name="stars" className="sr-only" checked={stars === n} onChange={() => setStars(n)} aria-label={t(n > 1 ? "{n} stars" : "{n} star", { n })} /><Star size={24} filled={stars >= n} />
            </label>
          ))}
        </div>
      </fieldset>
      <div><label htmlFor="r-note" className="label">{t("What went well, or what could be better?")} <span className="font-normal text-dim">{t("(optional)")}</span></label>
        <textarea id="r-note" maxLength={1000} className="field min-h-[72px] resize-y" value={comment} onChange={(e) => setComment(e.target.value)} /></div>
      <ErrorNote error={send.error} />
      <button className="btn btn-solid h-11" disabled={!stars || send.isPending}>{send.isPending ? <Spinner /> : t("Send rating")}</button>
    </form>
  );
}
