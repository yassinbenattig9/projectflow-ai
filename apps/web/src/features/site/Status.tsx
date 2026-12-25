import { useEffect, useState } from "react";
import { useSite, type Bi } from "./ctx";
import { SitePage, Title } from "./Shell";

type State = "checking" | "up" | "down";
const API = (import.meta.env.VITE_API_URL as string | undefined) ?? "http://localhost:8787";
const DB = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

const CHECKS: { id: string; name: Bi; what: Bi; run: () => Promise<Response> }[] = [
  { id: "app", name: { en: "Sign-in", fr: "Connexion" }, what: { en: "Signing in to workspaces", fr: "L'accès aux espaces de travail" }, run: () => fetch(`${DB}/auth/v1/health`, { headers: { apikey: KEY ?? "" }, cache: "no-store", signal: AbortSignal.timeout(10_000) }) },
  { id: "api", name: { en: "Server functions", fr: "Fonctions serveur" }, what: { en: "Customer portal, AI, email and API", fr: "Portail client, IA, e-mails et API" }, run: () => fetch(`${API}/health`, { cache: "no-store", signal: AbortSignal.timeout(10_000) }) },
];
const LABEL: Record<State, Bi> = { checking: { en: "Checking…", fr: "Vérification…" }, up: { en: "Answering", fr: "Répond" }, down: { en: "Not answering", fr: "Ne répond pas" } };
const DOT: Record<State, string> = { checking: "bg-dot-todo", up: "bg-dot-done", down: "bg-dot-blocked" };

export default function Status() {
  const { l, lang, to } = useSite();
  const [state, setState] = useState<Record<string, State>>({});
  const [at, setAt] = useState<Date | null>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true;
    setState({}); setAt(null);
    void Promise.all(CHECKS.map((c) => c.run().then((r) => r.ok, () => false).then((ok) => { if (live) setState((s) => ({ ...s, [c.id]: ok ? "up" : "down" })); })))
      .then(() => { if (live) setAt(new Date()); });
    return () => { live = false; };
  }, [round]);
  const down = CHECKS.some((c) => state[c.id] === "down");
  return (
    <SitePage narrow>
      <Title title={l({ en: "Service status", fr: "État du service" })}>{l({ en: "A live check made from your browser, just now. It is not a history of past incidents.", fr: "Une vérification en direct, faite à l'instant depuis votre navigateur. Ce n'est pas un historique des incidents." })}</Title>
      <ul className="mt-10 border-t border-line" aria-live="polite">
        {CHECKS.map((c) => {
          const s = state[c.id] ?? "checking";
          return (
            <li key={c.id} className="flex items-center justify-between gap-4 border-b border-line py-5">
              <span><span className="block text-[17px] font-medium">{l(c.name)}</span><span className="mt-0.5 block text-[15px] text-mute">{l(c.what)}</span></span>
              <span className="inline-flex shrink-0 items-center gap-2 text-[15px]"><span className={`size-2 rounded-full ${DOT[s]}`} />{l(LABEL[s])}</span>
            </li>
          );
        })}
      </ul>
      <div className="mt-6 flex flex-wrap items-center gap-4 text-[15px] text-mute">
        <button type="button" className="btn btn-ghost" disabled={!at} onClick={() => setRound((n) => n + 1)}>{l({ en: "Check again", fr: "Vérifier à nouveau" })}</button>
        {at && <span>{l({ en: "Checked at", fr: "Vérifié à" })} {at.toLocaleTimeString(lang === "fr" ? "fr-FR" : "en-GB")}</span>}
      </div>
      {down && <p className="mt-6 text-[15px] leading-relaxed text-mute">{l({ en: "First check your own connection. If the rest of the web works,", fr: "Vérifiez d'abord votre connexion. Si le reste du web fonctionne," })} <a className="font-medium text-fg underline underline-offset-4" href={to("contact")}>{l({ en: "tell us", fr: "prévenez-nous" })}</a>.</p>}
      <noscript><p className="mt-6 text-[15px]">{l({ en: "This check needs JavaScript.", fr: "Cette vérification nécessite JavaScript." })}</p></noscript>
    </SitePage>
  );
}
