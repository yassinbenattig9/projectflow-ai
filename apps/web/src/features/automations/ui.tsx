import clsx from "clsx";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { ticketRef } from "../../lib/data";
import { t } from "../../lib/prefs";
import type { Opt } from "./model";

/**
 * A native select dressed as an inline word of the sentence: it hugs the chosen label (an invisible select sits on top),
 * while keyboard, screen readers and phones still get the real control.
 */
export function Pick({ label, value, onChange, options, groups, placeholder, className }: {
  label: string; value: string; onChange: (v: string) => void; options?: Opt[]; groups?: { label: string; options: Opt[] }[];
  placeholder?: string; className?: string;
}) {
  const all = [...(options ?? []), ...(groups ?? []).flatMap((g) => g.options)];
  const shown = all.find((o) => o.value === value)?.label ?? placeholder ?? "";
  const missing = !value;
  return (
    <span className={clsx("pick group relative inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-[10px] border py-1.5 pl-3 pr-2.5 align-middle text-[14.5px] font-medium transition-colors",
      "focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus has-[select:disabled]:pointer-events-none",
      missing ? "border-dashed border-rose/60 bg-rose/[.06] text-rose-ink" : "border-line-strong bg-surface text-fg hover:border-fg/40", className)}>
      <span aria-hidden className="truncate">{shown}</span>
      <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" className="shrink-0 text-mute group-has-[select:disabled]:hidden">
        <path d="M1.5 3.5 5 7l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 size-full cursor-pointer appearance-none opacity-0 focus:outline-none disabled:cursor-default">
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        {groups?.map((g) => <optgroup key={g.label} label={g.label}>{g.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</optgroup>)}
      </select>
    </span>
  );
}

/** Compact on/off switch; the accessible name says what it switches. */
export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)}
      className={clsx("relative inline-flex h-6 w-10 shrink-0 rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus disabled:cursor-not-allowed disabled:opacity-60",
        on ? "bg-ink" : "bg-fg/15")}>
      <span aria-hidden className={clsx("absolute left-0.5 top-0.5 size-5 rounded-full bg-surface shadow transition-transform", on && "translate-x-4")} />
    </button>
  );
}

/** A pressable chip (recipients, placeholders). */
export function Chip({ on, onClick, children, label }: { on?: boolean; onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} aria-label={label}
      className={clsx("inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[13px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus",
        on ? "border-ink bg-ink text-on-ink" : "border-line-strong text-fg hover:border-fg/50")}>
      {on !== undefined && (
        <svg aria-hidden width="11" height="11" viewBox="0 0 12 12" className={on ? "" : "opacity-40"}>
          {on ? <path d="m2.5 6.2 2.3 2.3L9.5 3.8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            : <path d="M6 2.5v7M2.5 6h7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />}
        </svg>
      )}
      {children}
    </button>
  );
}

export function EntityLink({ kind, id, name }: { kind: "ticket" | "task" | "project"; id: string; name?: { ref?: number; title: string } }) {
  const to = kind === "ticket" ? `/app/tickets/${id}` : kind === "task" ? `/app/work/list?task=${id}` : `/app/projects/${id}`;
  const text = name ? (name.ref != null ? `${ticketRef(name.ref)} · ${name.title}` : name.title)
    : kind === "ticket" ? t("A ticket you can't see") : kind === "task" ? t("A task you can't see") : t("A project you can't see");
  return <Link to={to} className="min-w-0 truncate font-medium hover:underline">{text}</Link>;
}

/** Marks a result in words and shape, not colour alone. */
export function Verdict({ ok, children }: { ok: boolean | null; children: ReactNode }) {
  return (
    <span className="flex items-start gap-2">
      <span aria-hidden className={clsx("mt-[3px] grid size-4 shrink-0 place-items-center rounded-full text-[10px] font-bold",
        ok === null ? "bg-fg/10 text-mute" : ok ? "bg-ok/15 text-ok" : "bg-fg/10 text-mute")}>
        {ok === null ? "–" : ok ? "✓" : "✕"}
      </span>
      <span className="min-w-0">{children}</span>
    </span>
  );
}

export const Bolt = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M13 2 4 14h7l-1 8 9-12h-7z" />
  </svg>
);
