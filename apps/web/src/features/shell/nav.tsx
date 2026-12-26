/** What the shell shows and where: seven places to work, Customers when there are some, Settings apart. */
import type { ReactNode } from "react";
import { Folder, Home, Inbox } from "../../components/icons";
import { t } from "../../lib/prefs";
import { hasModule } from "../modules";
import { FEATURES, type Viewer } from "../registry";

/** `lit`: every address that belongs to the place, old ones included. */
export interface Place { to: string; label: string; /** where room is short */ brief?: string; icon: ReactNode; keys: string; lit: RegExp }

const icon = (to: string) => FEATURES.flatMap((f) => f.nav ?? []).find((n) => n.to === to)?.icon;
const under = (...paths: string[]) => new RegExp(`^/app/(${paths.join("|")})(/|$)`);

export function places(me: Viewer, customers: boolean): Place[] {
  return [
    { to: "/app", label: t("Home"), icon: <Home size={16} />, keys: "g h", lit: /^\/app(\/(my-work|approvals)(\/|$)|\/?$)/ },
    { to: "/app/tickets", label: me.isStaff ? t("Tickets") : t("My requests"), brief: me.isStaff ? undefined : t("Requests"), icon: <Inbox size={16} />, keys: "g t", lit: under("tickets") },
    { to: "/app/board", label: t("Tasks"), icon: icon("/app/work/list"), keys: "g k", lit: under("board", "work") },
    { to: "/app/projects", label: t("Projects"), icon: <Folder size={16} />, keys: "g p", lit: under("projects", "portfolio") },
    ...(hasModule(me, "kb") ? [{ to: "/app/kb", label: t("Knowledge"), icon: icon("/app/kb"), keys: "g b", lit: under("kb") }] : []),
    ...(me.isStaff ? [
      ...(hasModule(me, "time") ? [{ to: "/app/time", label: t("Time"), icon: icon("/app/time"), keys: "g m", lit: under("time") }] : []),
      ...(hasModule(me, "reports") ? [{ to: "/app/reports", label: t("Reports"), icon: icon("/app/reports"), keys: "g r", lit: under("reports") }] : []),
      ...(customers ? [{ to: "/app/contacts", label: t("Customers"), icon: icon("/app/contacts"), keys: "g c", lit: under("contacts") }] : []),
    ] : []),
  ];
}
export const settingsPlace = (): Place => ({ to: "/app/settings", label: t("Settings"), icon: icon("/app/settings"), keys: "g s", lit: under("settings", "automations", "fields", "email", "autopilot") });
