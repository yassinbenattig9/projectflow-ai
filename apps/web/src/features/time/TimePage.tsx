import clsx from "clsx";
import { useSearchParams } from "react-router-dom";
import { Empty, Page, PageHeader } from "../../components/ui";
import { t } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { CapacityTab } from "./Capacity";
import { LeaveTab } from "./Leave";
import { TeamWeek } from "./Team";
import { MyWeek } from "./Week";
import { isoDay, weekOf } from "./lib";

type Tab = "week" | "team" | "leave" | "capacity";

export default function TimePage() {
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const tabs: { id: Tab; label: string }[] = [
    { id: "week", label: t("My week") },
    ...(me.isLead ? [{ id: "team" as const, label: t("Team") }] : []),
    { id: "leave", label: t("Leave") },
    ...(me.isLead ? [{ id: "capacity" as const, label: t("Capacity") }] : []),
  ];
  const tab = tabs.find((x) => x.id === params.get("tab"))?.id ?? "week";
  const raw = params.get("week");
  const week = raw && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? weekOf(raw) : weekOf(isoDay());
  const go = (next: Record<string, string>) => setParams((p) => { const n = new URLSearchParams(p); n.delete("new"); for (const [k, v] of Object.entries(next)) n.set(k, v); return n; }, { replace: true });
  const setWeek = (w: string) => go({ week: w });
  if (!me.isStaff) return <Page><Empty title={t("Time tracking is for the support team")} /></Page>;

  return (
    <Page wide>
      <PageHeader eyebrow={t("Time & leave")} title={t("Where the week")} accent={t("went")}>
        {t("Log time as you work, submit your week, and plan time off.")}
      </PageHeader>
      <div className="mb-6 flex w-fit max-w-full overflow-x-auto rounded-full border border-line bg-surface p-0.5" role="tablist" aria-label={t("Time sections")}
        onKeyDown={(e) => {
          const i = tabs.findIndex((x) => x.id === tab);
          const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : null;
          if (j == null) return;
          const next = tabs[(j + tabs.length) % tabs.length]!;
          go({ tab: next.id });
          (e.currentTarget.querySelector(`#tab-${next.id}`) as HTMLElement | null)?.focus();
        }}>
        {tabs.map((x) => (
          <button key={x.id} id={`tab-${x.id}`} role="tab" aria-selected={tab === x.id} aria-controls="time-panel" tabIndex={tab === x.id ? 0 : -1}
            onClick={() => go({ tab: x.id })}
            className={clsx("whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13.5px] font-medium", tab === x.id ? "bg-ink text-on-ink" : "text-mute hover:text-fg")}>
            {x.label}
          </button>
        ))}
      </div>
      <div id="time-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === "week" && <MyWeek week={week} setWeek={setWeek} />}
        {tab === "team" && <TeamWeek week={week} setWeek={setWeek} />}
        {tab === "leave" && <LeaveTab startOpen={params.get("new") === "1"} />}
        {tab === "capacity" && <CapacityTab />}
      </div>
    </Page>
  );
}
