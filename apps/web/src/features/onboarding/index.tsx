import { lazyPage } from "../../lib/lazyPage";
import type { Feature } from "../registry";

const Start = lazyPage(() => import("./Start"));
const WorkspaceLanguage = lazyPage(() => import("./Checklist").then((m) => ({ default: m.WorkspaceLanguage })), null);

// Self-serve onboarding: a signed-in person without a workspace creates one here (main.tsx sends them to /start).
// The first-run checklist is mounted by pages/app/Dashboard.tsx (no dashboard slot in the plugin system).
export const feature: Feature = {
  publicRoutes: [{ path: "start", element: <Start /> }],
  topbar: [WorkspaceLanguage],
};
