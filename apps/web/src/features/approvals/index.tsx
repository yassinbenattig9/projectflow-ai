import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { lazyPage } from "../../lib/lazyPage";
import type { Feature } from "../registry";
import { useWaitingCount } from "./data";

const MyApprovals = lazyPage(() => import("./MyApprovals"));
const ApprovalsPanel = lazyPage(() => import("./Panel").then((m) => ({ default: m.ApprovalsPanel })), null);

const Stamp = ({ size = 16 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M9 12.5 11 14.5 15.5 10" />
    <path d="M12 3 4.5 6v5.5c0 4.4 3.1 8.2 7.5 9.5 4.4-1.3 7.5-5.1 7.5-9.5V6z" />
  </svg>
);

/** Nav icon plus the count of approvals waiting for me; `order-last` puts the badge after the label in the flex row. */
function NavIcon() {
  const me = useMe();
  const n = useWaitingCount(me).data ?? 0;
  return (
    <>
      <Stamp />
      {n > 0 && (
        <span className="order-last ml-auto min-w-5 rounded-full bg-rose px-1.5 text-center text-[11.5px] font-semibold leading-5 text-navy">
          {n > 99 ? "99+" : n}<span className="sr-only"> {t("waiting for you")}</span>
        </span>
      )}
    </>
  );
}

export const feature: Feature = {
  routes: [{ path: "approvals", element: <MyApprovals /> }],
  nav: [{ to: "/app/approvals", label: () => t("My approvals"), icon: <NavIcon />, order: 25 }],
  panels: [{ entity: ["ticket"], where: "main", Component: ApprovalsPanel }],
  commands: [{ label: () => t("My approvals"), to: "/app/approvals" }],
};
