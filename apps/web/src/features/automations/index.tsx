import { t } from "../../lib/prefs";
import type { Feature } from "../registry";
import { lazyPage } from "../../lib/lazyPage";
import { Bolt } from "./ui";

const Automations = lazyPage(() => import("./Automations"));
const Builder = lazyPage(() => import("./Builder"));
const staff = (me: { isStaff: boolean }) => me.isStaff;

export const feature: Feature = {
  module: "automations",
  routes: [
    { path: "automations", element: <Automations /> },
    { path: "automations/:id", element: <Builder /> },
  ],
  nav: [{ to: "/app/automations", label: () => t("Automations"), icon: <Bolt size={16} />, order: 85, section: "admin", show: staff }],
  commands: [
    { label: () => t("Automations"), to: "/app/automations", show: staff },
    { label: () => t("New automation"), to: "/app/automations/new", show: (me) => me.isLead },
    { label: () => t("Automations: run log"), to: "/app/automations?tab=log", show: staff },
  ],
};
