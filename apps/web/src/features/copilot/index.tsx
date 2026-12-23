import { lazy, Suspense, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import { useLocation, useNavigate } from "react-router-dom";
import { Sparkle } from "../../components/icons";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Feature, PanelProps } from "../registry";
import { lazyPage } from "../../lib/lazyPage";
import { quickActions } from "./context";
import { copilot, useCopilot } from "./store";

const Panel = lazy(() => import("./Panel"));
const LinkedTasks = lazyPage(() => import("./Links").then((m) => ({ default: m.LinkedTasks })), null);
const LinkedTicket = lazyPage(() => import("./Links").then((m) => ({ default: m.LinkedTicket })), null);

/** Top-bar button and ⌘J. Mounts the panel on first open and keeps it mounted, so the conversation survives navigation. */
function CopilotLauncher() {
  const me = useMe();
  const { open } = useCopilot();
  useEffect(() => copilot.bind(me.id), [me.id]);
  const [mounted, setMounted] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  // ⌘K results link to ?copilot=<thread id> (or "new"): open it here, then drop the parameter
  useEffect(() => {
    const params = new URLSearchParams(loc.search);
    const value = params.get("copilot");
    if (value === null) return;
    params.delete("copilot");
    nav({ pathname: loc.pathname, search: params.toString() }, { replace: true });
    copilot.setThread(/^[0-9a-f-]{36}$/i.test(value) ? value : null);
    copilot.open();
  }, [loc.search, loc.pathname, nav]);
  useEffect(() => { if (open) setMounted(true); }, [open]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "j") { e.preventDefault(); copilot.toggle(); } };
    addEventListener("keydown", k);
    return () => removeEventListener("keydown", k);
  }, []);
  return (
    <>
      <button className="btn btn-quiet btn-sm hidden !px-2.5 sm:inline-flex" onClick={() => copilot.toggle()} aria-expanded={open} aria-keyshortcuts="Meta+J Control+J"
        aria-label={t("Copilot")} title={t("Copilot (⌘J)")}>
        <Sparkle size={15} className="text-rose-ink" />{t("Copilot")}
      </button>
      {/* phones: the top bar is full, so the copilot sits in the thumb zone instead (portal: the bar's blur would trap a fixed child) */}
      {!open && createPortal(<PhoneButton />, document.body)}
      {mounted && <Suspense fallback={null}><Panel /></Suspense>}
    </>
  );
}

/**
 * Phones: the top bar is full, so the copilot sits in the thumb zone. It slides away while the user scrolls down
 * (reading, or reaching the last row it would cover) and comes back on the way up or at the top.
 */
function PhoneButton() {
  const [away, setAway] = useState(false);
  useEffect(() => {
    let last = scrollY;
    const onScroll = () => { const y = scrollY; if (Math.abs(y - last) > 6) { setAway(y > last && y > 64); last = y; } };
    addEventListener("scroll", onScroll, { passive: true });
    return () => removeEventListener("scroll", onScroll);
  }, []);
  return (
    <button className={clsx("fixed bottom-[max(1rem,env(safe-area-inset-bottom))] right-[max(1rem,env(safe-area-inset-right))] z-[60] grid size-12 place-items-center rounded-full border border-line-strong bg-surface text-rose-ink",
      "shadow-[0_12px_32px_-12px_rgb(14_26_43/.45)] transition-[transform,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-95 motion-reduce:transition-none sm:hidden",
      away ? "pointer-events-none translate-y-20 opacity-0" : "translate-y-0 opacity-100")}
      onClick={() => copilot.open()} aria-label={t("Copilot")} tabIndex={away ? -1 : 0}>
      <Sparkle size={18} />
    </button>
  );
}

/** Quick actions in the side column of a ticket, task or project: each opens the copilot on that record. */
function CopilotRail({ entity, id }: PanelProps) {
  const me = useMe();
  const context = entity === "ticket" ? { ticketId: id } : entity === "task" ? { taskId: id } : { projectId: id };
  return (
    <section aria-label={t("Copilot")}>
      <p className="eyebrow mb-2.5 flex items-center gap-1.5"><Sparkle size={12} className="text-rose-ink" />{t("Copilot")}</p>
      <div className="flex flex-wrap gap-1.5">
        {quickActions(context, me.isStaff).map((a) => (
          <button key={a.label} className="btn btn-ghost btn-sm" onClick={() => copilot.open(a.prompt, context)}>{a.label}</button>
        ))}
      </div>
    </section>
  );
}

export const feature: Feature = {
  topbar: [CopilotLauncher],
  panels: [
    { entity: ["ticket", "task", "project"], where: "rail", Component: CopilotRail },
    { entity: ["ticket"], where: "rail", Component: LinkedTasks },
    { entity: ["task"], where: "rail", Component: LinkedTicket },
  ],
  commands: [{ label: () => t("Ask the copilot"), to: "?copilot=new" }],
  // past conversations by title (RLS: only the caller's own)
  search: async (orgId, q) => {
    const { data } = await supabase.from("copilot_threads").select("id, title").eq("org_id", orgId)
      .ilike("title", `%${q.replace(/[\\%_]/g, "\\$&")}%`).order("updated_at", { ascending: false }).limit(3);
    return (data ?? []).map((x) => ({ label: x.title as string, hint: t("Copilot"), to: `?copilot=${x.id}` }));
  },
};
