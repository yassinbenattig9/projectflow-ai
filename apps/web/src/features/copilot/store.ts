import { useSyncExternalStore } from "react";
import type { PageContext } from "./context";

/**
 * The copilot's open state lives outside React's tree so the top-bar button, ⌘J and the quick-action panels on
 * tickets, tasks and projects all drive the same panel, and the conversation survives navigation.
 */
interface State { open: boolean; user: string | null; threadId: string | null; prompt: { text: string; id: number; context?: PageContext } | null; opener: HTMLElement | null }
let state: State = { open: false, user: null, threadId: null, prompt: null, opener: null };
const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  // the open conversation survives a reload of this tab
  if ("threadId" in patch && state.user) try { sessionStorage.setItem(`pf-copilot:${state.user}`, state.threadId ?? ""); } catch { /* storage blocked */ }
  listeners.forEach((l) => l());
};

export const copilot = {
  /** Signed-in user: a different account never inherits the open conversation. Idempotent. */
  bind(user: string) {
    if (state.user === user) return;
    let threadId: string | null = null;
    try { threadId = sessionStorage.getItem(`pf-copilot:${user}`) || null; } catch { /* storage blocked */ }
    set({ user, threadId, open: false, prompt: null });
  },
  /** Open the panel; with `prompt`, ask it in a fresh conversation (about `context` if given, else the page). */
  open(prompt?: string, context?: PageContext) {
    const opener = state.open ? state.opener : (document.activeElement as HTMLElement | null);
    set({ open: true, opener, ...(prompt ? { prompt: { text: prompt, id: Date.now(), context }, threadId: null } : {}) });
  },
  close() {
    const back = state.opener;
    set({ open: false, opener: null });
    // give focus back to what opened the panel, if it is still on the page
    requestAnimationFrame(() => { if (back?.isConnected) back.focus(); });
  },
  toggle() { if (state.open) copilot.close(); else copilot.open(); },
  setThread(threadId: string | null) { set({ threadId }); },
  takePrompt() { const p = state.prompt; if (p) set({ prompt: null }); return p; },
};

export const useCopilot = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => state);
