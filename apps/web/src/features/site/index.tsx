import { useEffect } from "react";
import type { Feature } from "../registry";
import { PAGES } from "./routes";

/** Public pages are separate documents (entry.ts). A link followed inside the app loads the real page. */
export function LeaveApp() {
  useEffect(() => location.replace(location.pathname + location.search), []);
  return null;
}

export const feature: Feature = {
  publicRoutes: PAGES.filter((p) => p.id !== "home").flatMap((p) => [p.en, p.fr])
    .concat("/fr").map((path) => ({ path: path.slice(1), element: <LeaveApp /> })),
};
