import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Button, ErrorNote } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useSession } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { must } from "../admin/kit";

/** On /start: workspaces open to everyone with my verified email domain. Nothing when there is none. */
export function JoinByDomain() {
  const { session, switchTo } = useSession();
  const qc = useQueryClient(), nav = useNavigate();
  const { data } = useQuery({
    queryKey: ["domain-workspaces", session?.user.id], enabled: !!session,
    queryFn: async () => (await must(supabase.rpc("domain_workspaces"))) as { org_id: string; name: string }[],
  });
  const join = useMutation({
    mutationFn: async (org: string) => (await must(supabase.rpc("domain_join", { p_org: org }))) as string,
    onSuccess: async (org) => { await qc.invalidateQueries({ queryKey: ["me"] }); switchTo(org); nav("/app", { replace: true }); },
  });
  if (!data?.length) return null;
  return (
    <section className="card mb-8 p-5" aria-labelledby="jd-title">
      <h2 id="jd-title" className="text-[17px] font-medium tracking-[-0.02em]">{t("Your company is already here")}</h2>
      <p className="mt-1 text-[13.5px] text-mute">{t("You can join with {email}. You'll be able to send requests; an admin can give you more access.", { email: session?.user.email ?? "" })}</p>
      <ul className="mt-3 divide-y divide-line">
        {data.map((w) => (
          <li key={w.org_id} className="flex items-center justify-between gap-3 py-2.5">
            <span className="min-w-0 truncate text-[15px] font-medium">{w.name}</span>
            <Button size="sm" loading={join.isPending && join.variables === w.org_id} onClick={() => join.mutate(w.org_id)} aria-label={t("Join {org}", { org: w.name })}>{t("Join")}</Button>
          </li>
        ))}
      </ul>
      <ErrorNote error={join.error} />
    </section>
  );
}
