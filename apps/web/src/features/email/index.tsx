import { t } from "../../lib/prefs";
import type { Feature } from "../registry";
import { lazyPage } from "../../lib/lazyPage";

const EmailIntake = lazyPage(() => import("./EmailIntake"));
const MailSettings = lazyPage(() => import("./MailSettings"));
const lead = (me: { isLead: boolean }) => me.isLead;

export const Envelope = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3" y="5" width="18" height="14" rx="2.5" />
    <path d="m4 7 8 6 8-6" />
  </svg>
);

export const feature: Feature = {
  module: "email",
  routes: [{ path: "email", element: <EmailIntake /> }],
  nav: [{ to: "/app/email", label: () => t("Email intake"), icon: <Envelope />, order: 87, section: "admin", show: lead }],
  settings: [{ path: "email", label: () => t("Email"), section: "integrations", show: lead, Component: MailSettings }],
  commands: [
    { label: () => t("Email intake"), to: "/app/email", show: lead },
    // the page runs the check when it opens with ?check=1 (palette commands are links)
    { label: () => t("Check email now"), to: "/app/email?check=1", show: lead },
  ],
};
