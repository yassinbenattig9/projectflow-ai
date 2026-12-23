import { t } from "../../lib/prefs";
import type { Feature } from "../registry";
import { lazyPage } from "../../lib/lazyPage";
import { Paperclip } from "./icons";

const FilesPage = lazyPage(() => import("./FilesPage"));
const Docs = lazyPage(() => import("./Docs"));
const staff = (me: { isStaff: boolean }) => me.isStaff;
const AttachmentsPanel = lazyPage(() => import("./Panels").then((m) => ({ default: m.AttachmentsPanel })), null);
const ProjectDocsPanel = lazyPage(() => import("./Panels").then((m) => ({ default: m.ProjectDocsPanel })), null);

export const feature: Feature = {
  routes: [
    { path: "files", element: <FilesPage /> },
    { path: "projects/:id/docs", element: <Docs /> },
    { path: "projects/:id/docs/:docId", element: <Docs /> },
  ],
  nav: [{ to: "/app/files", label: () => t("Files"), icon: <Paperclip size={16} />, order: 47, show: staff }],
  panels: [
    { entity: ["ticket", "task", "project"], where: "main", Component: AttachmentsPanel },
    { entity: ["project"], where: "main", Component: ProjectDocsPanel },
  ],
  commands: [{ label: () => t("All files"), to: "/app/files", show: staff }],
};
