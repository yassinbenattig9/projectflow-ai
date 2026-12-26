import { useQuery } from "@tanstack/react-query";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { must } from "../admin/kit";
import type { PlanKey } from "../billing/plans";
import type { ModuleKey } from "../modules";

export interface Company {
  id: string; name: string; created_at: string; plan: PlanKey; chosen_plan: PlanKey; status: "trialing" | "active" | "past_due" | "paused"; seats: number | null;
  trial_ends_at: string | null; period_end: string | null; paid_by_card: boolean; people: number; staff: number; people_cap: number | null; modules_off: ModuleKey[];
  suspended_at: string | null; suspended_reason: string | null; delete_after: string | null; admins: { name: string; email: string }[];
}
interface Use { used: number; limit: number | null }
export interface Detail {
  usage: Record<"seats" | "ai_actions" | "automation_runs" | "storage_bytes", Use>;
  log: { id: number; at: string; actor: string | null; action: "plan" | "trial" | "modules" | "suspended" | "reopened";
    detail: { plan?: PlanKey; seats?: number; until?: string; people?: number; off?: ModuleKey[]; reason?: string } }[];
}

/** null: not a super admin. "setup": one who must turn on two-step verification first. Postgres checks again on every call. */
export function usePlatformMe() {
  const { session } = useSession();
  return useQuery({
    queryKey: ["security", "platform", session?.user.id], enabled: !!session, staleTime: 300_000,
    queryFn: async () => { const { data, error } = await supabase.rpc("platform_me"); if (error) throw error; return data as "ok" | "setup" | null; },
  });
}
export const PAGE = 50;
export const useCompanies = (q: string, pages: number, enabled: boolean) => useQuery({
  queryKey: ["platform", "companies", q, pages], enabled, placeholderData: (old) => old,
  queryFn: async () => {
    const { data, count, error } = await supabase.rpc("platform_companies", { p_query: q }, { count: "exact" }).range(0, pages * PAGE - 1);
    if (error) throw error;
    return { rows: data as Company[], total: count ?? 0 };
  },
});
export const useCompany = (id: string) => useQuery({
  queryKey: ["platform", "company", id], queryFn: async () => (await must(supabase.rpc("platform_company", { p_org: id }))) as Detail,
});
