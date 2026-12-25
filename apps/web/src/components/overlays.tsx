/** Things that open over the page: dialogs, confirmations, menus. Import them from "components/ui". */
import clsx from "clsx";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { t } from "../lib/prefs";
import { Button, IconButton, Kbd, place } from "./controls";
import { Check, Search, X } from "./icons";

/**
 * Modal dialog on the native <dialog>: the page behind is inert, Escape and a click outside close it, focus returns to where it was.
 * Focus starts on `data-autofocus` inside, else on the first control. A submit button in `footer` reaches a form in the body with `form="id"`.
 */
export function Dialog({ open, onClose, title, children, footer, wide, alert }: {
  open: boolean; onClose: () => void; title: string; children?: ReactNode; footer?: ReactNode; wide?: boolean; alert?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const downOnBackdrop = useRef(false);
  const id = useId();
  // layout effect: its cleanup runs while the dialog is still in the page, so close() can hand focus back even when the dialog unmounts open
  useLayoutEffect(() => {
    const d = ref.current;
    if (!open || !d) return;
    d.showModal();
    (d.querySelector<HTMLElement>("[data-autofocus]") ?? d.querySelector<HTMLElement>("[data-body] :is(input,select,textarea,button,a[href]):not(:disabled)"))?.focus();
    return () => d.close();
  }, [open]);
  return (
    <dialog ref={ref} role={alert ? "alertdialog" : undefined} aria-labelledby={`${id}-t`} aria-describedby={alert ? `${id}-b` : undefined}
      onCancel={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); onClose(); } }}
      // a drag that starts in a field and ends outside must not close: only a press and release both on the backdrop
      onPointerDown={(e) => { downOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={(e) => { if (e.target === e.currentTarget && downOnBackdrop.current) onClose(); }}
      className={clsx("m-auto max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-line bg-raised p-0 text-fg shadow-dialog backdrop:bg-[rgb(10_17_28/.45)] open:animate-rise",
        wide ? "max-w-[560px]" : "max-w-[440px]")}>
      {open && (
        <div className="flex max-h-[calc(100dvh-2rem-2px)] flex-col">
          <div className="flex items-start justify-between gap-4 pl-5 pr-3 pt-3">
            <h2 id={`${id}-t`} className="py-1 text-[15px] font-semibold leading-6">{title}</h2>
            <IconButton label={t("Close")} onClick={onClose}><X size={15} /></IconButton>
          </div>
          <div id={`${id}-b`} data-body className="min-h-0 overflow-y-auto px-5 pb-5 pt-2 text-body">{children}</div>
          {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

export interface ConfirmOptions {
  title: string;
  /** What happens, and what is lost. */
  body?: ReactNode;
  /** The button: a verb and its object, "Delete team". */
  action: string;
  danger?: boolean;
}
export function ConfirmDialog({ open, onAnswer, title, body, action, danger }: ConfirmOptions & { open: boolean; onAnswer: (yes: boolean) => void }) {
  return (
    <Dialog alert open={open} onClose={() => onAnswer(false)} title={title}
      footer={<>
        {/* a stray Enter must not delete anything */}
        <Button variant="ghost" data-autofocus={danger || undefined} onClick={() => onAnswer(false)}>{t("Cancel")}</Button>
        <Button variant={danger ? "danger" : "primary"} data-autofocus={!danger || undefined} onClick={() => onAnswer(true)}>{action}</Button>
      </>}>
      {body && <div className="text-mute">{body}</div>}
    </Dialog>
  );
}

/** Replaces window.confirm: `const [confirm, dialog] = useConfirm()`; render `{dialog}` once, then `if (await confirm({ title, body, action, danger: true })) …`. */
export function useConfirm() {
  const [asked, setAsked] = useState<(ConfirmOptions & { resolve: (yes: boolean) => void }) | null>(null);
  const confirm = useCallback((o: ConfirmOptions) => new Promise<boolean>((resolve) => setAsked({ ...o, resolve })), []);
  const dialog = <ConfirmDialog title="" action="" {...asked} open={!!asked} onAnswer={(yes) => { setAsked(null); asked?.resolve(yes); }} />;
  return [confirm, dialog] as const;
}

export interface MenuItem { id: string; label: string; icon?: ReactNode; hint?: string; keys?: string; danger?: boolean; disabled?: boolean }

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/**
 * A button that opens a list: actions (`onSelect` runs one) or, with `value`, a choice of one (owner, project, status).
 * More than 8 items get a search box. Arrow keys move, Enter picks, Escape closes; focus returns to the button.
 */
export function Menu({ label, button, items, onSelect, value, search = items.length > 8, align = "start", className = "btn btn-ghost", disabled }: {
  label: string; button: ReactNode; items: MenuItem[]; onSelect: (id: string) => void; value?: string; search?: boolean; align?: "start" | "end"; className?: string; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(-1);
  const wrap = useRef<HTMLSpanElement>(null), btn = useRef<HTMLButtonElement>(null), pop = useRef<HTMLDivElement>(null), rows = useRef<(HTMLElement | null)[]>([]);
  const typed = useRef({ text: "", at: 0 });
  const id = useId();
  const chosen = items.find((x) => x.id === value);
  const shown = search && q ? items.filter((x) => fold(`${x.label} ${x.hint ?? ""}`).includes(fold(q.trim()))) : items;

  /** The next usable row from `i` going by `d`, wrapping round; -1 when there is none. */
  const step = (list: MenuItem[], i: number, d: 1 | -1) => {
    for (let n = 1; n <= list.length; n++) { const j = (((i + d * n) % list.length) + list.length) % list.length; if (!list[j]!.disabled) return j; }
    return -1;
  };
  const show = (last = false) => {
    const i = items.findIndex((x) => x.id === value && !x.disabled);
    setQ(""); setActive(i >= 0 ? i : last ? step(items, 0, -1) : step(items, -1, 1)); setOpen(true);
  };
  const close = () => { setOpen(false); btn.current?.focus(); };
  const pick = (x: MenuItem | undefined) => { if (x && !x.disabled) { close(); onSelect(x.id); } };

  useLayoutEffect(() => {
    if (!open) return;
    const put = () => { if (pop.current && btn.current) place(pop.current, btn.current, align); };
    const out = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    put();
    addEventListener("resize", put); visualViewport?.addEventListener("resize", put); document.addEventListener("scroll", put, true); document.addEventListener("pointerdown", out, true);
    return () => { removeEventListener("resize", put); visualViewport?.removeEventListener("resize", put); document.removeEventListener("scroll", put, true); document.removeEventListener("pointerdown", out, true); };
  }, [open, align]);
  // a menu moves real focus; with a search box, focus stays in the box and the active row is announced from there
  useEffect(() => {
    if (!open) return;
    if (search) rows.current[active]?.scrollIntoView({ block: "nearest" });
    else rows.current[active]?.focus();
  }, [open, active, search]);

  const onKeyDown = (e: KeyboardEvent) => {
    const go = (i: number) => { e.preventDefault(); if (i >= 0) setActive(i); };
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } // only the menu, not the dialog around it
    else if (e.key === "Tab") close(); // and the browser moves on from the button
    else if (e.key === "ArrowDown") go(step(shown, active, 1));
    else if (e.key === "ArrowUp") go(step(shown, active < 0 ? 0 : active, -1));
    else if (search) { if (e.key === "Enter") { e.preventDefault(); pick(shown[active]); } }
    else if (e.key === "Home") go(step(shown, -1, 1));
    else if (e.key === "End") go(step(shown, 0, -1));
    else if (e.key.length === 1 && e.key !== " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const now = Date.now(), same = now - typed.current.at < 600;
      typed.current = { text: (same ? typed.current.text : "") + fold(e.key), at: now };
      const from = typed.current.text.length > 1 ? active : active + 1; // a new letter moves on to the next match
      const order = [...shown.keys()].map((k) => (k + Math.max(0, from)) % shown.length);
      go(order.find((k) => !shown[k]!.disabled && fold(shown[k]!.label).startsWith(typed.current.text)) ?? -1);
    }
  };

  const row = (x: MenuItem, i: number) => {
    const body = <>
      {x.icon && <span className="grid size-4 shrink-0 place-items-center" aria-hidden>{x.icon}</span>}
      <span className="min-w-0 flex-1 truncate">{x.label}</span>
      {x.hint && <span className={clsx("shrink-0 text-small", !x.danger && "text-mute")}>{x.hint}</span>}
      {x.keys && <span className="text-mute" aria-hidden><Kbd keys={x.keys} /></span>}
      {value !== undefined && <span className="w-3.5 shrink-0" aria-hidden>{x.id === value && <Check size={14} />}</span>}
    </>;
    const look = clsx("flex w-full min-h-control cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-body outline-none", i === active && "bg-fg/[.06]", x.danger && "text-bad", x.disabled && "cursor-not-allowed text-dim");
    const common = { ref: (el: HTMLElement | null) => { rows.current[i] = el; }, className: look, onPointerMove: () => { if (i !== active && !x.disabled) setActive(i); }, onClick: () => pick(x), "aria-disabled": x.disabled || undefined };
    return search
      ? <li key={x.id} {...common} id={`${id}-${x.id}`} role="option" aria-selected={x.id === value}>{body}</li>
      : <li key={x.id} role="none"><button type="button" {...common} tabIndex={-1} role={value !== undefined ? "menuitemradio" : "menuitem"} aria-checked={value !== undefined ? x.id === value : undefined}>{body}</button></li>;
  };

  return (
    <span ref={wrap} className="contents" onBlur={(e) => { if (open && e.relatedTarget && !wrap.current?.contains(e.relatedTarget)) setOpen(false); }}>
      <button ref={btn} type="button" disabled={disabled} className={className} aria-label={chosen ? `${label}: ${chosen.label}` : label}
        aria-haspopup={search ? "dialog" : "menu"} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => (open ? close() : show())}
        onKeyDown={(e) => { if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); show(e.key === "ArrowUp"); } }}>
        {button}
      </button>
      {open && (
        <div ref={pop} id={id} popover="manual" role={search ? "dialog" : undefined} aria-label={search ? label : undefined} onKeyDown={onKeyDown}
          className="fixed inset-auto max-w-[calc(100vw-1rem)] animate-pop rounded-xl border border-line-strong bg-raised text-fg shadow-menu">
          <div className="flex max-h-[min(20rem,60dvh)] w-60 flex-col">
            {search && (
              <div className="flex items-center gap-2 border-b border-line px-3 text-mute">
                <Search size={14} />
                <input ref={(el) => el?.focus()} type="text" role="combobox" aria-expanded aria-controls={`${id}-l`} aria-autocomplete="list" aria-label={label} autoComplete="off" spellCheck={false}
                  aria-activedescendant={shown[active] ? `${id}-${shown[active].id}` : undefined} placeholder={t("Search")}
                  value={q} onChange={(e) => { setQ(e.target.value); setActive(0); }}
                  className="h-control min-w-0 flex-1 bg-transparent text-body text-fg outline-none placeholder:text-dim" />
              </div>
            )}
            <ul id={`${id}-l`} role={search ? "listbox" : "menu"} aria-label={label} className="min-h-0 flex-1 overflow-y-auto p-1">{shown.map(row)}</ul>
            {search && <p role="status" className={shown.length ? "sr-only" : "px-3 pb-3 pt-1 text-body text-mute"}>{!shown.length ? t("Nothing matches “{q}”.", { q }) : q ? t(shown.length === 1 ? "{n} result" : "{n} results", { n: shown.length }) : ""}</p>}
          </div>
        </div>
      )}
    </span>
  );
}

/** One filter of a list: its name while it's off, the choice once it's on. "" clears it. */
export function FilterMenu({ label, value = "", items, onSelect }: { label: string; value?: string; items: MenuItem[]; onSelect: (id: string) => void }) {
  const on = items.find((x) => x.id === value);
  return (
    <Menu label={on ? `${label}: ${on.label}` : label} value={value} className={clsx("btn btn-ghost btn-sm", on && "!border-ink")}
      button={on ? <span className="max-w-36 truncate">{on.label}</span> : label} items={[{ id: "", label: t("Any##filter") }, ...items]} onSelect={onSelect} />
  );
}
