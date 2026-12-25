/**
 * Keyboard shortcuts. A page registers its own while it is mounted; `?` lists what is active (components/ShortcutHelp).
 *   useShortcuts([{ keys: "c", label: t("New request"), run: () => nav("/app/tickets/new") }]);
 * keys: "c", "?", "ArrowDown", "Enter" · a sequence "g t" · with a modifier "mod+k" (⌘ on a Mac, Ctrl elsewhere), "mod+Enter".
 * Plain keys and sequences are off while typing, and the user can turn them off (WCAG 2.1.4); mod+ keys work while typing.
 * Nothing fires while a dialog is open. When two parts of the screen use the same keys, the one mounted last wins.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";

export interface Shortcut { keys: string; label: string; run: (e: KeyboardEvent) => void }

const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const plain = (keys: string) => !keys.includes("mod+");

/** The key as shortcuts name it, or null when it can't start one. `shift` only counts for letters and named keys: "?" already is one. */
export function stroke(e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"> & { getModifierState?: KeyboardEvent["getModifierState"] }, isMac = mac): string | null {
  if (["Shift", "Control", "Alt", "AltGraph", "Meta", "Dead", "CapsLock"].includes(e.key)) return null;
  const altGr = e.getModifierState?.("AltGraph") ?? false; // Windows reports AltGr as Ctrl+Alt; French keyboards type [ with it
  const word = /^[\p{L}\p{N}]$/u.test(e.key) || e.key.length > 1;
  if (e.altKey && !altGr && word) return null;
  if (!altGr && (isMac ? e.ctrlKey : e.metaKey)) return null; // the other modifier belongs to the system
  const mod = !altGr && (isMac ? e.metaKey : e.ctrlKey);
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  return `${mod ? "mod+" : ""}${e.shiftKey && word ? "shift+" : ""}${key}`;
}

/** What a key does, given what was typed just before: run a shortcut, wait for the next key, or nothing. */
export function match<S extends { keys: string }>(list: S[], before: string, key: string): { hit?: S; pending: string } {
  const typed = before ? `${before} ${key}` : key;
  const hit = list.findLast((s) => s.keys === typed);
  if (hit) return { hit, pending: "" };
  if (list.some((s) => s.keys.startsWith(`${typed} `))) return { pending: typed };
  return before ? match(list, "", key) : { pending: "" }; // not a sequence after all: read the key on its own
}

const FIELD = "input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=range]),textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox],[role=combobox],[role=menu],[role=listbox]";
const DIALOG = "dialog[open],[aria-modal=true]:not([inert],[aria-hidden=true])";

let list: Shortcut[] = [];
let on = (() => { try { return localStorage.getItem("pf-shortcuts") !== "off"; } catch { return true; } })();
const subscribers = new Set<() => void>();
const changed = () => subscribers.forEach((f) => f());
const subscribe = (f: () => void) => { subscribers.add(f); return () => { subscribers.delete(f); }; };

let pending = "", timer: ReturnType<typeof setTimeout> | undefined;
function onKeyDown(e: KeyboardEvent) {
  const key = stroke(e);
  const el = e.target instanceof Element ? e.target : null;
  if (!key || e.defaultPrevented || e.isComposing || document.querySelector(DIALOG)) return;
  const typing = !!el?.closest(FIELD);
  // Enter and Space already press the focused button or link
  if ((key === "Enter" || key === " ") && el?.closest("a[href],button,summary,[role=button]")) return;
  const usable = list.filter((s) => !plain(s.keys) || (on && !typing));
  const r = match(usable, pending, key);
  clearTimeout(timer);
  pending = r.pending;
  if (pending) timer = setTimeout(() => { pending = ""; }, 1000);
  if (r.hit) { e.preventDefault(); r.hit.run(e); }
}

/** Active while the component is mounted. Labels show in the help sheet. */
export function useShortcuts(shortcuts: Shortcut[]) {
  const latest = useRef(shortcuts);
  useEffect(() => { latest.current = shortcuts; });
  const signature = JSON.stringify(shortcuts.map((s) => [s.keys, s.label]));
  useEffect(() => {
    const mine = latest.current.map((s, i) => ({ ...s, run: (e: KeyboardEvent) => latest.current[i]?.run(e) }));
    if (!list.length) addEventListener("keydown", onKeyDown);
    list = [...list, ...mine];
    changed();
    return () => {
      list = list.filter((s) => !mine.includes(s));
      if (!list.length) removeEventListener("keydown", onKeyDown);
      changed();
    };
  }, [signature]);
}

/** Every registered shortcut, one line per key combination (the one that would fire). */
export function useActiveShortcuts() {
  const all = useSyncExternalStore(subscribe, () => list);
  return all.filter((s, i) => all.findLastIndex((x) => x.keys === s.keys) === i);
}

/** Whether plain-key shortcuts are on for this browser, and the setter. */
export function useSingleKeys() {
  const value = useSyncExternalStore(subscribe, () => on);
  return [value, (v: boolean) => {
    on = v;
    try { localStorage.setItem("pf-shortcuts", v ? "on" : "off"); } catch { /* private mode: lasts until reload */ }
    changed();
  }] as const;
}

const SYMBOL: Record<string, string> = { ArrowUp: "↑", ArrowDown: "↓", ArrowLeft: "←", ArrowRight: "→", Enter: "↵", Escape: "Esc", Backspace: "⌫" };
const cap = (k: string) => SYMBOL[k] ?? (k.length === 1 ? k.toUpperCase() : k);
/** Keycaps to draw: "mod+k" → [["⌘", "K"]], "g t" → [["G"], ["T"]]. */
export const keyParts = (keys: string, isMac = mac): string[][] => keys.split(" ").map((s) =>
  s.split(/\+(?=.)/).map((k) => (k === "mod" ? (isMac ? "⌘" : "Ctrl") : k === "shift" ? (isMac ? "⇧" : "Shift") : cap(k))));
/** aria-keyshortcuts value; sequences have no such notation. */
export const ariaKeys = (keys: string, isMac = mac) => (keys.includes(" ") ? undefined : keys.replace("mod", isMac ? "Meta" : "Control").replace("shift", "Shift"));
