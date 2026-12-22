import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Check, X } from "../../components/icons";
import { Spinner } from "../../components/ui";
import { getLang, t } from "../../lib/prefs";
import { errorText, supabase } from "../../lib/supabase";
import type { Availability, Role } from "../../lib/types";

/** Soft tints that carry navy initials (light and dark themes alike). */
export const PALETTE: { hex: string; name: () => string }[] = [
  { hex: "#f1e4d0", name: () => t("Sand") }, { hex: "#dde5f3", name: () => t("Sky") },
  { hex: "#d8ebe1", name: () => t("Mint") }, { hex: "#e2def2", name: () => t("Lavender") },
  { hex: "#f0dfe9", name: () => t("Rose") }, { hex: "#e6e9ef", name: () => t("Mist") },
  { hex: "#d5dce6", name: () => t("Slate") }, { hex: "#f3e1d8", name: () => t("Peach") },
  { hex: "#d9e8ec", name: () => t("Lagoon") }, { hex: "#ebe6d6", name: () => t("Linen") },
  { hex: "#e3ebd5", name: () => t("Sage") }, { hex: "#eedfdf", name: () => t("Blush") },
];

/** Stronger tones for applications: they colour chart bars and dots, so they must read on both themes. */
export const APP_PALETTE: { hex: string; name: () => string }[] = [
  { hex: "#ff6a1a", name: () => t("Orange") }, { hex: "#8fa7ff", name: () => t("Periwinkle") },
  { hex: "#7cc4a4", name: () => t("Jade") }, { hex: "#e8b04b", name: () => t("Amber") },
  { hex: "#d98bd1", name: () => t("Orchid") }, { hex: "#5b8def", name: () => t("Blue") },
  { hex: "#e07a5f", name: () => t("Terracotta") }, { hex: "#4fb0c6", name: () => t("Teal") },
  { hex: "#b5a26a", name: () => t("Olive") }, { hex: "#9a9a9a", name: () => t("Grey") },
];

export const ROLES: Role[] = ["requester", "agent", "manager", "admin"];
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
/** Role and availability labels reuse the core translations ("agent" → "Technicien"), capitalised for display. */
export const roleLabel = (r: Role) => cap(t(r));
export const availabilityLabel = (a: Availability) => cap(t(a.replace("_", " ")));
/** Pick the singular or plural form already translated by the caller: French uses the singular for 0 and 1. */
export const plural = (n: number, one: string, many: string) => ((getLang() === "fr" ? n < 2 : n === 1) ? one : many);
export const AVAILABILITY_TONE: Record<Availability, string> = {
  available: "#1fa86b", busy: "#e0a13a", away: "#8a94a6", on_leave: "#b07cc6", offline: "#b8bfcb",
};

/** Our migration's messages that carry a value (raise exception '... % ...'); errorText() translates the fixed ones. */
const DYNAMIC: [RegExp, (m: RegExpMatchArray) => string][] = [
  [/unknown time zone (.+)$/, (m) => t("Unknown time zone: {zone}", { zone: m[1]! })],
  [/(\S+@\S+) is already a member$/, (m) => t("{email} is already a member", { email: m[1]! })],
  [/this invitation was sent to (\S+): sign in with that address$/, (m) => t("This invitation was sent to {email}: sign in with that address", { email: m[1]! })],
  [/“(.+)” is in use: deactivate it instead$/, (m) => t("“{name}” is in use: deactivate it instead", { name: m[1]! })],
];
/** Postgres and Auth errors as a readable, translated Error for ErrorNote / toasts. */
export function asError(e: unknown) {
  const raw = String((e as { message?: string })?.message ?? "");
  for (const [re, fmt] of DYNAMIC) { const m = raw.match(re); if (m) return new Error(fmt(m)); }
  return new Error(errorText(e));
}
export async function must<T>(p: PromiseLike<{ data: T; error: unknown }>): Promise<NonNullable<T>> {
  const { data, error } = await p;
  if (error) throw asError(error);
  return data as NonNullable<T>;
}

export interface Member {
  user_id: string; role: Role; availability: Availability; capacity_points: number;
  profiles: { full_name: string; title: string | null; avatar_color: string };
}
export function useMembers(orgId: string) {
  return useQuery({
    queryKey: ["admin", "members", orgId],
    queryFn: async () => (await must(supabase.from("memberships")
      .select("user_id, role, availability, capacity_points, profiles!memberships_user_id_fkey(full_name, title, avatar_color)")
      .eq("org_id", orgId))) as unknown as Member[],
    select: (rows) => [...rows].sort((a, b) => a.profiles.full_name.localeCompare(b.profiles.full_name)),
  });
}

