import { Link } from "react-router-dom";
import { locale, t } from "../../lib/prefs";
import { useSecurity } from "./lib";

/** Top bar: a workspace of mine will ask (or asks already) for two-step verification and I have not set it up. Silent otherwise. */
export default function SecurityChip() {
  const next = useSecurity().data?.required[0];
  if (!next) return null;
  return (
    <Link to="/app/settings/security" title={next.name} className="flex h-8 items-center whitespace-nowrap rounded-full border border-line bg-surface px-3 text-[13px] hover:border-line-strong">
      <span className="sm:hidden">{t("Two-step verification")}</span>
      <span className="hidden max-w-[320px] truncate sm:inline">{next.closed ? t("{org} needs two-step verification", { org: next.name })
        : t("Two-step verification required from {date}", { date: new Date(next.from).toLocaleDateString(locale(), { day: "numeric", month: "short" }) })}</span>
    </Link>
  );
}
