import { lazyPage } from "../../lib/lazyPage";
import { t } from "../../lib/prefs";
import type { Feature, Viewer } from "../registry";

const Mine = lazyPage(() => import("./Mine"));
const Access = lazyPage(() => import("./Access"));
const Chip = lazyPage(() => import("./Chip"), null);
const admin = (me: Viewer) => me.role === "admin";

export const feature: Feature = {
  settings: [
    { path: "security", section: "account", label: () => t("Security"), Component: Mine },
    { path: "access", section: "workspace", label: () => t("Sign-in and access"), show: admin, Component: Access },
  ],
  topbar: [Chip],
  commands: [
    { label: () => t("Settings: two-step verification and sessions"), to: "/app/settings/security" },
    { label: () => t("Settings: sign-in and access"), to: "/app/settings/access", show: admin },
  ],
};
