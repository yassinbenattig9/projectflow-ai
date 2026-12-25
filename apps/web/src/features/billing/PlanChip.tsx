import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { must, plural } from "../admin/kit";
import { daysLeft } from "./labels";

/** Top bar, admins only: the last 5 days of the trial, or a payment that failed. Silent otherwise. */
export default function PlanChip() {
  const me = useMe();
  return me.role === "admin" ? <Chip orgId={me.orgId} /> : null;
}

function Chip({ orgId }: { orgId: string }) {
  const { data } = useQuery({
    queryKey: ["billing", "chip", orgId],
    staleTime: 600_000,
    queryFn: async () => (await must(supabase.from("subscriptions").select("status, trial_ends_at").eq("org_id", orgId).maybeSingle())) as { status: string; trial_ends_at: string | null } | null,
  });
  const n = data?.status === "trialing" && data.trial_ends_at ? daysLeft(data.trial_ends_at) : 0;
  const failed = data?.status === "past_due";
  if (!failed && (n < 1 || n > 5)) return null;
  return (
    <Link to="/app/settings/plan" className={`flex h-8 items-center whitespace-nowrap rounded-full border px-3 text-[13px] ${failed ? "border-bad/50 bg-bad-soft text-bad" : "border-line bg-surface hover:border-line-strong"}`}>
      {failed ? t("Payment failed") : plural(n, t("Trial: {n} day left", { n }), t("Trial: {n} days left", { n }))}
    </Link>
  );
}
