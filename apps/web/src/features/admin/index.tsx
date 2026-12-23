import { t } from "../../lib/prefs";
import type { Feature, Viewer } from "../registry";
import { lazyPage } from "../../lib/lazyPage";
import { Gear } from "./kit";

const Settings = lazyPage(() => import("./Settings"));
const Invite = lazyPage(() => import("./AuthPages").then((m) => ({ default: m.Invite })));
const Signup = lazyPage(() => import("./AuthPages").then((m) => ({ default: m.Signup })));
const Forgot = lazyPage(() => import("./AuthPages").then((m) => ({ default: m.ForgotPassword })));
const Reset = lazyPage(() => import("./AuthPages").then((m) => ({ default: m.ResetPassword })));

const lead = (me: Viewer) => me.isLead;

export const feature: Feature = {
  routes: [{ path: "settings/*", element: <Settings /> }],
  publicRoutes: [
    { path: "invite/:token", element: <Invite /> },
    { path: "signup", element: <Signup /> },
    { path: "forgot-password", element: <Forgot /> },
    { path: "reset-password", element: <Reset /> },
  ],
  nav: [{ to: "/app/settings", label: () => t("Settings"), icon: <Gear />, order: 90, section: "admin" }],
  commands: [
    { label: () => t("Settings: profile"), to: "/app/settings/profile" },
    { label: () => t("Settings: organization"), to: "/app/settings/organization", show: lead },
    { label: () => t("Settings: members and invitations"), to: "/app/settings/members", show: lead },
    { label: () => t("Settings: members"), to: "/app/settings/members", show: (me) => me.isStaff && !me.isLead },
    { label: () => t("Settings: teams"), to: "/app/settings/teams", show: lead },
    { label: () => t("Settings: skills matrix"), to: "/app/settings/skills", show: lead },
    { label: () => t("Settings: service catalog"), to: "/app/settings/catalog", show: lead },
    { label: () => t("Settings: SLA policies"), to: "/app/settings/sla", show: lead },
    { label: () => t("Settings: audit log"), to: "/app/settings/audit", show: (me) => me.role === "admin" },
  ],
};
