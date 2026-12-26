import { lazy, Suspense, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Sparkle } from "../../components/icons";
import { IconButton } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { hasModule } from "../modules";
import type { Feature, PanelProps } from "../registry";
import { lazyPage } from "../../lib/lazyPage";
import { quickActions } from "./context";
import { copilot, useCopilot } from "./store";

const Panel = lazy(() => import("./Panel"));
const LinkedTasks = lazyPage(() => import("./Links").then((m) => ({ default: m.LinkedTasks })), null);
const LinkedTicket = lazyPage(() => import("./Links").then((m) => ({ default: m.LinkedTicket })), null);

// Not `module: "ai"` as a whole: the links between tickets and tasks below are no AI.
function CopilotLauncher() {
  return hasModule(useMe(), "ai") ? <Launcher /> : null;
}
/** Top-bar button and ⌘J. Mounts the panel on first open and keeps it mounted, so the conversation survives navigation. */
function Launcher() {
  const me = useMe();
  const { open } = useCopilot();
  useEffect(() => copilot.bind(`${me.id}:${me.orgId}`), [me.id, me.orgId]); // a thread belongs to one workspace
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
      <IconButton label={t("Copilot")} keys="mod+j" onClick={() => copilot.toggle()} aria-expanded={open}><Sparkle size={16} /></IconButton>
      {mounted && <Suspense fallback={null}><Panel /></Suspense>}
    </>
  );
}

/** Quick actions in the side column of a ticket, task or project: each opens the copilot on that record. */
function CopilotRail({ entity, id }: PanelProps) {
  const me = useMe();
  if (!hasModule(me, "ai")) return null;
  const context = entity === "ticket" ? { ticketId: id } : entity === "task" ? { taskId: id } : { projectId: id };
  return (
    <section aria-label={t("Copilot")}>
      <p className="eyebrow mb-2.5 flex items-center gap-1.5"><Sparkle size={12} />{t("Copilot")}</p>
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
  commands: [{ label: () => t("Ask the copilot"), to: "?copilot=new", show: (me) => hasModule(me, "ai") }],
  // past conversations by title (RLS: only the caller's own)
  search: async (orgId, q) => {
    const { data } = await supabase.from("copilot_threads").select("id, title").eq("org_id", orgId)
      .ilike("title", `%${q.replace(/[\\%_]/g, "\\$&")}%`).order("updated_at", { ascending: false }).limit(3);
    return (data ?? []).map((x) => ({ label: x.title as string, hint: t("Copilot"), to: `?copilot=${x.id}` }));
  },
};
