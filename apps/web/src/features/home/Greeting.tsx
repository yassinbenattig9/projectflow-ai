import type { ReactNode } from "react";
import { locale, t } from "../../lib/prefs";
import { useMe } from "../../lib/session";

/** `needs` stays undefined until every count is in and fresh: only then may the headline say that nothing waits. */
export function Greeting({ needs, children }: { needs?: number; children?: ReactNode }) {
  const me = useMe();
  const hour = new Date().getHours();
  const greet = hour < 12 ? t("Good morning") : hour < 18 ? t("Good afternoon") : t("Good evening");
  return (
    <header className="mb-5 mt-2">
      <p className="text-small text-mute first-letter:uppercase">{new Date().toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" })}</p>
      <h1 className="mt-0.5 text-[24px] font-semibold leading-8 tracking-[-0.02em]">{greet}, {me.full_name.split(" ")[0]}.{" "}
        {needs !== undefined && <em className="serif-em text-[26px] text-mute">{needs === 0 ? t("Nothing needs you.") : t(needs === 1 ? "{n} thing needs you." : "{n} things need you.", { n: needs })}</em>}
      </h1>
      {children}
    </header>
  );
}
