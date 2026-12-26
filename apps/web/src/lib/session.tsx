import type { Session } from "@supabase/supabase-js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { supabase } from "./supabase";
import type { Membership, Profile } from "./types";

export interface Workspace extends Membership { orgName: string; modulesOff: string[] }
interface Ctx {
  session: Session | null;
  ready: boolean;
  /** Me in the workspace on screen. */
  me: (Profile & { membership: Membership; orgName: string; modulesOff: string[] }) | null;
  /** Every workspace I belong to, by name. */
  workspaces: Workspace[];
  /** Puts another of my workspaces on screen and remembers it on this device. The screens use useSwitchWorkspace (features/workspaces), which also leaves the current page. */
  switchTo: (orgId: string) => void;
  /** I belonged to a workspace on this device and now belong to none. */
  lostAccess: boolean;
  loadError: Error | null;
  signOut: () => Promise<void>;
}
const SessionContext = createContext<Ctx>({ session: null, ready: false, me: null, workspaces: [], switchTo: () => {}, lostAccess: false, loadError: null, signOut: async () => {} });

const storeKey = (uid: string) => `pf-workspace:${uid}`;
const remembered = (uid: string) => { try { return localStorage.getItem(storeKey(uid)); } catch { return null; } };
const remember = (uid: string, orgId: string) => { try { localStorage.setItem(storeKey(uid), orgId); } catch { /* private mode: lasts until the tab closes */ } };

/** The first wanted workspace I still belong to, else the first of my list. */
export const pickWorkspace = <T extends { org_id: string }>(mine: T[], wanted: (string | null | undefined)[]): T | null =>
  wanted.map((id) => mine.find((w) => w.org_id === id)).find(Boolean) ?? mine[0] ?? null;

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const qc = useQueryClient();

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true); });
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  const uid = session?.user.id;
  const { data, isPending, error } = useQuery({
    queryKey: ["me", uid],
    enabled: !!uid,
    // a role change or a removal reaches an open tab within a minute, or when the person comes back to it
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("memberships")
        .select("org_id, user_id, role, availability, capacity_points, organizations(name, modules_off), profiles!memberships_user_id_fkey(*)")
        .eq("user_id", uid!);
      if (error) throw error;
      const rows = data as unknown as (Membership & { organizations: { name: string; modules_off: string[] }; profiles: Profile })[];
      return {
        profile: rows[0]?.profiles ?? null,
        workspaces: rows.map(({ organizations, profiles: _p, ...m }): Workspace => ({ ...m, orgName: organizations.name, modulesOff: organizations.modules_off }))
          .sort((a, b) => a.orgName.localeCompare(b.orgName) || a.org_id.localeCompare(b.org_id)),
      };
    },
  });

  // `want`: just asked for (it may still be missing from the list, right after joining). `now`: on screen, so a new
  // membership or another tab's choice never moves this tab.
  const [sel, setSel] = useState<{ uid?: string; want?: string; now?: string }>({});
  const now = sel.uid === uid ? sel.now : undefined; // not the previous account's
  const stored = useMemo(() => (uid ? remembered(uid) : null), [uid]);
  const active = pickWorkspace(data?.workspaces ?? [], [sel.want, now, stored]);
  const activeId = active?.org_id;
  useEffect(() => {
    if (!uid || !activeId) return;
    setSel({ uid, now: activeId });
    remember(uid, activeId);
  }, [uid, activeId]);
  const switchTo = useCallback((orgId: string) => setSel((s) => ({ ...s, want: orgId })), []);

  const value = useMemo<Ctx>(() => {
    const { orgName, modulesOff, ...membership } = active ?? { orgName: "", modulesOff: [] };
    return {
      session,
      ready: ready && (!uid || !isPending),
      me: active && data?.profile ? { ...data.profile, membership: membership as Membership, orgName, modulesOff } : null,
      workspaces: data?.workspaces ?? [],
      switchTo,
      lostAccess: !!data && !active && !!(now ?? stored),
      loadError: data ? null : (error as Error | null), // a failed refresh keeps what is on screen
      signOut: async () => { await supabase.auth.signOut(); qc.clear(); },
    };
  }, [session, ready, uid, isPending, data, active, error, qc, switchTo, now, stored]);

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export const useSession = () => useContext(SessionContext);

/** Signed-in user; only call inside the authenticated app shell. */
export function useMe() {
  const { me } = useSession();
  if (!me) throw new Error("useMe outside authenticated area");
  const role = me.membership.role;
  return { ...me, orgId: me.membership.org_id, role, isStaff: role !== "requester", isLead: role === "manager" || role === "admin" };
}
