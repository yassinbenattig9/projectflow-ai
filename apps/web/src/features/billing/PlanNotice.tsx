import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { must } from "../admin/kit";
import { planName } from "./labels";
import { PLANS, type FeatureKey } from "./plans";

/** On a page the workspace's plan doesn't include: says so. Postgres does the refusing. */
export function PlanNotice({ feature }: { feature: FeatureKey }) {
  const me = useMe();
  const { data } = useQuery({
    queryKey: ["billing", "features", me.orgId],
    staleTime: 300_000,
    queryFn: async () => (await must(supabase.rpc("plan_features", { p_org: me.orgId }))) as FeatureKey[],
  });
  if (!data || data.includes(feature)) return null;
  return (
    <p role="note" className="mb-4 rounded-[10px] border border-line bg-surface px-4 py-3 text-[14px]">
      {t("This is part of the {plan} plan. What you already set up is kept.", { plan: planName(PLANS.find((p) => p.features.includes(feature))!.key) })}{" "}
      {me.role === "admin" ? <Link className="underline" to="/app/settings/plan">{t("See plans")}</Link> : t("Ask an admin to upgrade.")}
    </p>
  );
}
