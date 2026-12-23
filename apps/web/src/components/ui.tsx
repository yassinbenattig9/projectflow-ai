import clsx from "clsx";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { PRIORITY, STATUS, slaState } from "../lib/data";
import type { Priority, Ticket, TicketStatus } from "../lib/types";
import { FR } from "../lib/fr";
import { t, usePrefs } from "../lib/prefs";
import { Moon, Sparkle, Sun, X } from "./icons";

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
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12px] font-medium">
      <span className="size-1.5 rounded-full" style={{ background: s.tone }} />
      {s.label}
    </span>
  );
}

export function PriorityTag({ priority }: { priority: Priority }) {
  const p = PRIORITY[priority];
  if (priority === "critical") return <span className="inline-flex whitespace-nowrap rounded-full bg-rose px-2.5 py-0.5 text-[12px] font-semibold text-white">{p.label}</span>;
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

export function SlaBar({ ticket, compact }: { ticket: Pick<Ticket, "created_at" | "resolution_due" | "resolved_at" | "status">; compact?: boolean }) {
  const s = slaState(ticket);
  if (!s) return null;
  return (
    <div className={clsx("flex items-center gap-2", compact ? "w-20" : "w-full")} title={s.breached ? t("SLA breached") : t("{n}% of SLA used", { n: Math.round(s.used * 100) })}>
      <div className="h-1 flex-1 overflow-hidden rounded-full bg-fg/8">
        <div className="h-full rounded-full transition-[width] duration-700" style={{ width: `${Math.min(100, s.used * 100)}%`, background: s.tone, opacity: s.done ? 0.5 : 1 }} />
      </div>
      {!compact && <span className={clsx("tabular text-[12px]", s.breached ? "font-semibold text-rose-ink" : "text-mute")}>{s.breached ? t("Breached") : `${Math.round(s.used * 100)}%`}</span>}
    </div>
  );
}

export function AiBadge({ source, confidence }: { source?: string; confidence?: number | null }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-fg/[.06] px-2 py-0.5 text-[11.5px] font-medium text-mute">
      <Sparkle size={11} />
      {source === "fallback" ? t("Heuristic") : t("AI")}
      {confidence != null && <span>· {Math.round(confidence * 100)}%</span>}
    </span>
  );
}

export function PageHeader({ eyebrow, title, accent, actions, children }: { eyebrow?: string; title: ReactNode; accent?: string; actions?: ReactNode; children?: ReactNode }) {
  return (
    <header className="mb-7 flex flex-wrap items-end justify-between gap-4">
      <div className="animate-rise">
        {eyebrow && <p className="eyebrow mb-2">{eyebrow}</p>}
        <h1 className="text-[clamp(26px,3vw,34px)] font-medium leading-[1.1] tracking-[-0.035em]">
          {title} {accent && <em className="serif-em text-rose-ink">{accent}</em>}
        </h1>
        {children && <div className="mt-2 max-w-xl text-[15px] text-mute">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

/** A page without a rail: the light workspace only. */
export function Page({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <div className={clsx("mx-auto w-full px-4 py-8 md:px-8 md:py-10", wide ? "max-w-[1480px]" : "max-w-[1240px]")}>{children}</div>;
}

/** Light workspace on the left, navy "already handled" rail on the right (below it on narrow screens). */
export function Split({ children, rail, railLabel }: { children: ReactNode; rail: ReactNode; railLabel: string }) {
  return (
    <div className="grid min-h-[calc(100svh-3.5rem)] grid-cols-1 xl:grid-cols-[minmax(0,1fr)_340px]">
      <div className="min-w-0 px-4 py-8 md:px-8 md:py-10">{children}</div>
      <aside aria-label={railLabel} className="navy px-5 py-8 md:px-7 xl:sticky xl:top-14 xl:h-[calc(100svh-3.5rem)] xl:overflow-y-auto">{rail}</aside>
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

export function Spinner({ size = 14 }: { size?: number }) {
  return <span className="inline-block animate-spin rounded-full border-2 border-current border-r-transparent" style={{ width: size, height: size }} role="status" aria-label={t("Loading")} />;
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return <p role="alert" className="rounded-xl border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">{(error as Error).message ?? String(error)}</p>;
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
      <div className="flex rounded-full border border-line p-0.5" role="group" aria-label={t("Language")}>
        {(["en", "fr"] as const).map((l) => (
          <button key={l} lang={l} aria-pressed={lang === l} onClick={() => setLang(l)}
            className={clsx("rounded-full px-2 py-0.5 text-[11.5px] font-semibold uppercase", lang === l ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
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
      <div className="pointer-events-none fixed bottom-[max(5rem,calc(env(safe-area-inset-bottom)+4.5rem))] right-5 z-[90] flex flex-col gap-2" aria-live="polite">
        {items.map((x) => (
          <div key={x.id} className="navy pointer-events-auto flex animate-rise items-center gap-3 rounded-xl px-4 py-3 text-sm shadow-[0_16px_40px_-12px_rgb(14_26_43/.6)]">
            <span className="size-1.5 rounded-full" style={{ background: x.tone === "ok" ? "#5fd3a0" : "#ff4f6d" }} />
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
      {onRetry && <button type="button" className="btn btn-ghost mt-4" onClick={onRetry}>{t("Try again")}</button>}
    </div>
  );
}
