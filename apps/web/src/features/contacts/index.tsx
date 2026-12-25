import type { SVGProps } from "react";
import { lazyPage } from "../../lib/lazyPage";
import { t } from "../../lib/prefs";
import type { Feature } from "../registry";

const Contacts = lazyPage(() => import("./Contacts"));
const ContactDetail = lazyPage(() => import("./ContactDetail"));
const People = (p: SVGProps<SVGSVGElement>) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...p}>
    <circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c.5-3.6 3-5.5 6.5-5.5s6 1.9 6.5 5.5M16 4.7a3.5 3.5 0 0 1 0 6.6M18 14.8c2 .7 3.2 2.5 3.5 5.2" />
  </svg>
);

export const feature: Feature = {
  routes: [{ path: "contacts", element: <Contacts /> }, { path: "contacts/:id", element: <ContactDetail /> }],
  nav: [{ to: "/app/contacts", label: () => t("Customers"), icon: <People />, order: 25, show: (me) => me.isStaff }],
  commands: [{ label: () => t("Customers"), to: "/app/contacts", show: (me) => me.isStaff }],
};
