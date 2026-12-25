import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/supabase";

export interface JobRun { job: string; started_at: string | null; finished_at: string | null; last_success_at: string | null; duration_ms: number | null; failures: number; ok: boolean }
/** Staff also get the address, leads the background jobs (GET /v1/mail/status). */
export interface MailStatus { sending: boolean; receiving: boolean; address?: string; enabled?: boolean; jobs?: JobRun[] }
export const useMailStatus = (orgId: string) => useQuery({
  queryKey: ["email", "status", orgId], queryFn: () => api<MailStatus>(`/v1/mail/status?orgId=${orgId}`, undefined, "GET"), staleTime: 60_000,
});
