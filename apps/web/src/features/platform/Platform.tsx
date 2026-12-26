import { useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { ChevronRight } from "../work/icons";
import { Logo, Search } from "../../components/icons";
import { Button, Empty, Page, PageHeader, PrefsSwitch, QueryError, Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useSession } from "../../lib/session";
import { plural } from "../admin/kit";
import { count, day, daysLeft, planName } from "../billing/labels";
import { MODULES } from "../modules";
import { SecurityGate } from "../security/Gate";
import { Enrol } from "../security/TwoFactor";
import { CompanyDialog } from "./CompanyDialog";
import { PAGE, useCompanies, usePlatformMe, type Company } from "./data";

/** /platform: every company on ProjectFlow, for the people who run it. */
export default function Platform() {
  const { session, ready } = useSession();
  if (!ready) return <Wait />;
  if (!session) return <Navigate to="/login" replace state={{ from: "/platform" }} />;
  return <SecurityGate><Door /></SecurityGate>;
}
const Wait = () => <div className="grid min-h-[60vh] place-items-center text-mute"><Spinner size={18} /></div>;

function Door() {
  const me = usePlatformMe();
  const [enrolling, setEnrolling] = useState(false); // until the recovery codes are saved, although the door opens before that
  if (me.isPending) return <Wait />;
  if (me.error) return <Page><QueryError error={me.error} onRetry={() => void me.refetch()} /></Page>;
  if (!me.data) return <Navigate to="/app" replace />;
  if (me.data === "setup" && !enrolling) setEnrolling(true);
  return (
    <div className="min-h-[100svh] bg-paper">
      <header className="flex h-12 items-center justify-between gap-3 border-b border-line px-4 md:px-8">
        <span className="inline-flex items-center gap-2 font-semibold"><Logo size={20} /><span className="max-sm:sr-only">ProjectFlow</span> <span className="whitespace-nowrap font-normal text-mute">{t("Super admin")}</span></span>
        <span className="flex items-center gap-3"><Link to="/app" className="whitespace-nowrap text-body text-mute hover:text-fg">{t("Back to the app")}</Link><PrefsSwitch /></span>
      </header>
      <main>
        {enrolling ? (
          <div className="mx-auto max-w-[440px] px-6 py-12">
            <h1 className="text-title">{t("Set up two-step verification")}</h1>
            <p className="mb-8 mt-2 text-mute">{t("This area changes every company's plan and access, so a password alone isn't enough here.")}</p>
            <Enrol onDone={() => setEnrolling(false)} />
          </div>
        ) : <Companies />}
      </main>
    </div>
  );
}

function Companies() {
  const [q, setQ] = useState("");
  const [pages, setPages] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useCompanies(q.trim(), pages, true);
  const rows = list.data?.rows ?? [], open = rows.find((c) => c.id === openId);
  return (
    <Page>
      <PageHeader title={t("Companies")}>{t("Plans, trials, modules and access. You never see a company's tickets or files here.")}</PageHeader>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <span className="relative w-full sm:w-80">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-mute" />
          <input type="search" className="field !pl-9" value={q} onChange={(e) => { setQ(e.target.value); setPages(1); }} aria-label={t("Search companies")} placeholder={t("Company or admin's email")} />
        </span>
        {list.data && <span role="status" className="text-body text-mute">{plural(list.data.total, t("{n} company", { n: count(list.data.total) }), t("{n} companies", { n: count(list.data.total) }))}</span>}
      </div>
      {list.error ? <QueryError error={list.error} onRetry={() => void list.refetch()} />
        : !list.data ? <div className="skeleton h-64" />
        : !rows.length ? <Empty title={t("No company matches")}>{t("Try part of its name, or the email of one of its admins.")}</Empty>
        : (
          <ul className="overflow-hidden rounded-xl border border-line bg-surface divide-y divide-line">
            {rows.map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => setOpenId(c.id)}
                  className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-fg/[.04] md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_7rem_8rem_auto]">
                  <span className="min-w-0"><span className="flex items-center gap-2"><span className="truncate font-medium">{c.name}</span><State c={c} /></span>
                    <span className="block truncate text-small text-mute">{c.admins.map((a) => a.email).join(", ") || t("No admin")}</span></span>
                  <span className="max-md:col-start-1 max-md:text-small max-md:text-mute">{planText(c)}</span>
                  <span className="tabular max-md:hidden">{peopleText(c)}</span>
                  <span className="text-mute max-md:hidden">{c.modules_off.length ? t("{n} of {total} modules", { n: MODULES.length - c.modules_off.length, total: MODULES.length }) : t("All modules")}</span>
                  <span aria-hidden className="text-mute max-md:col-start-2 max-md:row-span-2 max-md:row-start-1"><ChevronRight size={15} /></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      {rows.length === pages * PAGE && rows.length < (list.data?.total ?? 0) && <Button variant="ghost" className="mt-4" loading={list.isFetching} onClick={() => setPages(pages + 1)}>{t("Show more")}</Button>}
      {open && <CompanyDialog key={open.id} company={open} onClose={() => setOpenId(null)} />}
    </Page>
  );
}

const State = ({ c }: { c: Company }) => (c.suspended_at || c.delete_after
  ? <span className="shrink-0 rounded-full bg-bad-soft px-2 py-0.5 text-micro font-medium text-bad">{c.suspended_at ? t("Suspended") : t("Being deleted")}</span> : null);

const peopleText = (c: Company) => (c.status === "trialing" && c.people_cap ? t("{x} of {y}", { x: count(c.people), y: count(c.people_cap) }) : count(c.people)) + " " + (c.people === 1 && !c.people_cap ? t("person") : t("people"));

export function planText(c: Company) {
  const left = c.status === "trialing" && c.trial_ends_at ? daysLeft(c.trial_ends_at) : 0;
  if (left) return plural(left, t("Trial: {n} day left", { n: left }), t("Trial: {n} days left", { n: left }));
  if (c.status === "trialing") return t("Free, trial ended");
  if (c.status === "past_due") return t("{plan}, payment failed", { plan: planName(c.chosen_plan) });
  if (c.status === "paused") return t("{plan}, unpaid", { plan: planName(c.chosen_plan) });
  return [planName(c.plan), c.seats && plural(c.seats, t("{n} seat", { n: count(c.seats) }), t("{n} seats", { n: count(c.seats) })), c.plan !== "free" && c.period_end && !c.paid_by_card && t("until {date}", { date: day(c.period_end) })].filter(Boolean).join(", ");
}
