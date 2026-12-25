/** The smallest parts: buttons, selects, keyboard hints. Import them from "components/ui". */
import clsx from "clsx";
import { cloneElement, useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes } from "react";
import { t } from "../lib/prefs";
import { ariaKeys, keyParts } from "../lib/shortcuts";

export function Spinner({ size = 14 }: { size?: number }) {
  return <span className="inline-block animate-spin rounded-full border-2 border-current border-r-transparent" style={{ width: size, height: size }} role="status" aria-label={t("Loading")} />;
}

const VARIANT = { primary: "btn-solid", danger: "btn-danger", ghost: "btn-ghost", quiet: "btn-quiet" };
interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** primary: the one main action of a view · danger: destroys something · ghost: everything else · quiet: toolbars and rows */
  variant?: keyof typeof VARIANT;
  size?: "md" | "sm";
  loading?: boolean;
}
/** For a link that looks like a button, use the classes: `<Link className="btn btn-solid">`. */
export function Button({ variant = "primary", size = "md", loading, className, children, onClick, type = "button", ...rest }: ButtonProps) {
  return (
    <button type={type} aria-busy={loading || undefined} aria-disabled={loading || undefined}
      // busy, not `disabled`: a disabled button drops keyboard focus. Stopping the click also stops the form submit.
      onClick={(e) => { if (loading) e.preventDefault(); else onClick?.(e); }}
      className={clsx("btn relative", VARIANT[variant], size === "sm" && "btn-sm", className)} {...rest}>
      {loading ? <><span className="inline-flex items-center gap-1.5 opacity-0">{children}</span><span className="absolute inset-0 grid place-items-center"><Spinner /></span></> : children}
    </button>
  );
}

/** Icon-only button: its name shows on hover and keyboard focus, with its shortcut if it has one. */
export function IconButton({ label, keys, variant = "quiet", className, ...rest }: Omit<ButtonProps, "aria-label" | "title"> & { label: string; keys?: string }) {
  return (
    <Tooltip label={label} keys={keys}>
      <Button variant={variant} className={clsx("btn-icon", className)} aria-label={label} aria-keyshortcuts={keys && ariaKeys(keys)} {...rest} />
    </Tooltip>
  );
}

/** "mod+k" → ⌘K (Ctrl K off a Mac), "g t" → G then T. */
export function Kbd({ keys }: { keys: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      {keyParts(keys).map((stroke, i) => (
        <span key={i} className="inline-flex items-center gap-0.5">
          {i > 0 && <span className="mx-0.5 text-micro font-normal">{t("then##keys")}</span>}
          {stroke.map((k) => <kbd key={k} className="kbd">{k}</kbd>)}
        </span>
      ))}
    </span>
  );
}

/** Put `el` (popover="manual": the browser's top layer, so no scroll box or dialog clips it) next to `anchor`, always on screen. */
export function place(el: HTMLElement, anchor: Element, align: "start" | "center" | "end" = "start", gap = 4) {
  if (!el.matches(":popover-open")) el.showPopover();
  const a = anchor.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
  const vw = document.documentElement.clientWidth, vh = window.visualViewport?.height ?? innerHeight; // minus the phone keyboard
  const x = align === "start" ? a.left : align === "end" ? a.right - w : a.left + (a.width - w) / 2;
  const below = a.bottom + gap, above = a.top - gap - h;
  el.style.left = `${Math.max(8, Math.min(x, vw - w - 8))}px`;
  el.style.top = `${below + h <= vh - 8 ? below : above >= 8 ? above : Math.max(8, vh - h - 8)}px`;
}

/** Text shown on hover (after a pause) and on keyboard focus; Escape hides it. Wraps one control. Not for touch: never put needed text only here. */
export function Tooltip({ label, keys, children }: { label: string; keys?: string; children: ReactElement<{ "aria-label"?: string; "aria-describedby"?: string }> }) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const id = useId();
  const later = (v: boolean, ms: number) => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(v), ms); };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const hide = () => setOpen(false);
    document.addEventListener("keydown", esc);
    document.addEventListener("scroll", hide, true);
    return () => { document.removeEventListener("keydown", esc); document.removeEventListener("scroll", hide, true); };
  }, [open]);
  const show = useCallback((el: HTMLSpanElement | null) => { if (el && wrap.current) place(el, wrap.current.firstElementChild!, "center", 6); }, []);
  return (
    <span ref={wrap} className="contents"
      onPointerEnter={(e) => { if (e.pointerType !== "touch") later(true, 400); }} onPointerLeave={() => later(false, 100)}
      onPointerDown={() => { clearTimeout(timer.current); setOpen(false); }}
      onFocus={(e) => { if (e.target.matches(":focus-visible")) later(true, 0); }} onBlur={() => later(false, 0)}>
      {/* when the text is the control's own name, describing it too would read it twice */}
      {children.props["aria-label"] === label ? children : cloneElement(children, { "aria-describedby": id })}
      {open && (
        <span ref={show} id={id} popover="manual" role="tooltip" className="fixed inset-auto animate-pop rounded-md bg-ink px-2 py-1 text-small font-medium text-on-ink shadow-menu">
          <span className="flex max-w-64 items-center gap-2">{label}{keys && <Kbd keys={keys} />}</span>
        </span>
      )}
    </span>
  );
}

/** Native select in the house style. Give it a <label htmlFor> or `label` (read out, not shown). `className="w-auto"` to fit its text. */
export function Select({ label, className, ...rest }: SelectHTMLAttributes<HTMLSelectElement> & { label?: string }) {
  return <select aria-label={label} className={clsx("field", className)} {...rest} />;
}

/** Pick one of a few; arrow keys move and select. For links between pages use a <nav className="seg"> of NavLinks. */
export function Segmented<T extends string>({ value, options, onChange, label }: {
  value: T; options: { id: T; label: string; icon?: ReactNode; count?: number }[]; onChange: (v: T) => void; label: string;
}) {
  const at = options.findIndex((o) => o.id === value);
  return (
    <div className="seg" role="radiogroup" aria-label={label}
      onKeyDown={(e) => {
        const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const i = (at + d + options.length) % options.length;
        onChange(options[i]!.id);
        (e.currentTarget.children[i] as HTMLElement).focus();
      }}>
      {options.map((o, i) => (
        <button key={o.id} type="button" role="radio" aria-checked={i === at} tabIndex={i === Math.max(0, at) ? 0 : -1} onClick={() => onChange(o.id)}>
          {o.icon}{o.label}{o.count != null && <span className="text-micro tabular">{o.count}</span>}
        </button>
      ))}
    </div>
  );
}
