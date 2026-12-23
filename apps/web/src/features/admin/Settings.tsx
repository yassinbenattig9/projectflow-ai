import clsx from "clsx";
import { Suspense, lazy, type ReactNode } from "react";
import { Navigate, NavLink, Route, Routes } from "react-router-dom";
import { Empty, Page, PageHeader, Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";

const Profile = lazy(() => import("./Profile"));
const Organization = lazy(() => import("./Organization"));
const Members = lazy(() => import("./Members"));
const Teams = lazy(() => import("./Teams"));
const Skills = lazy(() => import("./Skills"));
const Catalog = lazy(() => import("./Catalog"));
const Sla = lazy(() => import("./Sla"));
const Audit = lazy(() => import("./Audit"));
const AiUsage = lazy(() => import("./AiUsage"));

type Me = ReturnType<typeof useMe>;
const TABS: { path: string; label: () => string; el: ReactNode; can: (me: Me) => boolean }[] = [
  { path: "profile", label: () => t("Profile"), el: <Profile />, can: () => true },
  { path: "organization", label: () => t("Organization"), el: <Organization />, can: (me) => me.isLead },
  { path: "members", label: () => t("Members"), el: <Members />, can: (me) => me.isStaff },
  { path: "teams", label: () => t("Teams"), el: <Teams />, can: (me) => me.isLead },
  { path: "skills", label: () => t("Skills"), el: <Skills />, can: (me) => me.isLead },
  { path: "catalog", label: () => t("Service catalog"), el: <Catalog />, can: (me) => me.isLead },
  { path: "sla", label: () => t("SLA policies"), el: <Sla />, can: (me) => me.isLead },
  { path: "audit", label: () => t("Audit log"), el: <Audit />, can: (me) => me.role === "admin" },
  { path: "ai-usage", label: () => t("AI usage"), el: <AiUsage />, can: (me) => me.role === "admin" },
];

export default function Settings() {
  const me = useMe();
  const tabs = TABS.filter((x) => x.can(me));
  return (
    <Page wide>
      <PageHeader eyebrow={me.orgName} title={t("Settings for")} accent={t("your workspace.")} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-10">
        <nav aria-label={t("Settings sections")} className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none] lg:mx-0 lg:overflow-visible lg:px-0">
          <ul className="flex gap-1 lg:sticky lg:top-20 lg:flex-col">
            {tabs.map((x) => (
              <li key={x.path}>
                <NavLink to={`/app/settings/${x.path}`} className={({ isActive }) => clsx("block whitespace-nowrap rounded-[10px] px-3 py-2 text-[14px] transition-colors",
                  isActive ? "bg-ink font-medium text-on-ink" : "text-mute hover:bg-fg/[.05] hover:text-fg")}>
                  {x.label()}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0">
          <Suspense fallback={<div className="grid place-items-center py-20 text-mute"><Spinner size={18} /></div>}>
            <Routes>
              <Route index element={<Navigate to="/app/settings/profile" replace />} />
              {TABS.map((x) => (
                <Route key={x.path} path={x.path} element={x.can(me) ? x.el
                  : <Empty title={t("You don’t have access to this page")}>{t("Ask an admin of {org} if you need access.", { org: me.orgName })}</Empty>} />
              ))}
              <Route path="*" element={<Navigate to="/app/settings/profile" replace />} />
            </Routes>
          </Suspense>
        </div>
      </div>
    </Page>
  );
}
