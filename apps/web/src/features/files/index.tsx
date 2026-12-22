import { lazy, Suspense, type ReactNode } from "react";
import { Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import type { Feature } from "../registry";
import { Paperclip } from "./icons";
import { AttachmentsPanel, ProjectDocsPanel } from "./Panels";

const FilesPage = lazy(() => import("./FilesPage"));
const Docs = lazy(() => import("./Docs"));
const staff = (me: { isStaff: boolean }) => me.isStaff;
const wait = (el: ReactNode) => <Suspense fallback={<div className="grid h-40 place-items-center text-mute"><Spinner /></div>}>{el}</Suspense>;

export const feature: Feature = {
  routes: [
    { path: "files", element: wait(<FilesPage />) },
    { path: "projects/:id/docs", element: wait(<Docs />) },
    { path: "projects/:id/docs/:docId", element: wait(<Docs />) },
  ],
  nav: [{ to: "/app/files", label: () => t("Files"), icon: <Paperclip size={16} />, order: 47, show: staff }],
  panels: [
    { entity: ["ticket", "task", "project"], where: "main", Component: AttachmentsPanel },
    { entity: ["project"], where: "main", Component: ProjectDocsPanel },
  ],
  commands: [{ label: () => t("All files"), to: "/app/files", show: staff }],
};
