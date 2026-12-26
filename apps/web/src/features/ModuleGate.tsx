import type { ReactNode } from "react";
import { Empty, Page } from "../components/ui";
import { t } from "../lib/prefs";
import { useMe } from "../lib/session";
import { hasModule, type ModuleKey } from "./modules";

/** Around a module's pages (main.tsx): an old link to one that is switched off says so. */
export function ModuleGate({ module, children }: { module?: ModuleKey; children: ReactNode }) {
  const me = useMe();
  return hasModule(me, module) ? children
    : <Page><Empty title={t("This part of ProjectFlow is switched off for {org}", { org: me.orgName })}>{t("Nothing was deleted. An admin of the workspace can ask ProjectFlow to switch it back on.")}</Empty></Page>;
}
