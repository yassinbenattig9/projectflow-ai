import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Avatar, DataState, Empty, Page, PageHeader, Segmented } from "../../components/ui";
import { Star } from "../../components/icons";
import { ago, ticketRef, usePeople } from "../../lib/data";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import { must } from "../admin/kit";

interface Report {
  closed: number; rated: number; avg: number | null; good: number;
  agents: { id: string | null; closed: number; rated: number; avg: number; good: number }[];
  ratings: { id: string; number: number; title: string; rating: number; comment: string | null; assignee_id: string | null; closed_at: string }[];
}
const share = (part: number, of: number) => (of ? (part / of).toLocaleString(locale(), { style: "percent" }) : "—");
const mark = (n: number | null) => (n == null ? "—" : `${Number(n).toLocaleString(locale(), { maximumFractionDigits: 1 })} / 5`);

export default function Satisfaction() {
  const me = useMe();
  const { data: people } = usePeople(me.orgId);
  const [days, setDays] = useState<"7" | "30" | "90" | "365">("30");
  const query = useQuery({
    queryKey: ["satisfaction", me.orgId, days], enabled: me.isStaff,
    queryFn: async () => (await must(supabase.rpc("satisfaction_report", { p_org: me.orgId, p_from: new Date(Date.now() - Number(days) * 86_400_000).toISOString(), p_to: new Date().toISOString() }))) as Report,
  });
  const name = (id: string | null) => (id ? people?.get(id)?.full_name ?? t("former member") : t("Unassigned"));
  if (!me.isStaff) return <Page><Empty title={t("This page is for the support team.")} action={<Link className="btn btn-ghost" to="/app/tickets">{t("Back to tickets")}</Link>} /></Page>;
  return (
    <Page>
      <PageHeader title={t("Satisfaction")} actions={<Segmented label={t("Period")} value={days} onChange={setDays} options={[{ id: "7", label: t("7 days") }, { id: "30", label: t("30 days") }, { id: "90", label: t("90 days") }, { id: "365", label: t("12 months") }]} />}>
        {me.isLead ? t("What requesters said about tickets closed in this period.") : t("What requesters said about your tickets closed in this period.")}
      </PageHeader>
      <DataState query={query} isEmpty={(r) => !r.rated} empty={<Empty title={t("No rating in this period")}>{t("Requesters rate a ticket when they confirm it is fixed.")}</Empty>}>
        {(r) => (
          <div className="space-y-6">
            <dl className="card grid grid-cols-3 divide-x divide-line text-center">
              {[[t("Average"), mark(r.avg)], [t("Rated 4 or 5"), share(r.good, r.rated)], [t("Answered"), `${share(r.rated, r.closed)} (${r.rated}/${r.closed})`]].map(([k, v]) => (
                <div key={k} className="px-2 py-4"><dt className="text-small text-mute">{k}</dt><dd className="mt-1 text-title tabular">{v}</dd></div>
              ))}
            </dl>
            {me.isLead && (
              <div className="card overflow-x-auto">
                <table className="w-full text-left text-body">
                  <thead className="border-b border-line text-small text-mute"><tr className="h-9"><th className="px-4 font-normal">{t("Agent")}</th><th className="px-3 text-right font-normal">{t("Average")}</th><th className="px-3 text-right font-normal">{t("Rated 4 or 5")}</th><th className="px-4 text-right font-normal">{t("Ratings")}</th></tr></thead>
                  <tbody>{r.agents.map((a) => (
                    <tr key={a.id ?? "none"} className="h-11 border-b border-line last:border-0"><td className="px-4"><span className="flex items-center gap-2"><Avatar name={name(a.id)} color={people?.get(a.id ?? "")?.avatar_color} size={22} />{name(a.id)}</span></td>
                      <td className="px-3 text-right tabular">{mark(a.avg)}</td><td className="px-3 text-right tabular">{share(a.good, a.rated)}</td><td className="px-4 text-right tabular">{a.rated}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            )}
            <section aria-label={t("Ratings")}>
              <ul className="card divide-y divide-line">
                {r.ratings.map((x) => (
                  <li key={x.id} className="px-4 py-3 text-body">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="inline-flex items-center gap-1 font-semibold tabular"><Star size={14} filled className="text-dot-queued" />{x.rating}<span className="sr-only">{t("out of 5")}</span></span>
                      <Link className="min-w-0 flex-1 truncate font-medium hover:underline" to={`/app/tickets/${x.id}`}><span className="font-normal text-mute tabular">{ticketRef(x.number)}</span> {x.title}</Link><span className="text-small text-mute">{name(x.assignee_id)} · {ago(x.closed_at)}</span></div>
                    {x.comment && <p className="mt-1 whitespace-pre-line text-reading">{x.comment}</p>}
                  </li>
                ))}
              </ul>
              {r.rated > r.ratings.length && <p className="mt-2 text-small text-mute">{t("The 100 most useful of {n}: those with a comment first.", { n: r.rated })}</p>}
            </section>
          </div>
        )}
      </DataState>
    </Page>
  );
}