/** Native <dialog>: focus is trapped while open and returns to the trigger on close; Esc closes. */
export function Modal({ open, onClose, title, children, footer, wide }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onClose(); }} aria-labelledby="modal-title"
      className={clsx("m-auto w-[calc(100vw-2rem)] rounded-2xl border border-line bg-surface p-0 text-fg shadow-[0_40px_100px_-30px_rgb(14_26_43/.55)] backdrop:bg-[rgb(10_17_28/.45)]",
        wide ? "max-w-[560px]" : "max-w-[440px]")}>
      {open && (
        <div className="animate-rise">
          <div className="flex items-start justify-between gap-4 px-6 pt-5">
            <h2 id="modal-title" className="text-[18px] font-medium tracking-[-0.02em]">{title}</h2>
            <button className="btn btn-quiet btn-sm -mr-2 !px-2" onClick={onClose} aria-label={t("Close")}><X size={15} /></button>
          </div>
          <div className="px-6 py-4">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-6 py-4">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

interface ConfirmOpts { title: string; body?: ReactNode; action: string; danger?: boolean }
/** `const [confirm, dialog] = useConfirm()`; render `dialog`, then `if (await confirm({...}))`. */
export function useConfirm() {
  const [state, setState] = useState<(ConfirmOpts & { resolve: (ok: boolean) => void }) | null>(null);
  const ask = useCallback((o: ConfirmOpts) => new Promise<boolean>((resolve) => setState({ ...o, resolve })), []);
  const done = (ok: boolean) => { state?.resolve(ok); setState(null); };
  const dialog = (
    <Modal open={!!state} onClose={() => done(false)} title={state?.title ?? ""}
      footer={<>
        <button className="btn btn-ghost" onClick={() => done(false)}>{t("Cancel")}</button>
        <button className={clsx("btn", state?.danger ? "btn-rose" : "btn-solid")} onClick={() => done(true)} autoFocus>{state?.action}</button>
      </>}>
      <div className="text-[14.5px] text-mute">{state?.body}</div>
    </Modal>
  );
  return [ask, dialog] as const;
}

/** A titled settings block: what it is on the left (or top), the controls on the right. */
export function Section({ title, hint, children, actions }: { title: string; hint?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="card p-5 md:p-6" aria-label={title}>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-[17px] font-medium tracking-[-0.02em]">{title}</h2>
          {hint && <p className="mt-1 max-w-xl text-[13.5px] text-mute">{hint}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function Swatches({ value, onChange, label, palette = PALETTE }: { value: string; onChange: (hex: string) => void; label: string; palette?: typeof PALETTE }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2">
      {palette.map((c) => {
        const on = c.hex.toLowerCase() === value.toLowerCase();
        return (
          <button key={c.hex} type="button" role="radio" aria-checked={on} aria-label={c.name()} title={c.name()} onClick={() => onChange(c.hex)}
            className={clsx("grid size-8 place-items-center rounded-full text-navy shadow-[inset_0_0_0_1px_rgb(14_26_43/.12)] transition-transform hover:scale-105",
              on && "ring-2 ring-fg ring-offset-2 ring-offset-surface")}
            style={{ background: c.hex }}>
            {on && <Check size={14} />}
          </button>
        );
      })}
    </div>
  );
}

/** On/off switch with a visible label (the label text is the accessible name). */
export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={clsx("flex cursor-pointer items-start justify-between gap-4 py-3", disabled && "cursor-not-allowed opacity-60")}>
      <span className="min-w-0">
        <span className="block text-[14.5px]">{label}</span>
        {hint && <span className="block text-[13px] text-mute">{hint}</span>}
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input type="checkbox" role="switch" className="peer sr-only" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span aria-hidden className="h-6 w-10 rounded-full bg-fg/15 transition-colors peer-checked:bg-ink peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-rose" />
        <span aria-hidden className="absolute left-0.5 top-0.5 size-5 rounded-full bg-surface shadow transition-transform peer-checked:translate-x-4" />
      </span>
    </label>
  );
}

export function SaveButton({ busy, children, disabled }: { busy: boolean; children: ReactNode; disabled?: boolean }) {
  return <button className="btn btn-solid" disabled={busy || disabled}>{busy ? <Spinner /> : children}</button>;
}

export function Dot({ color }: { color: string }) {
  return <span aria-hidden className="inline-block size-2.5 shrink-0 rounded-full shadow-[inset_0_0_0_1px_rgb(14_26_43/.15)]" style={{ background: color }} />;
}

export const Gear = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </svg>
);
