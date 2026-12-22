import type { Session } from "@supabase/supabase-js";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { supabase } from "./supabase";
import type { Membership, Profile } from "./types";

interface Ctx {
  session: Session | null;
  ready: boolean;
  me: (Profile & { membership: Membership; orgName: string }) | null;
  loadError: Error | null;
  signOut: () => Promise<void>;
}
const SessionContext = createContext<Ctx>({ session: null, ready: false, me: null, loadError: null, signOut: async () => {} });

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
  const { data: me, isPending, error } = useQuery({
    queryKey: ["me", uid],
    enabled: !!uid,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("memberships")
        .select("org_id, user_id, role, availability, capacity_points, organizations(name), profiles!memberships_user_id_fkey(*)")
        .eq("user_id", uid!)
        .order("org_id")
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const { organizations, profiles, ...membership } = data as unknown as Membership & { organizations: { name: string }; profiles: Profile };
      return { ...profiles, membership, orgName: organizations.name };
    },
  });

  const value = useMemo<Ctx>(() => ({
    session,
    ready: ready && (!uid || !isPending),
    me: me ?? null,
    loadError: error as Error | null,
    signOut: async () => { await supabase.auth.signOut(); qc.clear(); },
  }), [session, ready, uid, isPending, me, error, qc]);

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
