import { lazyPage } from "../../lib/lazyPage";
import type { Feature } from "../registry";

const Platform = lazyPage(() => import("./Platform"));

/** Outside the app shell: a super admin needs no workspace, and no workspace's rights matter here. */
export const feature: Feature = { publicRoutes: [{ path: "platform", element: <Platform /> }] };
