import clsx from "clsx";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import { Check, Plus } from "../../components/icons";
import { t } from "../../lib/prefs";
import { useMe, useSession } from "../../lib/session";
import { roleLabel } from "../admin/kit";
import { useCreationBlocked, useSwitchWorkspace, useUnread } from "./lib";

export function useClickOutside(onOut: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && onOut();
    const k = (e: globalThis.KeyboardEvent) => e.key === "Escape" && onOut();
    document.addEventListener("mousedown", h); document.addEventListener("keydown", k);
    return () => { document.removeEventListener("mousedown", h); document.removeEventListener("keydown", k); };
  }, [onOut]);
  return ref;
}

const Tile = ({ name }: { name: string }) => (
  <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-lg bg-ink text-[13px] font-semibold uppercase text-on-ink">{[...name.trim()][0]}</span>
);
const Dot = () => <span className="size-2 shrink-0 rounded-full bg-rose"><span className="sr-only">{t("Unread notifications")}</span></span>;

/** Sidebar header: the workspace on screen, the others I belong to, and creating one. */
export function WorkspaceSwitcher() {
  const me = useMe();
  const { workspaces } = useSession();
  const go = useSwitchWorkspace();
  const unread = useUnread();
  const [open, setOpen] = useState(false);
  const ref = useClickOutside(() => setOpen(false));
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const blocked = useCreationBlocked(open);
  const elsewhere = workspaces.some((w) => w.org_id !== me.orgId && unread.get(w.org_id));
  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
  useEffect(() => { if (open) (menu.current?.querySelector<HTMLElement>("[aria-checked=true]") ?? items()[0])?.focus(); }, [open]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (!open) return;
    if (e.key === "Escape") { e.preventDefault(); setOpen(false); button.current?.focus(); return; } // prevented: the mobile drawer around it stays open
    if (e.key === "Tab") { setOpen(false); return; }
    const all = items(), i = all.indexOf(document.activeElement as HTMLElement);
    const to = e.key === "ArrowDown" ? (i + 1) % all.length : e.key === "ArrowUp" ? (i - 1 + all.length) % all.length : e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : null;
    if (to != null) { e.preventDefault(); all[to]?.focus(); }
  };
  const row = "flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left outline-none hover:bg-fg/[.05] focus-visible:bg-fg/[.06] focus-visible:ring-2 focus-visible:ring-focus";

  return (
    <div className="relative mb-4" ref={ref} onKeyDown={onKeyDown}>
      <button ref={button} type="button" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}
        aria-label={t("Workspace: {name}. Switch workspace", { name: me.orgName }) + (elsewhere ? `, ${t("unread notifications in another workspace")}` : "")}
        className="flex w-full items-center gap-2.5 rounded-[10px] border border-line bg-surface px-2 py-2 text-left hover:border-line-strong">
        <Tile name={me.orgName} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium">{me.orgName}</span>
          <span className="block truncate text-[12px] text-mute">{roleLabel(me.role)}</span>
        </span>
        {elsewhere && <Dot />}
        <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden className="shrink-0 text-dim"><path d="m8 9 4-4 4 4M8 15l4 4 4-4" /></svg>
      </button>
      {open && (
        <div ref={menu} role="menu" aria-label={t("Workspaces")}
          className="absolute left-0 z-50 mt-1.5 w-[240px] animate-rise rounded-xl border border-line bg-surface p-1.5 shadow-[0_24px_60px_-24px_rgb(14_26_43/.45)]">
          <div className="max-h-[50vh] overflow-y-auto">
            {workspaces.map((w) => {
              const on = w.org_id === me.orgId;
              return (
                <button key={w.org_id} type="button" role="menuitemradio" aria-checked={on} tabIndex={-1} className={row}
                  onClick={() => { setOpen(false); if (on) button.current?.focus(); else go(w.org_id); }}>
                  <Tile name={w.orgName} />
                  <span className="min-w-0 flex-1">
                    <span className={clsx("block truncate text-[14px]", on && "font-medium")}>{w.orgName}</span>
                    <span className="block truncate text-[12px] text-mute">{roleLabel(w.role)}</span>
                  </span>
                  {on ? <Check size={15} className="shrink-0" /> : !!unread.get(w.org_id) && <Dot />}
                </button>
              );
            })}
          </div>
          {blocked.data !== undefined && (
            <div className="mt-1 border-t border-line pt-1">
              {blocked.data === null
                ? <Link to="/start" role="menuitem" tabIndex={-1} className={clsx(row, "text-[14px]")}><span className="grid size-7 place-items-center"><Plus size={15} /></span>{t("Create a workspace")}</Link>
                : <p className="px-2 py-2 text-[12.5px] text-mute first-letter:uppercase">{t(blocked.data)}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
