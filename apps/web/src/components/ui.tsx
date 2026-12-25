import clsx from "clsx";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { PRIORITY, STATUS, slaText } from "../lib/data";
import type { Priority, Ticket, TicketStatus } from "../lib/types";
import { FR, locale, t, usePrefs } from "../lib/prefs";
import { Button } from "./controls";
import { Moon, Sparkle, Sun, X } from "./icons";

export { Button, IconButton, Kbd, Segmented, Select, Spinner, Tooltip } from "./controls";
export { ConfirmDialog, Dialog, FilterMenu, Menu, useConfirm, type ConfirmOptions, type MenuItem } from "./overlays";

export function Avatar({ name, color, size = 28, ring }: { name?: string; color?: string; size?: number; ring?: boolean }) {
  const initials = (name ?? "?").split(" ").map((w) => w[0]).slice(0, 2).join("").toUpperCase();
  return (
    <span
      title={name}
      className={clsx("inline-grid shrink-0 place-items-center rounded-full font-semibold text-navy shadow-[inset_0_0_0_1px_rgb(14_26_43/.1)]", ring && "ring-2 ring-paper")}
      style={{ width: size, height: size, fontSize: size * 0.38, background: color ?? "#e6e9ef" }}
    >
      {initials}
    </span>
  );
}

export function StatusPill({ status }: { status: TicketStatus }) {
  const s = STATUS[status];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md bg-fg/[.06] px-2 py-0.5 text-small font-medium">
      <span className="size-1.5 rounded-full" style={{ background: s.tone }} aria-hidden />
      {s.label}
    </span>
  );
}

export function PriorityTag({ priority }: { priority: Priority }) {
  const p = PRIORITY[priority];
  if (priority === "critical") return <span className="inline-flex whitespace-nowrap rounded-md bg-rose-solid px-2 py-0.5 text-small font-semibold text-white">{p.label}</span>;
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-[12px] text-mute">
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
        {[0, 1, 2].map((i) => (
          <rect key={i} x={i * 3.5} y={7 - i * 3} width="2.5" height={3 + i * 3} rx="0.6" fill="currentColor" opacity={p.weight > i * 1.6 ? 1 : 0.25} />
        ))}
      </svg>
      {p.label}
    </span>
  );
}

type SlaTicket = Pick<Ticket, "created_at" | "resolution_due" | "resolved_at" | "status">;
const SLA_TONE = { late: "font-semibold text-bad", soon: "font-medium text-warn", ok: "text-mute" };
/** "2d late", "3h left", "4d". Hover gives the exact deadline. */
export function SlaText({ ticket, className }: { ticket: SlaTicket; className?: string }) {
  const s = slaText(ticket);
  if (!s) return null;
  const due = new Date(ticket.resolution_due!).toLocaleString(locale(), { dateStyle: "medium", timeStyle: "short" });
  return <span className={clsx("whitespace-nowrap text-small tabular", SLA_TONE[s.tone], className)} title={t("Due {date}", { date: due })}>{s.text}</span>;
}
/** Old name: it drew the same red bar for every late ticket. Use SlaText. */
export const SlaBar = ({ ticket }: { ticket: SlaTicket; compact?: boolean }) => <SlaText ticket={ticket} />;

export function AiBadge({ source, confidence }: { source?: string; confidence?: number | null }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-fg/[.06] px-2 py-0.5 text-[11.5px] font-medium text-mute">
      <Sparkle size={11} />
      {source === "fallback" ? t("Heuristic") : t("AI")}
      {confidence != null && <span>· {Math.round(confidence * 100)}%</span>}
    </span>
  );
}

/**
 * A page's name, its views (`tabs`) and its actions in one 48px row; `children` is one line of help under it.
 * `accent` is the old two-part slogan ("Work in" + "flight."): those callers have the real name in `eyebrow`, so that is what shows.
 */
