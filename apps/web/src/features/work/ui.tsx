/** Small building blocks shared by the work views. */
import clsx from "clsx";
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode, type RefObject } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Clock } from "../../components/icons";
import { Avatar } from "../../components/ui";
import { COLUMNS, type Person } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import type { TaskStatus } from "../../lib/types";
import { HEALTH, LABEL_COLORS, type Health, type Label, type PageTask } from "./data";
import { Branch, CheckSquare, Repeat, Warning } from "./icons";
import { parseDay } from "./lib";

/** Keep Tab inside `ref`, close on Escape, and give focus back to whatever had it before. */
export function useFocusTrap(ref: RefObject<HTMLElement | null>, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    const el = ref.current;
    if (!el) return;
    if (!el.contains(document.activeElement)) (el.querySelector<HTMLElement>("[data-autofocus]") ?? el).focus();
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return; // a dialog over the drawer has the keyboard
      if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); close.current(); return; }
      if (e.key !== "Tab") return;
      const items = [...el.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')]
        .filter((x) => x.offsetParent !== null);
      if (!items.length) return;
      const first = items[0]!, last = items.at(-1)!;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); if (before?.isConnected) before.focus(); };
  }, [ref]);
}

/** User Markdown, rendered safely (no raw HTML; react-markdown drops unsafe URLs). */
export function Markdown({ children, className, components }: { children: string; className?: string; components?: Components }) {
  return (
    <div className={clsx("min-w-0 break-words text-[14px] leading-relaxed",
      "[&_a]:text-rose-ink [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:border-line-strong [&_blockquote]:pl-3 [&_blockquote]:text-mute",
      "[&_code]:rounded [&_code]:bg-fg/[.06] [&_code]:px-1 [&_code]:text-[12.5px] [&_pre]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded-lg [&_pre]:bg-fg/[.05] [&_pre]:p-3",
      "[&_h1]:mb-1 [&_h1]:mt-3 [&_h1]:text-[17px] [&_h1]:font-medium [&_h2]:mb-1 [&_h2]:mt-3 [&_h2]:text-[15.5px] [&_h2]:font-medium [&_h3]:mt-2 [&_h3]:font-medium",
      "[&_li]:my-0.5 [&_ol]:my-2 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_ul]:my-2 [&_ul]:list-disc [&_ul]:pl-5 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
      "[&_table]:my-2 [&_table]:block [&_table]:overflow-x-auto [&_td]:border [&_td]:border-line [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-line [&_th]:px-2 [&_th]:py-1 [&_th]:text-left",
      className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{children}</ReactMarkdown>
    </div>
  );
}

export function LabelChip({ label, onRemove }: { label: Label; onRemove?: () => void }) {
  return (
    <span className="inline-flex max-w-[160px] items-center gap-1.5 rounded-full bg-fg/[.06] px-2 py-0.5 text-[11.5px] font-medium">
      <span className="size-1.5 shrink-0 rounded-full" style={{ background: LABEL_COLORS[label.color] }} aria-hidden />
      <span className="truncate">{label.name}</span>
      {onRemove && <button type="button" onClick={onRemove} className="-mr-0.5 rounded-full px-0.5 text-mute hover:text-fg" aria-label={t("Remove label {name}", { name: label.name })}>×</button>}
    </span>
  );
}

export function Assignees({ ids, people, size = 20, max = 3 }: { ids: string[]; people?: Map<string, Person>; size?: number; max?: number }) {
  if (!ids.length) return null;
  const names = ids.map((id) => people?.get(id)?.full_name ?? "—");
  return (
    <span className="flex -space-x-1.5" aria-label={t("Assigned to {names}", { names: names.join(", ") })}>
      {ids.slice(0, max).map((id) => { const p = people?.get(id); return <Avatar key={id} name={p?.full_name} color={p?.avatar_color} size={size} ring />; })}
      {ids.length > max && <span className="inline-grid place-items-center rounded-full bg-fg/10 text-[10px] font-semibold ring-2 ring-paper" style={{ width: size, height: size }}>+{ids.length - max}</span>}
    </span>
  );
}

export function HealthPill({ health, overridden }: { health: Health | null | undefined; overridden?: boolean }) {
  if (!health) return <span className="text-[12px] text-dim">—</span>;
  const h = HEALTH[health];
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12px] font-medium" title={overridden ? t("Set manually") : t("Computed from overdue tasks and milestones")}>
      <span className="size-1.5 rounded-full" style={{ background: h.tone }} aria-hidden />
      {h.label()}{overridden && <span className="text-dim">*</span>}
    </span>
  );
}

