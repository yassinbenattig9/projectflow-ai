import { useQuery } from "@tanstack/react-query";
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Link } from "react-router-dom";
import { Arrow, Plus, Sparkle } from "../../components/icons";
import { Avatar, PageHeader, PriorityTag, QueryError, SlaBar, Split, StatusPill } from "../../components/ui";
import { OPEN_STATUSES, ago, duration, ticketRef, useLive, usePeople, type Person } from "../../lib/data";
import { locale, t, usePrefs } from "../../lib/prefs";
import { useMe } from "../../lib/session";
import { supabase } from "../../lib/supabase";
import type { Project, Ticket } from "../../lib/types";
import type { ReactNode } from "react";
import { FirstRunChecklist } from "../../features/onboarding/Checklist";

interface Stats {
  open: number; queued: number; resolved_7d: number; breached: number; sla_rate: number | null; avg_resolution_min: number | null;
  csat: number | null; estimate_mae_pct: number | null; by_status: Record<string, number>;
  by_app: { name: string; color: string; count: number }[];
  daily: { day: string; created: number; resolved: number }[];
  heatmap: { dow: number; hour: number; n: number }[];
  agents: { id: string; name: string; color: string; availability: string; capacity: number; load: number }[];
}

function Kpi({ label, value, hint, alert, delay }: { label: string; value: string; hint?: string; alert?: boolean; delay: number }) {
  return (
    <div className="card animate-rise p-4 md:p-5" style={{ animationDelay: `${delay}s` }}>
      <p className="text-[13px] text-mute">{label}</p>
      <p className={`mt-1 text-[32px] font-medium leading-[1.1] tracking-[-0.04em] tabular ${alert ? "text-rose-ink" : ""}`}>{value}</p>
      {hint && <p className="mt-1 text-[12.5px] text-mute">{hint}</p>}
    </div>
  );
}

