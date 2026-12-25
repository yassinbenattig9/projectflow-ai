import { lazyPage } from "../../lib/lazyPage";
import { t } from "../../lib/prefs";
import type { Feature, Viewer } from "../registry";

const PlanPage = lazyPage(() => import("./PlanPage"));
const PlanChip = lazyPage(() => import("./PlanChip"), null);
const admin = (me: Viewer) => me.role === "admin";

export const feature: Feature = {
  settings: [{ path: "plan", section: "billing", label: () => t("Plan & usage"), show: admin, Component: PlanPage }],
  topbar: [PlanChip],
  commands: [{ label: () => t("Plan & usage"), to: "/app/settings/plan", show: admin }],
};
