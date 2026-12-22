import { lazy, Suspense } from "react";
import { Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import type { Feature } from "../registry";
import { Stopwatch } from "./icons";
import { RunningTimerChip } from "./TimeTracker";

const TimePage = lazy(() => import("./TimePage"));
const staff = (me: { isStaff: boolean }) => me.isStaff;

export const feature: Feature = {
  routes: [{ path: "time", element: <Suspense fallback={<div className="grid h-40 place-items-center text-mute"><Spinner /></div>}><TimePage /></Suspense> }],
  topbar: [RunningTimerChip],
  nav: [{ to: "/app/time", label: () => t("Time"), icon: <Stopwatch size={16} />, order: 50, show: staff }],
  commands: [
    { label: () => t("Timesheet"), to: "/app/time", show: staff },
    { label: () => t("Request leave"), to: "/app/time?tab=leave&new=1", show: staff },
  ],
};
