import { lazy, Suspense, type ReactNode } from "react";
import { Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import type { Feature } from "../registry";
import { Bolt } from "./ui";

const Automations = lazy(() => import("./Automations"));
const Builder = lazy(() => import("./Builder"));
const staff = (me: { isStaff: boolean }) => me.isStaff;
const wait = (x: ReactNode) => <Suspense fallback={<div className="grid h-40 place-items-center text-mute"><Spinner /></div>}>{x}</Suspense>;

export const feature: Feature = {
  routes: [
    { path: "automations", element: wait(<Automations />) },
    { path: "automations/:id", element: wait(<Builder />) },
  ],
  nav: [{ to: "/app/automations", label: () => t("Automations"), icon: <Bolt size={16} />, order: 85, section: "admin", show: staff }],
  commands: [
    { label: () => t("Automations"), to: "/app/automations", show: staff },
    { label: () => t("New automation"), to: "/app/automations/new", show: (me) => me.isLead },
    { label: () => t("Automations: run log"), to: "/app/automations?tab=log", show: staff },
  ],
};
