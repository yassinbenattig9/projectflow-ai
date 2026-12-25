import { NavLink } from "react-router-dom";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";

/** Projects · Portfolio · Workload. Requesters only have the first, so they see no switch. */
export function ProjectsNav() {
  const me = useMe();
  if (!me.isStaff) return null;
  return (
    <nav className="seg" aria-label={t("Project views")}>
      <NavLink to="/app/projects" end>{t("Projects")}</NavLink>
      <NavLink to="/app/portfolio">{t("Portfolio")}</NavLink>
      <NavLink to="/app/workload">{t("Workload")}</NavLink>
    </nav>
  );
}
