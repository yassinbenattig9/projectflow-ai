import { lazyPage } from "../../lib/lazyPage";
import { t } from "../../lib/prefs";
import type { Feature, Viewer } from "../registry";

const ApiKeys = lazyPage(() => import("./ApiKeys"));
const Webhooks = lazyPage(() => import("./Webhooks"));
const Reference = lazyPage(() => import("./Reference"));
const admin = (me: Viewer) => me.role === "admin";

export const feature: Feature = {
  module: "integrations",
  publicRoutes: [{ path: "developers", element: <Reference /> }],
  settings: [
    { path: "api-keys", section: "integrations", label: () => t("API keys"), show: admin, Component: ApiKeys },
    { path: "webhooks", section: "integrations", label: () => t("Webhooks, Slack and Teams"), show: admin, Component: Webhooks },
  ],
  commands: [
    { label: () => t("Settings: API keys"), to: "/app/settings/api-keys", show: admin },
    { label: () => t("Settings: webhooks, Slack and Teams"), to: "/app/settings/webhooks", show: admin },
  ],
};
