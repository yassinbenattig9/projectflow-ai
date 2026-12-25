import { lazyPage } from "../../lib/lazyPage";
import { t } from "../../lib/prefs";
import type { Feature } from "../registry";

const Satisfaction = lazyPage(() => import("./Satisfaction"));
const staff = (me: { isStaff: boolean }) => me.isStaff;

export const feature: Feature = {
  routes: [{ path: "tickets/satisfaction", element: <Satisfaction /> }],
  settings: [
    { path: "canned-replies", label: () => t("Canned replies"), section: "desk", show: staff, Component: lazyPage(() => import("./CannedSettings")) },
    { path: "statuses", label: () => t("Ticket statuses"), section: "desk", show: (me) => me.isLead, Component: lazyPage(() => import("./StatusSettings")) },
  ],
  commands: [
    { label: () => t("Satisfaction"), to: "/app/tickets/satisfaction", show: staff },
    { label: () => t("Late tickets"), to: "/app/tickets?view=open&due=late", show: staff },
    { label: () => t("Canned replies"), to: "/app/settings/canned-replies", show: staff },
  ],
};