export function TaskStatusTag({ status }: { status: TaskStatus }) {
  const c = COLUMNS.find((x) => x.id === status)!;
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[12.5px]"><span className="size-1.5 rounded-full" style={{ background: c.tone }} aria-hidden />{c.label}</span>;
}

export function Bar({ ratio, label, className }: { ratio: number; label?: string; className?: string }) {
  const pct = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
  return (
    <div className={clsx("h-1 overflow-hidden rounded-full bg-fg/[.08]", className)} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}>
      <div className="h-full rounded-full bg-ink transition-[width] duration-500" style={{ width: `${pct}%` }} />
    </div>
  );
}

export const shortDate = (iso: string, withYear = false) =>
  parseDay(iso).toLocaleDateString(locale(), { day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}) });

export function DueTag({ due, overdue }: { due: string | null; overdue?: boolean }) {
  if (!due) return null;
  return (
    <span className={clsx("inline-flex items-center gap-1 whitespace-nowrap text-[12px]", overdue ? "font-semibold text-rose-ink" : "text-mute")}>
      <Clock size={11} /> {shortDate(due)}{overdue && <span className="sr-only"> ({t("Overdue")})</span>}
    </span>
  );
}

/** Button + floating panel; Escape and outside clicks close it and focus returns to the button. */
export function Popover({ button, label, children, align = "left", className, disabled }: {
  button: ReactNode; label: string; children: (close: () => void) => ReactNode; align?: "left" | "right"; className?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); setOpen(false); btn.current?.focus(); } };
    document.addEventListener("mousedown", down);
    wrap.current?.addEventListener("keydown", key);
    const el = wrap.current;
    return () => { document.removeEventListener("mousedown", down); el?.removeEventListener("keydown", key); };
  }, [open]);
  const close = () => { setOpen(false); btn.current?.focus(); };
  return (
    <div ref={wrap} className="relative">
      <button ref={btn} type="button" disabled={disabled} className={className} aria-expanded={open} aria-controls={id} aria-label={label} onClick={() => setOpen((o) => !o)}>{button}</button>
      {open && (
        <div id={id} role="dialog" aria-label={label} className={clsx("absolute z-[60] mt-1.5 w-72 rounded-xl border border-line bg-surface p-2 shadow-[0_24px_60px_-24px_rgb(14_26_43/.45)]", align === "right" ? "right-0" : "left-0")}>
          {children(close)}
        </div>
      )}
    </div>
  );
}

/** Small marks after a title: waiting on another task, sub-tasks, checklist, repeats. */
export function TaskMarks({ task: x }: { task: PageTask }) {
  return (
    <>
      {x.blocked && <BlockedTag />}
      {x.subs[1] > 0 && <span className={clsx("inline-flex items-center gap-1 tabular", x.subs[0] === x.subs[1] ? "text-ok" : "text-mute")} title={t("Sub-tasks")}><Branch size={12} />{x.subs[0]}/{x.subs[1]}<span className="sr-only"> {t("Sub-tasks")}</span></span>}
      {x.checks[1] > 0 && <span className={clsx("inline-flex items-center gap-1 tabular", x.checks[0] === x.checks[1] ? "text-ok" : "text-mute")} title={t("Checklist")}><CheckSquare size={12} />{x.checks[0]}/{x.checks[1]}<span className="sr-only"> {t("Checklist")}</span></span>}
      {x.repeats && <span className="text-mute" title={t("Repeats")}><Repeat size={12} /><span className="sr-only">{t("Repeats")}</span></span>}
    </>
  );
}

export function BlockedTag() {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-warn-soft px-1.5 py-0.5 text-micro text-warn" title={t("Waiting on a task that isn't done")}>
      <Warning size={11} aria-hidden /> {t("Blocked")}
    </span>
  );
}

/** A date that saves as it is picked. Typing a year passes through 0002, 0020 and 0202: those stay in the field and aren't saved. */
export function DateInput({ value, onSave, ...rest }: Omit<ComponentProps<"input">, "value" | "onChange" | "type"> & { value: string; onSave: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return <input {...rest} type="date" value={text} onChange={(e) => { const v = e.target.value; setText(v); if (!v || v >= "1970") onSave(v); }} />;
}
