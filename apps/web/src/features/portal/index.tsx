import { lazyPage } from "../../lib/lazyPage";
import { t } from "../../lib/prefs";
import type { Feature } from "../registry";

const PortalHome = lazyPage(() => import("./PortalHome"));
const Embed = lazyPage(() => import("./PortalHome").then((m) => ({ default: m.Embed })));
const PortalArticle = lazyPage(() => import("./PortalArticle"));
const List = lazyPage(() => import("./PortalRequests").then((m) => ({ default: m.List })));
const Detail = lazyPage(() => import("./PortalRequests").then((m) => ({ default: m.Detail })));

export const feature: Feature = {
  module: "portal",
  publicRoutes: [
    { path: "p/:slug", element: <PortalHome /> },
    { path: "p/:slug/articles/:article", element: <PortalArticle /> },
    { path: "p/:slug/requests", element: <List /> },
    { path: "p/:slug/requests/:id", element: <Detail /> },
    { path: "embed/:slug", element: <Embed /> },
  ],
  settings: [{ path: "portal", label: () => t("Customer portal"), section: "desk", show: (me) => me.role === "admin", Component: lazyPage(() => import("./SettingsTab")) }],
};
