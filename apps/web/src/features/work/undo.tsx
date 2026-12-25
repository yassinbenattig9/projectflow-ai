/** One offer to undo at a time: a bar at the bottom for 8 seconds, or ⌘Z. A deletion waits for the offer to end before it is real. */
import { useEffect, useSyncExternalStore } from "react";
import { X } from "../../components/icons";
import { Kbd, useToast } from "../../components/ui";
import { t } from "../../lib/prefs";

interface Offer { text: string; run: () => unknown; /** what becomes final when nobody undoes it */ commit?: () => unknown; /** instead of "Undo" */ action?: string }
const WAIT = 8000;
let current: Offer | null = null;
let hidden: ReadonlySet<string> = new Set();
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const changed = () => { for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

/** End the offer: for good, or (`undo`) by going back. */
export function settle(undo: boolean) {
  const o = current;
  clearTimeout(timer); current = null; changed();
  return undo ? o?.run() : o?.commit?.();
}
export function offer(o: Offer) {
  void settle(false);
  current = o; changed();
  timer = setTimeout(() => void settle(false), WAIT);
}
const wait = (on: boolean) => { clearTimeout(timer); if (!on && current) timer = setTimeout(() => void settle(false), WAIT); };

export const hideTasks = (ids: string[]) => { hidden = new Set([...hidden, ...ids]); changed(); };
export const unhideTasks = (ids: string[]) => { hidden = new Set([...hidden].filter((x) => !ids.includes(x))); changed(); };
export const useHiddenTasks = () => useSyncExternalStore(subscribe, () => hidden);

// shortcut: a tab killed in the seconds after a deletion may keep the task; delete in the database with a restore window if that ever matters
if (typeof document !== "undefined") document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && current?.commit) void settle(false); });

const typing = (el: Element | null) => !!el?.closest('textarea,[contenteditable="true"],input:not([type="checkbox"],[type="radio"],[type="date"])');

export function UndoBar() {
  const o = useSyncExternalStore(subscribe, () => current);
  const toast = useToast();
  useEffect(() => {
    if (!o || o.action) return;
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "z" || !(e.metaKey || e.ctrlKey) || e.shiftKey || typing(document.activeElement)) return; // a text field has its own undo
      e.preventDefault();
      void go();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [o]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = async () => { try { await settle(true); } catch (e) { toast((e as Error).message, "bad"); } };
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 bottom-[calc(var(--bottombar,0px)+1rem)] z-[95] flex justify-center px-4">
      {o && (
        <div className="navy pointer-events-auto flex min-h-11 max-w-full animate-rise items-center gap-2 rounded-xl py-1 pl-4 pr-1 text-body shadow-menu"
          onPointerEnter={() => wait(true)} onPointerLeave={() => wait(false)} onFocus={() => wait(true)} onBlur={() => wait(false)}>
          <span className="min-w-0 truncate">{o.text}</span>
          <button type="button" className="flex min-h-9 shrink-0 items-center gap-2 rounded-lg px-3 font-semibold hover:bg-fg/10" onClick={() => void go()}>
            {o.action ?? <>{t("Undo")}<span className="hidden md:inline"><Kbd keys="mod+z" /></span></>}
          </button>
          <button type="button" className="grid size-9 shrink-0 place-items-center rounded-lg text-mute hover:text-fg" onClick={() => void settle(false)} aria-label={t("Dismiss")}><X size={14} /></button>
        </div>
      )}
    </div>
  );
}
