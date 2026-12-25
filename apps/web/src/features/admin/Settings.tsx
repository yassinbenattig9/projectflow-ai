import clsx from "clsx";
import { Suspense, lazy } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { Empty, Page, PageHeader, Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { PageName } from "./kit";
import { ChevronLeft, ChevronRight } from "../work/icons";
import { FEATURES, type SettingsSection, type SettingsTab, type Viewer } from "../registry";

const lead = (me: Viewer) => me.isLead;
const admin = (me: Viewer) => me.role === "admin";

const SECTIONS: { id: SettingsSection; label: () => string }[] = [
  { id: "account", label: () => t("Your account") },
  { id: "workspace", label: () => t("Workspace") },
  { id: "desk", label: () => t("Service desk") },
  { id: "integrations", label: () => t("Integrations") },
  { id: "billing", label: () => t("Plan and usage") },
];

// Other features add theirs through `feature.settings` (features/registry.ts).
const TABS: SettingsTab[] = [
  { path: "profile", label: () => t("Profile"), section: "account", Component: lazy(() => import("./Profile")) },
  { path: "organization", label: () => t("Organization"), section: "workspace", Component: lazy(() => import("./Organization")), show: lead },
  { path: "members", label: () => t("Members"), section: "workspace", Component: lazy(() => import("./Members")), show: (me) => me.isStaff },
  { path: "teams", label: () => t("Teams"), section: "workspace", Component: lazy(() => import("./Teams")), show: lead },
  { path: "audit", label: () => t("Audit log"), section: "workspace", Component: lazy(() => import("./Audit")), show: admin },
  { path: "skills", label: () => t("Skills"), section: "desk", Component: lazy(() => import("./Skills")), show: lead },
  { path: "catalog", label: () => t("Service catalog"), section: "desk", Component: lazy(() => import("./Catalog")), show: lead },
  { path: "sla", label: () => t("SLA policies"), section: "desk", Component: lazy(() => import("./Sla")), show: lead },
  { path: "ai-usage", label: () => t("AI usage"), section: "billing", Component: lazy(() => import("./AiUsage")), show: admin },
  ...FEATURES.flatMap((f) => f.settings ?? []),
];
const can = (tab: SettingsTab, me: Viewer) => tab.show?.(me) ?? true;

// Pages with their own address that belong to the settings: the menu links to them. Labels and rights come from the feature that owns the page.
const PAGES: Record<string, SettingsSection> = { "/app/fields": "desk", "/app/email": "desk", "/app/automations": "desk", "/app/autopilot": "desk" };

const desktop = () => matchMedia("(min-width: 1024px)").matches;

/** /app/settings is the menu itself on a phone, and the first page beside the menu on a computer. */
export default function Settings() {
  const me = useMe();
  const { pathname } = useLocation();
  const path = pathname.replace(/^\/app\/settings\/?/, "").replace(/\/$/, "");
  const tab = TABS.find((x) => x.path === path);
  const pages = FEATURES.flatMap((f) => f.nav ?? []).filter((n) => n.to in PAGES && (n.show?.(me) ?? true));
  const groups = SECTIONS.map((s) => ({
    ...s, links: [...TABS.filter((x) => x.section === s.id && can(x, me)).map((x) => ({ to: `/app/settings/${x.path}`, label: x.label() })),
      ...pages.filter((n) => PAGES[n.to] === s.id).map((n) => ({ to: n.to, label: n.label() }))],
  })).filter((s) => s.links.length);
  if (!path && desktop()) return <Navigate to="/app/settings/profile" replace />;
  return (
    <Page wide>
      <div className="grid grid-cols-1 lg:grid-cols-[200px_minmax(0,1fr)] lg:gap-10">
        <nav aria-label={t("Settings sections")} className={clsx("lg:block", path && "hidden")}>
          {!path && <PageHeader title={t("Settings")} />}
          <div className="space-y-5 lg:sticky lg:top-[calc(var(--spacing-topbar)+1rem)] lg:max-h-[calc(100svh-var(--spacing-topbar)-2rem)] lg:overflow-y-auto lg:pt-1">
            {groups.map((g) => (
              <div key={g.id}>
                <h2 id={`settings-${g.id}`} className="mb-1 px-1 text-small font-medium text-mute lg:px-3">{g.label()}</h2>
                <ul aria-labelledby={`settings-${g.id}`} className="overflow-hidden rounded-xl border border-line bg-surface max-lg:divide-y max-lg:divide-line lg:space-y-0.5 lg:rounded-none lg:border-0 lg:bg-transparent">
                  {g.links.map((x) => (
                    <li key={x.to}>
                      <NavLink to={x.to} className={({ isActive }) => clsx("flex min-h-12 items-center justify-between gap-3 px-4 text-body lg:min-h-8 lg:rounded-lg lg:px-3",
                        isActive ? "bg-fg/[.08] font-semibold" : "hover:bg-fg/[.05] lg:text-mute lg:hover:text-fg")}>
                        {x.label}<span className="text-mute lg:hidden" aria-hidden><ChevronRight size={15} /></span>
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </nav>
        {path && (
          <div className="min-w-0">
            <Link to="/app/settings" className="-ml-1 inline-flex min-h-11 items-center gap-1 text-body text-mute hover:text-fg lg:hidden"><ChevronLeft size={15} />{t("Settings")}</Link>
            {tab && <PageHeader title={tab.label()} />}
            <Suspense fallback={<div className="grid place-items-center py-20 text-mute"><Spinner size={18} /></div>}>
              <Routes>
                {TABS.map((x) => (
                  <Route key={x.path} path={x.path} element={can(x, me) ? <PageName value={x.label()}><x.Component /></PageName>
                    : <Empty title={t("You don’t have access to this page")}>{t("Ask an admin of {org} if you need access.", { org: me.orgName })}</Empty>} />
                ))}
                <Route path="*" element={<Navigate to="/app/settings" replace />} />
              </Routes>
            </Suspense>
          </div>
        )}
      </div>
    </Page>
  );
}
