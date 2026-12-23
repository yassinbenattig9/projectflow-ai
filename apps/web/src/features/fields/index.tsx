import { lazy, Suspense } from "react";
import { Spinner } from "../../components/ui";
import { t } from "../../lib/prefs";
import type { Feature, Viewer } from "../registry";
import { TicketFieldsPanel } from "./TicketFieldsPanel";

export { CustomFieldsForm, type CustomFieldsHandle } from "./CustomFieldsForm";
export { fieldEventText } from "./data";

const FieldsAdmin = lazy(() => import("./FieldsAdmin"));
const lead = (me: Viewer) => me.isLead;

const FormIcon = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="4" y="3" width="16" height="18" rx="2.5" />
    <path d="M8 8h8M8 12h8M8 16h5" />
  </svg>
);

export const feature: Feature = {
  routes: [{ path: "fields", element: <Suspense fallback={<div className="grid h-40 place-items-center text-mute"><Spinner /></div>}><FieldsAdmin /></Suspense> }],
  nav: [{ to: "/app/fields", label: () => t("Request fields"), icon: <FormIcon />, order: 86, section: "admin", show: lead }],
  panels: [{ entity: ["ticket"], where: "rail", Component: TicketFieldsPanel }],
  commands: [{ label: () => t("Request fields"), to: "/app/fields", show: lead }],
};
