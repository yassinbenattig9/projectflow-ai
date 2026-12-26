import { lazy, Suspense } from "react";
import { Sparkle } from "../../components/icons";
import { Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import type { Feature } from "../registry";
import { AutopilotPanel } from "./Panel";

const Settings = lazy(() => import("./Settings"));
const lead = (me: { isLead: boolean }) => me.isLead;

export const feature: Feature = {
  module: "ai",
  routes: [{ path: "autopilot", element: <Suspense fallback={<div className="grid h-40 place-items-center text-mute"><Spinner /></div>}><Settings /></Suspense> }],
  nav: [{ to: "/app/autopilot", label: () => t("Autopilot"), icon: <Sparkle size={16} />, order: 88, section: "admin", show: lead }],
  panels: [{ entity: ["ticket"], where: "rail", Component: AutopilotPanel }],
  commands: [{ label: () => t("Autopilot settings"), to: "/app/autopilot", show: lead }],
};
