import { useMutation, useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { Logo } from "../../components/icons";
import { ErrorNote, PrefsSwitch, Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import { api } from "../../lib/supabase";
import { ticketRef } from "../../lib/data";

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-[100svh] w-full max-w-[480px] flex-col px-6 py-8">
      <div className="flex items-center justify-between gap-3">
        <span className="inline-flex items-center gap-2 text-[16px] font-semibold tracking-[-0.03em]"><Logo size={22} />ProjectFlow</span>
        <PrefsSwitch />
      </div>
      <div className="flex flex-1 flex-col justify-center py-12">
        <h1 className="text-[30px] font-medium leading-[1.1] tracking-[-0.035em]">{title}</h1>
        {children}
      </div>
    </main>
  );
}

/** /unsubscribe/:token, from the footer of a notification email. Opening it changes nothing; the buttons do. */
export function Unsubscribe() {
  const { token = "" } = useParams();
  const stop = useMutation({ mutationFn: (all: boolean) => api<{ all: boolean }>("/mail/unsubscribe", { token, all }) });
  if (stop.isSuccess) return (
    <Shell title={t("You are unsubscribed")}>
      <p role="status" className="mt-3 text-mute">{stop.data.all ? t("Notifications stay in the app; none will be emailed to you.") : t("This kind of notification stays in the app and is no longer emailed.")}</p>
      <Link to="/app/settings/profile#notifications" className="btn btn-ghost mt-6 w-fit">{t("Choose your emails")}</Link>
    </Shell>
  );
  return (
    <Shell title={t("Fewer emails?")}>
      <p className="mt-3 text-mute">{t("You will still find every notification in the app.")}</p>
      <div className="mt-6 flex flex-col gap-3">
        <button className="btn btn-solid" disabled={stop.isPending} onClick={() => stop.mutate(false)}>{stop.isPending ? <Spinner /> : t("Stop emails like this one")}</button>
        <button className="btn btn-ghost" disabled={stop.isPending} onClick={() => stop.mutate(true)}>{t("Stop all notification emails")}</button>
      </div>
      <div className="mt-4"><ErrorNote error={stop.error} /></div>
    </Shell>
  );
}

interface Rating { number: number; title: string; rating: number | null; comment: string | null; org: string; open: boolean }
/** /rate/:token?score=n, from a "resolved" email: the score is only preselected. */
export function Rate() {
  const { token = "" } = useParams();
  const [params] = useSearchParams();
  const q = useQuery({ queryKey: ["rating", token], retry: false, queryFn: () => api<Rating>(`/mail/rating?token=${encodeURIComponent(token)}`, undefined, "GET") });
  const asked = Number(params.get("score"));
  const [picked, setPicked] = useState<number | null>(asked >= 1 && asked <= 5 ? Math.round(asked) : null);
  const [comment, setComment] = useState("");
  const send = useMutation({ mutationFn: (score: number) => api("/mail/rating", { token, score, comment }) });
  if (q.isPending) return <Shell title={t("How did it go?")}><div className="skeleton mt-6 h-32" /></Shell>;
  if (q.error) return <Shell title={t("How did it go?")}><div className="mt-4"><ErrorNote error={q.error} /></div></Shell>;
  if (send.isSuccess) return <Shell title={t("Thank you")}><p role="status" className="mt-3 text-mute">{t("{org} received your rating. You can close this page.", { org: q.data.org })}</p></Shell>;
  const score = picked ?? q.data.rating;
  return (
    <Shell title={t("How did it go?")}>
      <p className="mt-3 break-words text-mute">{q.data.org} · {ticketRef(q.data.number)} · {q.data.title}</p>
      {!q.data.open ? <p className="mt-6">{t("This request can no longer be rated.")}</p> : (
        <form className="mt-6 space-y-5" onSubmit={(e) => { e.preventDefault(); if (score) send.mutate(score); }}>
          <fieldset>
            <legend className="label">{t("Your rating, from 1 (bad) to 5 (excellent)")}</legend>
            <div className="flex gap-2">
              {[1, 2, 3, 4, 5].map((n) => (
                <label key={n} className="grid size-12 cursor-pointer place-items-center rounded-xl border border-line text-[16px] font-medium has-checked:bg-ink has-checked:text-on-ink has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-focus">
                  <input type="radio" name="score" className="sr-only" required checked={score === n} onChange={() => setPicked(n)} />{n}
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label className="label" htmlFor="rate-comment">{t("Comment (optional)")}</label>
            <textarea id="rate-comment" className="field" rows={3} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
          </div>
          <button className="btn btn-solid w-full" disabled={send.isPending}>{send.isPending ? <Spinner /> : t("Send my rating")}</button>
          <p className="text-[13px] text-mute">{t("This also closes the request. If it is not solved, answer the email instead.")}</p>
          <ErrorNote error={send.error} />
        </form>
      )}
    </Shell>
  );
}
