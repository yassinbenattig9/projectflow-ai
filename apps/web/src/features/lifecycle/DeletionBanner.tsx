import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { must } from "../admin/kit";

/** Tells everyone why nothing can be changed while a workspace waits to be deleted. */
export function DeletionBanner() {
  const me = useMe();
  const { data } = useQuery({
    queryKey: ["lifecycle", "deletion", me.orgId],
    staleTime: 60_000,
    queryFn: () => must(supabase.from("organizations").select("name, delete_after").eq("id", me.orgId).single()) as Promise<{ name: string; delete_after: string | null }>,
  });
  if (!data?.delete_after) return null;
  return (
    <p role="status" className="border-b border-line bg-bad-soft px-4 py-2.5 text-[14px] text-bad md:px-8">
      {t("This workspace is read-only and will be deleted on {date}.", { date: new Date(data.delete_after).toLocaleDateString(locale(), { dateStyle: "long" }) })}{" "}
      {me.role === "admin" && <Link className="underline" to="/app/settings/organization">{t("Restore it in the settings")}</Link>}
    </p>
  );
}
