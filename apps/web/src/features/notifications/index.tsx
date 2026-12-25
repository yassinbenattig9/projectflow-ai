import { lazyPage } from "../../lib/lazyPage";
import type { Feature } from "../registry";
import Seen from "./Seen";

const Unsubscribe = lazyPage(() => import("./Pages").then((m) => ({ default: m.Unsubscribe })));
const Rate = lazyPage(() => import("./Pages").then((m) => ({ default: m.Rate })));

export const feature: Feature = {
  publicRoutes: [{ path: "unsubscribe/:token", element: <Unsubscribe /> }, { path: "rate/:token", element: <Rate /> }],
  panels: [{ entity: ["ticket", "task", "project"], where: "rail", Component: Seen }],
};
