import { useQuery } from "@tanstack/react-query";
import { startTransition, useEffect } from "react";
import { useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { useToast } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe, useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";

/** Show another of my workspaces, on its overview unless told otherwise: the page on screen belongs to the one we leave. */
export function useSwitchWorkspace() {
  const { switchTo } = useSession();
  const nav = useNavigate();
  // one transition, so the old page never renders inside the new workspace
  return (orgId: string, to = "/app") => startTransition(() => { switchTo(orgId); nav(to); });
}

/** Unread notifications per workspace. Refreshed with the bell: Layout invalidates ["notifications", me.id]. */
export function useUnread(): Map<string, number> {
  const me = useMe();
  const { data } = useQuery({
    queryKey: ["notifications", me.id, "unread"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("unread_by_org");
      if (error) throw error;
      return new Map((data as { org_id: string; unread: number }[]).map((r) => [r.org_id, r.unread]));
    },
  });
  return data ?? new Map();
}

/** Why I can't create a workspace now (an English message for t()), or null when I can. Undefined while asking. */
export function useCreationBlocked(enabled = true) {
  const { session } = useSession();
  return useQuery({
    queryKey: ["workspace-blocked", session?.user.id],
    enabled: enabled && !!session,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("workspace_creation_blocked");
      if (error) throw error;
      return data as string | null;
    },
  });
}

const UUID = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const PAGE = new RegExp(`^/app/(tickets|projects)/(${UUID})(?:/|$)`, "i"), ID = new RegExp(`^${UUID}$`, "i");
/** The ticket, project or task a URL points at. */
export function linkTarget(pathname: string, search: string): { table: "tickets" | "projects" | "tasks"; id: string } | null {
  const [, table, id] = pathname.match(PAGE) ?? [];
  if (table && id) return { table: table.toLowerCase() as "tickets" | "projects", id };
  const task = new URLSearchParams(search).get("task");
  return task && ID.test(task) ? { table: "tasks", id: task } : null;
}

/**
 * A link from an email, a colleague or the browser history can point into another of my workspaces: switch to it.
 * True while the page must wait, else it would open with the wrong people and catalogue.
 */
export function useFollowLink(): boolean {
  const me = useMe();
  const { workspaces, switchTo } = useSession();
  const toast = useToast();
  const loc = useLocation();
  // PUSH is a click inside the app, which only links to the workspace on screen
  const outside = useNavigationType() !== "PUSH" && workspaces.length > 1;
  const target = outside ? linkTarget(loc.pathname, loc.search) : null;
  const { data: org, isLoading } = useQuery({
    queryKey: ["link-org", target?.table, target?.id],
    enabled: !!target,
    staleTime: Infinity,
    queryFn: async () => {
      const { data, error } = await supabase.from(target!.table).select("org_id").eq("id", target!.id).maybeSingle();
      if (error) throw error;
      return (data?.org_id as string | undefined) ?? null; // not mine to see: the page says so itself
    },
  });
  const other = target && org && org !== me.orgId ? workspaces.find((w) => w.org_id === org) : undefined;
  useEffect(() => {
    if (!other) return;
    switchTo(other.org_id);
    toast(t("Switched to {name}", { name: other.orgName }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [other?.org_id]);
  return isLoading || !!other;
}
