import { lazy, Suspense } from "react";
import { Chart } from "../../components/icons";
import { Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import type { Feature } from "../registry";

const Reports = lazy(() => import("./Reports"));
const staff = (me: { isStaff: boolean }) => me.isStaff;
const lead = (me: { isLead: boolean }) => me.isLead;

export const feature: Feature = {
  routes: [{ path: "reports", element: <Suspense fallback={<div className="grid h-40 place-items-center text-mute"><Spinner /></div>}><Reports /></Suspense> }],
  nav: [{ to: "/app/reports", label: () => t("Reports"), icon: <Chart size={16} />, order: 60, show: staff }],
  commands: [
    { label: () => t("Reports overview"), to: "/app/reports", show: staff },
    { label: () => t("Service desk report"), to: "/app/reports?r=desk", show: staff },
    { label: () => t("Agent leaderboard"), to: "/app/reports?r=agents", show: lead },
    { label: () => t("Projects report"), to: "/app/reports?r=projects", show: staff },
    { label: () => t("Time report"), to: "/app/reports?r=time", show: staff },
    { label: () => t("Ticket arrivals heatmap"), to: "/app/reports?r=heatmap", show: staff },
  ],
};
