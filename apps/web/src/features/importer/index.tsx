import { lazyPage } from "../../lib/lazyPage";
import { t } from "../../lib/prefs";
import type { Feature, Viewer } from "../registry";

const Import = lazyPage(() => import("./Import"));
const lead = (me: Viewer) => me.isLead;

export const feature: Feature = {
  module: "import",
  settings: [{ path: "import", section: "workspace", label: () => t("Import"), show: lead, Component: Import }],
  commands: [{ label: () => t("Import from CSV, Trello or Jira"), to: "/app/settings/import", show: lead }],
};
