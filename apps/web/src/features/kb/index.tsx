import { lazy } from "react";
import { t } from "../../lib/prefs";
import type { Feature } from "../registry";
import { searchKb } from "./data";
import { Book } from "./parts";

const Home = lazy(() => import("./Home"));
const Category = lazy(() => import("./Category"));
const Article = lazy(() => import("./Article"));
const Editor = lazy(() => import("./Editor"));
const History = lazy(() => import("./History"));

export const feature: Feature = {
  routes: [
    { path: "kb", element: <Home /> },
    { path: "kb/c/:id", element: <Category /> },
    { path: "kb/new", element: <Editor /> },
    { path: "kb/:slug", element: <Article /> },
    { path: "kb/:slug/edit", element: <Editor /> },
    { path: "kb/:slug/history", element: <History /> },
  ],
  nav: [{ to: "/app/kb", label: () => t("Knowledge"), icon: <Book size={16} />, order: 45 }],
  commands: [
    { label: () => t("Knowledge base"), to: "/app/kb" },
    { label: () => t("Write a knowledge article"), to: "/app/kb/new", show: (me) => me.isStaff },
  ],
  search: searchKb,
};