function Heatmap({ cells }: { cells: Stats["heatmap"] }) {
  const max = Math.max(1, ...cells.map((c) => c.n));
  const get = (d: number, h: number) => cells.find((c) => c.dow === d && c.hour === h)?.n ?? 0;
  const hours = Array.from({ length: 12 }, (_, i) => i + 7);
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-separate border-spacing-1 text-[11px] text-mute" aria-label={t("Requests by weekday and hour")}>
        <thead><tr><th />{hours.map((h) => <th key={h} className="font-normal">{h}h</th>)}</tr></thead>
        <tbody>
          {[t("Mon"), t("Tue"), t("Wed"), t("Thu"), t("Fri")].map((d, i) => (
            <tr key={d}>
              <th className="pr-2 text-left font-normal">{d}</th>
              {hours.map((h) => {
                const n = get(i + 1, h);
                return <td key={h} title={t("{d} {h}:00 — {n} requests", { d, h, n })} className="h-6 min-w-6 rounded" style={{ background: `color-mix(in oklab, var(--color-fg) ${n ? Math.round(10 + (n / max) * 85) : 4}%, transparent)` }} />;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

interface HandledEvent {
  id: number; type: string; actor_id: string | null; to_value: string | null; created_at: string;
  tickets: { id: string; number: number; title: string; requester_id: string };
}

/** What ProjectFlow (or the team) already did: routing decisions and resolutions, newest first. */
function Handled({ orgId, people }: { orgId: string; people?: Map<string, Person> }) {
  const key = ["handled", orgId];
  useLive("ticket_events", [key]);
  const { data, isPending } = useQuery({
    queryKey: key,
    queryFn: async () => {
      const since = new Date(Date.now() - 24 * 3600_000).toISOString();
      const [list, routed] = await Promise.all([
        supabase.from("ticket_events").select("id, type, actor_id, to_value, created_at, tickets!inner(id, number, title, requester_id, org_id)")
          .eq("tickets.org_id", orgId).or("type.eq.assigned,and(type.eq.status,to_value.in.(resolved,closed))")
          .order("created_at", { ascending: false }).limit(10),
        supabase.from("ticket_events").select("id, tickets!inner(org_id)", { count: "exact", head: true })
          .eq("tickets.org_id", orgId).eq("type", "assigned").gte("created_at", since),
      ]);
      if (list.error) throw list.error;
      if (routed.error) throw routed.error;
      return { events: list.data as unknown as HandledEvent[], routed: routed.count ?? 0 };
    },
  });
  const first = (id: string | null) => (id ? people?.get(id)?.full_name.split(" ")[0] ?? t("someone") : null);
  const line = (e: HandledEvent): { who: string | null; text: string } => {
    if (e.type === "assigned") {
      const auto = !e.actor_id || e.actor_id === e.tickets.requester_id; // routing ran in the requester's own request
      return { who: e.to_value, text: `→ ${first(e.to_value)} · ${auto ? t("routed automatically") : t("by {name}", { name: first(e.actor_id)! })}` };
    }
    if (e.to_value === "resolved") return { who: e.actor_id, text: e.actor_id ? t("Resolved by {name}", { name: first(e.actor_id)! }) : t("Resolved") };
    return { who: e.actor_id, text: e.actor_id ? t(e.actor_id === e.tickets.requester_id ? "Confirmed fixed by {name}" : "Closed by {name}", { name: first(e.actor_id)! }) : t("Closed automatically") };
  };
  return (
    <>
      <p className="eyebrow mb-2">{t("Handled while you were away")}</p>
      <h2 className="text-[22px] font-medium tracking-[-0.03em]">{isPending ? "…" : data?.routed ? t(data.routed > 1 ? "{n} tickets routed" : "{n} ticket routed", { n: data.routed }) : t("A quiet day")}</h2>
      <p className="mt-1 text-[14px] text-mute">{data?.routed ? t("In the last 24 hours. No one had to ask who's on it.") : t("Nothing was routed in the last 24 hours.")}</p>
      <ul className="mt-4">
        {isPending && Array.from({ length: 5 }, (_, i) => <li key={i} className="skeleton my-3 h-11" />)}
        {data?.events.map((e) => {
          const l = line(e);
          const p = l.who ? people?.get(l.who) : undefined;
          return (
            <li key={e.id}>
              <Link to={`/app/tickets/${e.tickets.id}`} className="grid grid-cols-[auto_minmax(0,1fr)] gap-3 border-b border-line py-3 text-[14px] hover:bg-fg/[.03]">
                {p ? <Avatar name={p.full_name} color={p.avatar_color} size={28} /> : <span className="grid size-7 place-items-center rounded-full bg-fg/10" aria-hidden><Sparkle size={12} /></span>}
                <span className="min-w-0">
                  <span className="block truncate font-medium">{e.tickets.title}</span>
                  <span className="block truncate text-[12.5px] text-mute">{l.text} · {ago(e.created_at)}</span>
                </span>
              </Link>
            </li>
          );
        })}
        {data && data.events.length === 0 && <li className="py-6 text-[14px] text-mute">{t("Routing decisions and resolutions will show up here.")}</li>}
      </ul>
    </>
  );
}

interface Need { key: string; ref: string; title: string; tag: ReactNode; to: string }

export default function Dashboard() {
  const me = useMe();
  const { data: people } = usePeople(me.orgId);
  useLive("tickets", [["my-open", me.orgId, me.id], ["needs", me.orgId, me.id]], `org_id=eq.${me.orgId}`); // org-wide stats are heavy: poll them instead of refetching on every ticket event
  const { data: s, isPending, isError: statsFailed, error: statsError, refetch: refetchStats } = useQuery({
    queryKey: ["stats", me.orgId],
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("dashboard_stats", { p_org: me.orgId });
      if (error) throw error;
      return data as Stats;
    },
  });
  const { data: mine = [], isError: mineFailed, error: mineError, refetch: refetchMine } = useQuery({
    queryKey: ["my-open", me.orgId, me.id],
    enabled: !me.isStaff, // staff see their own work in "Needs you"
    queryFn: async () => {
      const q = supabase.from("tickets").select("*").eq("org_id", me.orgId).in("status", OPEN_STATUSES).order("created_at", { ascending: false }).limit(6);
      const { data, error } = await (me.isStaff ? q.eq("assignee_id", me.id) : q.eq("requester_id", me.id));
      if (error) throw error;
      return data as Ticket[];
    },
  });

  // what is waiting on this person: their own tickets, plus reviews and the unowned queue for leads
  const { data: needs = [], isError: needsFailed, error: needsError, refetch: refetchNeeds } = useQuery({
    queryKey: ["needs", me.orgId, me.id],
    queryFn: async (): Promise<Need[]> => {
      if (!me.isStaff) {
        const { data, error } = await supabase.from("tickets").select("*").eq("org_id", me.orgId).eq("requester_id", me.id).in("status", ["pending_user", "resolved"]).order("updated_at", { ascending: false }).limit(8);
        if (error) throw error;
        return (data as Ticket[]).map((x) => ({ key: x.id, ref: ticketRef(x.number), title: x.title, to: `/app/tickets/${x.id}`, tag: <StatusPill status={x.status} /> }));
      }
      const [own, queued, reviews] = await Promise.all([
        supabase.from("tickets").select("*").eq("org_id", me.orgId).eq("assignee_id", me.id).in("status", ["assigned", "in_progress"]).order("resolution_due").limit(8),
        me.isLead ? supabase.from("tickets").select("*").eq("org_id", me.orgId).eq("status", "queued").order("created_at").limit(5) : Promise.resolve({ data: [], error: null }),
        me.isLead ? supabase.from("projects").select("id, title").eq("org_id", me.orgId).eq("status", "in_review").limit(5) : Promise.resolve({ data: [], error: null }),
      ]);
      for (const r of [own, queued, reviews]) if (r.error) throw r.error;
      return [
        ...(own.data as Ticket[]).map((x) => ({ key: x.id, ref: ticketRef(x.number), title: x.title, to: `/app/tickets/${x.id}`, tag: <PriorityTag priority={x.priority} /> })),
        ...(reviews.data as Pick<Project, "id" | "title">[]).map((p) => ({ key: p.id, ref: t("Project"), title: t("{title}: waiting for your approval", { title: p.title }), to: `/app/projects/${p.id}`, tag: <span className="rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12px] font-medium">{t("Review")}</span> })),
        ...(queued.data as Ticket[]).map((x) => ({ key: x.id, ref: ticketRef(x.number), title: t("{title}: nobody qualified is free", { title: x.title }), to: `/app/tickets/${x.id}`, tag: <span className="rounded-full bg-fg/[.06] px-2.5 py-0.5 text-[12px] font-medium">{t("Queued")}</span> })),
      ];
    },
  });
  useLive("projects", [["needs", me.orgId, me.id]], `org_id=eq.${me.orgId}`);

  const first = me.full_name.split(" ")[0];
  const hour = new Date().getHours();
  const greet = hour < 12 ? t("Good morning") : hour < 18 ? t("Good afternoon") : t("Good evening");
  const { theme } = usePrefs();
  const c = theme === "dark"
    ? { created: "#6b778c", resolved: "#e8ecf2", grid: "rgba(255,255,255,.06)", tick: "#9aa6ba", tipBg: "#111b2a", tipLine: "rgba(255,255,255,.12)", tipFg: "#e8ecf2" }
    : { created: "#a0a8b5", resolved: "#0e1a2b", grid: "rgba(14,26,43,.06)", tick: "#5b6576", tipBg: "#fff", tipLine: "rgba(14,26,43,.12)", tipFg: "#0e1a2b" };

  const n = needs.length;
  return (
    <Split railLabel={t("Handled while you were away")} rail={<Handled orgId={me.orgId} people={people} />}>
      <PageHeader eyebrow={new Date().toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" })}
        title={<>{greet}, {first}. {n ? <><em className="serif-em text-rose-ink">{t(n > 1 ? "{n} things" : "{n} thing", { n })}</em> {t(n > 1 ? "need you." : "needs you.")}</> : <>{t("Nothing")} <em className="serif-em text-rose-ink">{t("needs you.")}</em></>}</>}
        actions={<Link to="/app/tickets/new" className="btn btn-rose"><Plus size={15} /> {t("New request")}</Link>} />

      <FirstRunChecklist />
      <section className="card mb-3 p-5" aria-label={t("Needs you")}>
        <h2 className="mb-1 text-[16px] font-medium">{t("Needs you")}</h2>
        {needsFailed ? <QueryError error={needsError} onRetry={() => refetchNeeds()} compact /> : n === 0 ? <p className="py-4 text-[14px] text-mute">{me.isStaff ? t("Nothing assigned to you right now.") : t("Nothing is waiting on you.")}</p> : (
          <ul>
            {needs.map((x) => (
              <li key={x.key}>
                <Link to={x.to} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-t border-line py-3 text-[14.5px] first:border-0 hover:bg-fg/[.02] sm:grid-cols-[5.5em_minmax(0,1fr)_auto]">
                  <span className="hidden text-[13px] text-mute sm:block">{x.ref}</span>
                  <span className="truncate">{x.title}</span>{x.tag}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="grid grid-cols-2 gap-3 2xl:grid-cols-4">
        {statsFailed ? <div className="col-span-full"><QueryError error={statsError} onRetry={() => refetchStats()} /></div>
          : isPending || !s ? Array.from({ length: 4 }, (_, i) => <div key={i} className="skeleton h-[124px]" />) : <>
          <Kpi delay={0} label={me.isStaff ? t("Open tickets") : t("My open requests")} value={String(s.open)} hint={t("{n} waiting in queue", { n: s.queued })} />
          <Kpi delay={0.05} label={t("SLA met · 30 days")} value={s.sla_rate == null ? "—" : `${s.sla_rate}%`} alert={s.sla_rate != null && s.sla_rate < 85} hint={t("{n} currently breached", { n: s.breached })} />
          <Kpi delay={0.1} label={t("Avg. resolution")} value={duration(s.avg_resolution_min)} hint={t("{n} resolved this week", { n: s.resolved_7d })} />
          <Kpi delay={0.15} label={me.isStaff ? t("Estimate accuracy") : t("Satisfaction")} value={me.isStaff ? (s.estimate_mae_pct == null ? "—" : `±${s.estimate_mae_pct}%`) : (s.csat ? `${s.csat}/5` : "—")}
            hint={me.isStaff ? `CSAT ${s.csat ?? "—"}/5` : t("Average rating you gave")} />
        </>}
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 2xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <section className="card p-5" aria-label={t("Created vs resolved")}>
          <div className="mb-4 flex items-baseline justify-between">
            <h2 className="text-[16px] font-medium">{t("Created vs resolved")}</h2>
            <span className="flex gap-4 text-[12px] text-mute"><span className="flex items-center gap-1.5"><span className="size-2 rounded-full" style={{ background: c.created }} />{t("Created")}</span><span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-ink" />{t("Resolved")}</span></span>
          </div>
          <div className="h-[230px]">
            {s && <ResponsiveContainer>
              <AreaChart data={s.daily} margin={{ left: -24, right: 4, top: 4 }}>
                <defs>
                  <linearGradient id="c1" x1="0" x2="0" y1="0" y2="1"><stop stopColor={c.created} stopOpacity={0.25} /><stop offset="1" stopColor={c.created} stopOpacity={0} /></linearGradient>
                  <linearGradient id="c2" x1="0" x2="0" y1="0" y2="1"><stop stopColor={c.resolved} stopOpacity={0.18} /><stop offset="1" stopColor={c.resolved} stopOpacity={0} /></linearGradient>
                </defs>
                <CartesianGrid stroke={c.grid} vertical={false} />
                <XAxis dataKey="day" tickFormatter={(d: string) => new Date(`${d}T00:00`).toLocaleDateString(locale(), { day: "numeric", month: "short" })} tick={{ fill: c.tick, fontSize: 11 }} axisLine={false} tickLine={false} interval={2} />
                <YAxis allowDecimals={false} tick={{ fill: c.tick, fontSize: 11 }} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={{ background: c.tipBg, border: `1px solid ${c.tipLine}`, borderRadius: 12, fontSize: 12, color: c.tipFg }} labelFormatter={(d) => new Date(`${String(d)}T00:00`).toLocaleDateString(locale())} />
                <Area type="monotone" dataKey="created" name={t("Created")} stroke={c.created} strokeWidth={2} fill="url(#c1)" />
                <Area type="monotone" dataKey="resolved" name={t("Resolved")} stroke={c.resolved} strokeWidth={2} fill="url(#c2)" />
              </AreaChart>
            </ResponsiveContainer>}
          </div>
        </section>
        <section className="card p-5" aria-label={t("By application")}>
          <h2 className="mb-4 text-[16px] font-medium">{t("By application · 30 days")}</h2>
          <ul className="space-y-3">
            {(s?.by_app ?? []).map((a) => {
              const max = Math.max(...(s?.by_app ?? []).map((x) => x.count), 1);
              return (
                <li key={a.name}>
                  <div className="mb-1.5 flex justify-between text-[12.5px]"><span>{a.name}</span><span className="tabular text-mute">{a.count}</span></div>
                  <div className="h-1.5 rounded-full bg-fg/[.06]"><div className="h-full rounded-full transition-[width] duration-700" style={{ width: `${(a.count / max) * 100}%`, background: a.color }} /></div>
                </li>
              );
            })}
            {s && s.by_app.length === 0 && <li className="text-sm text-mute">{t("No requests in the last 30 days.")}</li>}
          </ul>
        </section>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 2xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        {!me.isStaff && <section className="card p-5">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-[16px] font-medium">{me.isStaff ? t("Assigned to me") : t("My open requests")}</h2>
            <Link to="/app/tickets" className="flex items-center gap-1 text-[12.5px] text-mute hover:text-fg">{t("All")} <Arrow size={13} /></Link>
          </div>
          {mineFailed ? <QueryError error={mineError} onRetry={() => refetchMine()} compact /> : mine.length === 0 ? <p className="py-8 text-center text-sm text-mute">{me.isStaff ? t("Nothing assigned right now. Enjoy the calm.") : t("No open requests.")}</p> : (
            <ul className="-mx-2">
              {mine.map((x) => (
                <li key={x.id}>
                  <Link to={`/app/tickets/${x.id}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 rounded-lg px-2 py-2.5 hover:bg-fg/[.03]">
                    <span className="truncate text-[13.5px]"><span className="mr-2 font-mono text-[11px] text-dim">{ticketRef(x.number)}</span>{x.title}</span>
                    <StatusPill status={x.status} />
                    <span className="flex items-center gap-3 text-[11.5px] text-dim"><PriorityTag priority={x.priority} />{ago(x.created_at)}</span>
                    <SlaBar ticket={x} compact />
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>}
        {me.isStaff ? (
          <section className="card p-5 2xl:col-span-2">
            <h2 className="mb-4 text-[16px] font-medium">{t("Team load")}</h2>
            <ul className="space-y-4">
              {(s?.agents ?? []).map((a) => {
                const pct = Math.min(1, a.load / a.capacity);
                return (
                  <li key={a.id} className="flex items-center gap-3">
                    <Avatar name={a.name} color={a.color} size={30} />
                    <div className="min-w-0 flex-1">
                      <div className="mb-1.5 flex justify-between text-[12.5px]"><span>{a.name} <span className="ml-1 capitalize text-dim">· {t(a.availability.replace("_", " "))}</span></span><span className="tabular text-mute">{a.load}/{a.capacity} {t("pts")}</span></div>
                      <div className="h-1.5 rounded-full bg-fg/[.06]"><div className="h-full rounded-full transition-[width] duration-700" style={{ width: `${pct * 100}%`, background: pct > 0.85 ? "var(--color-rose)" : "var(--color-ink)" }} /></div>
                    </div>
                  </li>
                );
              })}
            </ul>
            <h2 className="mb-3 mt-8 text-[16px] font-medium">{t("When requests arrive")}</h2>
            <Heatmap cells={s?.heatmap ?? []} />
          </section>
        ) : (
          <section className="card p-5">
            <h2 className="mb-1 text-[16px] font-medium">{t("Your support team")}</h2>
            <p className="mb-5 text-[13px] text-mute">{t("Who's around right now.")}</p>
            <ul className="space-y-3">
              {[...(people?.values() ?? [])].filter((p) => p.role === "agent").map((p) => (
                <li key={p.id} className="flex items-center gap-3">
                  <Avatar name={p.full_name} color={p.avatar_color} size={30} />
                  <span className="flex-1 text-[13.5px]">{p.full_name}<span className="block text-[11.5px] text-dim">{p.title}</span></span>
                  <span className="flex items-center gap-1.5 text-[11.5px] capitalize text-mute"><span className="size-1.5 rounded-full" style={{ background: p.availability === "available" ? "#1fa86b" : p.availability === "busy" ? "#e0a13a" : "#a0a8b5" }} />{t(p.availability.replace("_", " "))}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </Split>
  );
}
