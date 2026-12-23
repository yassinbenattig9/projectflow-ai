import { useQuery } from "@tanstack/react-query";
import { ErrorNote } from "../../components/ui";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { api } from "../../lib/supabase";
import { Section } from "./kit";

interface Usage {
  users: { user_id: string; full_name: string | null; ai: number; copilot: number }[];
  limits: { kind: "ai" | "copilot"; per_day: number | null; global_per_day: number | null; global_used: number; global_remaining: number | null }[];
}

/** Admins: today's AI calls per member and the global daily budget left (limits are counted by the API in Postgres). */
export default function AiUsage() {
  const me = useMe();
  const { data, error } = useQuery({
    queryKey: ["admin", "ai-usage", me.orgId],
    queryFn: () => api<Usage>(`/v1/admin/ai-usage?orgId=${me.orgId}`, undefined, "GET"),
    refetchInterval: 60_000,
  });
  if (error) return <ErrorNote error={error} />;
  if (!data) return <div className="skeleton h-64" />;
  const n = (x: number | null) => (x == null ? "—" : x.toLocaleString(locale()));
  const label = (k: string) => (k === "copilot" ? t("Copilot turns") : t("AI requests"));
  const perDay = (k: string) => data.limits.find((l) => l.kind === k)?.per_day ?? null;

  return (
    <div className="space-y-6">
      <Section title={t("AI budget today")} hint={t("Shared by every workspace on this server. Resets at midnight UTC.")}>
        <dl className="grid gap-4 sm:grid-cols-2">
          {data.limits.map((l) => (
            <div key={l.kind} className="rounded-[10px] border border-line p-4">
              <dt className="text-[13px] text-mute">{label(l.kind)}</dt>
              <dd className="mt-1 text-[22px] font-medium tabular">{n(l.global_remaining)}</dd>
              <dd className="text-[13px] text-mute">{t("left of {n}", { n: n(l.global_per_day) })}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section title={t("Usage by member today")} hint={t("Each person can make {ai} AI requests and {copilot} copilot turns a day.", { ai: n(perDay("ai")), copilot: n(perDay("copilot")) })}>
        {data.users.length === 0 ? <p className="text-[14px] text-mute">{t("No AI use yet today.")}</p> : (
          <div className="-mx-5 overflow-x-auto md:-mx-6">
            <table className="w-full min-w-[420px] text-left text-[14px]">
              <caption className="sr-only">{t("AI requests and copilot turns per member today")}</caption>
              <thead className="border-y border-line text-[12.5px] text-mute">
                <tr>
                  <th scope="col" className="px-5 py-2.5 font-normal md:px-6">{t("Member")}</th>
                  <th scope="col" className="px-3 py-2.5 text-right font-normal">{t("AI requests")}</th>
                  <th scope="col" className="px-5 py-2.5 text-right font-normal md:px-6">{t("Copilot turns")}</th>
                </tr>
              </thead>
              <tbody>
                {data.users.map((u) => (
                  <tr key={u.user_id} className="border-b border-line last:border-0">
                    <th scope="row" className="px-5 py-2.5 font-normal md:px-6">{u.full_name ?? "—"}</th>
                    <td className="px-3 py-2.5 text-right tabular">{n(u.ai)}</td>
                    <td className="px-5 py-2.5 text-right tabular md:px-6">{n(u.copilot)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}
