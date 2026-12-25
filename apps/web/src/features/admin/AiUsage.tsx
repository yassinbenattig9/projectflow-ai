import { useQuery } from "@tanstack/react-query";
import { QueryError } from "../../components/ui";
import { usePeople } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { Section, must } from "./kit";

const APP = "00000000-0000-0000-0000-000000000000"; // consume_quota's subject for work nobody asked for by hand

/** Admins: who used the workspace's AI actions this month. The limit and the cap are in Plan & usage. */
export default function AiUsage() {
  const me = useMe();
  const people = usePeople(me.orgId);
  const { data, error, refetch } = useQuery({
    queryKey: ["admin", "ai-usage", me.orgId],
    queryFn: async () => (await must(supabase.from("org_usage").select("subject, used").eq("org_id", me.orgId).eq("key", "ai_actions")
      .eq("month", `${new Date().toISOString().slice(0, 7)}-01`).order("used", { ascending: false }))) as { subject: string; used: number }[],
    refetchInterval: 60_000,
  });
  if (error || people.error) return <QueryError error={error ?? people.error} onRetry={() => { void refetch(); void people.refetch(); }} />;
  if (!data || !people.data) return <div className="skeleton h-64" />;
  const name = (id: string) => (id === APP ? t("Automatic (emails and Autopilot)") : people.data.get(id)?.full_name ?? t("Former member"));
  return (
    <Section title={t("AI actions by member this month")} hint={t("One suggestion, summary, draft or copilot message is one action.")}>
      {data.length === 0 ? <p className="text-[14px] text-mute">{t("No AI use yet this month.")}</p> : (
        <table className="w-full text-left text-[14px]">
          <thead className="border-b border-line text-[12.5px] text-mute">
            <tr><th scope="col" className="py-2.5 font-normal">{t("Member")}</th><th scope="col" className="py-2.5 text-right font-normal">{t("AI actions")}</th></tr>
          </thead>
          <tbody>
            {data.map((u) => (
              <tr key={u.subject} className="border-b border-line last:border-0">
                <th scope="row" className="py-2.5 font-normal">{name(u.subject)}</th>
                <td className="py-2.5 text-right tabular">{u.used.toLocaleString(locale())}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}
