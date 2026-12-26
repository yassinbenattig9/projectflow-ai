import { t } from "../../lib/prefs";
import type { Feature } from "../registry";
import { lazyPage } from "../../lib/lazyPage";
import { Stopwatch } from "./icons";

const TimePage = lazyPage(() => import("./TimePage"));
const RunningTimerChip = lazyPage(() => import("./TimeTracker").then((m) => ({ default: m.RunningTimerChip })), null);
const staff = (me: { isStaff: boolean }) => me.isStaff;

export const feature: Feature = {
  module: "time",
  routes: [{ path: "time", element: <TimePage /> }],
  topbar: [RunningTimerChip],
  nav: [{ to: "/app/time", label: () => t("Time"), icon: <Stopwatch size={16} />, order: 50, show: staff }],
  commands: [
    { label: () => t("Timesheet"), to: "/app/time", show: staff },
    { label: () => t("Request leave"), to: "/app/time?tab=leave&new=1", show: staff },
  ],
};
