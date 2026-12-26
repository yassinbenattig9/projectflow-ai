import { t } from "../../lib/prefs";
import type { Feature } from "../registry";
import { lazyPage } from "../../lib/lazyPage";
import { searchKb } from "./data";
import { Book } from "./parts";

const Home = lazyPage(() => import("./Home"));
const Category = lazyPage(() => import("./Category"));
const Article = lazyPage(() => import("./Article"));
const Editor = lazyPage(() => import("./Editor"));
const History = lazyPage(() => import("./History"));

export const feature: Feature = {
  module: "kb",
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
