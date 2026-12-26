import type { ComponentType, ReactNode } from "react";
import { hasModule, type ModuleKey } from "./modules";

/**
 * Each feature lives in src/features/<name>/ and exports `feature` from its index.tsx.
 * main.tsx mounts its routes, the sidebar shows its nav items, and lib/fr.ts merges its <name>/fr.ts.
 * So a feature never edits a shared file.
 * Keep manifests light: pages, panels and widgets go through lazyPage (lib/lazyPage.ts) so their code loads on first use.
 */
export interface Viewer { isStaff: boolean; isLead: boolean; role: string; /** Modules a super admin switched off for this workspace. */ modulesOff?: string[] }
export interface NavItem {
  to: string;
  label: () => string; // a function so it translates at render time
  icon: ReactNode;
  order: number; // core: Overview 10, Tickets 20, Board 30, Projects 40
  section?: "main" | "admin";
  end?: boolean;
  show?: (me: Viewer) => boolean;
}
export type PanelEntity = "ticket" | "task" | "project";
export interface PanelProps { entity: PanelEntity; id: string; orgId: string }

/** Headings of the settings menu, in the order Settings.tsx shows them. */
export type SettingsSection = "account" | "workspace" | "desk" | "integrations" | "billing";
export interface SettingsTab {
  path: string; // /app/settings/<path>, one segment, unique across features
  label: () => string;
  section: SettingsSection;
  show?: (me: Viewer) => boolean; // default: everyone. Hides the tab and blocks its URL; the real check is in Postgres.
  Component: ComponentType; // lazyPage(() => import("./MyTab"))
}

export interface Feature {
  /** The switchable module this feature belongs to: when it is off, nothing the feature lists is shown. */
  module?: ModuleKey;
  /** Paths under /app (relative, e.g. "docs" or "docs/:id"). */
  routes?: { path: string; element: ReactNode }[];
  /** Paths outside the app shell, reachable signed out (e.g. "signup"). */
  publicRoutes?: { path: string; element: ReactNode }[];
  nav?: NavItem[];
  /** Small widgets shown in the app's top bar (e.g. a running timer). Render nothing when idle. */
  topbar?: ComponentType[];
  /**
   * Panels other features show inside a ticket, task or project page. "main" sits under the description
   * (e.g. attachments), "rail" in the side column (e.g. AI suggestions). Hosts render them with <FeaturePanels>.
   */
  panels?: { entity: PanelEntity[]; where: "main" | "rail"; Component: ComponentType<PanelProps> }[];
  /** Live results for the ⌘K palette as the user types (at most ~5). */
  search?: (orgId: string, q: string, lang: string) => Promise<{ label: string; hint: string; to: string }[]>;
  /** Tabs added to /app/settings, listed after the built-in ones of their section. */
  settings?: SettingsTab[];
  /** Commands for the ⌘K palette: pages to jump to. */
  commands?: { label: () => string; to: string; show?: (me: Viewer) => boolean }[];
}

const mods = import.meta.glob<{ feature: Feature }>("./*/index.tsx", { eager: true });
/** Menus, settings tabs and commands of a module that is off are hidden here, once for every place that lists them. */
const gated = (f: Feature): Feature => {
  if (!f.module) return f;
  const on = <T extends { show?: (me: Viewer) => boolean }>(x: T): T => ({ ...x, show: (me: Viewer) => hasModule(me, f.module) && (x.show?.(me) ?? true) });
  return { ...f, nav: f.nav?.map(on), settings: f.settings?.map(on), commands: f.commands?.map(on) };
};
export const FEATURES: Feature[] = Object.values(mods).map((m) => gated(m.feature));