export function PageHeader({ eyebrow, title, accent, tabs, actions, children }: { eyebrow?: string; title: ReactNode; accent?: string; tabs?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  // shortcut: "Workspace" is a section, not a page name; drop this rule once every page passes a plain title
  const named = accent && eyebrow && eyebrow !== t("Workspace");
  return (
    <header className="mb-4">
      <div className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0">
          {eyebrow && !accent && <p className="eyebrow">{eyebrow}</p>}
          <h1 className="text-title break-words">{named ? eyebrow : <>{title}{accent && ` ${accent}`}</>}</h1>
        </div>
        {tabs && <div className="order-last -mx-4 w-[calc(100%+2rem)] overflow-x-auto px-4 py-1 [scrollbar-width:none] md:order-none md:mx-0 md:w-auto md:px-1">{tabs}</div>}
        {actions && <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
      {children && <div className="max-w-2xl text-body text-mute">{children}</div>}
    </header>
  );
}

/** A page without a rail: the light workspace only. */
export function Page({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <div className={clsx("mx-auto w-full px-4 pb-8 pt-3 md:px-8", wide ? "max-w-[1480px]" : "max-w-[1240px]")}>{children}</div>;
}

/** Light workspace on the left, navy "already handled" rail on the right (below it on narrow screens). */
export function Split({ children, rail, railLabel }: { children: ReactNode; rail: ReactNode; railLabel: string }) {
  return (
    <div className="grid min-h-[calc(100svh-var(--spacing-topbar))] grid-cols-1 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0 px-4 pb-8 pt-3 md:px-8">{children}</div>
      <aside aria-label={railLabel} className="navy px-5 py-8 md:px-7 xl:sticky xl:top-topbar xl:h-[calc(100svh-var(--spacing-topbar))] xl:overflow-y-auto">{rail}</aside>
    </div>
  );
}

/** Re-renders every `ms` so countdowns stay current. */
export function useNow(ms = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t); }, [ms]);
  return now;
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="card grid place-items-center px-6 py-16 text-center">
      <div className="mb-4 grid size-11 place-items-center rounded-full bg-fg/[.06] text-mute"><Sparkle size={16} /></div>
      <p className="font-medium">{title}</p>
      {children && <p className="mt-1 max-w-sm text-sm text-mute">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

/** Grey blocks in the shape of what is coming: `<Skeleton rows={6} className="h-10" />`. */
export function Skeleton({ rows = 1, className = "h-10" }: { rows?: number; className?: string }) {
  return <div className="space-y-2" aria-hidden>{Array.from({ length: rows }, (_, i) => <div key={i} className={clsx("skeleton", className)} />)}</div>;
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return <p role="alert" className="rounded-lg border border-bad/30 bg-bad-soft px-3 py-2 text-body text-bad">{(error as Error).message ?? String(error)}</p>;
}

/** Theme toggle and EN/FR switch, used in the app sidebar, the landing nav and the login page. */
export function PrefsSwitch({ className }: { className?: string }) {
  const { theme, setTheme, lang, setLang } = usePrefs();
  const dark = theme === "dark";
  return (
    <div className={clsx("flex items-center gap-1", className)}>
      <button className="btn btn-quiet btn-sm !px-2" onClick={() => setTheme(dark ? "light" : "dark")}
        aria-label={dark ? t("Switch to light theme") : t("Switch to dark theme")} title={dark ? t("Switch to light theme") : t("Switch to dark theme")}>
        {dark ? <Sun size={15} /> : <Moon size={15} />}
      </button>
      <div className="seg" role="group" aria-label={t("Language")}>
        {(["en", "fr"] as const).map((l) => (
          <button key={l} lang={l} aria-pressed={lang === l} onClick={() => setLang(l)} className="uppercase">
            <span aria-hidden="true">{l}</span><span className="sr-only">{l === "en" ? "English" : "Français"}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ─── toasts
interface Toast { id: number; text: string; tone: "ok" | "bad" }
const ToastCtx = createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast["tone"] = "ok") => {
    const id = Date.now() + Math.random();
    setItems((x) => [...x.slice(-3), { id, text, tone }]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      {/* sits above the copilot button (bottom right, 3rem + 1rem) */}
      <div className="pointer-events-none fixed bottom-[calc(var(--bottombar,0px)+max(5rem,calc(env(safe-area-inset-bottom)+4.5rem)))] right-5 z-[90] flex flex-col gap-2" aria-live="polite">
        {items.map((x) => (
          <div key={x.id} className="navy pointer-events-auto flex animate-rise items-center gap-3 rounded-xl px-4 py-3 text-sm shadow-[0_16px_40px_-12px_rgb(14_26_43/.6)]">
            <span className="size-1.5 rounded-full" style={{ background: `var(--color-dot-${x.tone === "ok" ? "done" : "blocked"})` }} />
            {x.text}
            <button className="text-mute hover:text-fg" onClick={() => setItems((all) => all.filter((i) => i.id !== x.id))} aria-label={t("Dismiss")}><X size={14} /></button>
          </div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

/** A query that failed: says so (instead of looking empty) and offers a retry. The raw error goes to the console. */
export function QueryError({ error, onRetry, compact }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  useEffect(() => { if (error) console.error(error); }, [error]);
  // a message the app raises on purpose (e.g. a permission rule) is shown; anything technical stays generic
  const m = (error as { message?: string } | null)?.message?.replace(/^.*?exception:\s*/i, "");
  const known = m && m in FR ? m : null;
  return (
    <div role="alert" className={clsx("grid place-items-center text-center", compact ? "py-6" : "card px-6 py-14")}>
      <p className="font-medium">{t("We couldn't load this.")}</p>
      <p className="mt-1 max-w-sm text-sm text-mute">{known ? t(known) : t("Check your connection and try again.")}</p>
      {onRetry && <Button variant="ghost" className="mt-4" onClick={onRetry}>{t("Try again")}</Button>}
    </div>
  );
}

interface QueryLike<T> { data: T | undefined; isError: boolean; error: unknown; refetch: () => unknown; fetchStatus?: string }
const nothing = (d: unknown) => d == null || (Array.isArray(d) ? !d.length : (d instanceof Map || d instanceof Set) && !d.size);
/**
 * Loading, failed, empty or loaded: exactly one, decided here. `empty` ("Nothing needs you") shows only after a successful answer
 * with nothing in it; never while loading, offline or after an error. Pass the query itself, not `data = []`.
 *   <DataState query={tickets} empty={<Empty title=… />}>{(rows) => …}</DataState>
 */
export function DataState<T>({ query, empty, isEmpty = nothing, skeleton = <Skeleton rows={5} />, compact, children }: {
  query: QueryLike<T>; empty: ReactNode; isEmpty?: (data: T) => boolean; skeleton?: ReactNode; compact?: boolean; children: (data: T) => ReactNode;
}) {
  const { data, isError, error, refetch, fetchStatus } = query;
  const retry = () => void refetch();
  const failed = isError || fetchStatus === "paused"; // paused: offline, so the answer is unknown or old
  if (data === undefined) return failed ? <QueryError error={error} onRetry={retry} compact={compact} /> : <div role="status" aria-label={t("Loading")}>{skeleton}</div>;
  if (!failed) return isEmpty(data) ? empty : children(data);
  if (isEmpty(data)) return <QueryError error={error} onRetry={retry} compact={compact} />; // it was empty before: that proves nothing now
  return (
    <>
      <p role="alert" className="mb-2 flex flex-wrap items-center gap-x-3 rounded-lg bg-warn-soft px-3 py-1.5 text-body text-warn">
        {t("Couldn't refresh: this may be out of date.")}
        <button type="button" className="font-semibold underline underline-offset-2" onClick={retry}>{t("Try again")}</button>
      </p>
      {children(data)}
    </>
  );
}
